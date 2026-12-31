// Runs the real server and a real browser against a small fake website.
// With DATABASE_URL set it tests the Postgres storage, and WIPES that database's reader_ tables.
// Needs Playwright with Chromium: npm i -D playwright && npx playwright install chromium
import assert from 'node:assert/strict';
import { yearOf } from '../src/year.js';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';

const { chromium } = createRequire(import.meta.url)('playwright');
const SHOTS = process.env.SHOTS;
const png = readFileSync('public/icon-512.png');
const para = 'The lighthouse keeper wrote everything down, because paper kept working when the radio did not. ';
for (const [html, year] of [
  ['<meta content="2021-03-04" property="article:published_time"><p>May 5, 2024</p>', '2021'],
  ['<script type="application/ld+json">{"datePublished": "2018-01-02T00:00Z"}</script>', '2018'],
  [String.raw`<script>JSON.parse("{\"post_date\":\"2023-11-02T10:00:00Z\"}")</script>`, '2023'],
  ['<h1>Dreams</h1><p>12 April 2024</p><time datetime="2017-02-01">', '2017'],
  ['<h1>Dreams</h1><span>April 12, 2024</span>', '2024'],
  ['<h1>Dreams</h1><p>In 1984 there were 2000 of them.</p>', ''],
]) assert.equal(yearOf(html), year, html);
const pages = {
  '/story': ['text/html', `<!doctype html><title>The Keeper’s Notebook</title><nav>Home About</nav><article><h1>The Keeper’s Notebook</h1>
    <p>${para.repeat(6)}</p><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="/pic.png" alt="Lamp" onerror="window.hacked=1">
    <script>window.hacked=1</script><p onclick="window.hacked=1">${para.repeat(8)} <a href="/other">relative link</a> <a href="#note">note</a></p>
    ${`<p>${para.repeat(8)}</p>`.repeat(8)}<p id="note">Footnote about zebras. ${para.repeat(3)}</p></article>`],
  '/latin': ['text/html; charset=iso-8859-1', Buffer.from(`<title>Caf\u00e9</title><article>${`<p>Un caf\u00e9 tr\u00e8s fort. ${para.repeat(3)}</p>`.repeat(4)}</article>`, 'latin1')],
  '/slow': ['text/html', `<title>Slow Pictures</title><article>${`<p>${para.repeat(4)}</p>`.repeat(4)}<img src="/hangs.png" alt="Never arrives"><div class="image-gallery"><div><img src="/pic.png"><img src="/pic.png?2"></div></div><figure><button><img src="/pic.png?3"></button></figure><p>${para.repeat(4)}</p></article>`],
  '/art': ['text/html', `<title>A painter and her gallery - by Ana Ruiz - Art Weekly</title><script type="application/ld+json">{"@graph":[{"@type":"NewsArticle","author":[{"@id":"#a"},{"@type":"Person","name":"Bo Lee"}]},{"@id":"#a","@type":"Person","name":"ANA RUIZ"}]}</script><article>${'<p>The artist showed new paintings at the museum. Each canvas took a year, and the exhibition drew photographers and curators.</p>'.repeat(6)}</article>`],
  '/credits': ['text/html', `<title>Silhouettes</title><div class="body"><div class="wrap"><figure><a href="/pic.png"><img src="/pic.png?9"></a><figcaption>from <a href="/x">In Defense of the Silhouette, a long linked credit</a> by Yoona</figcaption></figure></div><p>${para.repeat(4)}</p><p>${para.repeat(4)}</p><div><iframe src="data:text/html,%3Cblockquote data-permalink=%22https%3A%2F%2Fwww.instagram.com%2Fp%2FAbC-12_x%2F%3Futm%22%3E"></iframe></div><p>${para.repeat(4)}</p></div>`],
  '/habits': ['text/html', `<title>Small habits beat willpower</title><meta name="author" content="By Sam Okafor | Staff"><article>${'<p>Pick one task, set a routine, and protect your focus. A calendar with fewer goals helps against distraction and procrastination.</p>'.repeat(6)}</article>`],
  '/app': ['text/html; charset=utf-8', `<meta property="article:published_time" content="2019-05-04T10:00:00Z"><title>Built by scripts</title><div id="root"></div><script>
    document.getElementById('root').innerHTML = '<article><h1>Built by scripts</h1>' + ${JSON.stringify(`<p>Only a browser sees ünïcode zinnias. ${para.repeat(4)}</p>`.repeat(5))} + '<img src="/pic.png"></article>';</script>`],
  '/empty': ['text/html', '<title>App</title><div id="root"></div>'],
  '/doc.pdf': ['application/pdf', Buffer.concat([Buffer.from('%PDF-1.4 fake'), randomBytes(8_000_000)])],
  '/pic.png': ['image/png', png],
};
const site = http.createServer((req, res) => {
  if (req.url === '/hangs.png') return; // never answers
  if (req.url === '/moved') return res.writeHead(302, { Location: '/story' }).end();
  const hit = pages[req.url.split('?')[0]];
  if (!hit) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': hit[0] }).end(hit[1]);
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const SITE_PORT = site.address().port;
const SITE = `http://localhost:${SITE_PORT}`;

const dir = mkdtempSync(path.join(tmpdir(), 'reader-'));
const running = new Set();
async function start(port, env) {
  const child = spawn(process.execPath, ['bin/local.mjs'], { env: { ...process.env, PORT: port, DATA_DIR: dir, ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  { const started = child; process.on('exit', () => started.kill()); } // even when a test crashes
  running.add(child);
  await new Promise((r) => child.stdout.once('data', r));
  return () => new Promise((r) => { running.delete(child); child.once('exit', r); child.kill(); });
}
const PORT = Number(process.env.TEST_PORT) || 3987;
const DB = process.env.DATABASE_URL;
// Stands in for YouTube, inside the browser.
const captions = (word) => `Transcript\nSearch in video\n${Array.from({ length: 40 }, (_, i) => `0:${String(i).padStart(2, '0')}\n${i} seconds\n${word} number ${i} of the talk${i % 5 ? '' : '.'}`).join('\n')}\nEnglish (auto-generated)`;
const ytData = { a: { videoPrimaryInfoRenderer: { title: { runs: [{ text: 'A Talk <b>on</b> Lamps' }] } }, videoOwnerRenderer: { title: { runs: [{ text: 'Harbour Channel' }] } },
  attributedDescription: { content: 'All about lamps.\nhttps://example.com/lamps' },
  list: [['Start', '0:00'], ['Bright part', '0:20']].map(([t, d]) => ({ macroMarkersListItemRenderer: { title: { simpleText: t }, timeDescription: { simpleText: d } } })) } };
async function fakeYouTube(context) {
  await context.route((url) => url.pathname === '/api' && /youtube|ytimg/.test(url.searchParams.get('url') || ''), (r) => {
    const target = new URL(r.request().url()).searchParams.get('url');
    if (target.includes('ytimg')) return target.includes('hqdefault') ? r.fulfill({ body: png, headers: { 'X-Source-Type': 'image%2Fpng', 'X-Source-Url': encodeURIComponent(target) } }) : r.fulfill({ status: 502, json: { error: 'no' } });
    if (target.includes('oembed')) return r.fulfill({ status: 502, json: { error: 'no' } });
    return r.fulfill({ body: `<script>var ytInitialData = ${JSON.stringify(ytData)};</script>`, headers: { 'X-Source-Type': 'text%2Fhtml', 'X-Source-Url': encodeURIComponent(target) } });
  });
  await context.route('https://www.youtube.com/**', (r) => r.fulfill({ contentType: 'text/html', body: `<ytd-video-description-transcript-section-renderer><button onclick="setTimeout(()=>{document.querySelector('[target-id]').hidden=false},400)">Show transcript</button></ytd-video-description-transcript-section-renderer><div target-id="engagement-panel-searchable-transcript" hidden style="white-space:pre">${captions('Bookmarked')}</div>` }));
}
async function wipe() {
  if (!DB) return rmSync(dir, { recursive: true });
  const client = new pg.Client(DB);
  await client.connect();
  await client.query('DROP TABLE IF EXISTS reader_library, reader_articles, reader_parts, reader_login_failures');
  await client.end();
}
const APP = `http://localhost:${PORT}`;
// Stands in for Notion: one page, as a list of blocks.
const NOTION_PAGE = '1a2b3c4d5e6f47088899aabbccddeeff';
const notion = { blocks: [], down: false };
const notionServer = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const reply = (status, data) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
  if (req.headers.authorization !== 'Bearer secret') return reply(401, {});
  if (notion.down) return reply(404, { message: 'no such page' });
  const id = req.url.split('/')[3];
  if (req.method === 'DELETE') {
    notion.blocks = notion.blocks.filter((x) => x.id !== id);
    return reply(200, {});
  }
  if (req.url !== `/v1/blocks/${NOTION_PAGE}/children`) return reply(404, {});
  const { children, position } = JSON.parse(body);
  const after = position?.after_block.id;
  const at = after ? notion.blocks.findIndex((x) => x.id === after) + 1 : notion.blocks.length;
  if (after && !at) return reply(404, {});
  const added = children.map((x) => ({ id: randomBytes(16).toString('hex'), type: x.type, text: x[x.type].rich_text?.map((t) => t.text.content).join('') ?? x[x.type].url ?? '' }));
  notion.blocks.splice(at, 0, ...added);
  return reply(200, { results: added });
});
await new Promise((r) => notionServer.listen(0, '127.0.0.1', r));
const onPage = () => notion.blocks.map((x) => `${x.type}: ${x.text}`.replace(/: $/, ''));
const env = {
  APP_PASSWORD: 'correct horse', ALLOW_PRIVATE_NETWORK: '1', NOTION_TOKEN: 'secret',
  NOTION_PAGE: `https://www.notion.so/me/Cafe-Quotes-${NOTION_PAGE}?pvs=4`, NOTION_API_URL: `http://127.0.0.1:${notionServer.address().port}`,
};
let browser;
let lastPage;
const step = (name) => console.log(`ok - ${name}`);
try {
  if (DB) await wipe();
  let stop = await start(PORT, env);
  assert.equal((await fetch(`${APP}/api?path=articles`)).status, 401);
  assert.equal((await fetch(`${APP}/api?path=fetch&url=${SITE}/story`)).status, 401);
  assert.equal((await fetch(`${APP}/..%2fpackage.json`)).status, 404);
  step('nothing is reachable without the password');

  browser = await chromium.launch();
  const device = async (options) => {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    lastPage = page;
    page.on('pageerror', (e) => { throw e; });
    await page.goto(APP);
    await page.fill('#password', 'wrong');
    await page.click('#login button');
    await page.getByText('isn’t right').waitFor();
    await page.fill('#password', 'correct horse');
    await page.click('#login button');
    await page.locator('#library').waitFor();
    return { context, page };
  };
  const save = async (page, link) => { await page.fill('#link', link); await page.click('#add button'); };
  const a = await device({ viewport: { width: 1100, height: 800 } });
  step('sign in');

  await save(a.page, `${SITE}/moved?utm_source=x`);
  await save(a.page, `${SITE}/latin`);
  await save(a.page, `${SITE}/doc.pdf`);
  await save(a.page, `${SITE}/empty`);
  await a.page.getByText('didn’t send the article').waitFor();
  for (const title of ['The Keeper’s Notebook', 'Café', 'doc']) await a.page.getByRole('link', { name: title, exact: true }).waitFor();
  await save(a.page, `${SITE}/latin#x`);
  await a.page.getByText('Already saved').waitFor();
  assert.equal(await a.page.locator('#list li').count(), 4);
  await a.page.getByText('· up to date').waitFor();
  step('saves articles, redirects, old encodings and PDFs; explains failures; no duplicates');
  if (SHOTS) await a.page.screenshot({ path: `${SHOTS}/library.png` });

  await stop();
  site.closeAllConnections();
  await new Promise((r) => site.close(r));
  await a.context.setOffline(true);
  await a.page.reload();
  await a.page.getByText('· offline').waitFor();
  await a.page.getByRole('link', { name: 'The Keeper’s Notebook' }).click();
  const image = a.page.locator('#article-body img');
  await image.waitFor();
  await a.page.waitForFunction(() => document.querySelector('#article-body img').naturalWidth > 100);
  assert.equal(await a.page.evaluate(() => window.hacked), undefined);
  assert.equal(await a.page.getByText('relative link').getAttribute('href'), `${SITE}/other`);
  if (SHOTS) await a.page.screenshot({ path: `${SHOTS}/reader.png` });
  await a.page.getByRole('link', { name: 'note', exact: true }).click();
  await a.page.waitForFunction(() => scrollY > 500);
  await a.page.evaluate(() => scrollTo(0, 900));
  await a.page.waitForTimeout(700);
  const y = await a.page.evaluate(() => scrollY);
  await a.page.reload();
  await a.page.waitForFunction((y) => Math.abs(scrollY - y) < 40, y);
  await a.page.click('#back');
  await a.page.getByText('min left').waitFor();
  await a.page.getByRole('link', { name: 'The Keeper’s Notebook' }).click();
  await a.page.waitForFunction((y) => Math.abs(scrollY - y) < 40, y);
  step('with server, site and network all gone: opens, reads, shows images, keeps the place');

  await a.page.getByRole('link', { name: 'Library' }).click();
  await a.page.fill('#search', 'zebras');
  assert.equal(await a.page.locator('#list li').count(), 1);
  await a.page.fill('#search', '');
  await a.page.locator('#list li', { hasText: 'Café' }).getByText('Archive').click();
  await a.page.waitForFunction(() => document.querySelectorAll('#list li').length === 3);
  await a.page.locator('#list li', { hasText: 'PDF' }).getByText('Delete').click();
  await a.page.waitForFunction(() => document.querySelectorAll('#list li').length === 2);
  await a.page.getByText('Undo').click();
  await a.page.waitForFunction(() => document.querySelectorAll('#list li').length === 3);
  await a.page.locator('#list li', { hasText: 'PDF' }).getByText('Delete').click();
  step('search, archive, delete and undo offline');

  await new Promise((r) => site.listen(SITE_PORT, '127.0.0.1', r));
  stop = await start(PORT, env);
  await a.context.setOffline(false);
  await a.page.reload();
  await a.page.getByText('· up to date').waitFor();
  const pdfHash = createHash('sha256').update(pages['/doc.pdf'][1]).digest('hex');
  await save(a.page, `${SITE}/doc.pdf`);
  await a.page.getByRole('link', { name: 'doc', exact: true }).waitFor();
  await a.page.getByText('· up to date').waitFor();
  const d = await device({});
  await d.page.getByRole('link', { name: 'doc', exact: true }).click();
  await d.page.getByText('Open PDF').waitFor();
  assert.equal(await d.page.evaluate(async () => {
    const db = await new Promise((r) => { const q = indexedDB.open('offline-reader'); q.onsuccess = () => r(q.result); });
    const all = await new Promise((r) => { const q = db.transaction('content').objectStore('content').getAll(); q.onsuccess = () => r(q.result); });
    const big = all.find((x) => x.byteLength > 5e6);
    const start = 4 + new Uint32Array(big, 0, 1)[0];
    const hash = await crypto.subtle.digest('SHA-256', big.slice(start));
    return [...new Uint8Array(hash)].map((x) => x.toString(16).padStart(2, '0')).join('');
  }), pdfHash);
  step('an 8 MB file arrives intact on another device');
  await a.page.locator('#list li', { hasText: 'PDF' }).getByText('Delete').click();
  await a.page.waitForTimeout(6500);
  await a.page.getByText('· up to date').waitFor();
  await d.context.close();
  const b = await device({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  await b.page.getByRole('link', { name: 'The Keeper’s Notebook' }).waitFor();
  await b.page.getByText('· up to date').waitFor();
  assert.equal(await b.page.locator('#list li').count(), 1);
  await b.page.getByRole('button', { name: 'Archive', exact: true }).first().click();
  await b.page.getByRole('link', { name: 'Café' }).waitFor();
  assert.equal(await b.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  step('offline changes reach a second device after a server restart');
  if (SHOTS) {
    await b.page.click('[data-tab=saved]');
    await b.page.screenshot({ path: `${SHOTS}/phone.png` });
    await b.page.getByRole('link', { name: 'The Keeper’s Notebook' }).click();
    await b.page.waitForTimeout(300);
    await b.page.evaluate(() => scrollTo(0, 0));
    await b.page.screenshot({ path: `${SHOTS}/phone-reader.png` });
  }
  await stop();

  await wipe();
  stop = await start(PORT, env);
  await a.page.reload();
  await a.page.getByText('2 on this device').waitFor();
  await a.page.getByText('· up to date').waitFor();
  const c = await device({});
  await c.page.getByText('2 on this device').waitFor();
  await save(c.page, `${SITE}/slow`);
  await c.page.getByRole('link', { name: 'Slow Pictures' }).waitFor({ timeout: 15_000 });
  await c.page.getByRole('link', { name: 'Slow Pictures' }).click();
  await c.page.getByText('Picture not saved: Never arrives (The site took too long to answer)').waitFor();
  assert.equal(await c.page.locator('#article-body img').count(), 3);
  await c.page.click('#back');

  await save(c.page, `${SITE}/credits`);
  await c.page.getByRole('link', { name: 'Silhouettes' }).click();
  await c.page.getByText('In Defense of the Silhouette').waitFor();
  assert.equal(await c.page.locator('#article-body img').count(), 1);
  assert.equal(await c.page.getByRole('link', { name: 'Instagram post' }).getAttribute('href'), 'https://www.instagram.com/p/AbC-12_x');
  // A screenshot can be pasted where the post was.
  await c.page.click('#edit');
  await c.page.locator('#paste').waitFor();
  await c.page.locator('#paste-body').evaluate(async (el, b64) => {
    el.focus();
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(b64), (x) => x.charCodeAt(0))], 'shot.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, png.toString('base64'));
  await c.page.getByText('1 new picture will be saved').waitFor();
  await c.page.click('#paste-save');
  await c.page.waitForFunction(() => document.querySelectorAll('#article-body img').length === 2);
  await c.page.click('#back');
  await c.page.locator('#list li', { hasText: 'Silhouettes' }).getByText('Delete').click();
  step('keeps pictures with linked credits, links embeds, and accepts pasted screenshots');

  await save(c.page, `${SITE}/art`);
  await save(c.page, `${SITE}/habits`);
  await c.page.getByRole('button', { name: 'Art 1' }).click();
  assert.equal(await c.page.locator('#list li').count(), 1);
  assert.match(await c.page.locator('#list h2').innerText(), /^A painter and her gallery by Ana Ruiz and Bo Lee$/);
  assert.equal(await c.page.locator('#list .author').evaluate((el) => getComputedStyle(el).fontWeight), '400');
  await c.page.getByRole('button', { name: 'Productivity 1' }).click();
  await c.page.getByRole('link', { name: 'Small habits' }).waitFor();
  assert.equal(await c.page.locator('#list h2').innerText(), 'Small habits beat willpower by Sam Okafor');
  c.page.once('dialog', (dialog) => dialog.accept('Work'));
  await c.page.locator('#list select').selectOption({ label: 'New theme…' });
  await c.page.getByRole('button', { name: 'Work 1' }).waitFor();
  await c.page.getByText('· up to date').waitFor();
  await b.page.goto(APP);
  await b.page.getByRole('button', { name: 'Work 1' }).waitFor();
  assert.equal(await b.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (SHOTS) await b.page.screenshot({ path: `${SHOTS}/themes-phone.png` });
  if (SHOTS) await c.page.click('#themes button');
  if (SHOTS) await c.page.screenshot({ path: `${SHOTS}/themes.png` });
  await fakeYouTube(c.context);
  await save(c.page, 'https://youtu.be/abcdefghijk?si=1');
  await c.page.getByText('Video without transcript').waitFor();
  await b.page.getByRole('link', { name: 'Library' }).click().catch(() => {});
  await c.page.getByText('· up to date').waitFor();
  await b.page.goto('about:blank');
  await b.page.goto(APP);
  await b.page.getByText('Video without transcript').waitFor();
  await c.page.getByRole('link', { name: 'A Talk <b>on</b> Lamps by Harbour Channel' }).click();
  await c.page.fill('#transcript-text', 'hello');
  await c.page.click('#transcript button');
  await c.page.getByText('doesn’t look like a transcript').waitFor();
  await c.page.fill('#transcript-text', captions('Pasted'));
  await c.page.click('#transcript button');
  await c.page.getByRole('heading', { name: 'Bright part' }).waitFor();
  const body = await c.page.innerText('#article-body');
  assert.match(body, /Pasted number 39 of the talk/);
  assert.doesNotMatch(body, /auto-generated|seconds|Search in video/);
  assert.equal(await c.page.getByRole('link', { name: '0:20' }).getAttribute('href'), 'https://www.youtube.com/watch?v=abcdefghijk&t=20s');
  await c.page.click('#back');
  await c.page.getByText('· up to date').waitFor();
  await b.page.goto('about:blank');
  await b.page.goto(APP);
  await b.page.getByText('Video, 1 min').waitFor();
  await b.page.fill('#search', 'pasted');
  assert.equal(await b.page.locator('#list li').count(), 1);
  await b.page.fill('#search', '');
  step('YouTube: details, pasted transcript with chapters, synced to the other device');

  const bookmark = decodeURIComponent((await c.page.getAttribute('#bookmark', 'href')).replace('javascript:', ''));
  await c.page.goto('https://www.youtube.com/watch?v=ABCDEFGHIJK');
  await c.page.evaluate((code) => { (0, eval)(code); }, bookmark);
  await c.page.waitForURL(`${APP}/`);
  await c.page.locator('#list li', { hasText: 'Video, 1 min' }).nth(1).waitFor();
  await c.page.locator('#list h2 a').first().click();
  await c.page.locator('#article-body').getByText('Bookmarked number 39').waitFor();
  await c.page.click('#back');
  await save(c.page, `${SITE}/app`);
  await c.page.locator('.failed').getByText('use “Paste the text” here').waitFor();
  await c.page.goto(`${SITE}/app`);
  await c.page.waitForFunction(() => document.images[0]?.complete);
  await c.page.keyboard.press('Control+A');
  await c.page.keyboard.press('Control+C');
  await c.page.goto(APP);
  await c.page.getByText('Paste the text', { exact: true }).click();
  await c.page.locator('#paste').waitFor();
  assert.equal(await c.page.inputValue('#paste-url'), `${SITE}/app`);
  await c.page.click('#paste-body');
  await c.page.keyboard.press('Control+V');
  await c.page.getByText('1 picture will be saved too').waitFor();
  assert.equal(await c.page.inputValue('#paste-title'), 'Built by scripts');
  await c.page.fill('#paste-author', 'Pat Copy');
  if (SHOTS) await c.page.screenshot({ path: `${SHOTS}/paste.png`, fullPage: true });
  await c.page.click('#paste-save');
  await c.page.getByRole('link', { name: 'Built by scripts by Pat Copy' }).click();
  await c.page.locator('#article-body').getByText('ünïcode zinnias').first().waitFor();
  assert.equal(await c.page.locator('#article-body img').count(), 1);
  assert.equal(await c.page.locator('#article-body h1').count(), 0);
  await c.page.click('#back');
  await c.page.getByText('· up to date').waitFor();
  for (const text of ['A note without a link\n\nBy Kim Doe\n\nFirst <b>version</b>.']) {
    await c.page.click('#paste-link a');
    await c.page.locator('#paste-body').evaluate((el, t) => {
      el.focus();
      const data = new DataTransfer();
      data.setData('text/plain', t);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, text);
    await c.page.click('#paste-save');
  }
  await c.page.getByRole('link', { name: 'A note without a link by Kim Doe' }).click();
  await c.page.locator('#article-body').getByText('First <b>version</b>.').waitFor();
  assert.equal(await c.page.locator('#original').isVisible(), false);
  await c.page.click('#back');
  await c.page.locator('#list li', { hasText: 'A note without' }).getByText('Delete').click();
  await c.page.locator('#list li', { hasText: 'A note without' }).waitFor({ state: 'detached' });
  // Read and unread, offline, before editing.
  const built = (page) => page.locator('#list li', { hasText: /Built by scripts|My own title/ });
  const UNREAD = '#list li:not(.read) .toggle';
  assert.equal(await c.page.locator('#list li.ready').count(), await c.page.locator(UNREAD).count());
  await c.context.setOffline(true);
  await built(c.page).getByText('Unread', { exact: true }).click();
  await built(c.page).getByText('Read', { exact: true }).waitFor();
  // Edit offline, then sync.
  await c.page.locator('#list li', { hasText: 'Built by scripts' }).getByText('Edit', { exact: true }).click();
  await c.page.getByText('Edit article').waitFor();
  await c.page.waitForFunction(() => document.querySelector('#paste-body img').naturalWidth > 100);
  if (SHOTS) await c.page.screenshot({ path: `${SHOTS}/edit.png`, fullPage: true });
  await c.page.fill('#paste-title', 'My own title - by hand');
  await c.page.fill('#paste-author', 'Editor');
  await c.page.fill('#paste-excerpt', 'My summary');
  await c.page.locator('#paste-body').evaluate((el) => { getSelection().collapse(el, 0); el.focus(); });
  await c.page.keyboard.type('Added sentence. ');
  await c.page.click('#paste-save');
  await c.page.locator('#article-body').getByText('Added sentence.').waitFor();
  assert.equal(await c.page.innerText('#article-title'), 'My own title - by hand by Editor');
  await c.page.waitForFunction(() => document.querySelector('#article-body img').naturalWidth > 100);
  await c.context.setOffline(false);
  await c.page.click('#back');
  await c.page.getByText('· up to date').waitFor();
  await b.page.goto('about:blank');
  await b.page.goto(APP);
  await b.page.getByText('My summary').waitFor();
  await built(b.page).getByText('Read', { exact: true }).waitFor();
  if (SHOTS) await b.page.screenshot({ path: `${SHOTS}/read-phone.png` });
  await b.page.getByRole('link', { name: 'My own title - by hand by Editor' }).click();
  await b.page.locator('#article-body').getByText('Added sentence.').waitFor();
  await b.page.waitForFunction(() => document.querySelector('#article-body img').naturalWidth > 100);
  assert.equal(await b.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await b.page.click('#mark-read');
  await b.page.locator('#mark-read', { hasText: 'Mark as read' }).waitFor();
  await b.page.click('#back');
  await built(b.page).getByText('Unread', { exact: true }).waitFor();
  await b.page.getByText('· up to date').waitFor();
  await c.page.reload();
  await built(c.page).getByText('Unread', { exact: true }).waitFor();
  if (SHOTS) { await c.page.locator('#list .toggle').nth(1).click(); await c.page.screenshot({ path: `${SHOTS}/read.png` }); await c.page.locator('#list .toggle').nth(1).click(); }
  step('every article starts unread; marking it read or unread syncs both ways');
  step('title, author, summary and text can be edited offline, and reach the other device');
  // Highlights, made offline on two devices.
  const select = (page, from, to) => page.evaluate(([from, to]) => {
    const body = document.querySelector('#article-body');
    const nodes = [];
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) nodes.push(walker.currentNode);
    const find = (words, end) => {
      const node = nodes.find((n) => n.data.includes(words));
      return [node, node.data.indexOf(words) + (end ? words.length : 0)];
    };
    getSelection().setBaseAndExtent(...find(from), ...find(to, true));
  }, [from, to]);
  const TOP = ['heading_3: My own title - by hand (2019)', `bookmark: ${SITE}/app`];
  await built(c.page).locator('h2 a').click();
  await c.page.locator('#article-body').getByText('Added sentence.').waitFor();
  await c.context.setOffline(true);
  await select(c.page, 'Only a browser', 'zinnias');
  await c.page.click('#marker');
  await c.page.getByText('Waiting to be added to Notion').waitFor();
  assert.equal(await c.page.locator('#article-body mark').first().innerText(), 'Only a browser sees ünïcode zinnias');
  await built(b.page).locator('h2 a').click();
  await b.page.locator('#article-body').getByText('Added sentence.').waitFor();
  await select(b.page, 'Added', 'sentence.');
  if (SHOTS) await b.page.screenshot({ path: `${SHOTS}/select-phone.png` });
  await b.page.locator('#marker').click();
  await b.page.getByText('In Notion', { exact: true }).waitFor();
  assert.deepEqual(onPage(), [...TOP, 'quote: Added sentence.', 'divider']);
  await b.page.click('#edit');
  await b.page.waitForFunction(() => document.querySelector('#paste-year').value === '2019'); // found by the server
  await b.page.click('#paste-cancel');
  notion.blocks.push({ id: 'mine', type: 'paragraph', text: 'my own note' });
  await c.context.setOffline(false);
  await c.page.reload();
  await c.page.click('#back');
  await c.page.getByText('2 highlights').waitFor();
  await c.page.getByText('· up to date').waitFor();
  assert.deepEqual(onPage(), [...TOP, 'quote: Added sentence.',
    'quote: Only a browser sees ünïcode zinnias', 'divider', 'paragraph: my own note']);
  await built(c.page).locator('h2 a').click();
  await c.page.waitForFunction(() => document.querySelectorAll('#highlight-list li').length === 2);
  if (SHOTS) await c.page.screenshot({ path: `${SHOTS}/highlights.png` });
  if (SHOTS) { await c.page.locator('#highlights').scrollIntoViewIfNeeded(); await c.page.screenshot({ path: `${SHOTS}/highlights-list.png` }); await c.page.evaluate(() => scrollTo(0, 0)); }
  step('highlights sync between devices and reach Notion once each, under their article');

  await c.page.locator('#article-body mark').first().click();
  await c.page.getByRole('button', { name: 'Remove highlight' }).click();
  await c.page.waitForFunction(() => document.querySelectorAll('#highlight-list li').length === 1);
  for (let i = 0; i < 50 && notion.blocks.length > 5; i++) await c.page.waitForTimeout(100);
  assert.equal(onPage().includes('quote: Added sentence.'), false);
  notion.down = true;
  await select(c.page, 'The lighthouse', 'keeper');
  await c.page.click('#marker');
  await c.page.getByText('Notion can’t find the page').waitFor();
  notion.down = false;
  await c.page.click('#back');
  await c.page.reload();
  for (let i = 0; i < 50 && notion.blocks.length < 6; i++) await c.page.waitForTimeout(100);
  assert.equal(onPage().filter((x) => x === 'quote: The lighthouse keeper').length, 1);
  await c.page.getByText('· up to date').waitFor();
  // Removing the last quotes takes the section away, but nothing else on the page.
  await built(c.page).locator('h2 a').click();
  for (let left = 2; left; left--) {
    await c.page.locator('#highlight-list button').first().click();
    await c.page.waitForFunction((n) => document.querySelectorAll('#highlight-list li').length === n, left - 1);
  }
  for (let i = 0; i < 50 && notion.blocks.length > 1; i++) await c.page.waitForTimeout(100);
  assert.deepEqual(onPage(), ['paragraph: my own note']);
  await c.page.click('#back');
  await c.page.getByText('· up to date').waitFor();
  step('removing a highlight removes its quote; Notion problems are explained and retried');
  // Pasting over a saved article replaces it, on the other device too.
  await c.page.click('#paste-link a');
  await c.page.fill('#paste-url', `${SITE}/app`);
  await c.page.click('#paste-body');
  await c.page.keyboard.type('A shorter replacement');
  await c.page.click('#paste-save');
  await c.page.getByRole('link', { name: 'A shorter replacement' }).waitFor();
  await c.page.getByText('· up to date').waitFor();
  await b.page.goto('about:blank');
  await b.page.goto(APP);
  await b.page.getByRole('link', { name: 'A shorter replacement' }).waitFor();
  await c.page.locator('#list li', { hasText: 'A shorter replacement' }).getByText('Delete').click();
  await c.page.waitForTimeout(6500);
  await c.page.getByText('· up to date').waitFor();
  step('a pasted article keeps pictures, needs no link, and can replace a saved one');
  await c.page.goto(`${SITE}/app`);
  await c.page.evaluate((code) => { (0, eval)(code); }, bookmark);
  await c.page.waitForURL(`${APP}/`);
  await c.page.getByRole('link', { name: 'Built by scripts' }).click();
  await c.page.locator('#article-body').getByText('ünïcode zinnias').first().waitFor();
  assert.equal(await c.page.locator('#article-body img').count(), 1);
  await c.page.click('#back');
  await c.page.locator('#list li', { hasText: 'Built by scripts' }).getByText('Delete').click();
  for (let n = 0; n < 2; n++) await c.page.locator('#list li', { hasText: 'Lamps' }).first().getByText('Delete').click();
  await c.page.waitForTimeout(6500);
  await c.page.getByText('· up to date').waitFor();
  step('the bookmark brings a video with its transcript, and rescues a page that failed from its link');
  step('shows the author; sorts by theme; a theme you choose reaches the other device');
  step('a picture that never loads is explained and doesn’t hold up the article; galleries are kept');
  step('a server that lost its data is refilled from a device');
  await stop();

  if (!DB) {
    stop = await start(PORT, { ...env, APP_PASSWORD: '', VERCEL: '1' });
    const page = await (await browser.newContext()).newPage();
    await page.goto(APP);
    await save(page, `${SITE}/story`);
    await page.getByText('Not saved yet: Setup isn’t finished').waitFor({ timeout: 8000 });
    await stop();
    step('unfinished setup is explained on the waiting link');
  }

  if (DB) {
    stop = await start(PORT, { ...env, APP_PASSWORD: '', VERCEL: '1' });
    const page = await (await browser.newContext()).newPage();
    await page.goto(APP);
    await page.getByRole('link', { name: 'Slow Pictures' }).waitFor({ timeout: 8000 });
    await save(page, `${SITE}/story`);
    await page.getByText('· up to date').waitFor({ timeout: 8000 });
    assert.equal(await page.locator('#login').isVisible(), false);
    await stop();
    step('works on Vercel without a password');
  }

  stop = await start(PORT, { APP_PASSWORD: '', ALLOW_PRIVATE_NETWORK: '' });
  for (const target of [`${APP}/`, 'http://169.254.169.254/', 'http://[::1]/', 'http://2130706433/', 'file:///etc/passwd']) {
    assert.equal((await fetch(`${APP}/api?path=fetch&url=${encodeURIComponent(target)}`)).status, 400, target);
  }
  assert.equal((await fetch(`${APP}/api?path=articles`, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  await stop();
  step('refuses private network addresses and cross-site calls');
} catch (err) {
  console.log('Page showed:', (await lastPage?.innerText('body').catch(() => '') || '').slice(0, 1500));
  throw err;
} finally {
  await browser?.close();
  for (const child of running) child.kill();
  site.close();
  notionServer.close();
  rmSync(dir, { recursive: true, force: true });
}
