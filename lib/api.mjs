// The whole server API: one endpoint, /api?path=..., so it needs no routing setup.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { PART_SIZE } from '../src/parts.js';
import { HttpError } from './http-error.mjs';
import { mergeHighlights } from '../src/highlights.js';
import { validYear } from '../src/year.js';
import { notionReady, sendHighlights } from './notion.mjs';
import { proxy } from './remote.mjs';

const PASSWORD = process.env.APP_PASSWORD || '';
const ON_VERCEL = Boolean(process.env.VERCEL);
const HAS_DATABASE = Boolean(process.env.DATABASE_URL || process.env.POSTGRES_URL);
const SESSION_DAYS = 365;

const store = HAS_DATABASE ? await import('./store-postgres.mjs')
  : ON_VERCEL ? null
  : await import('./store-files.mjs');

// ---------- sessions ----------

const sign = (text) => createHmac('sha256', `offline-reader:${PASSWORD}`).update(text).digest('hex');
const same = (a, b) => timingSafeEqual(Buffer.from(sign(a)), Buffer.from(sign(b)));

function signedIn(req) {
  if (!PASSWORD) return true;
  const token = /(?:^|;\s*)session=([^;]+)/.exec(req.headers.cookie || '')?.[1] || '';
  const [expires, signature = ''] = token.split('.');
  return Number(expires) > Date.now() && same(signature, sign(`session:${expires}`));
}
async function login(req, res) {
  const body = await readJson(req);
  const ip = (ON_VERCEL && req.headers['x-real-ip']) || req.socket.remoteAddress || 'unknown';
  if (await store.countFailures(ip) >= 10) throw new HttpError(429, 'Too many attempts. Try again in 10 minutes.');
  if (!same(String(body.password ?? ''), PASSWORD)) {
    await store.addFailure(ip);
    throw new HttpError(403, 'That password isn’t right.');
  }
  const expires = Date.now() + SESSION_DAYS * 86_400_000;
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie',
    `session=${expires}.${sign(`session:${expires}`)}; Path=/; Max-Age=${SESSION_DAYS * 86_400}; HttpOnly; SameSite=Strict${secure}`);
  json(res, 200, { ok: true });
}

// ---------- requests ----------

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
async function readBody(req, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw new HttpError(413, 'Request too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function readJson(req) {
  const text = (await readBody(req, 2_000_000)).toString();
  try {
    const body = JSON.parse(text);
    if (body && typeof body === 'object') return body;
  } catch { /* handled below */ }
  throw new HttpError(400, 'Invalid request.');
}
// Postgres can't store NUL characters.
const text = (v, max) => String(v ?? '').replaceAll('\0', '').slice(0, max).toWellFormed();
// Which Notion block belongs to a highlight is only ever set by the server.
function highlightsFrom(body) {
  if (!body.highlights || typeof body.highlights !== 'object') return undefined;
  return Object.fromEntries(Object.entries(body.highlights)
    .filter(([id, x]) => /^[0-9a-f-]{36}$/.test(id) && x && typeof x === 'object').slice(0, 1000)
    .map(([id, x]) => [id, {
      text: text(x.text, 20_000), quote: text(x.quote, 20_000), start: Number(x.start) || 0, at: Number(x.at) || 0,
      sent: Boolean(x.sent), deleted: Boolean(x.deleted), gone: Boolean(x.gone),
    }]));
}
// Applies what a device sent, joining its highlights with those already here.
const applyTo = (stored, changes, body) => ({
  ...changes,
  highlights: mergeHighlights(stored?.highlights, highlightsFrom(body)),
  year: changes.year ?? stored?.year,
  ...(stored?.notion ? { notion: stored.notion } : {}),
  ...(stored?.notionHeading ? { notionHeading: stored.notionHeading } : {}),
});
const stateFrom = (body) => ({
  archived: Boolean(body.archived),
  progress: Math.min(1, Math.max(0, Number(body.progress) || 0)),
  // Left alone when missing: a device still running an older version doesn't send them.
  ...(body.read === undefined ? {} : { read: Boolean(body.read) }),
  ...(body.theme === undefined ? {} : { theme: text(body.theme, 40) }),
});
function articleFrom(id, body) {
  return {
    id,
    url: text(body.url, 4000),
    title: text(body.title, 500),
    site: text(body.site, 200),
    byline: text(body.byline, 200),
    year: body.year === undefined ? undefined : validYear(body.year),
    excerpt: text(body.excerpt, 500),
    kind: ['pdf', 'video'].includes(body.kind) ? body.kind : 'article',
    edited: Boolean(body.edited),
    version: Number(body.version) || 0,
    words: Number(body.words) || 0,
    size: Number(body.size) || 0,
    addedAt: Number(body.addedAt) || Date.now(),
    ...stateFrom(body),
  };
}

async function route(req, res) {
  // Block other websites from calling the API through the reader's browser.
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin') throw new HttpError(403, 'Cross-site request refused.');
  // The password is optional on Vercel: without one, anyone with the address has full access.
  // On your own computer, this check keeps other websites from reaching the app under a false name.
  if (!PASSWORD && !ON_VERCEL && !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host || '')) {
    throw new HttpError(403, 'Set APP_PASSWORD on the server to use Offline Reader from another address.');
  }
  if (!store) throw new HttpError(500, 'Setup isn’t finished: connect a Postgres database to the project, then redeploy.');

  const params = new URL(req.url, 'http://app').searchParams;
  const path = params.get('path') || '';
  const action = `${req.method} ${path}`;
  if (action === 'POST login') return login(req, res);
  if (!signedIn(req)) throw new HttpError(401, 'Please sign in.');
  if (action === 'GET fetch') return proxy(req, res, params.get('url') || '');
  if (action === 'GET articles') return json(res, 200, { ...(await store.list()), notion: notionReady });

  const [, id, content] = /^articles\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(\/content|\/notion)?$/.exec(path) || [];
  if (!id) throw new HttpError(404, 'Not found.');

  if (content === '/notion') {
    if (req.method !== 'POST') throw new HttpError(405, 'Not allowed.');
    if (!notionReady) throw new HttpError(400, 'Notion isn’t connected.');
    let problem;
    const article = await store.update(id, async (stored) => {
      problem = await sendHighlights(stored);
      return stored;
    });
    if (!article) throw new HttpError(404, 'Not found.');
    return json(res, 200, { highlights: article.highlights, year: article.year, problem: problem && (problem instanceof HttpError ? problem.message : 'Something went wrong with Notion.') });
  }
  if (content) {
    const part = Number(params.get('part'));
    if (!Number.isInteger(part) || part < 0 || part > 20) throw new HttpError(400, 'Invalid request.');
    if (req.method === 'PUT') {
      await store.putPart(id, part, await readBody(req, PART_SIZE));
      return json(res, 200, { ok: true });
    }
    if (req.method === 'GET') {
      const bytes = await store.getPart(id, part);
      if (!bytes) throw new HttpError(404, 'Not found.');
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
      return res.end(bytes);
    }
  } else if (req.method === 'PUT') {
    // Listed only once all of its content has arrived.
    const body = await readJson(req);
    const article = articleFrom(id, body);
    if (!(await store.putArticle(id, article.size, (stored) => applyTo(stored, article, body)))) throw new HttpError(409, 'The upload is incomplete.');
    return json(res, 200, { ok: true });
  } else if (req.method === 'PATCH') {
    const body = await readJson(req);
    if (!(await store.update(id, (stored) => applyTo(stored, { ...stored, ...stateFrom(body) }, body)))) throw new HttpError(404, 'Not found.');
    return json(res, 200, { ok: true });
  } else if (req.method === 'DELETE') {
    await store.remove(id);
    return json(res, 200, { ok: true });
  }
  throw new HttpError(405, 'Not allowed.');
}

export default async function handler(req, res) {
  try {
    await route(req, res);
  } catch (err) {
    if (res.headersSent) return res.destroy();
    if (!(err instanceof HttpError)) console.error(err);
    json(res, err instanceof HttpError ? err.status : 500,
      { error: err instanceof HttpError ? err.message : 'Something went wrong on the server.' });
  }
}
