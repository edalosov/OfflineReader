// Highlights, as { [id]: { text, quote, start, at, sent, deleted, gone } }. Used by the app and the server.
//   text, start  the exact characters and where they begin in the article, to find them again
//   quote        the same words laid out for reading
//   sent, gone   added to Notion, and removed from it again
// Deleted ones stay as markers, so another device can't bring them back.

export function mergeHighlights(a = {}, b = {}) {
  const out = {};
  for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const both = { ...a[id], ...b[id] };
    for (const flag of ['sent', 'deleted', 'gone']) both[flag] = Boolean(a[id]?.[flag] || b[id]?.[flag]);
    if (both.deleted) both.text = both.quote = '';
    out[id] = both;
  }
  return out;
}
export const liveHighlights = (highlights = {}) => Object.entries(highlights)
  .filter(([, x]) => !x.deleted).map(([id, x]) => ({ id, ...x })).sort((x, y) => x.start - y.start);
export const needsNotion = (highlights = {}) =>
  Object.values(highlights).some((x) => (x.deleted ? x.sent && !x.gone : !x.sent));
