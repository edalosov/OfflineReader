// YouTube videos are saved as something to read: thumbnail, description, chapters
// and transcript. The video itself is never downloaded.
//
// YouTube doesn't give transcripts to servers, so that part comes from the reader's
// own browser: through the bookmark (bookmark.js) or pasted by hand.

export function videoId(link) {
  let url;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www|m|music)\./, '');
  const id = host === 'youtu.be' ? url.pathname.slice(1)
    : host === 'youtube.com' || host === 'youtube-nocookie.com'
      ? url.searchParams.get('v') || /^\/(?:shorts|live|embed)\/([^/]+)/.exec(url.pathname)?.[1]
      : null;
  return /^[\w-]{11}$/.test(id || '') ? id : null;
}
export const isYouTube = (link) => /^https?:\/\/([a-z]+\.)?(youtube\.com|youtu\.be)\//i.test(link);
export const watchUrl = (id, seconds) => `https://www.youtube.com/watch?v=${id}${seconds ? `&t=${seconds}s` : ''}`;

// ---------- details from the video's page ----------

function findAll(node, key, out = []) {
  if (node && typeof node === 'object') {
    for (const [k, value] of Object.entries(node)) {
      if (k === key) out.push(value);
      findAll(value, key, out);
    }
  }
  return out;
}
const plain = (t) => t?.simpleText ?? t?.content ?? t?.runs?.map((r) => r.text).join('') ?? '';

export function readWatchPage(html) {
  const json = /ytInitialData\s*=\s*(\{.+?\});<\/script/s.exec(html)?.[1];
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    return {};
  }
  const seen = new Set();
  const chapters = findAll(data, 'macroMarkersListItemRenderer')
    .map((c) => ({ title: plain(c.title), start: toSeconds(plain(c.timeDescription)) }))
    .filter((c) => c.title && Number.isFinite(c.start) && !seen.has(c.start) && seen.add(c.start))
    .sort((a, b) => a.start - b.start);
  return {
    title: plain(findAll(data, 'videoPrimaryInfoRenderer')[0]?.title),
    channel: plain(findAll(data, 'videoOwnerRenderer')[0]?.title),
    description: plain(findAll(data, 'attributedDescription')[0]).trim(),
    chapters,
  };
}

// ---------- transcript ----------

const toSeconds = (time) => time.split(':').reduce((sum, n) => sum * 60 + Number(n), 0);
const toTime = (s) => [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
  .filter((n, i) => i || n).map((n, i) => (i ? String(n).padStart(2, '0') : n)).join(':');

// Accepts text copied from YouTube's transcript panel, with or without times.
export function parseTranscript(raw, chapters = []) {
  const titles = new Set(chapters.map((c) => c.title));
  const spoken = String.raw`(?:\d+ (?:hours?|minutes?|seconds?)(?:, )?)+`; // the time again, for screen readers
  const stamp = new RegExp(String.raw`^((?:\d{1,2}:)?\d{1,3}:\d{2})(?!\d*:)\s*(?:${spoken})?\s*(.*)$`);
  const lines = raw.split(/\r?\n/).map((l) => l.trim())
    .filter((l) => l && !titles.has(l) && !new RegExp(`^${spoken}$`).test(l));
  const segments = [];
  for (const line of lines) {
    const [, time, text] = stamp.exec(line) || [];
    if (time) segments.push({ start: toSeconds(time), text });
    else if (segments.length) segments.at(-1).text += ` ${line}`;
  }
  if (segments.length < 2) return lines.map((text) => ({ text }));
  const last = segments.at(-1);
  last.text = last.text.replace(/\s+\S+( \([^)]*\))? \(auto-generated\)$/, ''); // the panel's language menu
  return segments.map((s) => ({ ...s, text: s.text.trim() })).filter((s) => s.text);
}

// Captions are short scraps; join them into paragraphs, breaking at chapters.
function paragraphs(segments, chapters) {
  const out = [];
  const upcoming = [...chapters];
  let current;
  for (const { start, text } of segments) {
    let chapter;
    while (upcoming.length && start >= upcoming[0].start) chapter = upcoming.shift();
    const words = current?.text.split(' ').length;
    const full = !current || start === undefined || words > 120 || (words > 50 && /[.?!]["”’]?$/.test(current.text));
    if (chapter || full) out.push((current = { start, text, chapter: chapter?.title }));
    else current.text += ` ${text}`;
  }
  return out;
}

// ---------- page ----------

const escape = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const link = (href, text) => `<a href="${escape(href)}">${escape(text)}</a>`;
const linkify = (text) => text.split(/(https?:\/\/[^\s<>"]+)/).map((s, i) => (i % 2 ? link(s, s) : escape(s))).join('');

const timeLink = (id, s) => link(watchUrl(id, s), toTime(s));
export function transcriptHtml({ id, chapters, transcript }) {
  return paragraphs(transcript, chapters).map((p) => `${p.chapter ? `<h2>${escape(p.chapter)}</h2>\n` : ''}<p>${
    p.start === undefined ? '' : `${timeLink(id, p.start)} `}${escape(p.text)}</p>`).join('\n');
}

export function videoHtml({ id, description, chapters, transcript, image }) {
  const parts = [];
  if (image) parts.push(`<p><a href="${watchUrl(id)}"><img data-asset="0" width="${image.width}" height="${image.height}" alt=""></a></p>`);
  parts.push(`<p>${link(watchUrl(id), 'Watch on YouTube')}</p>`);
  if (transcript?.length) {
    parts.push(transcriptHtml({ id, chapters, transcript }));
    if (description) parts.push('<hr><h2>Description</h2>');
  }
  for (const block of description ? description.split(/\n\s*\n/) : []) {
    parts.push(`<p>${block.split('\n').map((l) => linkify(l.trim())).join('<br>')}</p>`);
  }
  if (chapters.length && !transcript?.length) {
    parts.push(`<h2>Chapters</h2><ul>${chapters.map((c) => `<li>${timeLink(id, c.start)} ${escape(c.title)}</li>`).join('')}</ul>`);
  }
  return parts.join('\n');
}
