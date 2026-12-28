import { PART_SIZE } from './parts.js';

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status; // 0 means the server couldn't be reached
  }
}

export async function request(method, path, body, params = {}) {
  const binary = body instanceof ArrayBuffer;
  let res;
  try {
    res = await fetch(`/api?${new URLSearchParams({ path, ...params })}`, {
      method,
      headers: body ? { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' } : {},
      body: body && (binary ? body : JSON.stringify(body)),
    });
  } catch {
    throw new ApiError(0, 'Offline');
  }
  if (!res.ok) {
    const { error } = await res.json().catch(() => ({}));
    // Hosting platforms answer 502/503 without our JSON while the server restarts.
    throw new ApiError(error ? res.status : 0, error || 'The server isn’t answering.');
  }
  return res;
}

export async function uploadContent(id, buffer) {
  for (let part = 0; part * PART_SIZE < buffer.byteLength; part++) {
    await request('PUT', `articles/${id}/content`, buffer.slice(part * PART_SIZE, (part + 1) * PART_SIZE), { part });
  }
}
export async function downloadContent(id, size) {
  const whole = new Uint8Array(size);
  for (let part = 0; part * PART_SIZE < size; part++) {
    const res = await request('GET', `articles/${id}/content`, null, { part });
    try {
      whole.set(new Uint8Array(await res.arrayBuffer()), part * PART_SIZE);
    } catch {
      throw new ApiError(0, 'The connection was lost.');
    }
  }
  return whole.buffer;
}

export async function fetchRemote(url) {
  const res = await request('GET', 'fetch', null, { url });
  const header = (name) => decodeURIComponent(res.headers.get(name) || '');
  let bytes;
  try {
    bytes = await res.arrayBuffer();
  } catch {
    throw new ApiError(502, 'The download was cut off, or the file is too large.');
  }
  return { bytes, type: header('X-Source-Type').toLowerCase(), url: header('X-Source-Url') };
}
