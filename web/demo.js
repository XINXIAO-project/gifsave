// 首页的功能演示。用的是和剪辑页、导出完全相同的绘制代码，看到的就是真实效果。
import { paint } from './compose.js';
import { newProject, segments } from './project.js';
import { SCENE, drawScene } from './scene.js';

const { width: W, height: H, seconds: SECONDS } = SCENE;
const TILES = 10;
const ACCENT = '#146c4b';

const whole = newProject(SECONDS);
const text = { id: 1, text: '今天也顺利靠岸', x: 0.5, y: 0.86, size: 0.13, style: 'outline', color: 'white', font: 'hei', vertical: false, clip: null };
const SHOWS = {
  cut: { ...whole, clips: [{ id: 1, start: 0.4, end: 2.2 }, { id: 2, start: 4, end: 5.7 }] },
  crop: { ...whole, box: { x: 0.36, y: 0, w: H / W, h: 1 } },
  text: { ...whole, texts: [text], mark: { text: '@gifsave', corner: 'tr' } },
  back: { ...whole, dir: 'bounce', speed: 2 },
};

export class Demo {
  #project = SHOWS.cut;
  #at = 0; // 成品时间线上的位置，单位秒
  #last = 0;
  #frame = 0;
  #visible = false; // 演示区在屏幕里
  #open = false; // 首页开着
  #tiles = null;
  playing = !matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor({ view, strip, onState }) {
    this.view = view;
    this.strip = strip;
    this.onState = onState;
    this.source = new OffscreenCanvas(W, H);
    new IntersectionObserver(([entry]) => {
      this.#visible = entry.isIntersecting;
      this.#sync();
    }).observe(view);
    new ResizeObserver(() => this.#draw()).observe(strip);
  }

  show(name) {
    this.#project = SHOWS[name];
    this.#at = name === 'text' ? 2.6 : 0;
    this.#draw();
  }

  toggle() {
    this.playing = !this.playing;
    this.#sync();
  }

  open(on) {
    this.#open = on;
    this.#sync();
  }

  #sync() {
    this.onState(this.playing);
    cancelAnimationFrame(this.#frame);
    if (!this.#open || !this.#visible) return;
    this.#draw();
    if (!this.playing) return;
    this.#last = performance.now();
    const step = (now) => {
      this.#at += Math.min(0.1, (now - this.#last) / 1000) * this.#project.speed;
      this.#last = now;
      this.#draw();
      this.#frame = requestAnimationFrame(step);
    };
    this.#frame = requestAnimationFrame(step);
  }

  /** 成品时间线上的位置，换算成源画面的时刻。 */
  #now() {
    const list = segments(this.#project);
    const total = list.reduce((sum, s) => sum + s.end - s.start, 0);
    this.#at %= total;
    let rest = this.#at;
    for (const s of list) {
      const long = s.end - s.start;
      if (rest < long) return { time: s.dir > 0 ? s.start + rest : s.end - rest, clip: s.clip };
      rest -= long;
    }
    return { time: 0, clip: 1 };
  }

  #draw() {
    const { time, clip } = this.#now();
    drawScene(this.source.getContext('2d'), time);
    const ctx = this.view.getContext('2d');
    paint(ctx, (c, ...box) => c.drawImage(this.source, ...box), SCENE, this.#project, clip);
    if (this.#project.box) this.#drawBox(ctx, this.#project.box);
    this.#drawStrip(time);
  }

  #drawBox(ctx, box) {
    const [x, y, w, h] = [box.x * W, box.y * H, box.w * W, box.h * H];
    ctx.fillStyle = 'rgb(0 0 0 / 0.62)';
    ctx.fillRect(0, 0, x, H);
    ctx.fillRect(x + w, 0, W - x - w, H);
    ctx.strokeStyle = 'rgb(255 255 255 / 0.35)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (const k of [1 / 3, 2 / 3]) {
      ctx.moveTo(x + w * k, y);
      ctx.lineTo(x + w * k, y + h);
      ctx.moveTo(x, y + h * k);
      ctx.lineTo(x + w, y + h * k);
    }
    ctx.stroke();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 7;
    ctx.beginPath();
    for (const [cx, cy, dx, dy] of [[x + 4, 4, 1, 1], [x + w - 4, 4, -1, 1], [x + 4, H - 4, 1, -1], [x + w - 4, H - 4, -1, -1]]) {
      ctx.moveTo(cx + dx * 26, cy);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx, cy + dy * 26);
    }
    ctx.stroke();
  }

  #drawStrip(time) {
    const { strip } = this;
    const ratio = Math.min(2, devicePixelRatio || 1);
    const w = Math.round(strip.clientWidth * ratio);
    const h = Math.round(strip.clientHeight * ratio);
    if (!w || !h) return;
    if (strip.width !== w || strip.height !== h) Object.assign(strip, { width: w, height: h });
    this.#tiles ??= Array.from({ length: TILES }, (_, i) => {
      const tile = new OffscreenCanvas(192, 108);
      drawScene(tile.getContext('2d'), ((i + 0.5) / TILES) * SECONDS);
      return tile;
    });
    const ctx = strip.getContext('2d');
    const wide = w / TILES;
    this.#tiles.forEach((tile, i) => {
      const k = Math.max(wide / tile.width, h / tile.height);
      const [sw, sh] = [wide / k, h / k];
      ctx.drawImage(tile, (tile.width - sw) / 2, (tile.height - sh) / 2, sw, sh, i * wide, 0, wide + 1, h);
    });
    const at = (t) => (t / SECONDS) * w;
    const edge = 3 * ratio;
    const grip = 10 * ratio;
    let from = 0;
    ctx.fillStyle = 'rgb(20 22 24 / 0.72)';
    for (const c of [...this.#project.clips, { start: SECONDS, end: SECONDS }]) {
      ctx.fillRect(at(from), 0, at(c.start) - at(from), h);
      from = c.end;
    }
    for (const c of this.#project.clips) {
      const [a, b] = [at(c.start), at(c.end)];
      ctx.fillStyle = ACCENT;
      ctx.fillRect(a, 0, b - a, edge);
      ctx.fillRect(a, h - edge, b - a, edge);
      ctx.fillRect(a, 0, grip, h);
      ctx.fillRect(b - grip, 0, grip, h);
      ctx.fillStyle = '#fff';
      for (const x of [a, b - grip]) ctx.fillRect(x + grip / 2 - ratio, h * 0.36, 2 * ratio, h * 0.28);
    }
    ctx.fillStyle = '#fff';
    ctx.fillRect(at(time) - 2 * ratio, 0, 4 * ratio, h);
    ctx.fillStyle = '#d0271d';
    ctx.fillRect(at(time) - ratio, 0, 2 * ratio, h);
  }
}
