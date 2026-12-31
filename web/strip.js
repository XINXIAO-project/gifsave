// 时间轴：整段素材铺成一条胶片，亮着的部分会留下，暗的部分会剪掉。
import { run } from './engine.js';

const THUMBS = 30;
const HEIGHT = 64;
const ZOOMS = [1, 2, 4, 8];
const round = (t) => Math.round(t * 100) / 100;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export class Strip {
  active = null; // 选中片段的 id
  #duration = 1;
  #clips = [];
  #thumbs = [];
  #zoom = 0;
  #head = 0;
  #job = null;

  /** on 里的回调：seek(秒, 片段 id)、select()、live(改动)、commit(改动) */
  constructor({ scroller, track, film, lane, playhead }, on) {
    Object.assign(this, { scroller, track, film, lane, playhead, on });
    track.addEventListener('pointerdown', (e) => this.#press(e));
    track.addEventListener('keydown', (e) => this.#key(e));
    new ResizeObserver(() => this.#drawFilm()).observe(track);
  }

  open({ blob, duration }) {
    this.close();
    this.#duration = duration;
    this.active = null;
    this.zoom(0);
    this.playhead.setAttribute('aria-valuemin', 0);
    this.playhead.setAttribute('aria-valuemax', duration.toFixed(2));
    this.#job = new AbortController();
    run('thumbs', { blob, count: THUMBS, height: HEIGHT * 2 }, {
      signal: this.#job.signal,
      onThumb: (i, bitmap) => {
        this.#thumbs[i] = bitmap;
        this.#drawFilm();
      },
    }).then(() => this.on.thumbs?.(), () => {}); // 没有缩略图也能剪
  }

  close() {
    this.#job?.abort();
    this.#thumbs.forEach((b) => b?.close());
    this.#thumbs = [];
  }

  get shortest() { return Math.min(0.1, this.#duration / 2); }

  get head() { return this.#head; }

  get zoomLevel() { return { times: ZOOMS[this.#zoom], first: this.#zoom === 0, last: this.#zoom === ZOOMS.length - 1 }; }

  zoom(by) {
    this.#zoom = by === 0 ? 0 : clamp(this.#zoom + by, 0, ZOOMS.length - 1);
    this.track.style.width = `${ZOOMS[this.#zoom] * 100}%`;
    this.scroller.scrollLeft = (this.#head / this.#duration) * this.track.clientWidth - this.scroller.clientWidth / 2;
  }

  setHead(t) {
    this.#head = clamp(t, 0, this.#duration);
    this.playhead.style.left = this.#pct(this.#head);
    this.playhead.setAttribute('aria-valuenow', this.#head.toFixed(2));
    this.playhead.setAttribute('aria-valuetext', `${this.#head.toFixed(2)} 秒`);
  }

  #pct(t) { return `${(t / this.#duration) * 100}%`; }

  render(clips) {
    this.#clips = clips;
    if (!clips.some((c) => c.id === this.active)) this.active = clips[0].id;
    this.lane.replaceChildren(...clips.map((c, i) => {
      const on = c.id === this.active;
      const block = document.createElement('div');
      block.className = on ? 'block on' : 'block';
      block.dataset.id = c.id;
      block.style.left = this.#pct(c.start);
      block.style.width = this.#pct(c.end - c.start);
      if (clips.length > 1) block.append(Object.assign(document.createElement('b'), { textContent: i + 1 }));
      if (on) {
        for (const edge of ['start', 'end']) {
          const grip = document.createElement('span');
          grip.className = `grip ${edge}`;
          grip.dataset.edge = edge;
          grip.tabIndex = 0;
          grip.setAttribute('role', 'slider');
          grip.setAttribute('aria-label', edge === 'start' ? '起点' : '终点');
          grip.setAttribute('aria-valuemin', 0);
          grip.setAttribute('aria-valuemax', this.#duration.toFixed(2));
          grip.setAttribute('aria-valuenow', c[edge]);
          grip.setAttribute('aria-valuetext', `${c[edge].toFixed(2)} 秒`);
          block.append(grip);
        }
      }
      return block;
    }));
    this.#drawFilm();
  }

  #drawFilm() {
    const ratio = Math.min(2, devicePixelRatio || 1);
    const { film } = this;
    film.width = Math.min(8192, Math.round(this.track.clientWidth * ratio));
    film.height = Math.round(HEIGHT * ratio);
    const any = this.#thumbs.find(Boolean);
    if (!any) return;
    const ctx = film.getContext('2d');
    const tile = clamp((any.width / any.height) * HEIGHT, 26, 150) * ratio;
    for (let x = 0; x < film.width; x += tile) {
      const bitmap = this.thumbAt(((x + tile / 2) / film.width) * this.#duration);
      cover(ctx, bitmap, x, 0, tile, film.height);
    }
    // 剪掉的部分压暗
    ctx.fillStyle = 'rgba(20, 22, 24, 0.72)';
    let from = 0;
    const spans = this.#clips.map((c) => [c.start, c.end]).sort((a, b) => a[0] - b[0]);
    for (const [start, end] of [...spans, [this.#duration, this.#duration]]) {
      if (start > from) ctx.fillRect((from / this.#duration) * film.width, 0, ((start - from) / this.#duration) * film.width, film.height);
      from = Math.max(from, end);
    }
  }

  /** 离指定时间最近的一张缩略图。 */
  thumbAt(time) {
    const want = clamp(Math.floor((time / this.#duration) * THUMBS), 0, THUMBS - 1);
    for (let d = 0; d < THUMBS; d += 1) {
      const hit = this.#thumbs[want - d] ?? this.#thumbs[want + d];
      if (hit) return hit;
    }
    return null;
  }

  /** 改动当前片段的一端，返回给历史记录用的改动函数。 */
  edge(which, time) {
    const { active, shortest } = this;
    return (project) => {
      const c = project.clips.find((item) => item.id === active);
      if (!c || !Number.isFinite(time)) return;
      c[which] = which === 'start'
        ? round(clamp(time, 0, c.end - shortest))
        : Math.min(this.#duration, round(clamp(time, c.start + shortest, this.#duration)));
    };
  }

  #press(event) {
    if (event.button !== 0) return;
    event.preventDefault();
    const { edge } = event.target.dataset;
    const block = event.target.closest('.block');
    const box = this.track.getBoundingClientRect();
    const timeAt = (e) => clamp(((e.clientX - box.left) / box.width) * this.#duration, 0, this.#duration);
    const current = () => this.#clips.find((c) => c.id === this.active);

    const move = (e) => {
      const t = timeAt(e);
      if (edge) {
        this.on.live(this.edge(edge, t));
        this.on.seek(current()[edge], this.active);
      } else {
        this.on.seek(t, this.active);
      }
    };
    const end = () => {
      this.track.removeEventListener('pointermove', move);
      this.track.removeEventListener('pointerup', end);
      this.track.removeEventListener('pointercancel', end);
      if (edge) this.on.commit();
    };
    if (!edge) {
      if (block) this.active = Number(block.dataset.id);
      this.on.select();
      move(event);
    }
    this.track.setPointerCapture(event.pointerId);
    this.track.addEventListener('pointermove', move);
    this.track.addEventListener('pointerup', end);
    this.track.addEventListener('pointercancel', end);
  }

  #key(event) {
    const { edge } = event.target.dataset;
    const dir = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!dir || !edge) return; // 播放头的左右键由页面统一处理
    event.preventDefault();
    event.stopPropagation();
    const c = this.#clips.find((item) => item.id === this.active);
    this.on.commit(this.edge(edge, c[edge] + dir * (event.shiftKey ? 0.5 : 0.05)));
    this.on.seek(this.#clips.find((item) => item.id === this.active)[edge], this.active);
    this.lane.querySelector(`.grip.${edge}`).focus();
  }
}

/** 居中裁满目标区域。 */
export function cover(ctx, image, x, y, w, h) {
  const k = Math.max(w / image.width, h / image.height);
  const sw = w / k;
  const sh = h / k;
  ctx.drawImage(image, (image.width - sw) / 2, (image.height - sh) / 2, sw, sh, x, y, w, h);
}
