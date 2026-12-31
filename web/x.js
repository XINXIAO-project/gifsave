// X 链接识别、帖子查询和媒体下载。
const LINK = /(?<![\w.-])(?:https?:\/\/)?(?:www\.|mobile\.|m\.)?(?:x|twitter|fxtwitter|vxtwitter|fixupx|fixvx)\.com\/(?:i\/web|i|\w{1,20})\/status(?:es)?\/(\d{1,20})(?:\/(?:video|photo)\/(\d))?/i;
const SHORT = /https?:\/\/t\.co\/\w+/i;

/** 从任意文字里找出 X 帖子链接。 */
export function findPost(text) {
  const hit = LINK.exec(text ?? '');
  return hit ? { id: hit[1], position: hit[2] ? Number(hit[2]) : null } : null;
}

export const findShortLink = (text) => SHORT.exec(text ?? '')?.[0] ?? null;

function readMedia(list) {
  return (list ?? []).flatMap((m, i) => {
    if (m.type !== 'gif' && m.type !== 'video') return [];
    const variants = (m.formats ?? m.variants ?? [])
      .filter((f) => f.container === 'mp4' || f.content_type === 'video/mp4')
      .sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0))
      .map((f) => {
        const size = /\/(\d+)x(\d+)\//.exec(f.url);
        return { url: f.url, width: size ? +size[1] : m.width, height: size ? +size[2] : m.height };
      });
    if (!variants.length && m.url) variants.push({ url: m.url, width: m.width, height: m.height });
    if (!variants.length) return [];
    return [{ kind: m.type, position: i + 1, thumb: m.thumbnail_url, duration: m.duration || 0, variants }];
  });
}

function readPost(t) {
  if (!t || t.type === 'tombstone') return null; // 已删除或不可见的帖子只有占位信息
  return {
    id: t.id,
    url: t.url,
    author: t.author?.screen_name ?? 'x',
    text: (t.text ?? '').replace(/\s+/g, ' ').trim(),
    media: readMedia(t.media?.all),
    photos: (t.media?.photos ?? []).length,
    parentId: typeof t.replying_to_status === 'string' ? t.replying_to_status : null,
    quote: readPost(t.quote),
  };
}

export async function fetchPost(id, signal) {
  let res;
  try {
    res = await fetch(`https://api.fxtwitter.com/status/${id}`, { signal });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new Error('连不上解析服务。检查网络或代理后再试。');
  }
  const body = await res.json().catch(() => null);
  const post = readPost(body?.tweet);
  if (post) return post;
  if (res.status === 404) throw new Error('找不到这条帖子，可能已删除，或作者不公开。');
  if (res.status === 401) throw new Error('这条帖子不公开，读不到内容。');
  throw new Error(`解析服务暂时出错（${res.status}），稍后再试。`);
}

/** 下载媒体。必须不带来源页：X 的媒体服务器对外站 Referer 一律返回 403。 */
export async function download(url, { signal, onProgress }) {
  try {
    const res = await fetch(url, { signal, referrerPolicy: 'no-referrer' });
    if (!res.ok) throw new Error(String(res.status));
    const total = Number(res.headers.get('content-length')) || 0;
    const parts = [];
    let got = 0;
    for (const reader = res.body.getReader(); ;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      got += value.length;
      onProgress?.(got, total);
    }
    return new Blob(parts, { type: 'video/mp4' });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new Error('视频没下载下来。检查网络或代理后再试。');
  }
}
