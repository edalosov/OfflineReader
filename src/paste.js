// The "Paste an article" page: takes copied text with its headings, links and pictures.
import DOMPurify from 'dompurify';
import { cleanAuthor } from './author.js';

const $ = (id) => document.getElementById(id);
const parse = (html) => new DOMParser().parseFromString(html, 'text/html');

export function cleanPaste(html, text) {
  if (!html.trim()) {
    const doc = parse('');
    for (const block of text.split(/\r?\n\s*\n/)) {
      const p = doc.createElement('p');
      block.trim().split(/\r?\n/).forEach((line, i) => p.append(...(i ? [doc.createElement('br')] : []), line));
      if (p.textContent) doc.body.append(p);
    }
    return doc.body.innerHTML;
  }
  const doc = parse(html);
  // Google Docs wraps everything in a <b> that isn't meant to be bold.
  doc.querySelectorAll('b[id^="docs-internal"]').forEach((b) => b.replaceWith(...b.childNodes));
  return DOMPurify.sanitize(doc.body.innerHTML, {
    USE_PROFILES: { html: true, mathMl: true },
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'select', 'textarea', 'video', 'audio', 'dialog'],
    FORBID_ATTR: ['style', 'class', 'id'],
  });
}

// Fills in the title and author from the pasted text, unless the reader already typed them.
function fillIn() {
  const box = $('paste-body');
  const lines = box.innerText.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!$('paste-title').value) {
    $('paste-title').value = (box.querySelector('h1')?.textContent.trim() || lines[0] || '').replace(/\s+/g, ' ').slice(0, 200);
  }
  if (!$('paste-author').value) {
    const byline = lines.slice(0, 12).find((l) => /^(written )?by:?\s+\S/i.test(l) && l.length < 80);
    $('paste-author').value = cleanAuthor(byline);
  }
  const count = box.querySelectorAll('img').length;
  $('paste-pictures').textContent = count ? `${count} picture${count > 1 ? 's' : ''} will be saved too.` : '';
}

export function openPaste(url = '') {
  $('paste').reset();
  $('paste-body').replaceChildren();
  $('paste-pictures').textContent = '';
  $('paste-url').value = url;
}
export const pasteHasText = () => !$('paste').hidden && Boolean($('paste-body').textContent.trim());

// onSave({ url, pasted: { html, title, author } })
export function setUpPaste(onSave, say) {
  const box = $('paste-body');
  box.addEventListener('paste', (e) => {
    e.preventDefault();
    const html = cleanPaste(e.clipboardData.getData('text/html'), e.clipboardData.getData('text/plain'));
    if (!html) return say('There was no text to paste.');
    document.execCommand('insertHTML', false, html); // keeps undo working
    fillIn();
  });
  $('paste').onsubmit = (e) => {
    e.preventDefault();
    if (!box.innerText.trim() && !box.querySelector('img')) return say('Paste the article first.');
    fillIn();
    onSave({
      url: $('paste-url').value,
      pasted: { html: box.innerHTML, title: $('paste-title').value.trim(), author: $('paste-author').value.trim() },
    });
  };
}
