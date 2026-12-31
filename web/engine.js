const MESSAGES = {
  UNREADABLE: '这个文件读不出来，可能不是视频，或者已经损坏。',
  NO_VIDEO: '文件里没有画面，换一个试试。',
  CANNOT_DECODE: '这个浏览器解不开该视频的编码。请用最新版 Chrome 或 Edge，或先转成 H.264 的 MP4。',
  CANNOT_ENCODE: '这个浏览器导不出 MP4，请用最新版 Chrome 或 Edge。',
  AUDIO_UNSUPPORTED: '这段声音处理不了。勾选「去掉声音」后再导出。',
  NO_GIF_DECODER: '这个浏览器读不了 GIF 的逐帧画面，请用最新版 Chrome 或 Edge。',
  EMPTY: '所选片段里没有画面，请重新剪辑。',
  NO_WEBP: '这个浏览器做不了动态 WebP，请改用 GIF，或换最新版 Chrome 或 Edge。',
  STILL_IMAGE: '这是一张不会动的图片，请选动图或视频。',
  CANNOT_FIT: '压不到这么小。把片段剪短一点，或把大小上限调高。',
};

/**
 * 在独立 Worker 里跑一个任务。
 * @param {string} op 任务名，对应 worker.js 里的 JOBS
 * @param {object} args 任务参数
 * @param {{signal?: AbortSignal, onProgress?: (done:number,total:number,pass:number)=>void, onThumb?: Function}} hooks
 */
export function run(op, args = {}, { signal, onProgress, onThumb } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    const finish = (settle, value) => {
      worker.terminate();
      signal?.removeEventListener('abort', onAbort);
      settle(value);
    };
    const onAbort = () => finish(reject, signal.reason);
    signal?.addEventListener('abort', onAbort);

    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') onProgress?.(data.done, data.total, data.pass);
      else if (data.type === 'thumb') onThumb?.(data.index, data.bitmap);
      else if (data.type === 'done') finish(resolve, data.result);
      else {
        console.error(`[${op}]`, data.message);
        finish(reject, new Error(MESSAGES[data.message] ?? `处理失败：${data.message}`));
      }
    };
    worker.onerror = (event) => {
      console.error(`[${op}]`, event.message);
      finish(reject, new Error('处理程序没能启动，请刷新页面再试。'));
    };
    worker.postMessage({ op, args });
  });
}

export const isAbort = (err) => err?.name === 'AbortError';
