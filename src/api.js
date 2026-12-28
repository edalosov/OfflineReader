export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status; // 0 means the server couldn't be reached
  }
}

export async function request(method, path, body) {
  const binary = body instanceof ArrayBuffer;
  let res;
  try {
    res = await fetch(path, {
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

export async function fetchRemote(url) {
  const res = await request('GET', `/api/fetch?url=${encodeURIComponent(url)}`);
  const header = (name) => decodeURIComponent(res.headers.get(name) || '');
  let bytes;
  try {
    bytes = await res.arrayBuffer();
  } catch {
    throw new ApiError(502, 'The download was cut off, or the file is too large.');
  }
  return { bytes, type: header('X-Source-Type').toLowerCase(), url: header('X-Source-Url') };
}
