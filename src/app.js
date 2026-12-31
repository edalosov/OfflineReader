import { request } from './api.js';
import { titleParts } from './author.js';
import { bookmarkLink, readSent } from './bookmark.js';
import { edit, summary, unpack, withTranscript } from './capture.js';
import { liveHighlights } from './highlights.js';
import { drawHighlights, highlightFrom, selectedRange } from './marker.js';
import { closePaste, openPaste, pasteInUse, setUpPaste } from './paste.js';
import * as store from './store.js';
import { sync } from './sync.js';
import { OTHER, THEMES, themeOf } from './themes.js';
import { videoId, watchUrl } from './youtube.js';

const $ = (id) => document.getElementById(id);
function h(tag, props = {}, ...children) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children.filter((c) => c != null));
  return el;
}

// "Title by Author", with the author in regular weight
function titleWithAuthor(article) {
  const { title, author } = titleParts(article);
  return author ? [title, h('span', { className: 'author', textContent: ` by ${author}` })] : [title];
}

let tab = 'saved';
let theme = ''; // '' shows every theme
let articles = [];
let signedOut = false;
let offline = false;
let problem = ''; // what the server says is wrong, such as unfinished setup
let syncing = false;
let open = null; // { id, urls } while reading

// ---------- syncing ----------

async function runSync() {
  if (signedOut) return;
  syncing = true;
  renderStatus();
  try {
    await sync(refresh);
    offline = false;
    problem = '';
  } catch (err) {
    if (err.status === 401) {
      signedOut = true;
      showView();
    } else {
      offline = !err.status;
      problem = err.status ? err.message : '';
      if (err.status !== 0) console.error(err);
    }
  }
  syncing = false;
  await refresh();
}
async function refresh() {
  articles = (await store.all()).filter((a) => !a.deleted).sort((a, b) => b.addedAt - a.addedAt);
  renderList();
  renderStatus();
  if (open) renderHighlights();
}
async function change(id, fields) {
  await store.update(id, (a) => ({ ...a, ...fields, changed: Date.now() }));
  await refresh();
  runSync();
}

// ---------- adding ----------

function findUrl(text) {
  const match = /https?:\/\/\S+/i.exec(text)?.[0] || text.trim();
  try {
    const url = new URL(/^https?:/i.test(match) ? match : `https://${match}`);
    if (!url.hostname.includes('.') && url.hostname !== 'localhost') return null;
    for (const key of [...url.searchParams.keys()]) {
      if (/^utm_|^(fbclid|gclid|mc_cid|mc_eid)$/.test(key)) url.searchParams.delete(key);
    }
    const video = videoId(url.href);
    return video ? watchUrl(video) : url.href;
  } catch {
    return null;
  }
}
async function add(text, sent) {
  const url = findUrl(text);
  if (!url) return say('That doesn’t look like a link.');
  const plain = (u) => u.split('#')[0].replace(/\/$/, '');
  await refresh();
  const existing = articles.find((a) => a.url && plain(a.url) === plain(url));
  if (existing) {
    // Pasting replaces what was saved before, such as a cut-off article.
    if (sent?.pasted) return setTab(existing.archived ? 'archive' : 'saved'), retry(existing.id, sent);
    if (sent?.transcript && existing.needsTranscript) return addTranscript(existing.id, sent.transcript);
    if (existing.status === 'failed' || (sent && existing.status === 'queued')) return retry(existing.id, sent);
    say('Already saved.');
    setTab(existing.archived ? 'archive' : 'saved');
    return true;
  }
  return queue(url, sent, url.replace(/^https?:\/\/(www\.)?/, ''));
}
async function queue(url, sent, title) {
  await store.put({
    id: newId(), url, title, status: 'queued', sent,
    addedAt: Date.now(), archived: false, progress: 0,
  });
  setTab('saved');
  await refresh();
  navigator.storage?.persist?.(); // ask the browser not to clear the library when space is low
  runSync();
  return true;
}
// crypto.randomUUID only exists on https and localhost.
function newId() {
  const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
}
async function addTranscript(id, raw) {
  const updated = await withTranscript(await store.content(id), raw);
  if (!updated) return say('That doesn’t look like a transcript.');
  const { bundle, meta } = updated;
  const article = await store.get(id);
  await store.put({
    ...article, ...meta, ...summary(bundle), title: article.title, byline: article.byline, size: bundle.byteLength,
    version: (article.version || 0) + 1, uploaded: false,
  }, bundle);
  say('Transcript added.');
  await refresh();
  runSync();
  return true;
}
async function saveEdit({ id, url, html, title, author, year, excerpt }) {
  let result;
  try {
    result = await edit(await store.content(id), { html, title, author, url });
  } catch (err) {
    if (err.status === undefined) console.error(err);
    return say(err.status === 0 ? 'You’re offline, so the new pictures can’t be fetched. Try again later.' : err.message);
  }
  const article = await store.get(id);
  const site = url === article.url ? article.site : url ? new URL(url).hostname.replace(/^www\./, '') : '';
  await store.put({
    ...article, url, site, title, byline: author, year: year ?? (article.year ? '' : article.year), excerpt, edited: true, words: result.words, ...summary(result.bundle),
    size: result.bundle.byteLength, version: (article.version || 0) + 1, uploaded: false,
  }, result.bundle);
  location.hash = `#/read/${id}`;
  say('Changes saved.');
  runSync();
}
async function retry(id, sent) {
  await store.update(id, (a) => ({ ...a, sent: sent || a.sent, status: 'queued', error: undefined }));
  await refresh();
  runSync();
  return true;
}

// ---------- removing, with undo ----------

async function remove(id) {
  // Kept on this device until the undo time is over, then marked for deletion everywhere.
  const article = articles.find((a) => a.id === id);
  await store.update(id, (a) => ({ ...a, deleted: true }));
  await refresh();
  const timer = setTimeout(runSync, 6000);
  say(`Deleted “${article.title.slice(0, 40)}”`, 'Undo', async () => {
    clearTimeout(timer);
    await store.update(id, (a) => ({ ...a, deleted: false }));
    await refresh();
  });
}

// ---------- list ----------

function setTab(next) {
  tab = next;
  theme = '';
  for (const button of document.querySelectorAll('[data-tab]')) {
    button.setAttribute('aria-pressed', button.dataset.tab === tab);
  }
  renderList();
}

function renderList() {
  const terms = $('search').value.toLowerCase().split(/\s+/).filter(Boolean);
  const inTab = articles.filter((a) => a.archived === (tab === 'archive'));
  renderThemes(inTab, terms.length > 0);
  const shown = articles.filter((a) => {
    if (!terms.length) return inTab.includes(a) && (!theme || (a.status === 'ready' && themeOf(a) === theme));
    const haystack = `${a.title} ${a.site || ''} ${a.byline || ''} ${a.text || ''}`.toLowerCase();
    return terms.every((t) => haystack.includes(t)); // search looks in both tabs and all themes
  });
  $('list').replaceChildren(...shown.map(row));
  $('empty').hidden = shown.length > 0;
  $('empty').textContent = terms.length ? 'Nothing matches that search.'
    : tab === 'archive' ? 'Articles you archive after reading are kept here.'
    : articles.length ? 'Everything is archived. Paste a link above to save something new.'
    : 'Paste a link above. The text and pictures are saved here, ready to read without a connection.';
}

const byName = (a, b) => (a === OTHER) - (b === OTHER) || a.localeCompare(b);
function renderThemes(inTab, searching) {
  const counts = new Map();
  for (const a of inTab) if (a.status === 'ready') counts.set(themeOf(a), (counts.get(themeOf(a)) || 0) + 1);
  if (theme && !counts.has(theme)) theme = '';
  $('themes').hidden = searching || counts.size === 0;
  const button = (value, label) => {
    const el = h('button', { textContent: label, onclick: () => { theme = value; renderList(); } });
    el.setAttribute('aria-pressed', value === theme);
    return el;
  };
  $('themes').replaceChildren(button('', 'All'),
    ...[...counts.keys()].sort(byName).map((t) => button(t, `${t} ${counts.get(t)}`)));
}

function themePicker(a) {
  const NEW = '\0new';
  const current = themeOf(a);
  const names = new Set([...THEMES, OTHER, ...articles.map((x) => x.theme).filter(Boolean)]);
  const select = h('select', {}, ...[...names].sort(byName).map((t) => h('option', { value: t, textContent: t })),
    h('option', { value: NEW, textContent: 'New theme…' }));
  select.value = current;
  select.setAttribute('aria-label', 'Theme');
  select.onchange = () => {
    let choice = select.value;
    if (choice === NEW) {
      const typed = (prompt('Name of the new theme') || '').trim().slice(0, 40);
      choice = [...names].find((t) => t.toLowerCase() === typed.toLowerCase()) || typed;
    }
    if (choice) change(a.id, { theme: choice });
    else select.value = current;
  };
  return select;
}

const readLabel = (a) => (a.read ? 'Mark as unread' : 'Mark as read');
function row(a) {
  const quotes = liveHighlights(a.highlights).length;
  const ready = a.status === 'ready';
  const minutes = Math.max(1, Math.round((a.words || 0) / 230));
  const left = a.progress > 0.02 && a.progress < 0.97 ? `${Math.max(1, Math.round(minutes * (1 - a.progress)))} min left` : `${minutes} min`;
  const details = ready
    ? [a.site, a.kind === 'pdf' ? 'PDF' : a.needsTranscript ? 'Video without transcript' : a.kind === 'video' ? `Video, ${left} read`.replace('left read', 'left') : left, quotes && `${quotes} highlight${quotes > 1 ? 's' : ''}`].filter(Boolean).join(' · ')
    : a.status === 'failed' ? a.error 
    : problem ? `Not saved yet: ${problem}`
    : offline ? 'Will be saved when you’re back online' : 'Saving…';
  const title = ready
    ? h('a', { href: `#/read/${a.id}` }, ...titleWithAuthor(a))
    : h('span', { textContent: a.title });
  const actions = h('div', { className: 'actions' },
    ready ? themePicker(a) : null,
    ready ? h('button', { textContent: a.archived ? 'Unarchive' : 'Archive', onclick: () => change(a.id, { archived: !a.archived }) }) : null,
    ready ? h('a', { textContent: 'Edit', href: `#/edit/${a.id}` }) : null,
    a.status === 'failed' ? h('button', { textContent: 'Try again', onclick: () => retry(a.id) }) : null,
    a.status === 'failed' ? h('a', { textContent: 'Paste the text', href: `#/paste/${a.id}` }) : null,
    a.status === 'failed' ? h('a', { textContent: 'Open original', href: a.url, target: '_blank', rel: 'noopener noreferrer' }) : null,
    h('button', { textContent: 'Delete', onclick: () => remove(a.id) }),
    // Shows the current state; clicking switches it.
    ready ? h('button', {
      className: 'toggle', textContent: a.read ? 'Read' : 'Unread', title: readLabel(a),
      ariaLabel: `${a.read ? 'Read' : 'Unread'}. ${readLabel(a)}`,
      onclick: () => change(a.id, { read: !a.read }),
    }) : null);
  return h('li', { className: `${a.status}${ready && a.read ? ' read' : ''}` },
    h('div', { className: 'body' },
      h('h2', {}, title),
      ready && a.excerpt ? h('p', { className: 'excerpt', textContent: a.excerpt }) : null,
      h('p', { className: 'details', textContent: details })),
    a.thumb ? h('img', { src: a.thumb, alt: '', width: 72, height: 72 }) : null,
    actions);
}

function renderStatus() {
  const ready = articles.filter((a) => a.status === 'ready');
  const mb = ready.reduce((sum, a) => sum + (a.size || 0), 0) / 1e6;
  const count = `${ready.length} on this device${ready.length ? `, ${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB` : ''}`;
  const state = signedOut ? 'signed out' : problem ? problem : offline ? 'offline' : syncing ? 'syncing…' : 'up to date';
  $('status').textContent = `${count} · ${state}`;
}

// ---------- reading ----------

async function openArticle(id) {
  closeArticle();
  const [article, bundle] = await Promise.all([store.get(id), store.content(id)]);
  if (!article || !bundle || article.deleted) {
    location.hash = '';
    return;
  }
  const { html, blobs } = unpack(bundle);
  const urls = blobs.map((b) => URL.createObjectURL(b));
  open = { id, urls, drawn: '' };
  document.title = article.title;
  $('mark-read').textContent = readLabel(article);
  $('edit').href = `#/edit/${id}`;
  $('original').hidden = !article.url;
  $('original').href = article.url;
  $('archive').textContent = article.archived ? 'Unarchive' : 'Archive';
  $('article-title').replaceChildren(...titleWithAuthor(article));
  $('article-meta').textContent = article.site || '';
  const body = $('article-body');
  $('transcript').hidden = !article.needsTranscript;
  $('transcript-link').href = article.url;
  if (article.kind === 'pdf') {
    body.replaceChildren(h('p', {}, h('a', { className: 'primary', href: urls[0], target: '_blank', textContent: 'Open PDF' })));
  } else {
    body.innerHTML = html; // cleaned by DOMPurify when it was captured
    for (const img of body.querySelectorAll('img[data-asset]')) img.src = urls[img.dataset.asset];
    for (const table of body.querySelectorAll('table')) {
      const wrap = h('div', { className: 'scroll' });
      table.replaceWith(wrap);
      wrap.append(table);
    }
  }
  await renderHighlights();
  if (open?.id !== id) return; // left meanwhile
  // Finished articles start again from the top.
  scrollTo(0, article.progress < 0.97 ? article.progress * scrollRange() : 0);
  updateProgress();
}
// ---------- highlights ----------

async function renderHighlights() {
  const { id } = open;
  const article = await store.get(id);
  if (open?.id !== id || !article) return;
  const list = liveHighlights(article.highlights);
  const key = list.map((x) => x.id).join();
  // Redrawing would drop a selection the reader is making, so only when something changed.
  if (open.drawn !== key && article.kind !== 'pdf') drawHighlights($('article-body'), list);
  open.drawn = key;
  $('highlights').hidden = !list.length;
  $('highlight-list').replaceChildren(...list.map((x) => h('li', {},
    h('blockquote', { textContent: x.quote }),
    h('p', {},
      localStorage.notion === 'on' ? h('span', { textContent: x.sent ? 'In Notion' : 'Waiting to be added to Notion' }) : null,
      h('button', { textContent: 'Remove', onclick: () => removeHighlight(x.id) })))));
  $('notion-note').textContent = localStorage.notion !== 'on'
    ? 'Notion isn’t connected yet, so these are kept here. They’ll be added once it is.'
    : localStorage.notionProblem || '';
}
async function changeHighlight(key, fields) {
  await store.update(open.id, (a) => ({
    ...a, highlights: { ...a.highlights, [key]: { ...a.highlights?.[key], ...fields } }, changed: Date.now(),
  }));
  await refresh();
  runSync();
}
const removeHighlight = (key) => changeHighlight(key, { deleted: true, text: '', quote: '' });

// The button next to selected text, or next to a highlight that was tapped.
let selected = null;
function showMarker(label, rect, onclick) {
  const marker = $('marker');
  marker.textContent = label;
  marker.onclick = onclick;
  marker.hidden = false;
  // On phones the system's own menu sits by the selection, so the button stays at the bottom.
  if (matchMedia('(pointer: fine)').matches) {
    marker.style.top = `${Math.min(rect.bottom + 8, innerHeight - 60)}px`;
    marker.style.left = `${Math.min(Math.max(rect.left + rect.width / 2, 80), innerWidth - 80)}px`;
  }
}
let hideTimer;
document.addEventListener('selectionchange', () => {
  clearTimeout(hideTimer);
  const range = open && $('article-body').querySelector('*') && selectedRange($('article-body'));
  if (!range) {
    // Tapping the button may clear the selection first; leave it there long enough to work.
    if (selected) hideTimer = setTimeout(() => { selected = null; $('marker').hidden = true; }, 300);
    return;
  }
  selected = range;
  showMarker('Highlight', range.getBoundingClientRect(), async () => {
    const highlight = highlightFrom($('article-body'), selected);
    selected = null;
    $('marker').hidden = true;
    getSelection().removeAllRanges();
    if (highlight.text.length > 20_000) return say('That’s too long for one quote.');
    await changeHighlight(newId(), highlight);
  });
});
$('marker').onpointerdown = (e) => e.preventDefault(); // keeps the text selected

function closeArticle() {
  $('marker').hidden = true;
  if (!open) return;
  saveProgress.flush();
  open.urls.forEach((u) => URL.revokeObjectURL(u));
  open = null;
  $('article-body').replaceChildren();
  document.title = 'Offline Reader';
}

function goToLibrary() {
  closeArticle(); // before the jump to the top, which would otherwise be saved as the reading place
  location.hash = '';
}

const scrollRange = () => Math.max(1, document.documentElement.scrollHeight - innerHeight);
function updateProgress() {
  $('progress').style.transform = `scaleX(${Math.min(1, scrollY / scrollRange())})`;
}
const saveProgress = (() => {
  let timer;
  let pending;
  const flush = () => {
    clearTimeout(timer);
    if (!pending) return;
    const { id, progress } = pending;
    pending = null;
    store.update(id, (a) => ({ ...a, progress, changed: Date.now() }));
  };
  const schedule = () => {
    pending = { id: open.id, progress: Math.min(1, scrollY / scrollRange()) };
    clearTimeout(timer);
    timer = setTimeout(flush, 500);
  };
  return Object.assign(schedule, { flush });
})();

// ---------- views ----------

async function showView() {
  if (location.hash.startsWith('#/add/')) { // sent by the bookmark
    const received = await readSent(location.hash.slice(6));
    history.replaceState(null, '', '/');
    const { url, transcript, page } = received || {};
    if (typeof url === 'string') {
      const sent = typeof transcript === 'string' ? { transcript } : typeof page === 'string' ? { page } : undefined;
      await add(url, sent);
    }
    else say('That page couldn’t be added.');
  }
  const id = /^#\/read\/([0-9a-f-]{36})$/.exec(location.hash)?.[1];
  // Signing in is needed to save and sync, never to read what is already here.
  const paste = /^#\/(paste|edit)(?:\/([0-9a-f-]{36}))?$/.exec(location.hash);
  // Loaded before the form shows.
  const target = paste?.[2] && await store.get(paste[2]);
  const bundle = target?.status === 'ready' && paste[1] === 'edit' && await store.content(target.id);
  if (paste?.[1] === 'edit' && (!bundle || target.deleted)) return void (location.hash = '');
  const login = signedOut && !id;
  if (!paste) closePaste();
  $('login').hidden = !login;
  $('library').hidden = login || Boolean(id) || Boolean(paste);
  $('paste').hidden = login || !paste;
  $('reader').hidden = !id;
  if (id) await openArticle(id);
  else if (paste) {
    closeArticle();
    openPaste(target?.url, bundle && {
      ...target, ...titleParts(target), html: unpack(bundle).html, blobs: unpack(bundle).blobs,
    });
    scrollTo(0, 0);
  }
  else {
    closeArticle();
    await refresh();
    scrollTo(0, 0);
    runSync();
  }
}

let toastTimer;
function say(message, action, onAction) {
  $('toast').replaceChildren(
    h('span', { textContent: message }),
    ...(action ? [h('button', { textContent: action, onclick: () => { $('toast').hidden = true; onAction(); } })] : []));
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), 5500);
}

const SIZES = [16, 18, 20, 22, 25, 28];
function setSize(step) {
  const index = Math.min(SIZES.length - 1, Math.max(0, step));
  localStorage.size = index;
  document.documentElement.style.setProperty('--text', `${SIZES[index]}px`);
}

// ---------- events ----------

$('add').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('link').value;
  $('link').value = ''; // cleared first, so the next link can be pasted straight away
  if (!(await add(text)) && !$('link').value) $('link').value = text;
};
$('login').onsubmit = async (e) => {
  e.preventDefault();
  $('login-error').textContent = '';
  try {
    await request('POST', 'login', { password: $('password').value });
    $('password').value = '';
    signedOut = false;
    showView();
  } catch (err) {
    $('login-error').textContent = err.status ? err.message : 'Can’t reach the server.';
  }
};
$('transcript').onsubmit = async (e) => {
  e.preventDefault();
  if (!(await addTranscript(open.id, $('transcript-text').value))) return;
  $('transcript-text').value = '';
  openArticle(open.id);
};
setUpPaste(async ({ id, ...fields }) => {
  const { html, title, author, year } = fields;
  const url = fields.url && findUrl(fields.url);
  if (fields.url && !url) return say('That doesn’t look like a link. You can also leave it empty.');
  if (id) return saveEdit({ ...fields, id, url: url || '' });
  const pasted = { html, title, author, year };
  if (url) await add(url, { pasted });
  else await queue('', { pasted }, title);
  location.hash = '';
}, say);
$('bookmark').href = bookmarkLink();
$('bookmark').onclick = (e) => {
  e.preventDefault();
  say('Drag this button up to your bookmarks bar.');
};
$('search').oninput = renderList;
document.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => setTab(b.dataset.tab)));
$('smaller').onclick = () => setSize(Number(localStorage.size) - 1);
$('larger').onclick = () => setSize(Number(localStorage.size) + 1);
$('archive').onclick = async () => {
  const article = await store.get(open.id);
  goToLibrary();
  await change(article.id, { archived: !article.archived });
};
$('mark-read').onclick = async () => {
  const { id, read } = await store.get(open.id);
  await change(id, { read: !read });
  $('mark-read').textContent = readLabel({ read: !read });
};
$('back').onclick = (e) => {
  e.preventDefault();
  goToLibrary();
};
$('article-body').onclick = (e) => {
  const href = e.target.closest('a')?.getAttribute('href');
  const mark = e.target.closest('mark[data-highlight]');
  if (mark && !href && getSelection().isCollapsed) {
    showMarker('Remove highlight', mark.getBoundingClientRect(), () => {
      $('marker').hidden = true;
      removeHighlight(mark.dataset.highlight);
    });
    return;
  }
  if (!selected) $('marker').hidden = true;
  if (!href || href.startsWith('blob:')) return;
  e.preventDefault();
  if (href.startsWith('#')) {
    const id = `user-content-${href.slice(1)}`;
    [...e.currentTarget.querySelectorAll('[id], [name]')]
      .find((el) => el.id === id || el.getAttribute('name') === id)?.scrollIntoView();
  } else if (/^https?:/.test(href)) {
    const link = h('a', { href, target: '_blank', rel: 'noopener noreferrer' });
    link.click();
  }
};
addEventListener('scroll', () => {
  if (!open) return;
  if (matchMedia('(pointer: fine)').matches) $('marker').hidden = true;
  updateProgress();
  saveProgress();
}, { passive: true });
addEventListener('hashchange', showView);
addEventListener('online', runSync);
addEventListener('offline', () => { offline = true; refresh(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) saveProgress.flush();
  else runSync();
});
setInterval(() => { if ((offline || problem) && !document.hidden) runSync(); }, 60_000);

// ---------- start ----------

if ('serviceWorker' in navigator) keepUpdated();
else $('insecure').hidden = false;

// The app opens from its saved copy, so a new version arrives in the background.
// Switch to it by itself, but never while someone is reading or typing.
async function keepUpdated() {
  let waiting = false;
  const hadVersion = Boolean(navigator.serviceWorker.controller);
  const switchOver = () => {
    const busy = open || pasteInUse() || syncing || $('link').value || $('search').value || document.activeElement?.matches('select');
    if (waiting && (document.hidden || !busy)) location.reload();
  };
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    waiting = hadVersion || waiting;
    switchOver();
  });
  addEventListener('hashchange', () => setTimeout(switchOver, 300));
  const registration = await navigator.serviceWorker.register('/sw.js');
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) switchOver();
    else registration.update().catch(() => {}); // offline: try again next time
  });
}
history.scrollRestoration = 'manual';
setSize(Number(localStorage.size ?? 2));
setTab('saved');

// Links arrive here from the phone's Share menu or the bookmark button.
const params = new URLSearchParams(location.search);
const shared = params.get('url') || params.get('text') || params.get('title');
if (location.search) history.replaceState(null, '', location.pathname + location.hash);
if (shared) await add(shared);
showView();
