// Offline Reader server. No runtime dependencies. It does four things:
//   1. serves the app from dist/
//   2. checks the password
//   3. fetches pages and images for the browser, which can't read other sites itself
//   4. keeps the library on disk so every device can sync it
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import zlib from 'node:zlib';

const PASSWORD = process.env.APP_PASSWORD || '';
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || (PASSWORD ? '0.0.0.0' : '127.0.0.1');
const DATA = path.resolve(process.env.DATA_DIR || 'data');
const DIST = path.join(import.meta.dirname, 'dist');
const ALLOW_PRIVATE = process.env.ALLOW_PRIVATE_NETWORK === '1';
const MAX_BYTES = 40 * 1024 * 1024;
const FETCH_TIMEOUT = 30_000;
const SESSION_DAYS = 365;

if (!PASSWORD && !['127.0.0.1', '::1', 'localhost'].includes(HOST)) {
  console.error('Set APP_PASSWORD before making Offline Reader reachable from other devices.');
  process.exit(1);
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- library on disk ----------

mkdirSync(path.join(DATA, 'content'), { recursive: true });
const LIBRARY = path.join(DATA, 'library.json');
// The id tells devices whether this is still the library they synced with. If the
// data was lost and started over, they upload their copies instead of deleting them.
let libraryId = randomUUID();
let library = {};
try {
  ({ id: libraryId, articles: library } = JSON.parse(readFileSync(LIBRARY, 'utf8')));
} catch (err) {
  // Only a missing file means "new library"; never start empty over a damaged one.
  if (err.code !== 'ENOENT') throw err;
  writeFileSync(LIBRARY, JSON.stringify({ id: libraryId, articles: library }));
}
let writing = Promise.resolve();
function saveLibrary() {
  const next = writing.then(async () => {
    await writeFile(`${LIBRARY}.tmp`, JSON.stringify({ id: libraryId, articles: library }));
    await rename(`${LIBRARY}.tmp`, LIBRARY);
  });
  writing = next.catch(() => {});
  return next;
}
const contentPath = (id) => path.join(DATA, 'content', id);

// ---------- sessions ----------

const sign = (text) => createHmac('sha256', `offline-reader:${PASSWORD}`).update(text).digest('hex');
const same = (a, b) => timingSafeEqual(Buffer.from(sign(a)), Buffer.from(sign(b)));

function signedIn(req) {
  if (!PASSWORD) return true;
  const token = /(?:^|;\s*)session=([^;]+)/.exec(req.headers.cookie || '')?.[1] || '';
  const [expires, signature = ''] = token.split('.');
  return Number(expires) > Date.now() && same(signature, sign(`session:${expires}`));
}

const failures = new Map();
function login(req, res, body) {
  const ip = req.socket.remoteAddress;
  const now = Date.now();
  const recent = (failures.get(ip) || []).filter((t) => t > now - 10 * 60_000);
  if (recent.length >= 10) throw new HttpError(429, 'Too many attempts. Try again in 10 minutes.');
  if (!same(String(body.password ?? ''), PASSWORD)) {
    failures.set(ip, [...recent, now]);
    throw new HttpError(403, 'That password isn’t right.');
  }
  failures.delete(ip);
  const expires = now + SESSION_DAYS * 86_400_000;
  setCookie(req, res, `${expires}.${sign(`session:${expires}`)}`, SESSION_DAYS * 86_400);
  json(res, 200, { ok: true });
}
function setCookie(req, res, value, maxAge) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `session=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure}`);
}

// ---------- fetching other sites ----------

// The server must not be usable to look inside the network it runs on, so
// addresses are checked at connection time, after DNS and on every redirect.
const blocked = new net.BlockList();
for (const [addr, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(addr, bits, 'ipv4');

function isPrivate(address) {
  if (net.isIPv4(address)) return blocked.check(address, 'ipv4');
  // Public IPv6 is 2000::/3. Refuse the rest, and the 6to4/NAT64 ranges that embed IPv4.
  const first = parseInt(address.split(':')[0] || '0', 16);
  return first < 0x2000 || first > 0x3fff || first === 0x2002;
}
function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const ok = addresses.filter((a) => !isPrivate(a.address));
    if (!ok.length) return callback(new HttpError(400, 'That address is on a private network.'));
    if (options.all) callback(null, ok);
    else callback(null, ok[0].address, ok[0].family);
  });
}

function openUrl(url, headers, signal) {
  if (!['http:', 'https:'].includes(url.protocol)) throw new HttpError(400, 'Only http and https links can be saved.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!ALLOW_PRIVATE && net.isIP(host) && isPrivate(host)) {
    throw new HttpError(400, 'That address is on a private network.');
  }
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    lib.get(url, { headers, signal, ...(ALLOW_PRIVATE ? {} : { lookup: safeLookup }) }, resolve)
      .on('error', reject);
  });
}

async function proxy(req, res, target) {
  let url;
  try {
    url = new URL(target);
  } catch {
    throw new HttpError(400, 'That isn’t a valid link.');
  }
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), FETCH_TIMEOUT);
  res.on('close', () => abort.abort());
  try {
    const headers = {
      // Ask as the reader's own browser, so sites send the page that browser would get.
      'User-Agent': req.headers['user-agent'] || 'Mozilla/5.0',
      'Accept-Language': req.headers['accept-language'] || 'en',
      Accept: 'text/html,application/xhtml+xml,image/*,application/pdf;q=0.9,*/*;q=0.8',
      'Accept-Encoding': 'gzip, deflate, br',
    };
    const jar = new Map(); // some sites redirect in a loop unless cookies stick
    let upstream;
    for (let hop = 0; ; hop++) {
      const cookies = [...(jar.get(url.host) || new Map())].map(([k, v]) => `${k}=${v}`).join('; ');
      upstream = await openUrl(url, cookies ? { ...headers, Cookie: cookies } : headers, abort.signal);
      for (const line of upstream.headers['set-cookie'] || []) {
        const [, name, value] = /^([^=;]+)=([^;]*)/.exec(line) || [];
        if (!name) continue;
        if (!jar.has(url.host)) jar.set(url.host, new Map());
        jar.get(url.host).set(name, value);
      }
      if (![301, 302, 303, 307, 308].includes(upstream.statusCode) || !upstream.headers.location) break;
      upstream.destroy();
      if (hop === 8) throw new HttpError(502, 'That link redirects too many times.');
      url = new URL(upstream.headers.location, url);
    }
    if (upstream.statusCode !== 200) {
      upstream.destroy();
      throw new HttpError(502, `The site refused the request (error ${upstream.statusCode}).`);
    }
    // Always sent as opaque bytes: another site's HTML must never run on this origin.
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Source-Type': encodeURIComponent(upstream.headers['content-type'] || ''),
      'X-Source-Url': encodeURIComponent(url.href),
    });
    const encoding = (upstream.headers['content-encoding'] || '').toLowerCase();
    const unzip = encoding === 'br' ? [zlib.createBrotliDecompress()]
      : /^(x-)?gzip$|^deflate$/.test(encoding) ? [zlib.createUnzip()] : [];
    await pipeline(upstream, ...unzip, limit(MAX_BYTES), res);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if (abort.signal.aborted) throw new HttpError(504, 'The site took too long to answer.');
    throw new HttpError(502, err.code === 'ENOTFOUND' ? 'That site doesn’t exist.' : 'Couldn’t reach that site.');
  } finally {
    clearTimeout(timer);
  }
}

function limit(max) {
  let total = 0;
  return new Transform({
    transform(chunk, _enc, done) {
      total += chunk.length;
      done(total > max ? new HttpError(413, 'That file is too large to save.') : null, chunk);
    },
  });
}

// ---------- API ----------

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
async function readJson(req) {
  let text = '';
  for await (const chunk of req.setEncoding('utf8')) {
    text += chunk;
    if (text.length > 100_000) throw new HttpError(413, 'Request too large.');
  }
  try {
    const body = JSON.parse(text);
    if (body && typeof body === 'object') return body;
  } catch { /* handled below */ }
  throw new HttpError(400, 'Invalid request.');
}
const stateFrom = (body) => ({
  archived: Boolean(body.archived),
  progress: Math.min(1, Math.max(0, Number(body.progress) || 0)),
});

async function api(req, res, url) {
  // Block other websites from calling the API through the reader's browser.
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin') throw new HttpError(403, 'Cross-site request refused.');
  if (!PASSWORD && !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host || '')) {
    throw new HttpError(403, 'Set APP_PASSWORD on the server to use Offline Reader from another address.');
  }
  const route = `${req.method} ${url.pathname}`;
  if (route === 'POST /api/login') return login(req, res, await readJson(req));
  if (!signedIn(req)) throw new HttpError(401, 'Please sign in.');
  if (route === 'POST /api/logout') {
    setCookie(req, res, '', 0);
    return json(res, 200, { ok: true });
  }
  if (route === 'GET /api/fetch') return proxy(req, res, url.searchParams.get('url') || '');
  if (route === 'GET /api/articles') return json(res, 200, { id: libraryId, articles: Object.values(library) });

  const [, id, content] = /^\/api\/articles\/([0-9a-f-]{36})(\/content)?$/.exec(url.pathname) || [];
  if (!id) throw new HttpError(404, 'Not found.');

  if (content && req.method === 'PUT') {
    const tmp = `${contentPath(id)}.tmp`;
    try {
      await pipeline(req, limit(MAX_BYTES), createWriteStream(tmp));
      await rename(tmp, contentPath(id));
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    return json(res, 200, { ok: true });
  }
  if (content && req.method === 'GET') {
    const info = await stat(contentPath(id)).catch(() => null);
    if (!info || !library[id]) throw new HttpError(404, 'Not found.');
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': info.size, 'Cache-Control': 'no-store' });
    return pipeline(createReadStream(contentPath(id)), res);
  }
  if (!content && req.method === 'PUT') {
    const body = await readJson(req);
    if (!(await stat(contentPath(id)).catch(() => null))) throw new HttpError(409, 'Upload the content first.');
    const text = (v, max) => String(v ?? '').slice(0, max);
    library[id] = {
      id,
      url: text(body.url, 4000),
      title: text(body.title, 500),
      site: text(body.site, 200),
      byline: text(body.byline, 200),
      excerpt: text(body.excerpt, 500),
      kind: body.kind === 'pdf' ? 'pdf' : 'article',
      words: Number(body.words) || 0,
      size: Number(body.size) || 0,
      addedAt: Number(body.addedAt) || Date.now(),
      ...stateFrom(body),
    };
    await saveLibrary();
    return json(res, 200, { ok: true });
  }
  if (!content && req.method === 'PATCH') {
    const body = await readJson(req);
    if (!library[id]) throw new HttpError(404, 'Not found.');
    Object.assign(library[id], stateFrom(body));
    await saveLibrary();
    return json(res, 200, { ok: true });
  }
  if (!content && req.method === 'DELETE') {
    delete library[id];
    await saveLibrary();
    await rm(contentPath(id), { force: true });
    return json(res, 200, { ok: true });
  }
  throw new HttpError(405, 'Not allowed.');
}

// ---------- app files ----------

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json',
};
async function appFile(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Not allowed.');
  const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const type = TYPES[path.extname(name)];
  if (!type || !/^[\w.-]+$/.test(name)) throw new HttpError(404, 'Not found.');
  const body = await readFile(path.join(DIST, name)).catch(() => {
    throw new HttpError(404, 'Not found.');
  });
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy',
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; " +
    "manifest-src 'self'; worker-src 'self'; form-action 'self'; frame-ancestors 'none'");
  try {
    const url = new URL(req.url, 'http://app');
    await (url.pathname.startsWith('/api/') ? api(req, res, url) : appFile(req, res, url));
  } catch (err) {
    if (res.headersSent) return res.destroy();
    if (!(err instanceof HttpError)) console.error(err);
    json(res, err.status || 500, { error: err.status ? err.message : 'Something went wrong on the server.' });
  }
});
server.listen(PORT, HOST, () => {
  console.log(`Offline Reader is running at http://localhost:${PORT}`);
  if (!PASSWORD) console.log('Only this computer can open it. Set APP_PASSWORD to use it from other devices.');
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    await writing;
    process.exit(0);
  });
}
