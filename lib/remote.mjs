// Fetches pages and images for the browser, which can't read other sites itself.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { HttpError } from './http-error.mjs';

const ALLOW_PRIVATE = process.env.ALLOW_PRIVATE_NETWORK === '1';
const MAX_BYTES = 40 * 1024 * 1024;
const FETCH_TIMEOUT = 30_000;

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

async function openPage(url, browser, signal) {
  const headers = {
    // Ask as the reader's own browser, so sites send the page that browser would get.
    'User-Agent': browser['user-agent'] || 'Mozilla/5.0',
    'Accept-Language': browser['accept-language'] || 'en',
    Accept: 'text/html,application/xhtml+xml,image/*,application/pdf;q=0.9,*/*;q=0.8',
    'Accept-Encoding': 'gzip, deflate, br',
  };
  const jar = new Map(); // some sites redirect in a loop unless cookies stick
  let upstream;
  for (let hop = 0; ; hop++) {
    const cookies = [...(jar.get(url.host) || new Map())].map(([k, v]) => `${k}=${v}`).join('; ');
    upstream = await openUrl(url, cookies ? { ...headers, Cookie: cookies } : headers, signal);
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
  return { upstream, url };
}
function decompress(upstream) {
  const encoding = (upstream.headers['content-encoding'] || '').toLowerCase();
  return encoding === 'br' ? [zlib.createBrotliDecompress()]
    : /^(x-)?gzip$|^deflate$/.test(encoding) ? [zlib.createUnzip()] : [];
}

// The start of a page as text, or '' if the site doesn't send it.
export async function fetchPage(link) {
  try {
    const { upstream } = await openPage(new URL(link), {}, AbortSignal.timeout(8000));
    if (upstream.statusCode !== 200 || !/html/.test(upstream.headers['content-type'] || '')) {
      upstream.destroy();
      return '';
    }
    const chunks = [];
    await pipeline(upstream, ...decompress(upstream), limit(8 * 1024 * 1024), async (source) => {
      for await (const chunk of source) chunks.push(chunk);
    });
    return Buffer.concat(chunks).toString('utf8');
  } catch {
    return '';
  }
}

export async function proxy(req, res, target) {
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
    const page = await openPage(url, req.headers, abort.signal);
    const { upstream } = page;
    url = page.url;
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
    await pipeline(upstream, ...decompress(upstream), limit(MAX_BYTES), res);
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
