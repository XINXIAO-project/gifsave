/**
 * 改变声音快慢，音调不变（WSOLA）。
 * 按窗口切开原声，挑最能接上前一段波形的位置重新叠起来。
 * @param {Float32Array[]} channels 各声道
 */
export function stretch(channels, speed, rate) {
  if (speed === 1) return channels;
  const input = channels[0].length;
  const output = Math.floor(input / speed);
  const hop = Math.round(rate * 0.02);
  const win = hop * 2;
  const search = Math.round(rate * 0.009);
  const fade = Float32Array.from({ length: win }, (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * 2 * i) / win));
  const mix = new Float32Array(input);
  for (const c of channels) for (let i = 0; i < input; i += 1) mix[i] += c[i] / channels.length;

  const result = channels.map(() => new Float32Array(output + win));
  let last = 0;
  for (let at = 0; at < output; at += hop) {
    const ideal = Math.round(at * speed);
    let from = ideal;
    if (at > 0) {
      const follow = last + hop; // 上一段如果不切断，接下来该是这里
      let best = -Infinity;
      for (let d = -search; d <= search; d += 3) {
        const s = ideal + d;
        if (s < 0 || s + hop >= input || follow + hop >= input) continue;
        let score = 0;
        for (let i = 0; i < hop; i += 5) score += mix[s + i] * mix[follow + i];
        if (score > best) {
          best = score;
          from = s;
        }
      }
    }
    channels.forEach((c, k) => {
      const out = result[k];
      for (let i = 0; i < win; i += 1) {
        const v = c[from + i];
        if (v !== undefined) out[at + i] += v * (at === 0 && i < hop ? 1 : fade[i]);
      }
    });
    last = from;
  }
  return result.map((r) => r.subarray(0, output));
}
