// Keeps this device and the server the same. Everything the reader does is
// written to the device first; this pushes it later, whenever there's a connection.
//
// Local-only fields on an article:
//   status   'queued' (link waiting to be saved) | 'failed' | 'ready'
//   uploaded the server has its content
//   changed  timestamp of an archive/progress change not yet pushed
//   deleted  waiting to be deleted on the server
//   text, thumb  search text and preview, taken from the bundle
import { request } from './api.js';
import { capture, unpack } from './capture.js';
import * as store from './store.js';

let running = false;
let again = false;

// Resolves when finished. Throws ApiError with status 0 (offline) or 401 (signed out).
export async function sync(onChange) {
  if (running) {
    again = true;
    return;
  }
  running = true;
  try {
    do {
      again = false;
      await exclusive(() => pass(onChange));
    } while (again);
  } finally {
    running = false;
  }
}
// One tab at a time, where the browser supports locks (they need https or localhost).
const exclusive = (fn) => (navigator.locks ? navigator.locks.request('sync', fn) : fn());

const fetchLibrary = async () => (await request('GET', '/api/articles')).json();

async function pass(onChange) {
  // A different library id means the server started over: send it everything we have.
  const { id: libraryId } = await fetchLibrary();
  if (localStorage.library !== libraryId) {
    for (const { id } of await store.all()) await store.update(id, (a) => ({ ...a, uploaded: false }));
    localStorage.library = libraryId;
  }

  for (const article of await store.all()) {
    if (article.deleted) {
      if (article.uploaded) await request('DELETE', `/api/articles/${article.id}`);
      await store.remove(article.id);
    } else if (article.status === 'ready' && !article.uploaded) await upload(article);
    else if (article.changed) await pushState(article);
  }

  const { articles: remote } = await fetchLibrary();
  const remoteIds = new Set(remote.map((r) => r.id));
  const local = new Map((await store.all()).map((a) => [a.id, a]));
  for (const article of local.values()) {
    if (article.uploaded && !remoteIds.has(article.id)) await store.remove(article.id);
  }
  onChange();
  for (const r of remote.sort((a, b) => b.addedAt - a.addedAt)) {
    if (local.has(r.id)) {
      await store.update(r.id, (a) => (a.changed || a.deleted ? null : { ...a, archived: r.archived, progress: r.progress }));
      continue;
    }
    try {
      const bundle = await (await request('GET', `/api/articles/${r.id}/content`)).arrayBuffer();
      const { text, thumb } = unpack(bundle);
      await store.put({ ...r, status: 'ready', uploaded: true, text, thumb }, bundle);
    } catch (err) {
      if (err.status !== 404) throw err; // 404: deleted on another device just now
    }
    onChange();
  }

  const queued = (await store.all()).filter((a) => a.status === 'queued' && !a.deleted);
  for (const article of queued.sort((a, b) => a.addedAt - b.addedAt)) {
    try {
      const { meta, bundle } = await capture(article.url);
      const { text, thumb } = unpack(bundle);
      const saved = { ...article, ...meta, size: bundle.byteLength, status: 'ready', error: undefined, text, thumb };
      const current = await store.get(article.id);
      if (!current || current.deleted) continue; // removed while it was downloading
      await store.put(saved, bundle);
      onChange();
      await upload(saved);
    } catch (err) {
      if (err.status === 0 || err.status === 401) throw err;
      console.error(err);
      await store.update(article.id, (a) =>
        a.status === 'queued' ? { ...a, status: 'failed', error: err.status ? err.message : 'This page couldn’t be saved.' } : null);
    }
    onChange();
  }
}

async function upload(article) {
  await request('PUT', `/api/articles/${article.id}/content`, await store.content(article.id));
  const { text, thumb, ...meta } = article;
  await request('PUT', `/api/articles/${article.id}`, meta);
  await store.update(article.id, (a) => ({ ...a, uploaded: true, changed: a.changed === article.changed ? 0 : a.changed }));
}
async function pushState(article) {
  try {
    await request('PATCH', `/api/articles/${article.id}`, { archived: article.archived, progress: article.progress });
  } catch (err) {
    if (err.status !== 404) throw err;
  }
  await store.update(article.id, (a) => (a.changed === article.changed ? { ...a, changed: 0 } : null));
}
