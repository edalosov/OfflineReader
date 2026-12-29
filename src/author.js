// Finds who wrote a page, and tidies the many ways sites write it.

export function cleanAuthor(raw) {
  let name = String(raw ?? '').replace(/\s+/g, ' ').trim()
    .replace(/^(written |posted |story |words )?by:?\s+/i, '')
    .split(/\s+[|·•—–]\s+|\s+-\s+/)[0]
    // dates that run on after the name
    .replace(/[,\s]*(on |published |updated )?\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d.*$/i, '')
    .replace(/[,\s]*\d{1,4}[-/.]\d.*$/, '')
    .replace(/[,;:\s]+$/, '');
  if (!name || name.length > 90 || /https?:|www\.|@\S+\.\S|^@?(admin|editor|author|unknown|anonymous|guest)$/i.test(name)) return '';
  if (name === name.toUpperCase() && /\p{L}{3}.*\s/u.test(name)) {
    name = name.toLowerCase().replace(/(^|[\s'’.-])\p{L}/gu, (s) => s.toUpperCase());
  }
  return name;
}
function join(names) {
  const list = [...new Set(names.map(cleanAuthor).filter(Boolean))];
  if (list.length > 3) return `${list[0]}, ${list[1]} and ${list.length - 2} others`;
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0] || '';
}

export function findAuthor(doc) {
  const people = [];
  const organizations = [];
  const nodes = [];
  for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const data = JSON.parse(script.textContent);
      for (const item of [data].flat()) nodes.push(item, ...[item?.['@graph'] ?? []].flat());
    } catch { /* badly written data on the page */ }
  }
  const isArticle = (n) => /Article|Posting|Report|Review|Recipe|Essay/.test([n?.['@type']].flat().join());
  const article = nodes.find((n) => isArticle(n) && (n.author || n.creator));
  for (let author of [article?.author ?? article?.creator ?? []].flat()) {
    if (author?.['@id'] && !author.name) author = nodes.find((n) => n?.['@id'] === author['@id']);
    const name = typeof author === 'string' ? author : [author?.name].flat()[0];
    if (name) ([author?.['@type']].flat().join().includes('Organization') ? organizations : people).push(name);
  }
  const metas = (names) => [...doc.querySelectorAll('meta[content]')]
    .filter((m) => names.includes((m.getAttribute('name') || m.getAttribute('property') || '').toLowerCase()))
    .map((m) => m.getAttribute('content'));
  const marked = () => [...doc.querySelectorAll('[itemprop~="author"], [rel~="author"]')].slice(0, 3)
    .map((el) => (el.querySelector('[itemprop~="name"]') || el).textContent);
  return join(people)
    || join(metas(['author', 'article:author', 'og:article:author', 'parsely-author', 'sailthru.author', 'dc.creator', 'dcterms.creator', 'citation_author']))
    || join(organizations)
    || join(marked());
}

// "Title - by Jane Doe - Site" says it twice once the author is shown separately.
export function titleParts({ title, byline, edited }) {
  if (edited) return { title, author: byline || '' }; // exactly as the reader typed it
  const author = cleanAuthor(byline);
  if (!author) return { title, author };
  const first = author.split(/, | and /)[0]; // titles often name only the first of several
  const at = title.toLowerCase().lastIndexOf(`by ${first.toLowerCase()}`);
  const before = at > 0 && /[\s|,(–—-]$/.test(title.slice(0, at)) ? title.slice(0, at).replace(/[\s|,(–—-]+$/, '') : '';
  return { title: before || title, author };
}
