// Keeps this device and the server the same. Everything the reader does is
// written to the device first; this pushes it later, whenever there's a connection.
//
// Local-only fields on an article:
//   status   'queued' (link waiting to be saved) | 'failed' | 'ready'
//   uploaded the server has its content
//   changed  timestamp of an archive/progress change not yet pushed
//   deleted  waiting to be deleted on the server
//   sent         what the reader handed over (bookmark or paste), until it is saved
//   text, thumb, needsTranscript  taken from the bundle
// "version" goes up when the content changes, so other devices know to fetch it again.
import { downloadContent, request, uploadContent } from './api.js';
import { capture, summary } from './capture.js';
import { mergeHighlights, needsNotion } from './highlights.js';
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

const fetchLibrary = async () => (await request('GET', 'articles')).json();

async function pass(onChange) {
  // A different library id means the server started over: send it everything we have.
  const { id: libraryId } = await fetchLibrary();
  if (localStorage.library !== libraryId) {
    for (const { id } of await store.all()) await store.update(id, (a) => ({ ...a, uploaded: false }));
    localStorage.library = libraryId;
  }

  for (const article of await store.all()) {
    if (article.deleted) {
      if (article.uploaded) await request('DELETE', `articles/${article.id}`);
      await store.remove(article.id);
    } else if (article.status === 'ready' && !article.uploaded) await upload(article);
    else if (article.changed) await pushState(article);
  }

  const { articles: remote, notion } = await fetchLibrary();
  localStorage.notion = notion ? 'on' : 'off';
  const remoteIds = new Set(remote.map((r) => r.id));
  const local = new Map((await store.all()).map((a) => [a.id, a]));
  for (const article of local.values()) {
    if (article.uploaded && !remoteIds.has(article.id)) await store.remove(article.id);
  }
  onChange();
  for (const r of remote.sort((a, b) => b.addedAt - a.addedAt)) {
    const mine = local.get(r.id);
    if (mine && !(mine.uploaded && (r.version || 0) > (mine.version || 0))) {
      await store.update(r.id, (a) => (a.changed || a.deleted ? null : { ...a, archived: r.archived, progress: r.progress, read: r.read, theme: r.theme, year: a.year ?? r.year, highlights: mergeHighlights(a.highlights, r.highlights) }));
      continue;
    }
    try {
      const bundle = await downloadContent(r.id, r.size);
      const fresh = { ...r, status: 'ready', uploaded: true, ...summary(bundle) };
      const now = await store.get(r.id);
      if (now?.deleted) continue;
      if (now?.changed) Object.assign(fresh, { changed: now.changed, archived: now.archived, progress: now.progress, read: now.read, theme: now.theme });
      fresh.highlights = mergeHighlights(now?.highlights, r.highlights);
      await store.put(fresh, bundle);
    } catch (err) {
      if (err.status !== 404) throw err; // 404: deleted on another device just now
    }
    onChange();
  }

  if (notion) await sendToNotion();

  const queued = (await store.all()).filter((a) => a.status === 'queued' && !a.deleted);
  for (const article of queued.sort((a, b) => a.addedAt - b.addedAt)) {
    try {
      const { meta, bundle } = await capture(article.url, article.sent);
      const saved = { ...article, ...meta, size: bundle.byteLength, status: 'ready', error: undefined, sent: undefined, ...summary(bundle) };
      if (article.uploaded) Object.assign(saved, { uploaded: false, version: (article.version || 0) + 1 }); // replaces an earlier copy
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

// The server talks to Notion; this only says which articles have something new.
async function sendToNotion() {
  let problem = '';
  for (const article of await store.all()) {
    if (article.deleted || !article.uploaded || article.changed || !needsNotion(article.highlights)) continue;
    try {
      const result = await (await request('POST', `articles/${article.id}/notion`)).json();
      await store.update(article.id, (a) => ({ ...a, year: a.year ?? result.year, highlights: mergeHighlights(a.highlights, result.highlights) }));
      problem = result.problem || '';
    } catch (err) {
      if (err.status === 0 || err.status === 401) throw err;
      problem = err.message;
    }
    if (problem) break; // it would be the same for the others
  }
  localStorage.notionProblem = problem;
}

async function upload(article) {
  await uploadContent(article.id, await store.content(article.id));
  const { text, thumb, ...meta } = article;
  await request('PUT', `articles/${article.id}`, meta);
  await store.update(article.id, (a) => ({
    ...a,
    uploaded: a.version === article.version, // false if the content changed again meanwhile
    changed: a.changed === article.changed ? 0 : a.changed,
  }));
}
async function pushState(article) {
  try {
    await request('PATCH', `articles/${article.id}`, { archived: article.archived, progress: article.progress, read: Boolean(article.read), theme: article.theme || '', highlights: article.highlights });
  } catch (err) {
    if (err.status !== 404) throw err;
  }
  await store.update(article.id, (a) => (a.changed === article.changed ? { ...a, changed: 0 } : null));
}
