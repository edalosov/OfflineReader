// On-device storage. "articles" holds what the list needs; "content" holds each
// article's bundle (text and images) so listing never loads the heavy part.
let opening;
function db() {
  return (opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('offline-reader', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('articles', { keyPath: 'id' });
      req.result.createObjectStore('content');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

async function run(mode, work) {
  const tx = (await db()).transaction(['articles', 'content'], mode);
  return new Promise((resolve, reject) => {
    let result;
    work(tx.objectStore('articles'), tx.objectStore('content'), (value) => (result = value));
    tx.oncomplete = () => resolve(result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

export const all = () =>
  run('readonly', (a, _c, done) => (a.getAll().onsuccess = (e) => done(e.target.result)));
export const get = (id) =>
  run('readonly', (a, _c, done) => (a.get(id).onsuccess = (e) => done(e.target.result)));
export const content = (id) =>
  run('readonly', (_a, c, done) => (c.get(id).onsuccess = (e) => done(e.target.result)));
export const put = (article, bundle) =>
  run('readwrite', (a, c) => {
    a.put(article);
    if (bundle) c.put(bundle, article.id);
  });
export const remove = (id) =>
  run('readwrite', (a, c) => {
    a.delete(id);
    c.delete(id);
  });
export const clear = () =>
  run('readwrite', (a, c) => {
    a.clear();
    c.clear();
  });
// Read-modify-write in one transaction. `fn` returns the changed article, or nothing to skip.
export const update = (id, fn) =>
  run('readwrite', (a, _c, done) => {
    a.get(id).onsuccess = (e) => {
      const next = e.target.result && fn(e.target.result);
      if (next) a.put(next);
      done(next);
    };
  });
