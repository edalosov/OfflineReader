// The "Save to Reader" bookmark. It runs on whatever page the reader is looking at,
// so it must not use anything from outside its own body.
function save(app) {
  const send = (transcript) => {
    location.href = `${app}/#/add/${encodeURIComponent(JSON.stringify({ url: location.href, transcript }))}`;
  };
  if (!/(^|\.)youtube\.com$/.test(location.hostname) || !/[?&]v=/.test(location.search)) return send();
  // Read what the transcript panel shows, opening it first if needed.
  const read = () => [...document.querySelectorAll('[target-id*="transcript"]')]
    .map((panel) => panel.innerText).find((text) => (text.match(/^\s*(\d+:)?\d+:\d\d/gm) || []).length > 2);
  if (read()) return send(read());
  document.querySelector('ytd-video-description-transcript-section-renderer button')?.click();
  const started = Date.now();
  const timer = setInterval(() => {
    const text = read();
    if (!text && Date.now() - started < 8000) return;
    clearInterval(timer);
    if (text) setTimeout(() => send(read()), 700); // let the rest of a long one appear
    else if (confirm('No transcript found on this page. Save the video without it?')) send();
  }, 300);
}
export const bookmarkLink = () => `javascript:${encodeURIComponent(`(${save})(${JSON.stringify(location.origin)})`)}`;
