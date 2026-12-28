// Runs Offline Reader on your own computer or any host that runs Node.
// On Vercel this file isn't used: Vercel serves dist/ and api/ itself.
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import api from '../lib/api.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const PASSWORD = process.env.APP_PASSWORD || '';
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || (PASSWORD ? '0.0.0.0' : '127.0.0.1');
const { headers } = JSON.parse(readFileSync(path.join(ROOT, 'vercel.json'), 'utf8')).headers[0];

if (!PASSWORD && !['127.0.0.1', '::1', 'localhost'].includes(HOST)) {
  console.error('Set APP_PASSWORD before making Offline Reader reachable from other devices.');
  process.exit(1);
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json',
};

async function appFile(req, res, pathname) {
  const name = pathname === '/' ? 'index.html' : pathname.slice(1);
  const type = TYPES[path.extname(name)];
  const body = type && /^[\w.-]+$/.test(name) && await readFile(path.join(ROOT, 'dist', name)).catch(() => null);
  if (!body) return res.writeHead(404).end('Not found');
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' }).end(body);
}

http.createServer((req, res) => {
  for (const { key, value } of headers) res.setHeader(key, value);
  const pathname = req.url.split('?')[0];
  return pathname === '/api' ? api(req, res) : appFile(req, res, pathname);
}).listen(PORT, HOST, () => {
  console.log(`Offline Reader is running at http://localhost:${PORT}`);
  if (!PASSWORD) console.log('Only this computer can open it. Set APP_PASSWORD to use it from other devices.');
});
