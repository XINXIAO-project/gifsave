// 示例画面：一条小船从早晨开到傍晚，慢慢靠近灯塔。
// 全部由代码画出，首页的功能演示和「用这段示例试一试」共用。

export const SCENE = { width: 960, height: 540, seconds: 6, fps: 25 };

const { width: W, height: H, seconds: SECONDS } = SCENE;
const TAU = Math.PI * 2;
const HORIZON = H * 0.57;

// 一天里的几个时刻：[进度, 天顶, 天边, 远山, 远处海面, 近处海面, 太阳]
const DAY = [
  [0, [122, 187, 219], [228, 240, 235], [128, 168, 176], [112, 178, 192], [26, 98, 122], [255, 250, 226]],
  [0.42, [74, 158, 211], [204, 231, 238], [106, 154, 168], [72, 156, 182], [14, 86, 116], [255, 252, 236]],
  [0.74, [226, 132, 98], [255, 214, 150], [152, 106, 112], [222, 146, 114], [66, 70, 100], [255, 226, 150]],
  [1, [42, 47, 92], [224, 122, 104], [64, 58, 92], [112, 86, 120], [22, 31, 62], [255, 160, 104]],
];

const mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
const rgb = (c, alpha = 1) => `rgb(${c.map(Math.round).join(' ')} / ${alpha})`;
const smooth = (a, b, v) => { const k = Math.min(1, Math.max(0, (v - a) / (b - a))); return k * k * (3 - 2 * k); };

function light(t) {
  const i = Math.max(1, DAY.findIndex(([at]) => at >= t));
  const [a, b] = [DAY[i - 1], DAY[i]];
  const k = (t - a[0]) / (b[0] - a[0]);
  return a.slice(1).map((c, n) => mix(c, b[n + 1], k));
}

/** 画出第 seconds 秒的画面，画布大小不限，按 960 × 540 等比缩放。 */
export function drawScene(ctx, seconds) {
  const t = Math.min(1, Math.max(0, seconds / SECONDS));
  const [zenith, skyline, hill, far, near, sunColor] = light(t);
  const dusk = smooth(0.7, 0.95, t);
  ctx.save();
  ctx.scale(ctx.canvas.width / W, ctx.canvas.height / H);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // 天
  const sky = ctx.createLinearGradient(0, 0, 0, HORIZON);
  sky.addColorStop(0, rgb(zenith));
  sky.addColorStop(1, rgb(skyline));
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, HORIZON + 20);

  // 太阳
  const sunX = W * (0.16 + 0.42 * t);
  const sunY = HORIZON - 30 - Math.sin(Math.PI * Math.min(1, 0.22 + t * 0.8)) * 190 + dusk * 34;
  const glow = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, 210);
  glow.addColorStop(0, rgb(sunColor, 0.6));
  glow.addColorStop(1, rgb(sunColor, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, HORIZON + 20);
  ctx.fillStyle = rgb(sunColor);
  ctx.beginPath();
  ctx.arc(sunX, sunY, 36, 0, TAU);
  ctx.fill();

  // 云
  const cloud = (x, y, k, alpha) => {
    ctx.fillStyle = rgb(mix([255, 255, 255], skyline, 0.25 + dusk * 0.5), alpha);
    ctx.beginPath();
    ctx.roundRect(x - 80 * k, y, 160 * k, 24 * k, 12 * k);
    ctx.moveTo(x + 2 * k, y + 4 * k); // 另起一笔，免得和前一个形状连出缝
    ctx.arc(x - 24 * k, y + 4 * k, 26 * k, 0, TAU);
    ctx.moveTo(x + 50 * k, y - 4 * k);
    ctx.arc(x + 16 * k, y - 4 * k, 34 * k, 0, TAU);
    ctx.fill();
  };
  cloud(W * 0.68 + t * 46, 92, 1, 0.85);
  cloud(W * 0.3 + t * 70, 156, 0.62, 0.7);
  cloud(W * 0.93 + t * 30, 190, 0.5, 0.6);

  // 远山
  ctx.fillStyle = rgb(mix(hill, skyline, 0.3));
  ctx.beginPath();
  ctx.moveTo(0, HORIZON + 8);
  for (let x = 0; x <= W * 0.62; x += 12) {
    const u = x / (W * 0.62);
    ctx.lineTo(x, HORIZON + 8 - (Math.sin(u * 5.2 + 0.6) * 16 + Math.sin(u * 11) * 7 + 34) * (1 - u ** 3));
  }
  ctx.lineTo(W * 0.62, HORIZON + 8);
  ctx.fill();

  // 海鸥
  ctx.strokeStyle = rgb(mix([255, 255, 255], [60, 60, 90], dusk * 0.7));
  ctx.lineWidth = 3;
  [[0.52, 128, 1], [0.58, 108, 0.75], [0.47, 164, 0.65]].forEach(([x, y, k], i) => {
    const gx = W * (x - t * 0.24);
    const gy = y + Math.sin(seconds * 1.7 + i) * 7;
    const flap = Math.sin(seconds * 7 + i * 1.8) * 7 * k;
    ctx.beginPath();
    ctx.moveTo(gx - 20 * k, gy - 5 * k - flap);
    ctx.quadraticCurveTo(gx - 9 * k, gy - 8 * k, gx, gy);
    ctx.quadraticCurveTo(gx + 9 * k, gy - 8 * k, gx + 20 * k, gy - 5 * k - flap);
    ctx.stroke();
  });

  drawLighthouse(ctx, W * 0.875, HORIZON - 8, dusk, seconds, hill);

  // 海：由远到近五层，船夹在中间
  const wave = (i, x) => {
    const depth = i / 4;
    const long = 90 + depth * 210;
    const tall = 2 + depth * 11;
    return HORIZON + depth ** 1.35 * 172
      + Math.sin((x / long) * TAU + seconds * (0.9 + depth) + i * 1.9) * tall
      + Math.sin((x / long) * TAU * 0.43 - seconds * 0.7 + i) * tall * 0.6;
  };
  for (let i = 0; i < 5; i += 1) {
    ctx.fillStyle = rgb(mix(far, near, (i / 4) ** 0.8));
    ctx.beginPath();
    ctx.moveTo(0, H);
    for (let x = 0; x <= W; x += 8) ctx.lineTo(x, wave(i, x));
    ctx.lineTo(W, H);
    ctx.fill();
    if (i === 0) glitter(ctx, sunX, sunColor, seconds, 0, 2);
    if (i === 1) glitter(ctx, sunX, sunColor, seconds, 2, 6);
    if (i === 2) {
      glitter(ctx, sunX, sunColor, seconds, 8, 11);
      const x = W * (0.14 + 0.52 * t);
      const y = (wave(2, x - 40) + wave(2, x + 40)) / 2;
      const tilt = Math.atan2(wave(2, x + 50) - wave(2, x - 50), 100) * 0.7 + 0.03;
      drawBoat(ctx, x, y + 12, tilt, dusk, seconds);
    }
  }
  ctx.restore();
}

/** 海面上的反光。 */
function glitter(ctx, x, color, seconds, from, to) {
  for (let i = from; i < to; i += 1) {
    const y = HORIZON + 10 + i * 8.5;
    const half = 14 + i * 5 + Math.sin(seconds * 3.1 + i * 2.2) * 11;
    const shift = Math.sin(seconds * 1.9 + i * 1.3) * 9;
    ctx.strokeStyle = rgb(color, 0.55 - i * 0.035);
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x + shift - half, y);
    ctx.lineTo(x + shift + half, y);
    ctx.stroke();
  }
}

function drawLighthouse(ctx, x, y, dusk, seconds, hill) {
  const rock = mix(hill, [40, 52, 62], 0.55);
  if (dusk > 0) {
    // 光柱朝海面慢慢扫
    const angle = Math.PI - 0.06 + Math.sin(seconds * 1.4) * 0.14;
    ctx.save();
    ctx.translate(x, y - 178);
    ctx.rotate(angle);
    const beam = ctx.createLinearGradient(0, 0, 640, 0);
    beam.addColorStop(0, rgb([255, 236, 170], 0.75 * dusk));
    beam.addColorStop(1, rgb([255, 236, 170], 0));
    ctx.fillStyle = beam;
    ctx.beginPath();
    ctx.moveTo(0, -5);
    ctx.lineTo(640, -62);
    ctx.lineTo(640, 62);
    ctx.lineTo(0, 5);
    ctx.fill();
    ctx.restore();
  }
  const shade = (c) => rgb(mix(c, [58, 50, 88], dusk * 0.45));
  ctx.fillStyle = shade([246, 243, 236]);
  ctx.beginPath();
  ctx.moveTo(x - 25, y);
  ctx.lineTo(x - 15, y - 160);
  ctx.lineTo(x + 15, y - 160);
  ctx.lineTo(x + 25, y);
  ctx.fill();
  ctx.fillStyle = shade([201, 74, 58]);
  for (const [a, b] of [[34, 68], [102, 134]]) {
    const wide = (h) => 25 - (h / 160) * 10;
    ctx.beginPath();
    ctx.moveTo(x - wide(a), y - a);
    ctx.lineTo(x - wide(b), y - b);
    ctx.lineTo(x + wide(b), y - b);
    ctx.lineTo(x + wide(a), y - a);
    ctx.fill();
  }
  ctx.fillStyle = shade([44, 56, 68]);
  ctx.fillRect(x - 22, y - 166, 44, 7);
  ctx.fillRect(x - 12, y - 190, 24, 26);
  ctx.fillStyle = rgb(mix([196, 220, 226], [255, 236, 160], dusk));
  ctx.fillRect(x - 8, y - 187, 16, 18);
  ctx.fillStyle = shade([201, 74, 58]);
  ctx.beginPath();
  ctx.moveTo(x - 17, y - 189);
  ctx.lineTo(x, y - 208);
  ctx.lineTo(x + 17, y - 189);
  ctx.fill();
  ctx.fillStyle = rgb(rock);
  ctx.beginPath();
  ctx.moveTo(x - 118, y + 30);
  ctx.quadraticCurveTo(x - 84, y - 4, x - 46, y - 6);
  ctx.quadraticCurveTo(x - 20, y - 20, x + 14, y - 12);
  ctx.quadraticCurveTo(x + 62, y - 20, W + 6, y + 2);
  ctx.lineTo(W + 6, y + 40);
  ctx.lineTo(x - 118, y + 40);
  ctx.fill();
}

function drawBoat(ctx, x, y, tilt, dusk, seconds) {
  const shade = (c) => rgb(mix(c, [70, 52, 92], dusk * 0.42));
  // 船后的水痕
  ctx.strokeStyle = 'rgb(255 255 255 / 0.5)';
  ctx.lineWidth = 3;
  for (let i = 0; i < 3; i += 1) {
    const back = 84 + i * 34 + Math.sin(seconds * 5 + i) * 5;
    ctx.beginPath();
    ctx.moveTo(x - back, y - 2 + i * 4);
    ctx.lineTo(x - back - 26 + i * 5, y - 2 + i * 4);
    ctx.stroke();
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(tilt);
  const puff = Math.sin(seconds * 2.2) * 5;
  ctx.strokeStyle = shade([92, 62, 44]);
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(4, -20);
  ctx.lineTo(4, -192);
  ctx.stroke();
  ctx.fillStyle = shade([255, 253, 246]);
  ctx.beginPath();
  ctx.moveTo(-3, -186);
  ctx.quadraticCurveTo(-60 - puff, -104, -78, -38);
  ctx.quadraticCurveTo(-40, -30, -3, -38);
  ctx.fill();
  ctx.fillStyle = shade([226, 98, 74]);
  ctx.beginPath();
  ctx.moveTo(11, -172);
  ctx.quadraticCurveTo(54 + puff, -106, 74, -38);
  ctx.quadraticCurveTo(40, -31, 11, -38);
  ctx.fill();
  ctx.fillStyle = shade([29, 58, 80]);
  ctx.beginPath();
  ctx.moveTo(-88, -25);
  ctx.lineTo(96, -25);
  ctx.quadraticCurveTo(78, 16, 52, 19);
  ctx.lineTo(-58, 19);
  ctx.quadraticCurveTo(-80, 10, -88, -25);
  ctx.fill();
  ctx.strokeStyle = shade([255, 253, 246]);
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(-83, -14);
  ctx.lineTo(90, -14);
  ctx.stroke();
  ctx.restore();
}
