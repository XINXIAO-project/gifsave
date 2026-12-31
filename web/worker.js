// 所有解码和编码都在这里跑，不占用页面主线程。
// 每个任务开一个新的 Worker，取消任务时直接终止它。
import {
  ALL_FORMATS, AudioSample, AudioSampleSink, AudioSampleSource, BlobSource, BufferTarget, CanvasSource,
  Conversion, Input, Mp4OutputFormat, Output, QUALITY_HIGH, QUALITY_VERY_HIGH,
  VideoSampleSink, getFirstEncodableAudioCodec,
} from './vendor/mediabunny.min.mjs';
import { GIFEncoder, applyPalette, quantize } from './vendor/gifenc.esm.js';
import { frameSize, paint } from './compose.js';
import { isUntouched, planFrames, totalSeconds } from './project.js';
import { SCENE, drawScene } from './scene.js';
import { stretch } from './stretch.js';
import { WebPAnimation } from './webp.js';

const even = (n) => Math.max(2, Math.round(n / 2) * 2);
const progress = (done, total, pass = 1) => postMessage({ type: 'progress', done, total, pass });

async function openVideo(blob) {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
  if (!(await input.canRead())) throw new Error('UNREADABLE');
  const video = await input.getPrimaryVideoTrack();
  if (!video) throw new Error('NO_VIDEO');
  if (!(await video.canDecode())) throw new Error('CANNOT_DECODE');
  return { input, video, audio: await input.getPrimaryAudioTrack() };
}

const sizeOf = async (video) => ({ width: await video.getDisplayWidth(), height: await video.getDisplayHeight() });

const mp4Output = () => new Output({
  format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
  target: new BufferTarget(),
});

const mp4Blob = (output) => new Blob([output.target.buffer], { type: 'video/mp4' });

/* ---------- 读取信息 ---------- */

async function inspect({ blob }) {
  const { input, video, audio } = await openVideo(blob);
  const [size, duration, codec, mime, stats] = await Promise.all([
    sizeOf(video), video.computeDuration(), video.getCodec(), input.getMimeType(), video.computePacketStats(120),
  ]);
  return {
    ...size,
    duration,
    fps: Math.min(60, Math.max(1, stats.averagePacketRate || 30)),
    hasAudio: !!audio,
    plainMp4: mime.startsWith('video/mp4') && codec === 'avc',
  };
}

async function thumbs({ blob, count, height }) {
  const { video } = await openVideo(blob);
  const { width: vw, height: vh } = await sizeOf(video);
  const [duration, first] = await Promise.all([video.computeDuration(), video.getFirstTimestamp()]);
  const width = Math.max(1, Math.round((height * vw) / vh));
  const times = Array.from({ length: count }, (_, i) => Math.max(first, ((i + 0.5) / count) * duration));
  let i = 0;
  for await (const sample of new VideoSampleSink(video).samplesAtTimestamps(times)) {
    if (sample) {
      const canvas = new OffscreenCanvas(width, height);
      sample.draw(canvas.getContext('2d'), 0, 0, width, height);
      sample.close();
      const bitmap = canvas.transferToImageBitmap();
      postMessage({ type: 'thumb', index: i, bitmap }, [bitmap]);
    }
    i += 1;
  }
}

/* ---------- 按剪辑设置逐帧出图 ---------- */

const REVERSE_BUDGET = 192 * 1024 * 1024; // 倒放时一次最多留在内存里的画面

/**
 * 依次把成品的每一帧画到 ctx 上。
 * 产出 true 表示画面和上一帧完全一样。
 */
async function* playFrames(video, ctx, project, plan) {
  const { width: w, height: h } = ctx.canvas;
  const source = await sizeOf(video);
  const first = await video.getFirstTimestamp();
  const sink = new VideoSampleSink(video);
  const put = (sample, clip) => paint(ctx, (c, ...box) => sample.draw(c, ...box), source, project, clip);

  // 同方向、同片段的连续帧一起解码
  const runs = [];
  for (const f of plan) {
    const run = runs.at(-1);
    if (run && run.clip === f.clip && run.dir === f.dir) run.times.push(Math.max(first, f.time));
    else runs.push({ clip: f.clip, dir: f.dir, times: [Math.max(first, f.time)] });
  }

  for (const { clip, dir, times } of runs) {
    if (dir > 0) {
      let last = null;
      for await (const sample of sink.samplesAtTimestamps(times)) {
        const same = last !== null && (!sample || sample.timestamp === last);
        if (sample && !same) {
          put(sample, clip);
          last = sample.timestamp;
        }
        sample?.close();
        yield same;
      }
    } else {
      // 视频只能顺着解码，所以倒放要分批：每批顺着解开、存下，再反着取
      const batch = Math.max(6, Math.floor(REVERSE_BUDGET / (w * h * 4)));
      let shown = null;
      for (let at = 0; at < times.length; at += batch) {
        const part = times.slice(at, at + batch).reverse();
        const held = [];
        let last = null;
        for await (const sample of sink.samplesAtTimestamps(part)) {
          if (sample && sample.timestamp !== last) {
            put(sample, clip);
            last = sample.timestamp;
            held.push(ctx.getImageData(0, 0, w, h));
          } else if (held.length) {
            held.push(held.at(-1));
          }
          sample?.close();
        }
        for (const image of held.reverse()) {
          const same = image === shown;
          if (!same) ctx.putImageData(image, 0, 0);
          shown = image;
          yield same;
        }
      }
    }
  }
}

/**
 * 反复试尺寸，直到文件不超过 cap 字节。没有上限时只做一遍。
 * attempt 返回 { blob, bytes }，中途发现明显超标时 blob 为空、bytes 是预估值。
 */
async function fitSize(cap, start, attempt) {
  let best = null;
  let tooBig = Infinity;
  let settings = start;
  for (let pass = 1; pass <= 7; pass += 1) {
    const out = await attempt(settings, pass);
    if (!cap) return out;
    if (out.blob && out.bytes <= cap) {
      if (!best || out.bytes > best.bytes) best = out;
      const bigger = Math.min(start.side, tooBig * 0.96, settings.side * Math.sqrt((cap * 0.93) / out.bytes));
      if (out.bytes > cap * 0.78 || bigger < settings.side * 1.06) break;
      settings = { ...settings, side: Math.floor(bigger) };
    } else {
      tooBig = Math.min(tooBig, settings.side);
      const ratio = cap / out.bytes;
      settings = { ...settings, ...settings.lighter?.(ratio, settings) };
      settings.side = Math.floor(settings.side * Math.min(0.94, Math.sqrt(ratio) * 0.97));
      if (best && settings.side <= best.side) break;
      if (settings.side < 64) break;
    }
  }
  if (!best) throw new Error('CANNOT_FIT');
  return best;
}

/** 按已写出的部分估算整个文件。第一帧总是最大的，单独算。 */
function projected(bytes, firstBytes, done, total) {
  return done < 2 ? bytes : firstBytes + ((bytes - firstBytes) / (done - 1)) * (total - 1);
}

/* ---------- GIF ---------- */

// 8×8 有序抖动。图案固定在像素位置上，静止区域不会闪烁。
const BAYER = (() => {
  let m = [[0]];
  for (let n = 1; n < 8; n *= 2) {
    m = Array.from({ length: n * 2 }, (_, y) => Array.from({ length: n * 2 }, (_, x) =>
      4 * m[y % n][x % n] + [[0, 2], [3, 1]][y < n ? 0 : 1][x < n ? 0 : 1]));
  }
  return Float32Array.from(m.flat(), (v) => (v + 0.5) / 64 - 0.5);
})();

async function toGif({ blob, project, maxSide, delay, colors, dither, tolerance, cap }) {
  const { video } = await openVideo(blob);
  const source = await sizeOf(video);
  const start = {
    side: Math.min(maxSide, Math.max(...frameSize(project, source.width, source.height))),
    delay,
    colors,
    tolerance,
    // 差得远时先降帧率和颜色，画面就不用缩得太小
    lighter: (ratio, s) => (ratio < 0.45 ? { delay: Math.max(s.delay, 10), colors: 128, tolerance: Math.max(s.tolerance, 8) } : {}),
  };
  return fitSize(cap, start, (s, pass) => encodeGif(video, source, project, { ...s, dither, cap }, pass));
}

async function encodeGif(video, source, project, { side, delay, colors, dither, tolerance, cap }, pass) {
  const [w, h] = frameSize(project, source.width, source.height, side);
  const plan = planFrames(project, delay / 100); // GIF 的帧间隔只能是 1/100 秒的整数倍
  const total = plan.length;
  const ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  const gif = GIFEncoder();

  const size = w * h;
  const shown = new Uint8Array(size * 3); // 画面上当前显示的颜色，只在像素被重写时更新
  const changedAt = new Uint32Array(size);
  const packed = new Uint8Array(size * 4);
  let pending = null;
  let written = 0;
  let firstBytes = 0;
  let done = 0;

  const flush = () => {
    if (!pending) return;
    gif.writeFrame(pending.index, w, h, {
      palette: pending.palette,
      delay: pending.ticks * delay * 10,
      transparent: true,
      transparentIndex: pending.palette.length - 1,
      dispose: 1,
      repeat: 0,
    });
    written += 1;
    if (written === 1) firstBytes = gif.bytesView().length;
    pending = null;
  };

  for await (const same of playFrames(video, ctx, project, plan)) {
    done += 1;
    if (same && pending) {
      pending.ticks += 1;
      continue;
    }
    const rgba = ctx.getImageData(0, 0, w, h).data;

    // 只记录变化的像素，其余留透明，体积会小很多。
    let n = 0;
    for (let i = 0, p = 0, q = 0; i < size; i += 1, p += 4, q += 3) {
      const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
      if (pending || written) {
        const dr = r - shown[q], dg = g - shown[q + 1], db = b - shown[q + 2];
        if (dr <= tolerance && dr >= -tolerance && dg <= tolerance && dg >= -tolerance
          && db <= tolerance && db >= -tolerance) continue;
      }
      shown[q] = r; shown[q + 1] = g; shown[q + 2] = b;
      changedAt[n] = i;
      const o = n * 4;
      packed[o] = r; packed[o + 1] = g; packed[o + 2] = b; packed[o + 3] = 255;
      n += 1;
    }
    if (n === 0) {
      pending.ticks += 1;
      progress(done, total, pass);
      continue;
    }

    const pixels = packed.slice(0, n * 4);
    const palette = quantize(pixels, colors - 1, { format: 'rgb565' });
    if (dither) {
      const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
      for (let k = 0, o = 0; k < n; k += 1, o += 4) {
        const at = changedAt[k];
        const d = BAYER[(((at / w) | 0) & 7) * 8 + ((at % w) & 7)] * dither;
        pixels[o] = clamp(pixels[o] + d);
        pixels[o + 1] = clamp(pixels[o + 1] + d);
        pixels[o + 2] = clamp(pixels[o + 2] + d);
      }
    }
    const mapped = applyPalette(pixels, palette, 'rgb565');
    const transparent = palette.length;
    palette.push([0, 0, 0]);
    const index = new Uint8Array(size).fill(transparent);
    for (let k = 0; k < n; k += 1) index[changedAt[k]] = mapped[k];

    flush();
    pending = { index, palette, ticks: 1 };
    progress(done, total, pass);
    if (cap && done > Math.max(6, total * 0.2)) {
      const guess = projected(gif.bytesView().length, firstBytes, done - 1, total);
      if (guess > cap * 1.25) return { bytes: guess };
    }
  }
  flush();
  if (!written) throw new Error('EMPTY');
  gif.finish();
  const out = new Blob([gif.bytes()], { type: 'image/gif' });
  return { blob: out, bytes: out.size, side, width: w, height: h, frames: written };
}

/* ---------- 动态 WebP ---------- */

async function toWebp({ blob, project, maxSide, delay, webp, tolerance, cap }) {
  const { video } = await openVideo(blob);
  const source = await sizeOf(video);
  const start = {
    side: Math.min(maxSide, Math.max(...frameSize(project, source.width, source.height))),
    delay,
    quality: webp,
    lighter: (ratio, s) => ({ quality: Math.max(0.45, s.quality - 0.15), ...(ratio < 0.35 ? { delay: Math.max(s.delay, 8) } : {}) }),
  };
  return fitSize(cap, start, (s, pass) => encodeWebp(video, source, project, { ...s, tolerance, cap }, pass));
}

async function encodeWebp(video, source, project, { side, delay, quality, tolerance, cap }, pass) {
  const [w, h] = frameSize(project, source.width, source.height, side);
  const plan = planFrames(project, delay / 100);
  const total = plan.length;
  const ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  const file = new WebPAnimation(w, h);
  let shown = null;
  let pending = null;
  let firstBytes = 0;
  let done = 0;

  const flush = async () => {
    if (!pending) return;
    await file.add(pending.blob, { ...pending.box, ms: pending.ticks * delay * 10 });
    if (file.count === 1) firstBytes = file.size;
    pending = null;
  };

  for await (const same of playFrames(video, ctx, project, plan)) {
    done += 1;
    if (same && pending) {
      pending.ticks += 1;
      continue;
    }
    const { data } = ctx.getImageData(0, 0, w, h);
    const box = changedBox(data, shown, w, h, tolerance);
    if (!box) {
      pending.ticks += 1;
      progress(done, total, pass);
      continue;
    }
    // 只编码变化的那一块
    const part = new OffscreenCanvas(box.width, box.height);
    part.getContext('2d').drawImage(ctx.canvas, -box.x, -box.y);
    const image = await part.convertToBlob({ type: 'image/webp', quality });
    if (image.type !== 'image/webp') throw new Error('NO_WEBP');
    shown ??= new Uint8ClampedArray(data.length);
    for (let y = box.y; y < box.y + box.height; y += 1) {
      const from = (y * w + box.x) * 4;
      shown.set(data.subarray(from, from + box.width * 4), from);
    }
    await flush();
    pending = { blob: image, box, ticks: 1 };
    progress(done, total, pass);
    if (cap && done > Math.max(6, total * 0.2)) {
      const guess = projected(file.size, firstBytes, done - 1, total);
      if (guess > cap * 1.25) return { bytes: guess };
    }
  }
  await flush();
  if (!file.count) throw new Error('EMPTY');
  const out = file.blob();
  return { blob: out, bytes: out.size, side, width: w, height: h, frames: file.count };
}

/** 和已显示画面相比，变化区域的外框。起点取偶数，这是格式的要求。 */
function changedBox(data, shown, w, h, tolerance) {
  if (!shown) return { x: 0, y: 0, width: w, height: h };
  let left = w, right = -1, top = h, bottom = -1;
  for (let y = 0, p = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1, p += 4) {
      if (Math.abs(data[p] - shown[p]) > tolerance || Math.abs(data[p + 1] - shown[p + 1]) > tolerance
        || Math.abs(data[p + 2] - shown[p + 2]) > tolerance) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        bottom = y;
      }
    }
  }
  if (right < 0) return null;
  left -= left % 2;
  top -= top % 2;
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

/* ---------- MP4 ---------- */

async function toMp4({ blob, project, mute, maxSide, cap }) {
  const { input, video, audio } = await openVideo(blob);
  const source = await sizeOf(video);
  const duration = await video.computeDuration();
  const [w, h] = frameSize(project, source.width, source.height, maxSide).map(even);

  // 只缩小或去声音时，能不重新编码就不重新编码
  if (isUntouched(project, duration) && !cap) {
    const output = mp4Output();
    const resized = w !== source.width || h !== source.height;
    const conversion = await Conversion.init({
      input,
      output,
      tracks: 'primary',
      showWarnings: false,
      video: { codec: 'avc', ...(resized ? { width: w, height: h, fit: 'fill', quality: QUALITY_HIGH } : {}) },
      audio: mute ? { discard: true } : {},
    });
    if (!conversion.isValid) throw new Error('CANNOT_ENCODE');
    conversion.onProgress = (p) => progress(Math.round(p * 100), 100);
    await conversion.execute();
    return { blob: mp4Blob(output), width: w, height: h };
  }

  const { averagePacketRate } = await video.computePacketStats(120);
  const fps = Math.min(60, Math.max(1, averagePacketRate || 30));
  const plan = planFrames(project, 1 / fps);
  const seconds = plan.length / fps;
  const withAudio = audio && !mute;
  const encode = async (width, height, bitrate, pass) => {
    const output = mp4Output();
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: project.dir !== 'forward' });
    const frames = new CanvasSource(canvas, { codec: 'avc', ...(bitrate ? { bitrate } : { quality: QUALITY_HIGH }) });
    output.addVideoTrack(frames, { frameRate: fps });
    let sound = null;
    if (withAudio) {
      const codec = await getFirstEncodableAudioCodec(['aac', 'opus'], {
        numberOfChannels: await audio.getNumberOfChannels(),
        sampleRate: await audio.getSampleRate(),
      });
      if (!codec || !(await audio.canDecode())) throw new Error('AUDIO_UNSUPPORTED');
      sound = new AudioSampleSource({ codec, ...(cap ? { bitrate: 96_000 } : { quality: QUALITY_HIGH }) });
      output.addAudioTrack(sound);
    }
    await output.start();
    const writeVideo = async () => {
      let i = 0;
      for await (const same of playFrames(video, ctx, project, plan)) { // eslint-disable-line no-unused-vars
        await frames.add(i / fps, 1 / fps);
        i += 1;
        progress(i, plan.length, pass);
      }
      if (!i) throw new Error('EMPTY');
      frames.close();
    };
    await Promise.all([writeVideo(), sound && writeAudio(audio, sound, project, seconds)]);
    await output.finalize();
    return mp4Blob(output);
  };

  if (!cap) return { blob: await encode(w, h, null, 1), width: w, height: h };

  // 有大小上限：按时长算码率，码率太低时顺便缩小画面，免得糊成一片
  let budget = cap * 0.93;
  for (let pass = 1; pass <= 4; pass += 1) {
    const bitrate = Math.min(12_000_000, (budget * 8) / seconds - (withAudio ? 100_000 : 0));
    if (bitrate < 40_000) break;
    const k = Math.min(1, Math.sqrt(bitrate / (fps * 0.055) / (w * h)));
    const [ww, hh] = [even(w * k), even(h * k)];
    if (Math.max(ww, hh) < 96) break;
    const out = await encode(ww, hh, Math.round(bitrate), pass);
    if (out.size <= cap) return { blob: out, width: ww, height: hh };
    budget *= (cap / out.size) * 0.93;
  }
  throw new Error('CANNOT_FIT');
}

/* ---------- 声音 ---------- */

/** 依次取出各片段的声音，时间从片段开头算起。 */
async function* clipAudio(audio, { clips }) {
  const sink = new AudioSampleSink(audio);
  let offset = 0;
  for (const { start, end } of clips) {
    for await (const sample of sink.samples(start, end)) {
      const rate = sample.sampleRate;
      const head = Math.max(0, Math.round((start - sample.timestamp) * rate));
      const tail = Math.min(sample.numberOfFrames, Math.round((end - sample.timestamp) * rate));
      if (tail > head) {
        const part = sample.trim(head, tail);
        yield { part, at: offset + Math.max(0, part.timestamp - start) };
        part.close();
      }
      sample.close();
    }
    offset += end - start;
  }
}

async function writeAudio(audio, target, project, seconds) {
  if (project.speed === 1 && project.dir === 'forward') {
    for await (const { part, at } of clipAudio(audio, project)) {
      part.setTimestamp(at);
      await target.add(part);
    }
    target.close();
    return;
  }

  // 变速和倒放要拿到完整波形才能处理
  const rate = await audio.getSampleRate();
  const count = await audio.getNumberOfChannels();
  const length = Math.round(totalSeconds({ ...project, speed: 1, dir: 'forward' }) * rate);
  let wave = Array.from({ length: count }, () => new Float32Array(length));
  for await (const { part, at } of clipAudio(audio, project)) {
    const from = Math.round(at * rate);
    const frameCount = Math.min(part.numberOfFrames, length - from);
    if (frameCount <= 0) continue;
    for (let c = 0; c < count; c += 1) {
      part.copyTo(wave[c].subarray(from, from + frameCount), { planeIndex: c, format: 'f32-planar', frameCount });
    }
  }
  wave = stretch(wave, project.speed, rate);
  if (project.dir !== 'forward') {
    wave = wave.map((c) => {
      const back = c.slice().reverse();
      if (project.dir === 'reverse') return back;
      const both = new Float32Array(c.length * 2);
      both.set(c);
      both.set(back, c.length);
      return both;
    });
  }
  const frames = Math.min(wave[0].length, Math.round(seconds * rate));
  for (let at = 0; at < frames; at += rate) {
    const n = Math.min(rate, frames - at);
    const data = new Float32Array(n * count);
    wave.forEach((c, k) => data.set(c.subarray(at, at + n), k * n));
    const sample = new AudioSample({ data, format: 'f32-planar', numberOfChannels: count, sampleRate: rate, timestamp: at / rate });
    await target.add(sample);
    sample.close();
  }
  target.close();
}

/* ---------- 单帧图片 ---------- */

async function still({ blob, project, time, clip }) {
  const { video } = await openVideo(blob);
  const source = await sizeOf(video);
  const [w, h] = frameSize(project, source.width, source.height);
  const canvas = new OffscreenCanvas(w, h);
  const sample = await new VideoSampleSink(video).getSample(Math.max(await video.getFirstTimestamp(), time));
  if (!sample) throw new Error('EMPTY');
  paint(canvas.getContext('2d'), (c, ...box) => sample.draw(c, ...box), source, project, clip);
  sample.close();
  return { blob: await canvas.convertToBlob({ type: 'image/png' }), width: w, height: h };
}

/* ---------- 上传的 GIF 或动态 WebP 先转成视频，后面共用一套流程 ---------- */

async function fromImage({ blob, type }) {
  if (typeof ImageDecoder === 'undefined') throw new Error('NO_GIF_DECODER');
  const decoder = new ImageDecoder({ data: await blob.arrayBuffer(), type });
  await decoder.tracks.ready;
  await decoder.completed;
  const count = decoder.tracks.selectedTrack.frameCount;
  if (type !== 'image/gif' && count < 2) throw new Error('STILL_IMAGE');
  let canvas, ctx, source, output;
  let time = 0;
  let transparent = false;
  for (let i = 0; i < count; i += 1) {
    const { image } = await decoder.decode({ frameIndex: i });
    if (!canvas) {
      canvas = new OffscreenCanvas(even(image.displayWidth), even(image.displayHeight));
      ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      for (let p = 3; p < data.length && !transparent; p += 4) transparent = data[p] < 128;
      source = new CanvasSource(canvas, { codec: 'avc', quality: QUALITY_VERY_HIGH });
      output = mp4Output();
      output.addVideoTrack(source);
      await output.start();
    }
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    // 浏览器把 10 毫秒及以下的间隔按 100 毫秒播放，这里保持一致。
    const seconds = image.duration > 10_000 ? image.duration / 1e6 : 0.1;
    image.close();
    await source.add(time, seconds);
    time += seconds;
    progress(i + 1, count);
  }
  await output.finalize();
  return { blob: mp4Blob(output), transparent };
}

/* ---------- 内置示例 ---------- */

async function sample() {
  const { width, height, seconds, fps } = SCENE;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const source = new CanvasSource(canvas, { codec: 'avc', quality: QUALITY_VERY_HIGH });
  const output = mp4Output();
  output.addVideoTrack(source, { frameRate: fps });
  await output.start();
  const count = Math.round(seconds * fps);
  for (let i = 0; i < count; i += 1) {
    drawScene(ctx, i / fps);
    await source.add(i / fps, 1 / fps);
    progress(i + 1, count);
  }
  await output.finalize();
  return { blob: mp4Blob(output) };
}

const JOBS = { inspect, thumbs, toGif, toWebp, toMp4, still, fromImage, sample };

self.onmessage = async ({ data: { op, args } }) => {
  try {
    postMessage({ type: 'done', result: await JOBS[op](args) });
  } catch (err) {
    postMessage({ type: 'error', message: err?.message ?? String(err) });
  }
};
