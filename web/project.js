// 一次剪辑的全部设置，以及由它推算出的时间线。页面预览和后台导出共用这一份。

export const newProject = (duration) => ({
  clips: [{ id: 1, start: 0, end: duration }],
  speed: 1,
  dir: 'forward', // forward 正放，reverse 倒放，bounce 来回
  ratio: 'full',
  crop: null, // { x, y, w, h }，都是占原画面的比例
  flip: false,
  look: 'none',
  texts: [],
  mark: null, // 水印 { text, corner }
});

/** 早期版本存下来的剪辑记录，换成现在的写法。 */
export function upgrade({ seal = null, ...p }) {
  const colors = { lamp: 'yellow', ink: 'black', sky: 'blue' };
  return {
    ...p,
    mark: p.mark ?? seal,
    look: p.look === 'shadow' ? 'none' : p.look,
    texts: p.texts.map((t) => ({ ...t, color: colors[t.color] ?? t.color, style: t.style === 'lantern' ? 'plain' : t.style })),
  };
}

const length = (c) => c.end - c.start;

/** 播放顺序：每一段从源视频的哪里到哪里，朝哪个方向走。 */
export function segments({ clips, dir }) {
  const forward = clips.map((c) => ({ clip: c.id, start: c.start, end: c.end, dir: 1 }));
  const back = [...forward].reverse().map((s) => ({ ...s, dir: -1 }));
  if (dir === 'reverse') return back;
  return dir === 'bounce' ? [...forward, ...back] : forward;
}

/** 成品时长，单位秒。 */
export function totalSeconds({ clips, speed, dir }) {
  return (clips.reduce((sum, c) => sum + length(c), 0) / speed) * (dir === 'bounce' ? 2 : 1);
}

/**
 * 按固定间隔列出成品的每一帧取自源视频的哪一刻。
 * 取每个间隔的中点，避开两帧交界处的抖动。
 */
export function planFrames({ clips, speed, dir }, step) {
  const pace = step * speed;
  const frames = clips.flatMap((c) => {
    const n = Math.max(1, Math.round(length(c) / pace));
    return Array.from({ length: n }, (_, i) => ({ time: Math.min(c.end, c.start + (i + 0.5) * pace), clip: c.id, dir: 1 }));
  });
  if (dir === 'forward') return frames;
  const back = [...frames].reverse().map((f) => ({ ...f, dir: -1 }));
  if (dir === 'reverse') return back;
  return [...frames, ...back.slice(1, -1)]; // 两头的帧不重复，来回才顺
}

export function isWhole({ clips }, duration) {
  return clips.length === 1 && clips[0].start < 0.01 && clips[0].end > duration - 0.01;
}

/** 完全没改过。这时导出 MP4 可以直接用原文件。 */
export function isUntouched(p, duration) {
  return isWhole(p, duration) && p.speed === 1 && p.dir === 'forward' && !p.crop && !p.flip
    && p.look === 'none' && !p.texts.some((t) => t.text.trim()) && !p.mark?.text;
}

/** 撤销和重做。拖动过程用 live()，松手时 commit()，整个拖动只算一步。 */
export class History {
  constructor(onChange) {
    this.onChange = onChange;
    this.reset(null);
  }

  reset(project) {
    this.project = project;
    this.past = [];
    this.future = [];
    this.held = null;
  }

  live(fn) {
    this.held ??= JSON.stringify(this.project);
    fn(this.project);
    this.onChange();
  }

  commit(fn) {
    const before = this.held ?? JSON.stringify(this.project);
    this.held = null;
    fn?.(this.project);
    if (JSON.stringify(this.project) !== before) {
      this.past.push(before);
      if (this.past.length > 200) this.past.shift();
      this.future = [];
    }
    this.onChange();
  }

  undo() { this.#step(this.past, this.future); }

  redo() { this.#step(this.future, this.past); }

  #step(from, to) {
    if (!from.length) return;
    to.push(JSON.stringify(this.project));
    this.project = JSON.parse(from.pop());
    this.held = null;
    this.onChange();
  }
}
