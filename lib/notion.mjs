// Adds highlighted quotes to one Notion page: a section per article.
import { titleParts } from '../src/author.js';
import { yearOf } from '../src/year.js';
import { HttpError } from './http-error.mjs';
import { fetchPage } from './remote.mjs';

const TOKEN = process.env.NOTION_TOKEN || '';
const API = process.env.NOTION_API_URL || 'https://api.notion.com';
const PAGE = pageId(process.env.NOTION_PAGE || '');
export const notionReady = Boolean(TOKEN && process.env.NOTION_PAGE);

// Accepts the page's link, or just its id.
function pageId(value) {
  const path = value.trim().split(/[?#]/)[0].replaceAll('-', '');
  return /([0-9a-f]{32})\/?$/i.exec(path)?.[1] ?? '';
}

async function call(method, path, body) {
  let res;
  try {
    res = await fetch(`${API}/v1/${path}`, {
      method,
      headers: { Authorization: `Bearer ${TOKEN}`, 'Notion-Version': '2025-09-03', 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new HttpError(502, 'Notion isn’t answering. It will be tried again.');
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  const problem = new HttpError(502, {
    401: 'Notion didn’t accept the key. Check NOTION_TOKEN.',
    403: 'The Notion connection isn’t allowed to add content.',
    404: 'Notion can’t find the page. Check NOTION_PAGE, and that the page is shared with your connection.',
    429: 'Notion is busy. It will be tried again.',
  }[res.status] || `Notion refused the quote: ${String(data.message || res.status).slice(0, 200)}`);
  problem.notion = res.status;
  throw problem;
}

const richText = (content) => (content.match(/[\s\S]{1,1900}/g) || [])
  .map((part) => ({ type: 'text', text: { content: part } }));
const quoteBlock = ({ quote }) => ({ object: 'block', type: 'quote', quote: { rich_text: richText(quote) } });
const isLink = (url) => /^https?:/.test(url);

function headingBlock(article) {
  const { title } = titleParts(article);
  const year = article.year && !title.endsWith(`(${article.year})`) ? ` (${article.year})` : '';
  return { object: 'block', type: 'heading_3', heading_3: { rich_text: richText(title + year) } };
}

const add = async (children, after) => (await call('PATCH', `blocks/${PAGE}/children`,
  { children, ...(after ? { position: { type: 'after_block', after_block: { id: after } } } : {}) })).results;
// Something already removed in Notion doesn't need removing again.
const removeBlock = (id) => call('DELETE', `blocks/${id}`)
  .catch((err) => { if (![400, 404].includes(err.notion)) throw err; });

// Returns the blocks of the quotes. A section is a heading, the link, the quotes and a divider.
async function append(article, waiting) {
  const quotes = waiting.map(([, x]) => quoteBlock(x));
  const placed = Object.values(article.highlights).filter((x) => x.block && !x.deleted)
    .sort((a, b) => (a.order || a.at) - (b.order || b.at));
  const { link, heading } = article.notion || {};
  // notionHeading: a section made before sections had a link and a divider.
  for (const after of [placed.at(-1)?.block, link, heading, article.notionHeading].filter(Boolean)) {
    try {
      return await add(quotes, after);
    } catch (err) {
      // The block it should follow was removed in Notion: try the one before.
      if (![400, 404].includes(err.notion)) throw err;
    }
  }
  if (article.year === undefined && isLink(article.url) && article.kind !== 'pdf') { // saved before years were kept
    article.year = yearOf(await fetchPage(article.url)) || undefined;
  }
  const top = [headingBlock(article), ...(isLink(article.url) ? [{ object: 'block', type: 'bookmark', bookmark: { url: article.url } }] : [])];
  const results = await add([...top, ...quotes, { object: 'block', type: 'divider', divider: {} }]);
  article.notion = { heading: results[0].id, link: top[1] && results[1].id, divider: results[top.length + quotes.length].id };
  return results.slice(top.length);
}

// Brings the page up to date with one article. Changes `article` as it goes, so that what
// was done is remembered even if a later step fails; returns the failure, if any.
export async function sendHighlights(article) {
  if (!PAGE) return new HttpError(400, 'NOTION_PAGE isn’t a link to a Notion page.');
  const entries = Object.entries(article.highlights || {});
  try {
    const waiting = entries.filter(([, x]) => !x.deleted && !x.sent).sort(([, a], [, b]) => a.start - b.start);
    for (let i = 0; i < waiting.length; i += 50) {
      const batch = waiting.slice(i, i + 50);
      const blocks = await append(article, batch);
      batch.forEach(([, x], n) => Object.assign(x, { sent: true, block: blocks[n]?.id, order: Date.now() + n }));
    }
    for (const [, x] of entries.filter(([, x]) => x.deleted && x.sent && !x.gone)) {
      if (x.block) await removeBlock(x.block);
      x.gone = true;
    }
    // No quotes left: take the rest of the section away too.
    if (article.notion && !entries.some(([, x]) => x.sent && !x.deleted)) {
      const { heading, link, divider } = article.notion;
      for (const id of [heading, link, divider].filter(Boolean)) await removeBlock(id);
      delete article.notion;
    }
  } catch (err) {
    return err;
  }
}
