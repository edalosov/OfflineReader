// Finds the year a page was published, from its HTML. Used by the app and the server.

const THIS_YEAR = new Date().getFullYear();
const DATE = String.raw`(?:[^"'<>]{0,40}?\D)?((?:1[5-9]|20)\d\d)(?!\d)`;
const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*';

export function validYear(value) {
  const year = /^\s*(\d{4})\s*$/.exec(value ?? '')?.[1];
  return year && Number(year) >= 1000 && Number(year) <= THIS_YEAR + 1 ? year : '';
}

export function yearOf(html) {
  const metas = (html.match(/<meta\s[^>]*>/gi) || []);
  const meta = (names) => metas.filter((m) => new RegExp(`(?:name|property|itemprop)\\s*=\\s*["']?(?:${names})["'\\s>]`, 'i').test(m))
    .map((m) => new RegExp(`content\\s*=\\s*["']?${DATE}`, 'i').exec(m)?.[1]);
  const found = [
    ...meta('article:published_time|og:article:published_time|datePublished|parsely-pub-date|citation_publication_date|publish-date|pubdate|dc\\.date(?:\\.issued)?|dcterms\\.(?:created|issued|date)|date'),
    // Substack keeps its data inside a quoted string, so the quotes may be escaped.
    new RegExp(String.raw`\\?"(?:datePublished|publishDate|post_date|uploadDate)\\?"\s*:\s*\\?"${DATE}`).exec(html)?.[1],
    new RegExp(`<[^>]+itemprop=["']datePublished["'][^>]*(?:content|datetime)=["']${DATE}`, 'i').exec(html)?.[1],
    new RegExp(`<time[^>]+datetime=["']?${DATE}`, 'i').exec(html)?.[1],
    writtenOut(html),
  ];
  return found.map(validYear).find(Boolean) || '';
}

// "12 April 2024" or "April 12, 2024" near the top of the article.
function writtenOut(html) {
  const text = html.replace(/<(script|style|head|nav)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').slice(0, 3000);
  return new RegExp(`\\b(?:${MONTH}\\.? \\d{1,2}(?:st|nd|rd|th)?,? |\\d{1,2}(?:st|nd|rd|th)? ${MONTH}\\.?,? |${MONTH}\\.?,? )(\\d{4})\\b`, 'i').exec(text)?.[1];
}
