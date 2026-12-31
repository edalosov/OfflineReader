// Adds highlighted quotes to one Notion page: a heading per article, its quotes below.
import { HttpError } from './http-error.mjs';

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

const richText = (content, extra = {}) => (content.match(/[\s\S]{1,1900}/g) || [])
  .map((part) => ({ type: 'text', text: { content: part, ...(extra.link ? { link: { url: extra.link } } : {}) } }));
const quoteBlock = ({ quote }) => ({ object: 'block', type: 'quote', quote: { rich_text: richText(quote) } });
const headingBlock = ({ title, byline, url }) => ({
  object: 'block',
  type: 'heading_3',
  heading_3: { rich_text: [...richText(title, { link: /^https?:/.test(url) ? url : undefined }), ...(byline ? richText(` by ${byline}`) : [])] },
});

async function append(article, waiting) {
  const quotes = waiting.map(([, x]) => quoteBlock(x));
  const placed = Object.values(article.highlights).filter((x) => x.block && !x.deleted).sort((a, b) => a.at - b.at);
  const after = placed.at(-1)?.block || article.notionHeading;
  if (after) {
    try {
      return (await call('PATCH', `blocks/${PAGE}/children`, { children: quotes, position: { type: 'after_block', after_block: { id: after } } })).results;
    } catch (err) {
      // The block it should follow was removed in Notion: start a new section.
      if (![400, 404].includes(err.notion)) throw err;
    }
  }
  const { results } = await call('PATCH', `blocks/${PAGE}/children`, { children: [headingBlock(article), ...quotes] });
  article.notionHeading = results[0].id;
  return results.slice(1);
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
      batch.forEach(([, x], n) => Object.assign(x, { sent: true, block: blocks[n]?.id }));
    }
    for (const [, x] of entries.filter(([, x]) => x.deleted && x.sent && !x.gone)) {
      if (x.block) await call('DELETE', `blocks/${x.block}`).catch((err) => { if (![400, 404].includes(err.notion)) throw err; });
      x.gone = true;
    }
  } catch (err) {
    return err;
  }
}
