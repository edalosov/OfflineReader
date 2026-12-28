// Library as a folder: library.json for the list, content/<id> for each article.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { open, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PART_SIZE } from '../src/parts.js';

const DATA = path.resolve(process.env.DATA_DIR || 'data');
const LIBRARY = path.join(DATA, 'library.json');
const contentPath = (id) => path.join(DATA, 'content', id);

mkdirSync(path.join(DATA, 'content'), { recursive: true });
let libraryId = randomUUID();
let articles = {};
try {
  ({ id: libraryId, articles } = JSON.parse(readFileSync(LIBRARY, 'utf8')));
} catch (err) {
  // Only a missing file means "new library"; never start empty over a damaged one.
  if (err.code !== 'ENOENT') throw err;
  writeFileSync(LIBRARY, JSON.stringify({ id: libraryId, articles }));
}

let writing = Promise.resolve();
function save() {
  const next = writing.then(async () => {
    await writeFile(`${LIBRARY}.tmp`, JSON.stringify({ id: libraryId, articles }));
    await rename(`${LIBRARY}.tmp`, LIBRARY);
  });
  writing = next.catch(() => {});
  return next;
}

export const list = async () => ({ id: libraryId, articles: Object.values(articles) });
export async function putPart(id, part, bytes) {
  const file = await open(contentPath(id), part === 0 ? 'w' : 'r+');
  try {
    await file.write(bytes, 0, bytes.length, part * PART_SIZE);
  } finally {
    await file.close();
  }
}
export async function getPart(id, part) {
  if (!articles[id]) return null;
  const file = await open(contentPath(id)).catch(() => null);
  if (!file) return null;
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(PART_SIZE), 0, PART_SIZE, part * PART_SIZE);
    return bytesRead ? buffer.subarray(0, bytesRead) : null;
  } finally {
    await file.close();
  }
}
export async function putArticle(article) {
  const info = await stat(contentPath(article.id)).catch(() => null);
  if (info?.size !== article.size) return false;
  articles[article.id] = article;
  await save();
  return true;
}
export async function setState(id, state) {
  if (!articles[id]) return false;
  Object.assign(articles[id], state);
  await save();
  return true;
}
export async function remove(id) {
  delete articles[id];
  await save();
  await rm(contentPath(id), { force: true });
}

const failures = new Map();
const recent = (ip) => (failures.get(ip) || []).filter((t) => t > Date.now() - 10 * 60_000);
export const countFailures = async (ip) => recent(ip).length;
export const addFailure = async (ip) => void failures.set(ip, [...recent(ip), Date.now()]);
