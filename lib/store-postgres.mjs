// Library in Postgres, for hosts without a permanent disk such as Vercel.
import pg from 'pg';
import { PART_SIZE } from '../src/parts.js';

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL || process.env.POSTGRES_URL,
  max: 4,
  idleTimeoutMillis: 5000,
  connectionTimeoutMillis: 15_000,
});
pool.on('error', (err) => console.error('Idle database connection closed:', err.message));

async function transaction(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

let preparing;
function ready() {
  preparing ??= transaction(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(7215501)'); // several servers may start at once
    await db.query(`
      CREATE TABLE IF NOT EXISTS reader_library (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
      INSERT INTO reader_library SELECT gen_random_uuid() WHERE NOT EXISTS (SELECT 1 FROM reader_library);
      CREATE TABLE IF NOT EXISTS reader_articles (id uuid PRIMARY KEY, meta jsonb NOT NULL);
      CREATE TABLE IF NOT EXISTS reader_parts (id uuid, part int, data bytea NOT NULL, PRIMARY KEY (id, part));
      CREATE TABLE IF NOT EXISTS reader_login_failures (ip text NOT NULL, at timestamptz NOT NULL DEFAULT now());
    `);
  });
  preparing.catch(() => (preparing = undefined)); // try again on the next request
  return preparing;
}
async function query(text, values) {
  await ready();
  return pool.query(text, values);
}

export async function list() {
  const { rows } = await query(`SELECT id, (SELECT coalesce(jsonb_agg(meta), '[]') FROM reader_articles) AS articles FROM reader_library`);
  return rows[0];
}
export const putPart = (id, part, bytes) =>
  query('INSERT INTO reader_parts VALUES ($1, $2, $3) ON CONFLICT (id, part) DO UPDATE SET data = excluded.data', [id, part, bytes]);
export async function getPart(id, part) {
  const { rows } = await query('SELECT data FROM reader_parts JOIN reader_articles USING (id) WHERE id = $1 AND part = $2', [id, part]);
  return rows[0]?.data ?? null;
}
export async function putArticle(article) {
  // Left over when an article is replaced by a shorter one.
  await query('DELETE FROM reader_parts WHERE id = $1 AND part >= $2', [article.id, Math.ceil(article.size / PART_SIZE)]);
  const { rowCount } = await query(
    `INSERT INTO reader_articles SELECT $1, $2 WHERE (SELECT sum(length(data)) FROM reader_parts WHERE id = $1) = $3
     ON CONFLICT (id) DO UPDATE SET meta = excluded.meta`,
    [article.id, article, article.size]);
  return rowCount > 0;
}
export async function setState(id, state) {
  const { rowCount } = await query('UPDATE reader_articles SET meta = meta || $2::jsonb WHERE id = $1', [id, state]);
  return rowCount > 0;
}
export async function remove(id) {
  await ready();
  await transaction(async (db) => {
    await db.query('DELETE FROM reader_articles WHERE id = $1', [id]);
    await db.query('DELETE FROM reader_parts WHERE id = $1', [id]);
  });
}
export async function countFailures(ip) {
  const { rows } = await query(`SELECT count(*)::int AS n FROM reader_login_failures WHERE ip = $1 AND at > now() - interval '10 minutes'`, [ip]);
  return rows[0].n;
}
export async function addFailure(ip) {
  await query(`DELETE FROM reader_login_failures WHERE at < now() - interval '1 day'`);
  await query('INSERT INTO reader_login_failures (ip) VALUES ($1)', [ip]);
}
