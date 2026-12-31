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
// `change` gets the stored article (null if new) and returns what to store instead.
export async function putArticle(id, size, change) {
  const info = await stat(contentPath(id)).catch(() => null);
  if (info?.size !== size) return null;
  return oneAtATime(id, async () => {
    articles[id] = await change(articles[id] ?? null);
    await save();
    return articles[id];
  });
}
export const update = (id, change) => oneAtATime(id, async () => {
  if (!articles[id]) return null;
  const next = await change(structuredClone(articles[id]));
  if (!articles[id]) return null; // deleted meanwhile
  articles[id] = next;
  await save();
  return next;
});
const busy = new Map();
function oneAtATime(id, work) {
  const result = (busy.get(id) ?? Promise.resolve()).then(work);
  busy.set(id, result.catch(() => {}));
  return result;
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
