// 把一张张静态 WebP 拼成会动的 WebP。浏览器只会编码单张，容器要自己写。

const tag = (view, at, s) => { for (let i = 0; i < 4; i += 1) view.setUint8(at + i, s.charCodeAt(i)); };
const u24 = (view, at, n) => { view.setUint16(at, n & 0xffff, true); view.setUint8(at + 2, n >> 16); };

/** 取出单张 WebP 里的图像数据块，去掉文件头和元数据。 */
function imageChunks(buffer) {
  const view = new DataView(buffer);
  const keep = [];
  for (let at = 12; at + 8 <= buffer.byteLength;) {
    const name = String.fromCharCode(...new Uint8Array(buffer, at, 4));
    const size = view.getUint32(at + 4, true);
    const whole = 8 + size + (size & 1);
    if (name === 'VP8 ' || name === 'VP8L' || name === 'ALPH') keep.push(new Uint8Array(buffer, at, whole));
    at += whole;
  }
  return keep;
}

export class WebPAnimation {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.parts = [];
    this.size = 44; // RIFF 头 + VP8X + ANIM
    this.count = 0;
  }

  /** x、y 必须是偶数。ms 是这一帧停留的毫秒数。 */
  async add(blob, { x, y, width, height, ms }) {
    const chunks = imageChunks(await blob.arrayBuffer());
    const payload = 16 + chunks.reduce((sum, c) => sum + c.length, 0);
    const head = new DataView(new ArrayBuffer(24));
    tag(head, 0, 'ANMF');
    head.setUint32(4, payload, true);
    u24(head, 8, x / 2);
    u24(head, 11, y / 2);
    u24(head, 14, width - 1);
    u24(head, 17, height - 1);
    u24(head, 20, ms);
    head.setUint8(23, 2); // 直接覆盖，不和上一帧混合
    this.parts.push(head.buffer, ...chunks);
    this.size += 8 + payload;
    this.count += 1;
  }

  blob() {
    const head = new DataView(new ArrayBuffer(44));
    tag(head, 0, 'RIFF');
    head.setUint32(4, this.size - 8, true);
    tag(head, 8, 'WEBP');
    tag(head, 12, 'VP8X');
    head.setUint32(16, 10, true);
    head.setUint8(20, 2); // 标记为动画
    u24(head, 24, this.width - 1);
    u24(head, 27, this.height - 1);
    tag(head, 30, 'ANIM');
    head.setUint32(34, 6, true);
    // 背景色和循环次数都是 0，表示一直循环
    return new Blob([head.buffer, ...this.parts], { type: 'image/webp' });
  }
}
