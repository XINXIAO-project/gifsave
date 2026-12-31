// 最近打开的素材和剪辑进度，存在浏览器自带的 IndexedDB 里，不离开这台设备。
const MAX_ITEMS = 12;
const MAX_ONE = 80 * 1024 * 1024; // 单个太大的不留底
const MAX_ALL = 400 * 1024 * 1024;

let opening = null;

function open() {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('zoumadeng', 1); // 旧的内部标识，用户看不到；改掉会读不到已存的记录
    req.onupgradeneeded = () => {
      req.result.createObjectStore('items', { keyPath: 'key' }); // 封面、名称、剪辑设置
      req.result.createObjectStore('files'); // 素材本体，只在重新打开时读取
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return opening;
}

async function work(mode, job) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['items', 'files'], mode);
    let result;
    tx.oncomplete = () => resolve(result?.result ?? result);
    tx.onerror = tx.onabort = () => reject(tx.error);
    result = job(tx.objectStore('items'), tx.objectStore('files'));
  });
}

export async function list() {
  const items = await work('readonly', (s) => s.getAll());
  return items.sort((a, b) => b.at - a.at);
}

export const file = (key) => work('readonly', (_, files) => files.get(key));

export async function put(item, blob) {
  if (blob.size > MAX_ONE) return;
  await work('readwrite', (items, files) => {
    items.put({ ...item, size: blob.size });
    files.put(blob, item.key);
  });
  // 超出数量或总大小时，从最旧的开始清
  let kept = 0;
  const old = (await list()).filter((it, i) => {
    kept += it.size;
    return i >= MAX_ITEMS || (i > 0 && kept > MAX_ALL);
  });
  if (old.length) await remove(...old.map((it) => it.key));
}

/** 只更新已有条目的部分字段。 */
export function patch(key, fields) {
  return work('readwrite', (items) => {
    const req = items.get(key);
    req.onsuccess = () => req.result && items.put({ ...req.result, ...fields });
  });
}

export const remove = (...keys) => work('readwrite', (items, files) => {
  for (const key of keys) {
    items.delete(key);
    files.delete(key);
  }
});

export const clear = () => work('readwrite', (items, files) => {
  items.clear();
  files.clear();
});
