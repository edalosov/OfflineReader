// Finds, draws and creates highlights inside the article on screen.

function textNodes(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  return nodes;
}

export function drawHighlights(body, highlights) {
  for (const mark of body.querySelectorAll('mark[data-highlight]')) mark.replaceWith(...mark.childNodes);
  body.normalize();
  for (const { id, text, start } of highlights) {
    const all = body.textContent;
    let from = start;
    if (all.slice(start, start + text.length) !== text) {
      // The article was edited since: take the nearest place with the same words.
      from = -1;
      for (let at = all.indexOf(text); at !== -1; at = all.indexOf(text, at + 1)) {
        if (from === -1 || Math.abs(at - start) < Math.abs(from - start)) from = at;
      }
      if (from === -1) continue;
    }
    const to = from + text.length;
    let position = 0;
    for (const node of textNodes(body)) {
      const [begin, end] = [Math.max(from - position, 0), Math.min(to - position, node.length)];
      position += node.length;
      if (begin >= end || !node.data.slice(begin, end).trim()) continue;
      const part = begin ? node.splitText(begin) : node;
      if (end - begin < part.length) part.splitText(end - begin);
      const mark = document.createElement('mark');
      mark.dataset.highlight = id;
      part.replaceWith(mark);
      mark.append(part);
    }
  }
}

// The selected part of the article, or null.
export function selectedRange(body) {
  const selection = getSelection();
  if (!selection.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0).cloneRange();
  if (!range.intersectsNode(body)) return null;
  if (!body.contains(range.startContainer)) range.setStart(body, 0);
  if (!body.contains(range.endContainer)) range.setEnd(body, body.childNodes.length);
  return range.toString().trim() ? range : null;
}

export function highlightFrom(body, range) {
  const before = document.createRange();
  before.setStart(body, 0);
  before.setEnd(range.startContainer, range.startOffset);
  const raw = range.toString();
  const text = raw.trim();
  const piece = document.createElement('div');
  piece.append(range.cloneContents());
  piece.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  piece.querySelectorAll('p, li, h1, h2, h3, h4, blockquote, pre, figcaption, tr').forEach((el) => el.append('\n\n'));
  const quote = piece.textContent.replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{2,}/g, '\n\n').trim();
  return { text, quote, start: before.toString().length + raw.indexOf(text), at: Date.now() };
}
