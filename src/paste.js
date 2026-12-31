// The page for pasting an article, also used to edit one that is already saved.
import DOMPurify from 'dompurify';
import { cleanAuthor } from './author.js';
import { validYear } from './year.js';

let editing = null; // id of the article being edited, or null for a new one
let changed = false;
let pictures = []; // addresses of its saved pictures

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

function countPictures() {
  const count = $('paste-body').querySelectorAll('img:not([data-asset])').length;
  $('paste-pictures').textContent = count ? `${count} ${editing ? 'new ' : ''}picture${count > 1 ? 's' : ''} will be saved too.` : '';
}
function showSavedPictures() {
  for (const img of $('paste-body').querySelectorAll('img[data-asset]')) img.src = pictures[img.dataset.asset] ?? '';
}

// Fills in the title and author from the pasted text, unless the reader already typed them.
function fillIn() {
  if (editing) return;
  const box = $('paste-body');
  const lines = box.innerText.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!$('paste-title').value) {
    $('paste-title').value = (box.querySelector('h1')?.textContent.trim() || lines[0] || '').replace(/\s+/g, ' ').slice(0, 200);
  }
  if (!$('paste-author').value) {
    const byline = lines.slice(0, 12).find((l) => /^(written )?by:?\s+\S/i.test(l) && l.length < 80);
    $('paste-author').value = cleanAuthor(byline);
  }
  countPictures();
}

// `saved` is { id, kind, title, author, url, excerpt, html, blobs } when editing.
export function openPaste(url = '', saved = null) {
  closePaste();
  editing = saved?.id ?? null;
  $('paste').reset();
  $('paste-heading').textContent = saved ? 'Edit article' : 'Paste an article';
  $('paste-help').hidden = Boolean(saved);
  $('paste-save').textContent = saved ? 'Save changes' : 'Save article';
  $('paste-content').hidden = saved?.kind === 'pdf';
  // A new article starts with the text; when editing, the short fields come first.
  if (saved) $('paste-save').before($('paste-content'));
  else $('paste-help').after($('paste-content'));
  $('paste-summary').hidden = !saved;
  $('paste-body').innerHTML = saved?.html ?? ''; // cleaned when it was saved
  $('paste-title').value = saved?.title ?? '';
  $('paste-author').value = saved?.author ?? '';
  $('paste-year').value = saved?.year ?? '';
  $('paste-excerpt').value = saved?.excerpt ?? '';
  $('paste-url').value = saved?.url ?? url;
  pictures = (saved?.blobs ?? []).map((b) => URL.createObjectURL(b));
  showSavedPictures();
  countPictures();
}
export function closePaste() {
  pictures.forEach((p) => URL.revokeObjectURL(p));
  pictures = [];
  editing = null;
  changed = false;
  $('paste-body').replaceChildren();
}
export const pasteInUse = () => !$('paste').hidden && (changed || Boolean(editing));

const dataUrl = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});

// onSave({ id, url, excerpt, html, title, author, year }); id is null for a new article, and
// html is null when the article's text can't be edited.
export function setUpPaste(onSave, say) {
  const box = $('paste-body');
  box.addEventListener('paste', async (e) => {
    e.preventDefault();
    const [copied, text] = [e.clipboardData.getData('text/html'), e.clipboardData.getData('text/plain')];
    // A screenshot or a single copied picture: use the picture itself, as its site may refuse to send it.
    const file = [...e.clipboardData.files].find((f) => f.type.startsWith('image/'));
    const justPicture = file && !parse(copied).body.textContent.trim() && !text.trim();
    const html = justPicture ? `<img src="${await dataUrl(file)}">` : cleanPaste(copied, text);
    if (!html) return say('There was no text to paste.');
    document.execCommand('insertHTML', false, html); // keeps undo working
    showSavedPictures();
    countPictures();
    fillIn();
  });
  $('paste').addEventListener('input', () => { changed = true; });
  $('paste-cancel').onclick = (e) => {
    if (changed && !confirm('Leave without saving?')) e.preventDefault();
  };
  $('paste').onsubmit = async (e) => {
    e.preventDefault();
    const editable = !$('paste-content').hidden;
    if (editable && !box.innerText.trim() && !box.querySelector('img')) return say('The article is empty.');
    fillIn();
    if (!$('paste-title').value.trim()) return say('Give it a title first.');
    const typed = $('paste-year').value.trim();
    const year = typed ? validYear(typed) : undefined;
    if (year === '') return say('The year should be four digits, like 2024.');
    $('paste-save').disabled = true;
    try {
      await onSave({
        id: editing,
        url: $('paste-url').value.trim(),
        excerpt: $('paste-excerpt').value.trim(),
        html: editable ? box.innerHTML : null,
        title: $('paste-title').value.trim(),
        author: $('paste-author').value.trim(),
        year,
      });
    } finally {
      $('paste-save').disabled = false;
    }
  };
}
