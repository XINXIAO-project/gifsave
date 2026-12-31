import { COLORS, FONTS, LOOKS, TEXT_STYLES, frameSize } from './compose.js';
import { Demo } from './demo.js';
import { isAbort, run } from './engine.js';
import { History, isUntouched, newProject, totalSeconds, upgrade } from './project.js';
import * as shelf from './shelf.js';
import { RATIOS, Stage, cropFor } from './stage.js';
import { Strip, cover } from './strip.js';
import { download, fetchPost, findPost, findShortLink } from './x.js';

const $ = (id) => document.getElementById(id);
const make = (tag, props = {}, ...children) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
};
const icon = (name) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-${name}"/></svg>`;

/* ---------- 可调的参数 ---------- */

// delay 的单位是 1/100 秒；tolerance 是判定像素「没变」的色差上限；webp 是单帧编码质量
const QUALITY = {
  small: { label: '低', maxSide: 320, delay: 10, colors: 128, dither: 0, tolerance: 9, webp: 0.6 },
  medium: { label: '中', maxSide: 480, delay: 8, colors: 256, dither: 0, tolerance: 6, webp: 0.75 },
  high: { label: '高', maxSide: 640, delay: 6, colors: 256, dither: 8, tolerance: 4, webp: 0.82 },
  max: { label: '最高', maxSide: 1080, delay: 4, colors: 256, dither: 6, tolerance: 2, webp: 0.9 },
};
const FORMATS = {
  gif: { label: 'GIF', type: 'image/gif', tip: '兼容性最好，文件也最大。' },
  webp: { label: 'WebP', type: 'image/webp', tip: '同样是动图，画质更好，文件通常比 GIF 小很多。少数软件不支持。' },
  mp4: { label: 'MP4', type: 'video/mp4', tip: '保留声音。没有改动时，直接保存原文件。' },
  png: { label: '图片', type: 'image/png', tip: '把当前这一帧存成 PNG。' },
};
const CAPS = [0, 0.5, 1, 2, 5, 10, 20]; // MB，0 表示不限
const SPEEDS = [0.5, 0.75, 1, 1.5, 2, 3].map((n) => [n, `${n}×`]);
const DIRS = { forward: '正放', reverse: '倒放', bounce: '来回' };
const CORNERS = { tl: '左上', tr: '右上', bl: '左下', br: '右下' };
const AUTO_SECONDS = 15; // 更长的片段要点一下才开始做
const LONG_SECONDS = 30;
const SMALL_SIDE = 720;
// iPhone 和 iPad 要通过系统的分享面板才能把文件存进相册
const IOS = /iPhone|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const REPO = 'XINXIAO-project/gifsave'; // 页面上的 GitHub 链接写在 index.html 里

/* ---------- 状态 ---------- */

let post = null; // 当前 X 帖子
let media = null; // 帖子里选中的媒体
let variant = 0; // 选中的分辨率
let source = null; // { blob, url, width, height, duration, fps, hasAudio, plainMp4, warning, key }
let tab = 'save';
let format = 'gif';
let quality = 'high';
let made = new Map(); // 已生成的文件，按设置缓存
let loading = null; // 下载或读取中的 AbortController
let working = null; // 导出中的 { control, key }
let peeking = false; // 暂停看实时画面，不盖上成品
let autoTimer = 0;
let saveTimer = 0;

const store = {
  get: (k, fallback) => { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 无痕模式下存不了，忽略 */ } },
};
const markPref = store.get('mark', { on: false, text: '', corner: 'br' });
const markNow = () => (markPref.on && markPref.text.trim() ? { text: markPref.text.trim(), corner: markPref.corner } : null);

const history = new History(() => {
  if (!source) return;
  render();
  if (history.held) return; // 还在拖动
  settle();
});
const project = () => history.project;

/* ---------- 小工具 ---------- */

const formatSize = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const cleanName = (s) => s.replace(/[\\/:*?"<>|\x00-\x1f]/g, '').trim().slice(0, 120);
const onHome = () => document.body.dataset.view === 'home';

function setIcon(button, name, label) {
  button.querySelector('use').setAttribute('href', `#i-${name}`);
  button.setAttribute('aria-label', label);
}

/** 一排单选项。options 是对象，或者 [值, 名称] 的数组。 */
function choices(id, options, onPick) {
  $(id).innerHTML = (Array.isArray(options) ? options : Object.entries(options))
    .map(([value, label]) => `<label><input type="radio" name="${id}" value="${value}"><span>${label}</span></label>`).join('');
  $(id).addEventListener('change', (e) => onPick(e.target.value));
}
function choose(name, value) {
  for (const radio of document.querySelectorAll(`[name="${name}"]`)) radio.checked = radio.value === String(value);
}

function linkFor({ label, run: onClick, href }) {
  if (href) return make('a', { className: 'link', textContent: label, href, target: '_blank', rel: 'noopener noreferrer' });
  const button = make('button', { className: 'link', type: 'button', textContent: label });
  button.addEventListener('click', onClick);
  return button;
}

/* ---------- 状态提示：首页在输入框下方，剪辑页在导出按钮上方 ---------- */

const DEFAULT_SAY = '粘贴后会自动读取，不用再点按钮。';

function say(text, { mood = 'calm', actions = [] } = {}) {
  if (!onHome()) {
    $('note').textContent = text;
    return;
  }
  $('say').textContent = text;
  $('say').dataset.mood = mood;
  $('say-actions').replaceChildren(...actions.map(linkFor));
}

function level(ratio) {
  for (const bar of document.querySelectorAll('.bar')) {
    bar.firstElementChild.style.transform = `scaleX(${ratio})`;
    bar.setAttribute('aria-valuenow', Math.round(ratio * 100));
  }
}

/* ---------- 首页的功能演示 ---------- */

const demo = new Demo({
  view: $('demo-view'),
  strip: $('demo-strip'),
  onState: (playing) => setIcon($('demo-toggle'), playing ? 'pause' : 'play', playing ? '暂停演示' : '播放演示'),
});
$('demo-toggle').addEventListener('click', () => demo.toggle());
$('demo-list').addEventListener('change', (e) => demo.show(e.target.value));

/* ---------- 舞台和时间轴 ---------- */

const stage = new Stage({
  room: $('room'), frame: $('frame'), canvas: $('view'), video: $('video'), cropBox: $('crop-box'), textBox: $('text-box'),
}, {
  state: (playing) => {
    setIcon($('toggle'), playing ? 'pause' : 'play', playing ? '暂停' : '播放');
    peeking = !playing;
    renderMade();
    if (!playing && tab === 'look') renderLooks();
  },
  tick: (t) => {
    strip.setHead(t);
    $('now').textContent = t.toFixed(2);
    $('whole').textContent = ` / ${source.duration.toFixed(2)} 秒`;
  },
  pick: (id) => {
    stage.activeText = id;
    if (tab !== 'text') openTab('text');
    else render();
  },
  live: (fn) => history.live(fn),
  commit: () => history.commit(),
});

const strip = new Strip({
  scroller: $('scroller'), track: $('track'), film: $('film'), lane: $('lane'), playhead: $('playhead'),
}, {
  seek: (t, clip) => { stage.seek(t, clip); peeking = true; renderMade(); },
  select: () => render(),
  live: (fn) => history.live(fn),
  commit: (fn) => history.commit(fn),
  thumbs: () => renderClips(),
});

/* ---------- 切换界面 ---------- */

function show(view) {
  document.body.dataset.view = view;
  $('home').hidden = view !== 'home';
  $('bench').hidden = view !== 'bench';
  demo.open(view === 'home');
  window.scrollTo(0, 0);
}

function goHome() {
  $('thanks').hidden = true;
  loading?.abort();
  loading = null;
  setLoading(false);
  stopWorking();
  remember();
  stage.pause();
  show('home');
  renderShelf();
  say(DEFAULT_SAY);
  $('link').value = '';
  linkChanged();
  $('link').focus({ preventScroll: true });
}

function openTab(name) {
  tab = name;
  choose('tab', name);
  for (const sheet of document.querySelectorAll('.sheet')) sheet.hidden = sheet.dataset.tab !== name;
  if (name === 'text' && !project().texts.some((t) => t.id === stage.activeText)) stage.activeText = project().texts.at(-1)?.id ?? null;
  stage.setMode({ look: 'crop', text: 'text' }[name] ?? 'view');
  render();
  settle();
}

/* ---------- 读取素材 ---------- */

function setLoading(on) {
  $('load-bar').hidden = !on;
  $('go').hidden = on;
  $('cancel-load').hidden = !on;
  for (const id of ['upload', 'sample', 'another', 'variant']) $(id).disabled = on;
  $('bar').style.visibility = on || working ? 'visible' : 'hidden';
}

/** 包住一次读取：取消上一次、统一处理进度和报错。 */
async function load(job) {
  loading?.abort();
  stopWorking();
  const control = new AbortController();
  loading = control;
  setLoading(true);
  level(0.05);
  try {
    await job(control.signal);
  } catch (err) {
    if (!isAbort(err)) console.error(err);
    if (loading !== control) return; // 已被新的读取取代
    loading = null;
    setLoading(false);
    if (!onHome()) render(); // 换素材失败，保留原来的
    if (isAbort(err)) say('已取消。');
    else say(err.message, { mood: 'bad', actions: err.actions });
  }
}

function openLink(text) {
  const found = findPost(text);
  if (found) {
    openPost(found.id, found.position);
    return;
  }
  const short = findShortLink(text);
  if (short) say('这是短链，浏览器没法直接展开。先打开它，再复制完整的帖子链接。', { mood: 'bad', actions: [{ label: '打开短链', href: short }] });
  else say('没认出 X 帖子链接。它应该像 x.com/用户名/status/一串数字。', { mood: 'bad' });
}

function openPost(id, position = null) {
  return load(async (signal) => {
    say('正在读取帖子');
    let next = await fetchPost(id, signal);
    if (!next.media.length && next.quote?.media.length) next = next.quote;
    if (!next.media.length) {
      const actions = [];
      if (next.parentId) actions.push({ label: '查看它回复的帖子', run: () => openPost(next.parentId) });
      actions.push({ label: '在 X 上查看', href: next.url });
      throw Object.assign(new Error(next.photos ? '这条帖子只有图片，没有动图或视频。' : '这条帖子里没有动图或视频。'), { actions });
    }
    await openMedia(next, next.media.find((m) => m.position === position) ?? next.media[0], 0, signal);
  });
}

async function openMedia(nextPost, nextMedia, nextVariant, signal, keep = false) {
  const { url } = nextMedia.variants[nextVariant];
  say('正在读取视频');
  const blob = await download(url, {
    signal,
    onProgress: (got, total) => {
      level(total ? got / total : 0.5);
      say(`正在读取视频，${formatSize(got)}${total ? ` / ${formatSize(total)}` : ''}`);
    },
  });
  await setSource(blob, {
    signal,
    keep,
    kind: nextMedia.kind,
    name: `${nextPost.author}-${nextPost.id}${nextPost.media.length > 1 ? `-${nextMedia.position}` : ''}`,
    key: `x:${nextPost.id}:${nextMedia.position}`,
    from: { post: nextPost, media: nextMedia, variant: nextVariant },
  });
}

function openFile(file) {
  const type = /\.gif$/i.test(file.name) ? 'image/gif' : /\.webp$/i.test(file.name) ? 'image/webp' : file.type;
  const animated = type === 'image/gif' || type === 'image/webp';
  if (!animated && type.startsWith('image/')) {
    say('这是一张不会动的图片，请选动图或视频。', { mood: 'bad' });
    return;
  }
  load(async (signal) => {
    say(`正在打开 ${file.name}`);
    let blob = file;
    let warning = '';
    if (animated) {
      const out = await run('fromImage', { blob: file, type }, { signal, onProgress: (d, t) => level(d / t) });
      blob = out.blob;
      if (out.transparent) warning = '原图有透明区域，已填成白色。';
    }
    await setSource(blob, {
      signal, warning, kind: animated ? 'gif' : 'video', name: file.name.replace(/\.[^.]+$/, ''), key: `f:${file.name}:${file.size}`,
    });
  });
}

function openSample() {
  load(async (signal) => {
    say('正在准备示例');
    const { blob } = await run('sample', {}, { signal, onProgress: (d, t) => level(d / t) });
    await setSource(blob, { signal, kind: 'gif', name: '示例' });
  });
}

/** 从「最近打开」继续编辑。 */
function openItem(item) {
  load(async (signal) => {
    say(`正在打开 ${item.name}`);
    const blob = await shelf.file(item.key).catch(() => null);
    if (!blob) throw new Error('这个文件已经不在了，请重新粘贴链接或打开文件。');
    await setSource(blob, { signal, restore: item, warning: item.warning, name: item.name, key: item.key, from: item.from });
  });
}

async function setSource(blob, { signal, kind, name, key = null, from = null, warning = '', keep = false, restore = null }) {
  const info = await run('inspect', { blob }, { signal });
  if (source) URL.revokeObjectURL(source.url);
  for (const m of made.values()) URL.revokeObjectURL(m.url);
  made = new Map();
  ({ post, media, variant } = from ?? { post: null, media: null, variant: 0 });
  source = { blob, url: URL.createObjectURL(blob), warning, key, from, ...info };

  let next;
  if (keep || restore) {
    next = restore ? upgrade(restore.project) : project();
    for (const c of next.clips) c.end = Math.min(c.end, info.duration); // 不同分辨率的时长可能差几毫秒
  } else {
    next = { ...newProject(info.duration), mark: markNow() };
  }
  if (restore) {
    ({ format, quality } = restore);
    $('cap').value = restore.cap;
    $('mute').checked = restore.mute;
    $('shrink').checked = restore.shrink;
  } else if (!keep) {
    format = kind === 'gif' ? 'gif' : 'mp4';
    $('mute').checked = $('shrink').checked = false;
  }
  if (!keep) $('filename').value = cleanName(name) || '动图';

  $('video').muted = true;
  setIcon($('sound'), 'mute', '打开声音');
  $('sound').hidden = !source.hasAudio;
  loading = null;
  setLoading(false);
  peeking = false;
  stage.activeText = null;
  show('bench');
  history.reset(next);
  strip.open(source);
  stage.open(source, next);
  openTab(keep ? tab : 'save');
  $('video').addEventListener('loadeddata', async () => {
    stage.play();
    if (key) await shelf.put({ ...snapshot(), key, cover: await stage.cover() }, blob).catch(console.warn);
  }, { once: true });
}

/* ---------- 记住剪辑进度 ---------- */

const snapshot = () => ({
  name: $('filename').value,
  at: Date.now(),
  seconds: totalSeconds(project()),
  project: structuredClone(project()),
  format,
  quality,
  cap: $('cap').value,
  mute: $('mute').checked,
  shrink: $('shrink').checked,
  warning: source.warning,
  from: source.from,
});

async function remember() {
  clearTimeout(saveTimer);
  if (!source?.key) return;
  const fields = snapshot();
  const { key } = source;
  const image = await stage.cover();
  await shelf.patch(key, image ? { ...fields, cover: image } : fields).catch(() => {});
}

function ago(at) {
  const minutes = Math.floor((Date.now() - at) / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} 小时前`;
  return `${Math.floor(minutes / 60 / 24)} 天前`;
}

let coverUrls = [];
async function renderShelf() {
  const items = await shelf.list().catch(() => []);
  $('shelf').hidden = !items.length;
  coverUrls.forEach((u) => URL.revokeObjectURL(u));
  coverUrls = [];
  $('shelf-list').replaceChildren(...items.map((item) => {
    const img = make('img', { alt: '' });
    if (item.cover) {
      img.src = URL.createObjectURL(item.cover);
      coverUrls.push(img.src);
    }
    const open = make('button', { className: 'item', type: 'button' },
      img,
      make('strong', { textContent: item.name }),
      make('span', { className: 'fine', textContent: `${item.seconds.toFixed(1)} 秒，${ago(item.at)}` }));
    open.addEventListener('click', () => openItem(item));
    const drop = make('button', { className: 'icon-btn', type: 'button', innerHTML: icon('close') });
    drop.setAttribute('aria-label', `移除 ${item.name}`);
    drop.addEventListener('click', async () => {
      await shelf.remove(item.key);
      renderShelf();
    });
    return make('li', {}, open, drop);
  }));
}

/* ---------- 导出 ---------- */

const isMoving = () => format === 'gif' || format === 'webp';
const capBytes = () => {
  const n = Number($('cap').value);
  return (n < 1 ? n * 1000 : n * 1024) * 1024; // 500 KB 就是 500 KB，不是 512
};

function mp4Options() {
  const [w, h] = frameSize(project(), source.width, source.height);
  return {
    mute: source.hasAudio && $('mute').checked,
    maxSide: $('shrink').checked && Math.max(w, h) > SMALL_SIDE ? SMALL_SIDE : null,
  };
}

/** 整段原样导出时直接用拿到的文件，画质没有损失。 */
function useOriginal() {
  const { mute, maxSide } = mp4Options();
  return source.plainMp4 && !mute && !maxSide && isUntouched(project(), source.duration) && (!capBytes() || source.blob.size <= capBytes());
}

const currentKey = () => JSON.stringify([format, capBytes(), isMoving() ? quality : mp4Options(), project()]);

function finished() {
  if (format === 'png') return null;
  if (format === 'mp4' && useOriginal()) return { blob: source.blob, width: source.width, height: source.height };
  return made.get(currentKey()) ?? null;
}

/** 静默停掉导出。先清空 working，produce() 就不会再去改界面。 */
function stopWorking() {
  const job = working;
  working = null;
  job?.control.abort();
}

/** 改动停下来之后：停掉过时的导出，短片段自动开始做，并记住进度。 */
function settle() {
  if (working && working.key !== currentKey()) {
    stopWorking();
    render();
  }
  clearTimeout(autoTimer);
  autoTimer = setTimeout(() => {
    if (onHome() || tab !== 'save' || loading || working || !isMoving() || finished() || made.get(`${currentKey()}!`)) return;
    if (totalSeconds(project()) <= AUTO_SECONDS) produce();
  }, 350);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(remember, 1200);
}

/** 按当前设置生成文件。成功返回结果，取消或失败返回 null。 */
async function produce() {
  stopWorking();
  clearTimeout(autoTimer);
  const job = { control: new AbortController(), key: currentKey() };
  working = job;
  const { label } = FORMATS[format];
  const args = { blob: source.blob, project: project(), cap: capBytes() || null };
  const { label: _, ...tier } = QUALITY[quality];
  const op = { gif: 'toGif', webp: 'toWebp', mp4: 'toMp4' }[format];
  level(0);
  render();
  $('note').textContent = `正在制作 ${label}`;
  try {
    const result = await run(op, isMoving() ? { ...args, ...tier } : { ...args, ...mp4Options() }, {
      signal: job.control.signal,
      onProgress: (done, total, pass) => {
        level(done / total);
        const again = pass > 1 ? `，第 ${pass} 遍调整大小` : '';
        $('note').textContent = `正在制作 ${label}，${Math.round((done / total) * 100)}%${again}`;
      },
    });
    result.url = URL.createObjectURL(result.blob);
    made.set(job.key, result);
    if (working === job) {
      working = null;
      if (!stage.playing) peeking = false;
      render();
    }
    return result;
  } catch (err) {
    if (working === job) {
      working = null;
      made.set(`${job.key}!`, true); // 同样的设置不再自动重试
      render();
      $('note').textContent = isAbort(err) ? '已取消。' : err.message;
    }
    return null;
  }
}

function fileFrom(blob) {
  const { type } = FORMATS[format];
  return new File([blob], `${cleanName($('filename').value) || '动图'}.${format}`, { type });
}

function handOver(blob) {
  const file = fileFrom(blob);
  const a = make('a', { href: URL.createObjectURL(file), download: file.name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  $('note').textContent = `已交给浏览器保存：${file.name}，${formatSize(blob.size)}`;
  if (!store.get('thanked', false)) { // 每个浏览器只提一次，点不点由用户决定
    store.set('thanked', true);
    $('thanks').hidden = false;
  }
}

/** 取出画面上停着的这一帧。 */
async function stillFrame() {
  stage.pause();
  $('note').textContent = '正在取这一帧';
  try {
    return (await run('still', { blob: source.blob, project: project(), time: stage.time, clip: stage.clip })).blob;
  } catch (err) {
    $('note').textContent = err.message;
    return null;
  }
}

async function save() {
  if (format === 'png') {
    const blob = await stillFrame();
    if (blob) handOver(blob);
    return;
  }
  const ready = finished();
  if (!ready && isMoving()) { // 先做出来看效果和大小，再决定要不要保存
    produce();
    return;
  }
  const result = ready ?? await produce();
  if (result) handOver(result.blob);
}

async function share() {
  const waited = format === 'png' || !finished();
  const blob = format === 'png' ? await stillFrame() : (finished() ?? await produce())?.blob;
  if (!blob) return;
  try {
    await navigator.share({ files: [fileFrom(blob)] });
    render();
  } catch (err) {
    if (isAbort(err)) render();
    else $('note').textContent = waited ? `文件准备好了，再点一次「${$('share').textContent}」。` : '没能分享出去，可以先保存再发送。';
  }
}

/* ---------- 渲染 ---------- */

function render() {
  const p = project();
  strip.render(p.clips);
  stage.setProject(p);
  $('undo').disabled = !history.past.length;
  $('redo').disabled = !history.future.length;
  const { times, first, last } = strip.zoomLevel;
  $('zoom').textContent = `${times}×`;
  $('zoom-out').disabled = first;
  $('zoom-in').disabled = last;
  const total = totalSeconds(p);
  $('meta').textContent = `${post ? `@${post.author}，` : ''}成品 ${total.toFixed(2)} 秒${p.clips.length > 1 ? `，${p.clips.length} 段` : ''}`;
  if (tab === 'save') renderSave();
  if (tab === 'cut') renderClips();
  if (tab === 'look') renderLook();
  if (tab === 'text') renderText();
  renderMade();
  renderDeliver();
}

function renderMade() {
  const result = tab === 'save' && isMoving() && !peeking && source ? finished() : null;
  $('made').hidden = !result;
  if (result && $('made').src !== result.url) $('made').src = result.url;
}

function renderSave() {
  choose('format', format);
  choose('quality', quality);
  $('format-tip').textContent = FORMATS[format].tip;
  $('quality-row').hidden = !isMoving();
  const { maxSide, delay } = QUALITY[quality];
  const longest = Math.max(...frameSize(project(), source.width, source.height));
  $('quality-tip').textContent = `最长边 ${Math.min(maxSide, longest)} 像素，每秒约 ${Math.round(100 / delay)} 帧`;
  $('cap-row').hidden = format === 'png';
  $('mute-row').hidden = format !== 'mp4' || !source.hasAudio;
  $('shrink-row').hidden = format !== 'mp4' || longest <= SMALL_SIDE;
  $('variant-row').hidden = !media || media.variants.length < 2;
  if (media) $('variant').replaceChildren(...media.variants.map((v, i) => new Option(`${v.width} × ${v.height}`, i, i === variant, i === variant)));

  const many = !!post && post.media.length > 1;
  $('media-pick').hidden = !many;
  if (many && $('media-list').dataset.post !== `${post.id}:${media.position}`) {
    $('media-list').dataset.post = `${post.id}:${media.position}`;
    $('media-list').replaceChildren(...post.media.map((m) => {
      const radio = make('input', { type: 'radio', name: 'media', checked: m.position === media.position });
      radio.addEventListener('change', () => load((signal) => openMedia(post, m, 0, signal)));
      return make('label', {}, radio, make('img', { src: m.thumb, alt: '' }),
        make('span', { textContent: m.kind === 'gif' ? '动图' : `视频 ${m.duration.toFixed(0)} 秒` }));
    }));
  }

  const links = [];
  if (post?.parentId) links.push({ label: '回复的帖子', run: () => openPost(post.parentId) });
  if (post?.quote?.media.length) links.push({ label: '引用的帖子', run: () => openPost(post.quote.id) });
  if (post) links.push({ label: '原帖', href: post.url });
  $('related').replaceChildren(...links.map(linkFor));
}

function renderDeliver() {
  const busy = !!working;
  const result = finished();
  const { label, type } = FORMATS[format];
  const button = $('save');
  button.disabled = busy || !!loading;
  button.textContent = busy ? '正在制作' : format === 'png' ? '保存这一帧' : isMoving() && !result ? `制作 ${label}` : `保存 ${label}`;
  $('stop').hidden = !busy;
  $('share').textContent = IOS ? '存到相册' : '分享';
  $('share').hidden = busy || !navigator.canShare?.({ files: [new File([''], `a.${format}`, { type })] });
  $('bar').style.visibility = busy || loading ? 'visible' : 'hidden';
  if (busy) return;

  const total = totalSeconds(project());
  const [w, h] = frameSize(project(), source.width, source.height);
  let text;
  if (result) {
    const sound = format === 'mp4' ? (source.hasAudio && !$('mute').checked ? '，有声音' : '，无声音') : '';
    text = `${label} ${result.width} × ${result.height}，${formatSize(result.blob.size)}${sound}`;
  } else if (format === 'png') {
    text = `会保存画面上的这一帧，${w} × ${h}`;
  } else if (isMoving() && total > LONG_SECONDS && !capBytes()) {
    text = `这段有 ${Math.round(total)} 秒，做出来会很大。剪短一点，或设一个大小上限。`;
  } else if (format === 'mp4') {
    text = '点保存后，按上面的设置导出。';
  } else {
    text = '改好了就点下面的按钮。';
  }
  $('note').textContent = [source.warning, text].filter(Boolean).join(' ');
}

function renderClips() {
  if (!source || tab !== 'cut') return;
  const p = project();
  choose('dir', p.dir);
  choose('speed', p.speed);
  const index = p.clips.findIndex((c) => c.id === strip.active);
  const current = p.clips[index];
  $('clips-title').textContent = p.clips.length > 1 ? `片段，正在改第 ${index + 1} 段` : '片段';
  for (const which of ['start', 'end']) {
    const input = $(`edge-${which}`);
    input.max = source.duration.toFixed(2);
    if (document.activeElement !== input || !history.held) input.value = current[which].toFixed(2);
  }
  $('clips').hidden = p.clips.length < 2;
  $('clips').replaceChildren(...p.clips.map((c, i) => {
    const li = make('li', { className: c.id === strip.active ? 'on' : '' });
    li.dataset.id = c.id;
    li.innerHTML = `
      <button type="button" class="pick" data-act="select" aria-pressed="${c.id === strip.active}">
        <canvas width="100" height="64"></canvas><span>${i + 1}　${(c.end - c.start).toFixed(2)} 秒</span>
      </button>
      <button type="button" class="icon-btn" data-act="up" aria-label="第 ${i + 1} 段往前移" ${i === 0 ? 'disabled' : ''}>${icon('up')}</button>
      <button type="button" class="icon-btn" data-act="down" aria-label="第 ${i + 1} 段往后移" ${i === p.clips.length - 1 ? 'disabled' : ''}>${icon('down')}</button>
      <button type="button" class="icon-btn" data-act="copy" aria-label="复制第 ${i + 1} 段">${icon('copy')}</button>
      <button type="button" class="icon-btn" data-act="delete" aria-label="删除第 ${i + 1} 段">${icon('trash')}</button>`;
    const thumb = strip.thumbAt(c.start);
    if (thumb) cover(li.querySelector('canvas').getContext('2d'), thumb, 0, 0, 100, 64);
    return li;
  }));
}

function renderLook() {
  const p = project();
  choose('ratio', p.ratio);
  choose('look', p.look);
  $('crop-tip').hidden = !p.crop;
  $('flip').checked = p.flip;
  if (!history.held) renderLooks();
}

function renderLooks() {
  const [w, h] = frameSize(project(), source.width, source.height, 200);
  for (const canvas of document.querySelectorAll('#looks canvas')) {
    canvas.width = w;
    canvas.height = h;
    stage.paintTo(canvas, { look: canvas.dataset.look, texts: [], mark: null });
  }
}

function renderText() {
  const p = project();
  if (!p.texts.some((t) => t.id === stage.activeText)) stage.activeText = p.texts.at(-1)?.id ?? null;
  const t = p.texts.find((item) => item.id === stage.activeText);
  $('text-list').replaceChildren(...p.texts.map((item, i) => {
    const radio = make('input', { type: 'radio', name: 'text-item', checked: item === t });
    radio.addEventListener('change', () => { stage.activeText = item.id; render(); });
    return make('label', {}, radio, make('span', { textContent: item.text.trim().replace(/\n/g, ' ') || `文字 ${i + 1}` }));
  }));
  $('text-form').hidden = !t;
  if (t) {
    if ($('text-body').value !== t.text) $('text-body').value = t.text;
    choose('text-style', t.style);
    choose('text-font', t.font);
    choose('text-color', t.color);
    $('text-size').value = t.size;
    $('text-vertical').checked = t.vertical;
    $('text-clip-row').hidden = p.clips.length < 2;
    $('text-clip').replaceChildren(new Option('整段', ''), ...p.clips.map((c, i) => new Option(`只在第 ${i + 1} 段`, c.id)));
    $('text-clip').value = t.clip ?? '';
  }
  if (document.activeElement !== $('mark-text')) $('mark-text').value = p.mark?.text ?? markPref.text;
  $('mark-on').checked = !!p.mark;
  $('mark-corner').hidden = !p.mark;
  choose('mark-corner', p.mark?.corner ?? markPref.corner);
}

/* ---------- 剪辑操作 ---------- */

const nextId = (list) => Math.max(0, ...list.map((x) => x.id)) + 1;

/** 片段一分为二或复制时，只属于它的文字也跟着带一份。 */
function copyTexts(p, from, to) {
  for (const t of p.texts.filter((x) => x.clip === from)) p.texts.push({ ...t, id: nextId(p.texts), clip: to });
}

function splitHere() {
  const t = Math.round(strip.head * 100) / 100;
  const min = strip.shortest;
  const fits = (c) => t >= c.start + min && t <= c.end - min;
  const { clips } = project();
  const target = [clips.find((c) => c.id === strip.active), ...clips].find((c) => c && fits(c));
  if (!target) {
    $('note').textContent = '先把红线拖到片段中间，再分割。';
    return;
  }
  stage.pause();
  const id = nextId(clips);
  strip.active = id;
  history.commit((p) => {
    const i = p.clips.findIndex((c) => c.id === target.id);
    p.clips.splice(i, 1, { ...target, end: t }, { id, start: t, end: target.end });
    copyTexts(p, target.id, id);
  });
}

function addClip() {
  stage.pause();
  const { duration } = source;
  const id = nextId(project().clips);
  const start = Math.round(Math.min(strip.head, Math.max(0, duration - Math.min(1, duration))) * 100) / 100;
  strip.active = id;
  history.commit((p) => p.clips.push({ id, start, end: Math.min(duration, start + 2) }));
}

function clipAction(act, id) {
  if (act === 'select') {
    strip.active = id;
    render();
    stage.seek(project().clips.find((c) => c.id === id).start, id);
    return;
  }
  stage.pause();
  history.commit((p) => {
    const i = p.clips.findIndex((c) => c.id === id);
    if (act === 'delete') {
      p.clips.splice(i, 1);
      p.texts = p.texts.filter((t) => t.clip !== id);
      if (strip.active === id) strip.active = p.clips[Math.min(i, p.clips.length - 1)].id;
    } else if (act === 'copy') {
      const fresh = nextId(p.clips);
      p.clips.splice(i + 1, 0, { ...p.clips[i], id: fresh });
      copyTexts(p, id, fresh);
      strip.active = fresh;
    } else {
      const j = act === 'up' ? i - 1 : i + 1;
      [p.clips[i], p.clips[j]] = [p.clips[j], p.clips[i]];
      strip.active = id;
    }
  });
}

const editText = (fn, live = false) => {
  const apply = (p) => { const t = p.texts.find((x) => x.id === stage.activeText); if (t) fn(t); };
  if (live) history.live(apply);
  else history.commit(apply);
};

function addText() {
  const id = nextId(project().texts);
  stage.activeText = id;
  const second = project().texts.length % 2 === 1;
  history.commit((p) => p.texts.push({
    id, text: '输入文字', x: 0.5, y: second ? 0.14 : 0.86, size: 0.13, style: 'outline', color: 'white', font: 'hei', vertical: false, clip: null,
  }));
  $('text-body').focus();
  $('text-body').select();
}

function changeMark(fields, live = false) {
  Object.assign(markPref, fields);
  store.set('mark', markPref);
  const apply = (p) => { p.mark = markNow(); };
  if (live) history.live(apply);
  else history.commit(apply);
}

/* ---------- 事件：导出 ---------- */

const formatChanged = () => { peeking = false; render(); settle(); };
choices('format', Object.fromEntries(Object.entries(FORMATS).map(([k, f]) => [k, f.label])), (v) => { format = v; formatChanged(); });
choices('quality', Object.fromEntries(Object.entries(QUALITY).map(([k, q]) => [k, q.label])), (v) => { quality = v; formatChanged(); });
$('cap').replaceChildren(...CAPS.map((n) => new Option(n ? (n < 1 ? `${n * 1000} KB` : `${n} MB`) : '不限', n)));
for (const id of ['cap', 'mute', 'shrink']) $(id).addEventListener('change', formatChanged);
$('variant').addEventListener('change', (e) => {
  const next = Number(e.target.value);
  load((signal) => openMedia(post, media, next, signal, true));
});
$('save').addEventListener('click', save);
$('share').addEventListener('click', share);
$('stop').addEventListener('click', () => (working ? working.control.abort() : loading?.abort()));
$('filename').addEventListener('change', settle);
for (const radio of document.querySelectorAll('[name="tab"]')) radio.addEventListener('change', () => openTab(radio.value));

/* ---------- 事件：剪辑 ---------- */

choices('dir', DIRS, (v) => { history.commit((p) => { p.dir = v; }); peeking = false; stage.play(); });
choices('speed', SPEEDS, (v) => { history.commit((p) => { p.speed = Number(v); }); peeking = false; stage.play(); });
for (const which of ['start', 'end']) {
  $(`edge-${which}`).addEventListener('change', (e) => {
    history.commit(strip.edge(which, e.target.valueAsNumber));
    stage.seek(project().clips.find((c) => c.id === strip.active)[which], strip.active);
  });
}
$('clips').addEventListener('click', (e) => {
  const act = e.target.closest('button')?.dataset.act;
  if (!act) return;
  clipAction(act, Number(e.target.closest('li').dataset.id));
  $('clips').querySelector('.on .pick')?.focus();
});
$('reset-clips').addEventListener('click', () => {
  stage.pause();
  history.commit((p) => {
    p.clips = newProject(source.duration).clips;
    p.texts.forEach((t) => { t.clip = null; });
  });
});
$('split').addEventListener('click', splitHere);
$('add-clip').addEventListener('click', addClip);
$('undo').addEventListener('click', () => history.undo());
$('redo').addEventListener('click', () => history.redo());
$('zoom-out').addEventListener('click', () => { strip.zoom(-1); render(); });
$('zoom-in').addEventListener('click', () => { strip.zoom(1); render(); });
$('toggle').addEventListener('click', () => stage.toggle());
$('sound').addEventListener('click', () => {
  const v = $('video');
  v.muted = !v.muted;
  setIcon($('sound'), v.muted ? 'mute' : 'sound', v.muted ? '打开声音' : '静音');
});

/* ---------- 事件：画面和文字 ---------- */

choices('ratio', RATIOS, (v) => history.commit((p) => { p.ratio = v; p.crop = cropFor(v, source); }));
$('flip').addEventListener('change', (e) => history.commit((p) => { p.flip = e.target.checked; }));
$('looks').innerHTML = Object.entries(LOOKS)
  .map(([k, label]) => `<label><input type="radio" name="look" value="${k}"><canvas data-look="${k}"></canvas><span>${label}</span></label>`).join('');
$('looks').addEventListener('change', (e) => history.commit((p) => { p.look = e.target.value; }));

$('add-text').addEventListener('click', addText);
$('text-body').addEventListener('input', (e) => editText((t) => { t.text = e.target.value; }, true));
$('text-body').addEventListener('change', () => history.commit());
choices('text-style', TEXT_STYLES, (v) => editText((t) => { t.style = v; }));
choices('text-font', Object.fromEntries(Object.entries(FONTS).map(([k, f]) => [k, f.label])), (v) => editText((t) => { t.font = v; }));
const COLOR_NAMES = { white: '白', yellow: '黄', red: '红', black: '黑', blue: '蓝' };
$('text-color').innerHTML = Object.entries(COLORS)
  .map(([k, c]) => `<label style="--c:${c}"><input type="radio" name="text-color" value="${k}" aria-label="${COLOR_NAMES[k]}"></label>`).join('');
$('text-color').addEventListener('change', (e) => editText((t) => { t.color = e.target.value; }));
$('text-size').addEventListener('input', (e) => editText((t) => { t.size = Number(e.target.value); }, true));
$('text-size').addEventListener('change', () => history.commit());
$('text-vertical').addEventListener('change', (e) => editText((t) => {
  t.vertical = e.target.checked;
  // 换方向后从边上让开，免得一半在画面外
  if (t.vertical) Object.assign(t, { x: t.x === 0.5 ? 0.88 : t.x, y: 0.5 });
  else Object.assign(t, { x: 0.5, y: 0.86 });
}));
$('text-clip').addEventListener('change', (e) => editText((t) => { t.clip = e.target.value ? Number(e.target.value) : null; }));
$('delete-text').addEventListener('click', () => history.commit((p) => { p.texts = p.texts.filter((t) => t.id !== stage.activeText); }));
$('mark-text').addEventListener('input', (e) => changeMark({ text: e.target.value, on: !!e.target.value.trim() }, true));
$('mark-text').addEventListener('change', () => history.commit());
$('mark-on').addEventListener('change', (e) => {
  const text = $('mark-text').value;
  if (e.target.checked && !text.trim()) {
    e.target.checked = false;
    $('mark-text').focus();
    return;
  }
  changeMark({ text, on: e.target.checked });
});
choices('mark-corner', CORNERS, (v) => changeMark({ corner: v }));

/* ---------- 事件：首页 ---------- */

function linkChanged() {
  const filled = !!$('link').value.trim();
  $('clear').hidden = !filled;
  $('go').textContent = filled ? '读取' : '粘贴';
}

function fillLink(text) {
  if (!text) {
    say('剪贴板是空的，先去 X 复制一条帖子链接。', { mood: 'bad' });
    return;
  }
  if (!onHome()) goHome();
  $('link').value = text.slice(0, 500);
  linkChanged();
  openLink(text);
}

$('link').addEventListener('input', (e) => {
  linkChanged();
  if (findPost(e.target.value) && (e.inputType === 'insertFromPaste' || e.inputType === 'insertFromDrop')) openLink(e.target.value);
});
$('link-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if ($('link').value.trim()) {
    openLink($('link').value);
    return;
  }
  let text;
  try {
    text = await navigator.clipboard.readText();
  } catch {
    say('浏览器没给剪贴板权限。点一下输入框，按 Ctrl+V 粘贴。', { mood: 'bad' });
    $('link').focus();
    return;
  }
  fillLink(text.trim());
});
$('clear').addEventListener('click', () => {
  $('link').value = '';
  linkChanged();
  $('link').focus();
});
$('cancel-load').addEventListener('click', () => loading?.abort());
$('again').addEventListener('click', goHome);
$('another').addEventListener('click', goHome);
$('upload').addEventListener('click', () => $('file').click());
$('sample').addEventListener('click', openSample);
$('file').addEventListener('change', (e) => {
  const [file] = e.target.files;
  e.target.value = '';
  if (file) openFile(file);
});
$('shelf-clear').addEventListener('click', async (e) => {
  // 第一次点变成确认，几秒内再点才清
  const button = e.currentTarget;
  if (!button.dataset.sure) {
    button.dataset.sure = '1';
    button.textContent = '再点一次确认清除';
    setTimeout(() => {
      delete button.dataset.sure;
      button.textContent = '全部清除';
    }, 4000);
    return;
  }
  await shelf.clear();
  renderShelf();
});
// 在页面任何位置粘贴链接或文件
document.addEventListener('paste', (e) => {
  const [file] = e.clipboardData.files;
  if (file) {
    e.preventDefault();
    openFile(file);
  } else if (!e.target.closest?.('input, textarea')) {
    const text = e.clipboardData.getData('text');
    if (findPost(text)) fillLink(text.trim());
  }
});

// 拖放文件
let dragDepth = 0;
const hasFile = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
document.addEventListener('dragenter', (e) => {
  if (!hasFile(e)) return;
  dragDepth += 1;
  $('drop').hidden = false;
});
document.addEventListener('dragleave', (e) => {
  if (!hasFile(e) || $('drop').hidden) return;
  dragDepth -= 1;
  if (dragDepth <= 0) $('drop').hidden = true;
});
document.addEventListener('dragover', (e) => hasFile(e) && e.preventDefault());
document.addEventListener('drop', (e) => {
  if (!hasFile(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $('drop').hidden = true;
  if (e.dataTransfer.files[0]) openFile(e.dataTransfer.files[0]);
});

/* ---------- 快捷键 ---------- */

document.addEventListener('keydown', (e) => {
  if (onHome() || e.altKey || e.isComposing) return;
  const typing = e.target.closest?.('input:not([type="radio"], [type="checkbox"], [type="range"]), textarea, select');
  const command = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (command) {
    if (typing || !['z', 'y'].includes(key)) return;
    e.preventDefault();
    if (key === 'y' || e.shiftKey) history.redo();
    else history.undo();
    return;
  }
  if (typing) return;
  const arrow = { arrowleft: -1, arrowright: 1 }[key];
  if (key === ' ' && !e.target.closest?.('button, input')) stage.toggle();
  else if (arrow && !e.target.closest?.('input')) {
    stage.seek(stage.time + arrow * (e.shiftKey ? 1 : 1 / source.fps), strip.active);
    peeking = true;
    renderMade();
  } else if (key === 's') splitHere();
  else if (key === 'i') history.commit(strip.edge('start', strip.head));
  else if (key === 'o') history.commit(strip.edge('end', strip.head));
  else return;
  e.preventDefault();
});

/* ---------- 回到页面时自动识别剪贴板，默认关闭 ---------- */

const auto = $('auto');
let lastSeen = null;
auto.checked = store.get('auto-paste', false) === true;
async function checkClipboard() {
  if (!auto.checked || loading || working || !onHome()) return;
  let text;
  try {
    text = await navigator.clipboard.readText();
  } catch {
    return; // 没有权限时保持安静，手动粘贴仍然可用
  }
  const found = findPost(text);
  if (!found || found.id === lastSeen || found.id === post?.id) return;
  lastSeen = found.id;
  fillLink(text.trim());
}
auto.addEventListener('change', () => {
  store.set('auto-paste', auto.checked);
  checkClipboard();
});
window.addEventListener('focus', checkClipboard);
window.addEventListener('pagehide', () => { if (!onHome()) remember(); });

/* ---------- 显示仓库现有的 star 数，一小时查一次 ---------- */

async function showStars() {
  let { count, at } = store.get('stars', { count: 0, at: 0 });
  if (Date.now() - at > 3_600_000) {
    try {
      const res = await fetch(`https://api.github.com/repos/${REPO}`);
      if (res.ok) count = (await res.json()).stargazers_count;
      store.set('stars', { count, at: Date.now() });
    } catch { /* 查不到就只显示按钮 */ }
  }
  $('star-count').textContent = count;
  $('star-count').hidden = !count;
}

/* ---------- 开始 ---------- */

say(DEFAULT_SAY);
show('home');
renderShelf();
showStars();
document.documentElement.dataset.ready = '1';
// 添加到主屏幕后，安卓可以从 X 的分享菜单直接发过来，链接会在 url 或 text 里
const params = new URLSearchParams(location.search);
const shared = params.get('url') || params.get('text');
if (shared) fillLink(shared);
