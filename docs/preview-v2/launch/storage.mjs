import { ARCHIVE_PREFIX, KEEP_ARCHIVED, prunable } from './landing.mjs?v=202612043';

const archiveRange = () => IDBKeyRange.bound(ARCHIVE_PREFIX, ARCHIVE_PREFIX + '￿');
const done = transaction => new Promise((resolve, reject) => {
  transaction.oncomplete = () => resolve();
  transaction.onabort = () => reject(transaction.error);
  transaction.onerror = () => reject(transaction.error);
});

export function openDraftStore() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('cafe-brief-launch', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('draft');
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('草稿存储正被另一个窗口占用。'));
    request.onsuccess = () => resolve(request.result);
  });
}

export function loadDraft(db) {
  return new Promise((resolve, reject) => {
    const request = db.transaction('draft').objectStore('draft').get('current');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

// 写入当前草稿。若本机原有的当前草稿属于另一款商品，先把它移入「最近草稿」，避免开始新一款时丢失旧稿。
export function saveDraft(db, draft, expectedToken) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('draft', 'readwrite');
    const store = transaction.objectStore('draft');
    const read = store.get('current');
    let saved = false;
    let thrown = null;
    read.onsuccess = () => {
      const previous = read.result;
      if ((previous?.saveToken ?? null) !== expectedToken) return;
      try {
        if (previous?.photo && previous.productId !== draft.productId) {
          store.put(previous, ARCHIVE_PREFIX + previous.productId);
        }
        store.delete(ARCHIVE_PREFIX + draft.productId);
        store.put(draft, 'current');
        saved = true;
        const archived = store.getAll(archiveRange());
        archived.onsuccess = () => {
          for (const old of prunable(archived.result, KEEP_ARCHIVED)) store.delete(ARCHIVE_PREFIX + old.productId);
        };
      } catch (error) {
        // 写入同步抛错（无法克隆、事务已因配额中止等）：整笔回滚，原稿不变。
        thrown = error;
        saved = false;
        try { transaction.abort(); } catch { /* 事务已结束 */ }
      }
    };
    transaction.oncomplete = () => resolve(saved);
    // 配额不足时浏览器把 QuotaExceededError 放在 transaction.error；主动回滚时它为 null，改报同步抛出的错。
    transaction.onabort = () => reject(transaction.error ?? thrown);
  });
}

export function listDrafts(db) {
  return new Promise((resolve, reject) => {
    const entries = [];
    const request = db.transaction('draft').objectStore('draft').openCursor();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return resolve(entries);
      entries.push({ key: String(cursor.key), draft: cursor.value });
      cursor.continue();
    };
  });
}

export async function removeDraft(db, key) {
  const transaction = db.transaction('draft', 'readwrite');
  transaction.objectStore('draft').delete(key);
  await done(transaction);
}

// 撤销删除：原位置仍空则放回原处；当前草稿已被新的一款占用时，放进「最近草稿」。
export function putBackDraft(db, key, draft) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('draft', 'readwrite');
    const store = transaction.objectStore('draft');
    let target = key;
    if (key === 'current') {
      const read = store.get('current');
      read.onsuccess = () => {
        if (read.result && read.result.productId !== draft.productId) target = ARCHIVE_PREFIX + draft.productId;
        store.put(draft, target);
      };
    } else {
      store.put(draft, key);
    }
    transaction.oncomplete = () => resolve(target);
    transaction.onabort = () => reject(transaction.error);
  });
}

// ———— 进行中的 AI 场景图任务：只存请求编号与展示信息（不存图片），刷新/重开后凭它找回 ————
export const SCENE_JOB_KEY = 'cafe-brief:scene-job';
export const SCENE_JOB_TTL = 55 * 60_000; // 成图链接 60 分钟失效，提前 5 分钟放弃
const REQUEST_ID = /^[a-zA-Z0-9_-]{16,100}$/;

export function parsePendingScene(text, now = Date.now()) {
  let job;
  try { job = JSON.parse(text); } catch { return null; }
  if (!job || typeof job !== 'object' || !REQUEST_ID.test(job.requestId ?? '')) return null;
  if (typeof job.productId !== 'string' || !Number.isFinite(job.savedAt) || now - job.savedAt > SCENE_JOB_TTL || job.savedAt > now + 60_000) return null;
  return {
    requestId: job.requestId,
    productId: job.productId,
    style: String(job.style ?? '').slice(0, 24),
    label: String(job.label ?? '').slice(0, 24),
    detached: job.detached === true,
    phase: job.phase === 'done' ? 'done' : 'running',
    savedAt: job.savedAt,
  };
}

export function savePendingScene(job, store = globalThis.localStorage) {
  try { store.setItem(SCENE_JOB_KEY, JSON.stringify({ ...job, savedAt: job.savedAt ?? Date.now() })); return true; } catch { return false; }
}

export function loadPendingScene(store = globalThis.localStorage, now = Date.now()) {
  let text = null;
  try { text = store.getItem(SCENE_JOB_KEY); } catch { return null; }
  if (text == null) return null;
  const job = parsePendingScene(text, now);
  if (!job) clearPendingScene(undefined, store);
  return job;
}

// 只清掉指定任务，避免旧回调误删新任务的记录；不传编号则无条件清除。
export function clearPendingScene(requestId, store = globalThis.localStorage) {
  try {
    if (requestId) {
      let raw = null;
      try { raw = JSON.parse(store.getItem(SCENE_JOB_KEY) ?? 'null'); } catch { /* 损坏的记录直接清掉 */ }
      if (raw && raw.requestId !== requestId) return;
    }
    store.removeItem(SCENE_JOB_KEY);
  } catch { /* 无本机存储时无需清理。 */ }
}
