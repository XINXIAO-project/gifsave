// 预览舞台：实时画出成品的样子，并处理画面上的直接操作（拖文字、拖裁切框）。
import { frameSize, layoutText, paint } from './compose.js';
import { segments } from './project.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const MIN_CROP = 0.08;

export const RATIOS = { full: '原样', free: '自由', '1:1': '1:1', '4:5': '4:5', '16:9': '16:9', '9:16': '9:16' };

const aspect = (ratio) => {
  const [a, b] = ratio.split(':').map(Number);
  return b ? a / b : null;
};

/** 指定比例下能取到的最大居中裁切框。 */
export function cropFor(ratio, { width, height }) {
  if (ratio === 'full') return null;
  if (ratio === 'free') return { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };
  const k = aspect(ratio) / (width / height);
  const w = Math.min(1, k);
  const h = Math.min(1, 1 / k);
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

export class Stage {
  mode = 'view'; // view 看成品，crop 裁切，text 摆文字
  activeText = null;
  #project = null;
  #source = null;
  #segs = [];
  #at = 0;
  #pos = 0; // 倒着放时自己记位置
  #playing = false;
  #frame = 0;
  #last = 0;

  /**
   * on 里的回调：state(playing)、tick(秒)、pick(文字 id)、live(改动)、commit()
   */
  constructor({ room, frame, canvas, video, cropBox, textBox }, on) {
    Object.assign(this, { room, frame, canvas, video, cropBox, textBox, on });
    this.ctx = canvas.getContext('2d', { alpha: false });
    video.addEventListener('seeked', () => this.#tick()); // 倒放全靠连续跳转，每次到位都要画
    video.addEventListener('loadeddata', () => this.#tick());
    new ResizeObserver(() => this.layout()).observe(room);
    document.addEventListener('visibilitychange', () => document.hidden && this.pause());
    frame.addEventListener('pointerdown', (e) => this.#press(e));
    cropBox.addEventListener('keydown', (e) => this.#cropKey(e));
  }

  open(source, project) {
    this.pause();
    this.#source = source;
    this.#at = 0;
    this.video.src = source.url;
    this.setProject(project);
    this.#jump(0);
  }

  setProject(project) {
    this.#project = project;
    const now = this.#segs[this.#at];
    this.#segs = segments(project);
    const same = now ? this.#segs.findIndex((s) => s.clip === now.clip && s.dir === now.dir) : -1;
    this.#at = Math.max(0, same);
    this.video.playbackRate = project.speed;
    this.layout();
  }

  setMode(mode) {
    this.mode = mode;
    this.layout();
  }

  get clip() { return this.#segs[this.#at]?.clip ?? null; }

  get time() { return this.video.currentTime; }

  get playing() { return this.#playing; }

  /* ---------- 播放 ---------- */

  play() {
    if (this.#playing || !this.#source) return;
    this.#playing = true;
    const seg = this.#segs[this.#at];
    const t = this.video.currentTime;
    if (t < seg.start - 0.02 || t > seg.end - 0.02) this.#jump(this.#at);
    else this.#pos = t;
    this.#last = performance.now();
    this.on.state(true);
    this.#frame = requestAnimationFrame(this.#loop);
  }

  pause() {
    if (!this.#playing) return;
    this.#playing = false;
    cancelAnimationFrame(this.#frame);
    this.video.pause();
    this.on.state(false);
  }

  toggle() {
    if (this.#playing) this.pause();
    else this.play();
  }

  /** 停在源视频的某一刻。clip 是当前所在片段，决定显示哪些文字。 */
  seek(time, clip) {
    this.pause();
    const at = this.#segs.findIndex((s) => s.clip === clip);
    if (at >= 0) this.#at = at;
    this.video.currentTime = clamp(time, 0, this.#source.duration);
    this.on.tick(this.video.currentTime);
  }

  #jump(at) {
    this.#at = at;
    const seg = this.#segs[at];
    this.#pos = seg.dir > 0 ? seg.start : Math.max(seg.start, seg.end - 0.01);
    if (Math.abs(this.video.currentTime - this.#pos) > 0.04 || this.video.ended) this.video.currentTime = this.#pos;
  }

  #loop = (now) => {
    if (!this.#playing) return;
    const { video } = this;
    const seg = this.#segs[this.#at];
    const dt = Math.min(0.1, (now - this.#last) / 1000);
    this.#last = now;
    if (seg.dir > 0) {
      if (!video.seeking && (video.ended || video.currentTime >= seg.end - 0.015)) this.#jump((this.#at + 1) % this.#segs.length);
      else if (video.paused && !video.seeking) video.play().catch(() => {});
    } else {
      if (!video.paused) video.pause();
      this.#pos -= dt * this.#project.speed;
      if (this.#pos <= seg.start) this.#jump((this.#at + 1) % this.#segs.length);
      else if (!video.seeking) video.currentTime = this.#pos;
    }
    if (video.readyState >= 2 && !video.seeking) this.#tick();
    this.#frame = requestAnimationFrame(this.#loop);
  };

  #tick() {
    this.draw();
    this.on.tick(this.video.currentTime);
  }

  /* ---------- 画面 ---------- */

  /** 当前要画的设置。裁切时画出整幅原图，框叠在上面。 */
  #view() {
    return this.mode === 'crop' ? { ...this.#project, crop: null, texts: [], mark: null } : this.#project;
  }

  layout() {
    if (!this.#source) return;
    const view = this.#view();
    const [w, h] = frameSize(view, this.#source.width, this.#source.height);
    const k = Math.min(this.room.clientWidth / w, this.room.clientHeight / h);
    if (!(k > 0)) return;
    this.frame.style.width = `${Math.floor(w * k)}px`;
    this.frame.style.height = `${Math.floor(h * k)}px`;
    const side = Math.min(1280, Math.round(Math.max(w, h) * k * Math.min(2, devicePixelRatio || 1)));
    const [cw, ch] = frameSize(view, this.#source.width, this.#source.height, side);
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }
    this.draw();
  }

  draw() {
    if (!this.#source || this.video.readyState < 2) return;
    paint(this.ctx, (c, ...box) => c.drawImage(this.video, ...box), this.#source, this.#view(), this.clip);
    this.#drawBoxes();
  }

  #drawBoxes() {
    const { crop } = this.#project;
    const cropping = this.mode === 'crop' && !!crop;
    this.cropBox.hidden = !cropping;
    if (cropping) {
      const v = this.#mirror(crop);
      Object.assign(this.cropBox.style, { left: `${v.x * 100}%`, top: `${v.y * 100}%`, width: `${v.w * 100}%`, height: `${v.h * 100}%` });
    }
    const text = this.mode === 'text' && this.#project.texts.find((t) => t.id === this.activeText);
    const shown = text && text.text.trim() && (text.clip === null || text.clip === this.clip);
    this.textBox.hidden = !shown;
    if (shown) {
      const b = this.#textRect(text);
      Object.assign(this.textBox.style, { left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` });
    }
  }

  #textRect(t) {
    const { width, height } = this.canvas;
    this.ctx.save();
    const box = layoutText(this.ctx, t, width, height);
    this.ctx.restore();
    return { x: t.x - box.width / width / 2, y: t.y - box.height / height / 2, w: box.width / width, h: box.height / height };
  }

  /** 画面左右翻转后，裁切框也要跟着镜像。来回换算是同一个式子。 */
  #mirror(c) {
    return this.#project.flip ? { ...c, x: 1 - c.x - c.w } : c;
  }

  /** 给滤镜小样和作品封面用：把当前这一帧画到指定画布上。 */
  paintTo(canvas, override = {}) {
    if (this.video.readyState < 2) return false;
    paint(canvas.getContext('2d'), (c, ...box) => c.drawImage(this.video, ...box), this.#source, { ...this.#project, ...override }, this.clip);
    return true;
  }

  async cover() {
    const [w, h] = frameSize(this.#project, this.#source.width, this.#source.height, 420);
    const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
    if (!this.paintTo(canvas)) return null;
    return new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', 0.82); });
  }

  /* ---------- 在画面上直接拖 ---------- */

  #press(event) {
    if (event.button !== 0 || !this.#project) return;
    const box = this.frame.getBoundingClientRect();
    const at = (e) => ({ x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height });
    const from = at(event);
    let move = null;

    if (this.mode === 'crop') {
      if (!this.#project.crop || !this.cropBox.contains(event.target)) return;
      const start = this.#mirror({ ...this.#project.crop });
      const corner = event.target.dataset.corner;
      move = (e) => {
        const p = at(e);
        const next = corner ? this.#resize(start, corner, p) : {
          ...start,
          x: clamp(start.x + p.x - from.x, 0, 1 - start.w),
          y: clamp(start.y + p.y - from.y, 0, 1 - start.h),
        };
        this.on.live((project) => { project.crop = this.#mirror(next); });
      };
    } else {
      const hit = [...this.#project.texts].reverse().find((t) => {
        if (!t.text.trim() || (t.clip !== null && t.clip !== this.clip)) return false;
        const b = this.#textRect(t);
        return from.x > b.x && from.x < b.x + b.w && from.y > b.y && from.y < b.y + b.h;
      });
      if (!hit) {
        if (this.mode === 'view') this.toggle();
        return;
      }
      const { id, x, y } = hit;
      this.on.pick(id);
      const snap = (v) => (Math.abs(v - 0.5) < 0.012 ? 0.5 : v);
      move = (e) => {
        const p = at(e);
        this.on.live((project) => {
          const t = project.texts.find((item) => item.id === id);
          t.x = snap(clamp(x + p.x - from.x, 0, 1));
          t.y = snap(clamp(y + p.y - from.y, 0, 1));
        });
      };
    }

    event.preventDefault();
    this.frame.setPointerCapture(event.pointerId);
    const end = () => {
      this.frame.removeEventListener('pointermove', move);
      this.frame.removeEventListener('pointerup', end);
      this.frame.removeEventListener('pointercancel', end);
      this.on.commit();
    };
    this.frame.addEventListener('pointermove', move);
    this.frame.addEventListener('pointerup', end);
    this.frame.addEventListener('pointercancel', end);
  }

  #resize(start, corner, p) {
    const right = corner.endsWith('e');
    const down = corner.startsWith('s');
    const ax = right ? start.x : start.x + start.w; // 对角不动
    const ay = down ? start.y : start.y + start.h;
    const maxW = right ? 1 - ax : ax;
    const maxH = down ? 1 - ay : ay;
    let w = clamp(Math.abs(p.x - ax), MIN_CROP, maxW);
    let h = clamp(Math.abs(p.y - ay), MIN_CROP, maxH);
    const lock = aspect(this.#project.ratio);
    if (lock) {
      const k = lock / (this.#source.width / this.#source.height); // 归一化坐标下的宽高比
      w = Math.max(w, h * k);
      w = Math.min(w, maxW, maxH * k);
      h = w / k;
    }
    return { x: right ? ax : ax - w, y: down ? ay : ay - h, w, h };
  }

  #cropKey(event) {
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!dir) return;
    event.preventDefault();
    event.stopPropagation();
    this.on.live((project) => {
      const c = this.#mirror(project.crop);
      const step = event.shiftKey ? 0.05 : 0.01;
      c.x = clamp(c.x + dir[0] * step, 0, 1 - c.w);
      c.y = clamp(c.y + dir[1] * step, 0, 1 - c.h);
      project.crop = this.#mirror(c);
    });
    this.on.commit();
  }
}
