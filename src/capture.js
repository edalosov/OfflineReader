// Turns a link into a self-contained bundle: cleaned article HTML plus every
// image, so nothing has to be loaded from the network when reading.
import { Readability } from '@mozilla/readability';
import DOMPurify from 'dompurify';
import { ApiError, fetchRemote } from './api.js';
import { findAuthor } from './author.js';
import { yearOf } from './year.js';
import { isYouTube, parseTranscript, readWatchPage, transcriptHtml, videoHtml, videoId, watchUrl } from './youtube.js';

const MAX_IMAGE_WIDTH = 1600;
const MAX_IMAGES = 150;
const MAX_BUNDLE = 35 * 1024 * 1024;
const MIN_TEXT = 200;
// Slow pictures are left out rather than holding up the article.
const IMAGE_TIMEOUT = 10_000;
const ALL_IMAGES_TIMEOUT = 45_000;

// ---------- bundle format: [header length][JSON header][asset bytes...] ----------

export async function pack(header, blobs) {
  const json = new TextEncoder().encode(
    JSON.stringify({ ...header, assets: blobs.map((b) => ({ type: b.type, size: b.size })) }),
  );
  return new Blob([new Uint32Array([json.length]), json, ...blobs]).arrayBuffer();
}
export function unpack(buffer) {
  const length = new Uint32Array(buffer, 0, 1)[0];
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, length)));
  let offset = 4 + length;
  const blobs = header.assets.map(({ type, size }) => {
    const blob = new Blob([new Uint8Array(buffer, offset, size)], { type });
    offset += size;
    return blob;
  });
  return { ...header, blobs };
}

// ---------- capture ----------

// What the device keeps next to an article's details, read from its bundle.
export function summary(bundle) {
  const { text, thumb, video } = unpack(bundle);
  return { text, thumb, needsTranscript: Boolean(video && !video.transcript?.length) };
}

// `sent` is what the reader handed over with the link: a video's transcript, the page as
// their browser showed it, or an article they pasted.
export async function capture(link, { transcript, page: seen, pasted } = {}) {
  if (pasted) return capturePasted(link, pasted);
  const id = videoId(link);
  if (id) return captureVideo(id, transcript);
  if (isYouTube(link)) throw new ApiError(422, 'Only single YouTube videos can be saved, not channels or playlists.');

  const page = seen
    ? { bytes: new TextEncoder().encode(seen).buffer, type: 'text/html; charset=utf-8', url: link }
    : await fetchRemote(link);
  const site = new URL(page.url).hostname.replace(/^www\./, '');
  const isPdf = page.type.includes('pdf') || startsWith(page.bytes, '%PDF-');
  if (isPdf) {
    const name = decodeSafe(new URL(page.url).pathname.split('/').pop()) || site;
    const bundle = await pack({ html: '', text: name }, [new Blob([page.bytes], { type: 'application/pdf' })]);
    return { bundle, meta: { kind: 'pdf', title: name.replace(/\.pdf$/i, ''), site, words: 0 } };
  }

  const doc = toDocument(page);
  const year = yearOf(doc.documentElement.outerHTML); // before the page is taken apart
  const article = extract(doc, page.url);
  const { html, blobs, thumb } = await embedImages(article.html, page.url);
  const text = toText(html);
  if (text.length < MIN_TEXT && !blobs.length) {
    throw new ApiError(422, seen ? 'No readable text was found on this page.'
      : 'This site didn’t send the article to the app. Open the page, copy the article, then use “Paste the text” here.');
  }
  return {
    bundle: await pack({ html, text, thumb }, blobs),
    meta: {
      kind: 'article',
      title: article.title || site,
      byline: article.byline,
      year,
      site: article.site || site,
      excerpt: (article.excerpt || text).trim().slice(0, 300),
      words: countWords(text),
    },
  };
}

// Kept exactly as pasted: the reader already chose what belongs to the article.
async function capturePasted(link, { html: raw, title, author, year }) {
  const doc = new DOMParser().parseFromString(raw, 'text/html');
  const heading = doc.querySelector('h1');
  if (heading?.textContent.replace(/\s+/g, ' ').trim() === title) heading.remove(); // shown above the article already
  prepareImages(doc, resolver(link || 'https://invalid.invalid/'));
  const { html, blobs, thumb } = await embedImages(doc.body.innerHTML, link);
  const text = toText(html);
  return {
    bundle: await pack({ html, text, thumb }, blobs),
    meta: {
      kind: 'article',
      title: title || text.slice(0, 80) || 'Pasted article',
      edited: true,
      byline: author,
      year: year || undefined, // looked up from the link later
      site: link ? new URL(link).hostname.replace(/^www\./, '') : 'Pasted',
      excerpt: text.slice(0, 300),
      words: countWords(text),
    },
  };
}

// Applies the reader's own changes. `html` is null when the text itself isn't editable (PDFs).
// Works offline, unless new pictures were pasted in.
export async function edit(bundle, { html: raw, title, author, url }) {
  const { blobs, assets, ...header } = unpack(bundle);
  if (header.video) Object.assign(header.video, { title, channel: author, edited: true });
  if (raw === null) return { bundle: await pack({ ...header, text: title }, blobs), words: 0 };
  const doc = new DOMParser().parseFromString(raw, 'text/html');
  prepareImages(doc, resolver(url || 'https://invalid.invalid/'));
  const result = await embedImages(doc.body.innerHTML, url, blobs);
  const text = toText(result.html);
  if (!text && !result.blobs.length) throw new ApiError(422, 'The article is empty.');
  const thumb = result.blobs.length ? header.thumb || result.thumb : undefined;
  return { bundle: await pack({ ...header, html: result.html, text, thumb }, result.blobs), words: countWords(text) };
}

async function captureVideo(id, transcript) {
  const embed = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watchUrl(id))}`;
  const [page, basics] = await Promise.allSettled([fetchRemote(watchUrl(id)), fetchRemote(embed)]);
  for (const { reason } of [page, basics]) if (reason?.status === 0 || reason?.status === 401) throw reason;
  const text = ({ value }) => (value ? new TextDecoder().decode(value.bytes) : '');
  const details = readWatchPage(text(page));
  if (basics.value) {
    const { title, author_name: channel } = JSON.parse(text(basics));
    details.title ||= title;
    details.channel ||= channel;
  }
  if (!details.title) throw new ApiError(422, 'YouTube doesn’t show this video. It may be private or deleted.');

  let image;
  for (const [name, crop] of [['maxresdefault', false], ['hqdefault', true]]) {
    try {
      image = await loadImage(`https://i.ytimg.com/vi/${id}/${name}.jpg`, crop);
      break;
    } catch (err) {
      if (err.status === 0 || err.status === 401) throw err;
    }
  }
  const { title, channel, description = '', chapters = [] } = details;
  const saved = await packVideo({
    id, title, channel, description, chapters,
    transcript: transcript ? parseTranscript(transcript, chapters) : [],
    image: image && { width: image.width, height: image.height },
  }, image ? [image.blob] : [], image?.thumb);
  saved.meta.year = yearOf(text(page)) || undefined;
  return saved;
}

async function packVideo(video, blobs, thumb, before) {
  const html = DOMPurify.sanitize(before === undefined ? videoHtml(video) : `${before}<hr>${transcriptHtml(video)}`);
  const text = toText(html);
  return {
    bundle: await pack({ html, text, thumb, video }, blobs),
    meta: {
      kind: 'video',
      title: video.title,
      byline: video.channel,
      site: 'YouTube',
      excerpt: (video.description || text).replace(/\s+/g, ' ').slice(0, 300),
      words: countWords(text),
    },
  };
}

// Returns the new bundle, or null when the text doesn't look like a transcript.
export async function withTranscript(bundle, raw) {
  const { video, blobs, thumb, html } = unpack(bundle);
  const transcript = parseTranscript(raw, video.chapters);
  if (countWords(transcript.map((s) => s.text).join(' ')) < 10) return null;
  // After the reader edited the page, add to it rather than building it anew.
  const before = video.edited ? html : undefined;
  return packVideo({ ...video, transcript }, blobs, thumb, before);
}

function startsWith(bytes, text) {
  return new TextDecoder('latin1').decode(bytes.slice(0, text.length)) === text;
}
function decodeSafe(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function toDocument({ bytes, type, url }) {
  const parse = (html) => new DOMParser().parseFromString(html, 'text/html');
  if (type.startsWith('image/')) {
    const doc = parse('<img>');
    doc.querySelector('img').src = url;
    doc.title = decodeSafe(new URL(url).pathname.split('/').pop());
    return doc;
  }
  const text = decode(bytes, type);
  if (/^text\/(plain|markdown)/.test(type)) {
    const doc = parse('<article></article>');
    for (const block of text.split(/\r?\n\s*\n/)) {
      const p = doc.createElement('p');
      for (const line of block.split(/\r?\n/)) p.append(line, doc.createElement('br'));
      doc.querySelector('article').append(p);
    }
    doc.title = decodeSafe(new URL(url).pathname.split('/').pop());
    return doc;
  }
  if (type && !/html|xml|text\//.test(type)) {
    throw new ApiError(422, `This kind of file (${type.split(';')[0]}) can’t be saved for reading.`);
  }
  return parse(text);
}

function decode(bytes, type) {
  const declared =
    /charset=["']?([\w-]+)/.exec(type)?.[1] ||
    /<meta[^>]+charset=["']?([\w-]+)/i.exec(new TextDecoder('latin1').decode(bytes.slice(0, 4096)))?.[1];
  try {
    return new TextDecoder(declared || 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

const resolver = (base) => (value) => {
  try {
    return new URL(value, base).href;
  } catch {
    return '';
  }
};

function extract(doc, pageUrl) {
  // Resolve links against the page's own address before anything is moved around.
  const base = new URL(doc.querySelector('base[href]')?.getAttribute('href') || '', pageUrl).href;
  doc.querySelectorAll('base').forEach((el) => el.remove());
  const resolve = resolver(base);
  for (const a of doc.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (!href.startsWith('#')) a.setAttribute('href', resolve(href));
  }
  // Many sites keep the real image only in <noscript>, next to a placeholder.
  for (const ns of doc.querySelectorAll('noscript')) {
    const inner = new DOMParser().parseFromString(ns.textContent, 'text/html').querySelector('img');
    if (!inner || inner.width === 1) continue;
    const before = ns.previousElementSibling;
    const placeholder = before?.matches('img') ? before : before?.querySelector('img');
    if (placeholder && !before.textContent.trim()) before.remove();
    ns.replaceWith(doc.importNode(inner));
  }
  prepareImages(doc, resolve);
  // Readability throws away galleries and anything inside a button, so lift those
  // pictures out into plain figures, which it keeps.
  for (const box of doc.querySelectorAll('[class*="gallery" i], button')) {
    const pictures = [...box.querySelectorAll('img')];
    if (!box.isConnected || !pictures.length || box.querySelector('p, h1, h2, h3')) continue;
    const caption = box.querySelector('figcaption');
    const plain = doc.createElement(box.closest('figure') && !box.matches('figure') ? 'div' : 'figure');
    plain.append(...pictures, ...(caption ? [caption] : []));
    box.replaceWith(plain);
  }
  linkEmbeds(doc);
  // It also drops blocks that are mostly links, which includes any picture whose caption
  // credits its source. It never does that to a bare figure, so take the wrappers off.
  for (const figure of doc.querySelectorAll('figure')) {
    const pictures = figure.querySelectorAll('img').length;
    for (let box = figure.parentElement; box?.matches('div'); box = figure.parentElement) {
      if (box.querySelectorAll('img').length !== pictures || box.textContent.trim() !== figure.textContent.trim()) break;
      box.replaceWith(figure);
    }
  }

  const byline = findAuthor(doc); // before Readability takes the page apart
  const title = doc.title.trim();
  const fallback = doc.body.cloneNode(true);
  const parsed = new Readability(doc, { keepClasses: false }).parse();
  if (parsed?.content && parsed.textContent.trim().length >= MIN_TEXT) {
    return {
      html: parsed.content,
      title: parsed.title?.trim() || title,
      byline: byline || parsed.byline?.trim(),
      site: parsed.siteName?.trim(),
      excerpt: parsed.excerpt?.trim(),
    };
  }
  // Not article-shaped: keep the whole page's text minus the furniture around it.
  fallback.querySelectorAll('nav, footer, script, style, noscript, template, [hidden], [aria-hidden=true]')
    .forEach((el) => el.remove());
  return { html: fallback.innerHTML, title, byline };
}

// Embedded posts and videos only work online, so leave a link where they were.
const EMBEDS = [
  ['Instagram post', /instagram\.com\/(?:p|reel|tv)\/[\w-]+/],
  ['Post on X', /(?:twitter|x)\.com\/\w+\/status\/\d+/],
  ['TikTok video', /tiktok\.com\/@[\w.]+\/video\/\d+/],
  ['YouTube video', /youtube(?:-nocookie)?\.com\/embed\/[\w-]{11}/],
  ['Vimeo video', /player\.vimeo\.com\/video\/\d+/],
  ['Spotify player', /open\.spotify\.com\/embed\/\w+\/\w+/],
  ['SoundCloud player', /w\.soundcloud\.com\/player\/\?[^"'\s]+/],
];
function linkEmbeds(doc) {
  for (const frame of doc.querySelectorAll('iframe[src], iframe[data-src]')) {
    const source = decodeSafe(frame.getAttribute('src') || frame.getAttribute('data-src'));
    for (const [name, pattern] of EMBEDS) {
      const address = pattern.exec(source)?.[0].replace(/youtube(-nocookie)?\.com\/embed\//, 'youtube.com/watch?v=');
      if (!address) continue;
      const link = Object.assign(doc.createElement('a'), { textContent: `${name} (opens online)` });
      link.setAttribute('href', `https://${/^(player|open|w)\./.test(address) ? '' : 'www.'}${address}`);
      const figure = doc.createElement('figure');
      figure.append(link);
      frame.replaceWith(figure);
      break;
    }
  }
}

// Settles on one address per picture and drops everything else about it.
function prepareImages(doc, resolve) {
  for (const img of doc.querySelectorAll('img:not([data-asset])')) {
    const src = bestSource(img);
    for (const { name } of [...img.attributes]) {
      if (!['alt', 'class', 'id', 'width', 'height'].includes(name)) img.removeAttribute(name);
    }
    if (src) img.setAttribute('src', src.startsWith('data:') ? src : resolve(src));
    else img.remove();
  }
  doc.querySelectorAll('picture source').forEach((el) => el.remove());
}

function bestSource(img) {
  const sets = [
    img.getAttribute('data-srcset'),
    img.getAttribute('srcset'),
    ...[...(img.closest('picture')?.querySelectorAll('source') || [])]
      .map((s) => s.getAttribute('data-srcset') || s.getAttribute('srcset')),
  ].filter((s) => s && !s.trim().startsWith('data:'));
  let best;
  for (const set of sets) {
    for (const [, url, size, unit] of set.matchAll(/(\S*[^\s,])(?:\s+([\d.]+)([wx]))?\s*(?:,|$)/g)) {
      const width = unit === 'w' ? Number(size) : unit === 'x' ? Number(size) * 800 : 800;
      // The smallest one that is still sharp enough, otherwise the largest there is.
      const better = !best || (best.width < MAX_IMAGE_WIDTH ? width > best.width : width >= MAX_IMAGE_WIDTH && width < best.width);
      if (better) best = { url, width };
    }
    if (best) break;
  }
  if (best) return best.url;
  for (const name of ['data-src', 'data-original', 'data-lazy-src', 'data-url', 'src']) {
    const value = img.getAttribute(name);
    // Tiny data: images are loading placeholders.
    if (value && !(value.startsWith('data:') && value.length < 1000)) return value;
  }
}

// `kept` holds pictures saved earlier, which the HTML refers to by data-asset.
async function embedImages(dirty, pageUrl, kept = []) {
  const root = DOMPurify.sanitize(dirty, {
    RETURN_DOM: true,
    USE_PROFILES: { html: true, mathMl: true },
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'select', 'textarea', 'video', 'audio', 'dialog'],
    FORBID_ATTR: ['style', 'class', 'srcset', 'background', 'popover', 'popovertarget'],
    SANITIZE_NAMED_PROPS: true, // prefixes ids, so articles can't clash with the app's own
  });
  const images = [...root.querySelectorAll('img')];
  const keptImage = new Map();
  for (const img of images) {
    const n = img.getAttribute('data-asset');
    img.removeAttribute('data-asset');
    if (n === null || !kept[n]) continue;
    if (!keptImage.has(n)) keptImage.set(n, { blob: kept[n], width: Number(img.getAttribute('width')) || 0, height: Number(img.getAttribute('height')) || 0 });
    img.removeAttribute('src');
    keptImage.set(img, keptImage.get(n));
  }
  const bySource = new Map();
  for (const img of images) {
    const src = img.getAttribute('src');
    if (src && !bySource.has(src) && bySource.size < MAX_IMAGES) bySource.set(src, null);
  }
  const queue = [...bySource.keys()];
  const deadline = Date.now() + ALL_IMAGES_TIMEOUT;
  const failed = new Map();
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let src; Date.now() < deadline && (src = queue.shift()); ) {
      try {
        bySource.set(src, await loadImage(src));
      } catch (err) {
        // A missing picture is fine; losing the connection or session is not.
        if (err.status === 0 || err.status === 401) throw err;
        failed.set(src, err.status ? err.message : 'It isn’t in a format this browser can read.');
      }
    }
  }));

  const blobs = [];
  let size = 0;
  let thumb;
  for (const img of images) {
    const src = img.getAttribute('src');
    const image = keptImage.get(img) || bySource.get(src);
    img.removeAttribute('src');
    if (!image || (!keptImage.has(img) && image.width <= 2 && image.height <= 2) || size + image.blob.size > MAX_BUNDLE) {
      // Say so when a picture is missing, except for the invisible ones used for tracking.
      const invisible = image ? image.width <= 2 : Number(img.getAttribute('width') || 99) <= 2;
      if (src && !invisible) img.replaceWith(missing(img, src, image ? 'The article is too large.' : failed.get(src)));
      else img.remove();
      continue;
    }
    if (image.index === undefined) {
      image.index = blobs.push(image.blob) - 1;
      size += image.blob.size;
    }
    img.setAttribute('data-asset', image.index);
    if (image.width) {
      img.setAttribute('width', image.width);
      img.setAttribute('height', image.height);
    }
    if (!thumb && image.width >= 200 && image.height >= 120) thumb = image.thumb;
  }
  const pageBase = pageUrl.split('#')[0];
  for (const a of root.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (href.startsWith(`${pageBase}#`)) a.setAttribute('href', href.slice(pageBase.length));
  }
  return { html: root.innerHTML, blobs, thumb };
}

function missing(img, src, reason = 'It took too long.') {
  const alt = img.getAttribute('alt')?.trim();
  const text = `Picture not saved${alt ? `: ${alt}` : ''} (${reason.replace(/\.$/, '')})`;
  const inLink = img.closest('a');
  const note = document.createElement(inLink || !/^https?:/.test(src) ? 'em' : 'a');
  note.textContent = `[${text}]`;
  if (note.matches('a')) note.setAttribute('href', src);
  return note;
}

async function loadImage(src, letterboxed = false) {
  let blob;
  if (src.startsWith('data:')) {
    const [, type, base64, data] = /^data:([^;,]*)[^,]*?(;base64)?,(.*)$/s.exec(src) || [];
    if (!type?.startsWith('image/')) throw new Error('not an image');
    const raw = base64 ? Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) : decodeURIComponent(data);
    blob = new Blob([raw], { type });
  } else {
    const { bytes, type } = await fetchRemote(src, IMAGE_TIMEOUT);
    if (/html|json/.test(type)) throw new Error('not an image');
    const svg = type.includes('svg') || /\.svg($|\?)/i.test(src);
    blob = new Blob([bytes], { type: svg ? 'image/svg+xml' : type.split(';')[0] });
  }
  if (blob.type === 'image/svg+xml') return { blob };

  const bitmap = await createImageBitmap(blob);
  const w = bitmap.width;
  // YouTube's smaller thumbnails have black bars above and below.
  const h = letterboxed ? Math.round((w * 9) / 16) : bitmap.height;
  const top = (bitmap.height - h) / 2;
  const scale = Math.min(1, MAX_IMAGE_WIDTH / w);
  const width = Math.round(w * scale);
  const height = Math.max(1, Math.round(h * scale));
  // GIFs may be animated, and small files gain nothing from re-encoding.
  if (letterboxed) blob = await encode(draw(bitmap, 0, top, w, h, width, height), 0.85);
  else if (blob.type !== 'image/gif' && (scale < 1 || blob.size > 150_000)) {
    const smaller = await encode(draw(bitmap, 0, 0, w, h, width, height), 0.82);
    if (smaller && smaller.size < blob.size) blob = smaller;
  }
  const side = Math.min(w, h);
  const thumb = draw(bitmap, (w - side) / 2, top + (h - side) / 2, side, side, 144, 144).toDataURL('image/jpeg', 0.7);
  bitmap.close();
  return { blob, width, height, thumb };
}
function draw(bitmap, sx, sy, sw, sh, width, height) {
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, width, height);
  return canvas;
}
// Safari can't write WebP and returns PNG instead, which keeps transparency; the
// caller only uses the result when it is smaller than the original.
const encode = (canvas, quality) => new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));

function toText(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('p, li, br, h1, h2, h3, h4, h5, h6, td, th, blockquote, figcaption, pre, div')
    .forEach((el) => el.append(' '));
  return doc.body.textContent.replace(/\s+/g, ' ').trim();
}
function countWords(text) {
  if (!Intl.Segmenter) return text.split(' ').length;
  let n = 0;
  for (const s of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)) if (s.isWordLike) n++;
  return n;
}
