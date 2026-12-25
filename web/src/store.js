/** Lists and progress live in localStorage; looked-up words and made audio in IndexedDB, which can be rebuilt. */
const KEY = 'study-bee';

export function read() {
  return JSON.parse(localStorage.getItem(KEY)) ?? { nextId: 1, lists: [] };
}

/** Load, change and save in one go, so two tabs can't overwrite each other. */
export function change(fn) {
  const db = read();
  const result = fn(db);
  try {
    localStorage.setItem(KEY, JSON.stringify(db));
  } catch {
    throw new Error("Couldn't save. This browser's storage is full or turned off.");
  }
  return result;
}

let opening;
function open() {
  return opening ??= new Promise((ok, fail) => {
    const req = indexedDB.open('study-bee', 1);
    req.onupgradeneeded = () => ['words', 'clips'].forEach(s => req.result.createObjectStore(s));
    req.onsuccess = () => ok(req.result);
    req.onerror = req.onblocked = () => fail(req.error);
  });
}

// A failed cache only costs time, so errors here are never shown.
async function cache(store, mode, act) {
  try {
    const db = await open();
    return await new Promise((ok, fail) => {
      const req = act(db.transaction(store, mode).objectStore(store));
      req.onsuccess = () => ok(req.result);
      req.onerror = () => fail(req.error);
    });
  } catch { return undefined; }
}
export const cached = (store, key) => cache(store, 'readonly', s => s.get(key));
export const keep = (store, key, value) => cache(store, 'readwrite', s => s.put(value, key));
