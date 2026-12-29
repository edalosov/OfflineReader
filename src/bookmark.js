// The "Save to Reader" bookmark. It runs on whatever page the reader is looking at,
// so save() must not use anything from outside its own body.
//
// It hands the page over as the reader's browser shows it, which also works for sites
// that build their pages with scripts, need a login, or turn servers away.
async function save(app) {
  const send = async (extra) => {
    const json = new Blob([JSON.stringify({ url: location.href, ...extra })]);
    const zipped = await new Response(json.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
    let binary = '';
    for (const byte of new Uint8Array(zipped)) binary += String.fromCharCode(byte);
    const data = btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
    // Browsers refuse extremely long addresses; the link alone still has a chance.
    if (data.length > 900_000) return send({});
    location.href = `${app}/#/add/z:${data}`;
  };

  if (/(^|\.)youtube\.com$/.test(location.hostname)) {
    if (!/[?&]v=/.test(location.search)) return send({});
    // Read what the transcript panel shows, opening it first if needed.
    const read = () => [...document.querySelectorAll('[target-id*="transcript"]')]
      .map((panel) => panel.innerText).find((text) => (text.match(/^\s*(\d+:)?\d+:\d\d/gm) || []).length > 2);
    if (read()) return send({ transcript: read() });
    document.querySelector('ytd-video-description-transcript-section-renderer button')?.click();
    const started = Date.now();
    const timer = setInterval(() => {
      const text = read();
      if (!text && Date.now() - started < 8000) return;
      clearInterval(timer);
      if (text) setTimeout(() => send({ transcript: read() }), 700); // let the rest of a long one appear
      else if (confirm('No transcript found on this page. Save the video without it?')) send({});
    }, 300);
    return;
  }

  if (document.contentType !== 'text/html') return send({}); // a PDF or picture
  const copy = document.documentElement.cloneNode(true);
  const shown = document.documentElement.querySelectorAll('img');
  copy.querySelectorAll('img').forEach((img, i) => {
    if (!shown[i]?.currentSrc || shown[i].currentSrc.startsWith('blob:')) return;
    img.closest('picture')?.querySelectorAll('source').forEach((s) => s.remove());
    for (const { name } of [...img.attributes]) if (name === 'srcset' || name.startsWith('data-')) img.removeAttribute(name);
    img.setAttribute('src', shown[i].currentSrc);
  });
  copy.querySelectorAll('script:not([type="application/ld+json"]), style, link, svg, iframe, template, input, textarea, noscript')
    .forEach((el) => el.remove());
  return send({ page: copy.outerHTML });
}
export const bookmarkLink = () => `javascript:${encodeURIComponent(`(${save})(${JSON.stringify(location.origin)})`)}`;

// The other end: what the bookmark sent, or null if it arrived damaged.
export async function readSent(text) {
  try {
    if (!text.startsWith('z:')) return JSON.parse(decodeURIComponent(text)); // bookmarks made before pages were sent
    const zipped = Uint8Array.from(atob(text.slice(2).replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
    return JSON.parse(await new Response(new Blob([zipped]).stream().pipeThrough(new DecompressionStream('gzip'))).text());
  } catch {
    return null;
  }
}
