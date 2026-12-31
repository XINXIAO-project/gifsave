// 把一帧画面画成成品的样子：裁切、翻转、色调、文字、水印。
// 页面预览和后台导出用的是同一段代码，所以看到什么就导出什么。

const INK = '#111111';

export const LOOKS = {
  none: '原色', mono: '黑白', warm: '暖色', cold: '冷色', film: '复古',
};

export const FONTS = {
  hei: { label: '黑体', css: '900 {px}px "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans SC", sans-serif' },
  song: { label: '宋体', css: '900 {px}px "Noto Serif SC", "Songti SC", SimSun, serif' },
  kai: { label: '楷体', css: '700 {px}px KaiTi, "Kaiti SC", STKaiti, serif' },
};

export const TEXT_STYLES = { outline: '描边', box: '底色', plain: '纯文字' };
export const COLORS = { white: '#ffffff', yellow: '#ffd43b', red: '#e03131', black: INK, blue: '#4dabf7' };

const FULL = { x: 0, y: 0, w: 1, h: 1 };

/** 成品尺寸。不放大，最长边不超过 maxSide。 */
export function frameSize({ crop }, width, height, maxSide) {
  const c = crop ?? FULL;
  const w = width * c.w;
  const h = height * c.h;
  const k = maxSide ? Math.min(1, maxSide / Math.max(w, h)) : 1;
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {(ctx, sx, sy, sw, sh, dx, dy, dw, dh) => void} draw 画出源画面的一块
 * @param {{width, height}} source 源画面尺寸
 * @param {number|null} clip 当前片段 id，决定显示哪些文字
 */
export function paint(ctx, draw, source, project, clip) {
  const { width: w, height: h } = ctx.canvas;
  const c = project.crop ?? FULL;
  ctx.save();
  ctx.imageSmoothingQuality = 'high';
  if (project.flip) {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  draw(ctx, c.x * source.width, c.y * source.height, c.w * source.width, c.h * source.height, 0, 0, w, h);
  ctx.restore();
  applyLook(ctx, project.look, w, h);
  for (const t of project.texts) if (t.clip === null || t.clip === clip) drawText(ctx, t, w, h);
  if (project.mark?.text) drawMark(ctx, project.mark, w, h);
}

/* ---------- 滤镜：全部用混合模式叠出来，不依赖浏览器的 filter 支持 ---------- */

export function applyLook(ctx, look, w, h) {
  const wash = (mode, color, alpha = 1) => {
    ctx.globalCompositeOperation = mode;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, w, h);
  };
  ctx.save();
  if (look === 'mono') {
    wash('saturation', '#808080');
    wash('color-burn', '#dcdcdc');
    wash('color-dodge', '#1e1e1e');
  } else if (look === 'warm') {
    wash('soft-light', '#ff9a3c', 0.5);
    wash('multiply', '#fff0d6');
  } else if (look === 'cold') {
    wash('saturation', '#808080', 0.25);
    wash('soft-light', '#2f6bff', 0.4);
    wash('multiply', '#e2edff');
  } else if (look === 'film') {
    wash('saturation', '#808080', 0.55);
    wash('multiply', '#f3dfbd');
    wash('lighten', '#33221c');
    const edge = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.hypot(w, h) / 2);
    edge.addColorStop(0, 'rgba(30,12,8,0)');
    edge.addColorStop(1, 'rgba(30,12,8,0.55)');
    wash('source-over', edge);
  }
  ctx.restore();
}

/* ---------- 文字 ---------- */

// 竖排时换成竖排专用的标点
const UPRIGHT = { '，': '︐', '。': '︒', '、': '︑', '：': '︓', '；': '︔', '！': '︕', '？': '︖', '…': '︙', '—': '︱', '～': '︴', '（': '︵', '）': '︶', '《': '︽', '》': '︾', '「': '﹁', '」': '﹂', '“': '﹃', '”': '﹄' };

const isDark = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return ((n >> 16) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11) < 140;
};

/** 排版：返回字号、每行内容和外框，单位都是像素。 */
export function layoutText(ctx, t, w, h) {
  const px = Math.max(6, t.size * Math.min(w, h));
  ctx.font = FONTS[t.font].css.replace('{px}', px);
  const cell = px * 1.06; // 竖排时每个字占的长度
  const measure = (s) => (t.vertical ? [...s].length * cell : ctx.measureText(s).width);
  const limit = (t.vertical ? h : w) * 0.94;

  const lines = [];
  for (const raw of t.text.replace(/\s+$/, '').split('\n')) {
    let line = '';
    // 英文按单词换行，中文按字换行
    for (const piece of raw.match(/[\x21-\x7e]+\s*|\s+|[^\x20-\x7e]/g) ?? []) {
      const parts = measure(piece) > limit ? [...piece] : [piece];
      for (const part of parts) {
        if (line && measure((line + part).trimEnd()) > limit) {
          lines.push(line.trimEnd());
          line = part.trimStart();
        } else {
          line += part;
        }
      }
    }
    lines.push(line);
  }

  const gap = px * 1.24;
  const long = Math.max(px * 0.6, ...lines.map(measure));
  const deep = gap * lines.length;
  const pad = t.style === 'box' ? px * 0.32 : t.style === 'outline' ? px * 0.1 : 0;
  return {
    px, cell, gap, lines,
    width: (t.vertical ? deep : long) + pad * 2,
    height: (t.vertical ? long : deep) + pad * 2,
  };
}

function drawText(ctx, t, w, h) {
  if (!t.text.trim()) return;
  ctx.save();
  const box = layoutText(ctx, t, w, h);
  const { px, cell, gap, lines } = box;
  const cx = t.x * w;
  const cy = t.y * h;
  const color = COLORS[t.color];
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';

  if (t.style === 'box') {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(cx - box.width / 2, cy - box.height / 2, box.width, box.height, px * 0.12);
    ctx.fill();
  }

  const glyph = (s, x, y) => {
    if (t.style === 'outline') {
      ctx.strokeStyle = isDark(color) ? '#ffffff' : INK;
      ctx.lineWidth = px * 0.17;
      ctx.strokeText(s, x, y);
      ctx.fillStyle = color;
    } else if (t.style === 'box') {
      ctx.fillStyle = isDark(color) ? '#ffffff' : INK;
    } else {
      ctx.shadowColor = isDark(color) ? 'rgba(255,255,255,0.45)' : 'rgba(0,0,0,0.5)';
      ctx.shadowBlur = px * 0.12;
      ctx.fillStyle = color;
    }
    ctx.fillText(s, x, y);
  };

  lines.forEach((line, i) => {
    const across = (i - (lines.length - 1) / 2) * gap;
    if (!t.vertical) {
      glyph(line, cx, cy + across + px * 0.04);
      return;
    }
    [...line].forEach((ch, k, all) => {
      const along = (k - (all.length - 1) / 2) * cell;
      glyph(UPRIGHT[ch] ?? ch, cx - across, cy + along + px * 0.04); // 竖排从右往左
    });
  });
  ctx.restore();
}

/* ---------- 水印 ---------- */

function drawMark(ctx, { text, corner }, w, h) {
  const line = text.trim();
  const margin = Math.min(w, h) * 0.04;
  const font = (px) => `600 ${px}px "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif`;
  ctx.save();
  let px = Math.max(10, Math.min(w, h) * 0.055);
  ctx.font = font(px);
  px *= Math.min(1, (w - margin * 2) / ctx.measureText(line).width); // 太长就缩小，不超出画面
  ctx.font = font(px);
  ctx.textAlign = corner.endsWith('l') ? 'left' : 'right';
  ctx.textBaseline = 'middle';
  ctx.globalAlpha = 0.88;
  ctx.shadowColor = 'rgba(0,0,0,0.65)';
  ctx.shadowBlur = px * 0.25;
  ctx.fillStyle = '#ffffff';
  ctx.fillText(line, corner.endsWith('l') ? margin : w - margin, corner.startsWith('t') ? margin + px / 2 : h - margin - px / 2);
  ctx.restore();
}
