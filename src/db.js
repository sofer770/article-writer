// IndexedDB פשוט: מאמרים + הגדרות
const DB_NAME = 'article-writer';
let dbp;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('articles')) {
        const s = db.createObjectStore('articles', { keyPath: 'id' });
        s.createIndex('date', 'date');
      }
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function tx(store, mode, fn) {
  return open().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(store, mode);
        const s = t.objectStore(store);
        let out;
        Promise.resolve(fn(s)).then((r) => (out = r));
        t.oncomplete = () => resolve(out);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const kvGet = (key) => tx('kv', 'readonly', (s) => reqP(s.get(key)));
export const kvSet = (key, val) => tx('kv', 'readwrite', (s) => { s.put(val, key); });
export const kvDel = (key) => tx('kv', 'readwrite', (s) => { s.delete(key); });

export const putArticle = (a) => tx('articles', 'readwrite', (s) => { s.put(a); });
export const getArticle = (id) => tx('articles', 'readonly', (s) => reqP(s.get(id)));
export const deleteArticle = (id) => tx('articles', 'readwrite', (s) => { s.delete(id); });
export async function allArticles() {
  const list = await tx('articles', 'readonly', (s) => reqP(s.getAll()));
  return list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}
