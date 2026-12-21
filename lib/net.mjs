// HTTP helpers. Every request carries a plain client name and a timeout,
// and requests to the same host are spaced out so the checks never flood a server.

export const CLIENT_NAME = 'nopeep-verify/0.1 (+https://github.com/nopeepapp/nopeep-verify)';

const lastHit = new Map(); // host -> timestamp of the previous request

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export class HttpError extends Error {
  constructor(url, status, body) {
    super(`${url} answered HTTP ${status}`);
    this.url = url;
    this.status = status;
    this.body = body;
  }
}

async function spaced(url, gapMs) {
  const host = new URL(url).host;
  const wait = (lastHit.get(host) || 0) + gapMs - Date.now();
  if (wait > 0) await sleep(wait);
  lastHit.set(host, Date.now());
}

// GET a URL and return the raw Response (body not read yet).
export async function request(url, { gapMs = 250, timeoutMs = 25_000, method = 'GET', headers = {}, body } = {}) {
  await spaced(url, gapMs);
  return fetch(url, {
    method,
    body,
    headers: { 'user-agent': CLIENT_NAME, ...headers },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'follow',
  });
}

// GET JSON. Non-2xx answers throw HttpError unless the status is listed in `accept`.
export async function getJson(url, { accept = [], ...opts } = {}) {
  const res = await request(url, { ...opts, headers: { accept: 'application/json' } });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    if (res.ok) throw new Error(`${url} did not return JSON`);
  }
  if (!res.ok && !accept.includes(res.status)) throw new HttpError(url, res.status, parsed ?? text.slice(0, 200));
  return { status: res.status, body: parsed };
}

// GET exact bytes. Returns { status, bytes } or { status, tooLarge: true } when over maxBytes.
export async function getBytes(url, { maxBytes = Infinity, ...opts } = {}) {
  const res = await request(url, opts);
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel();
    return { status: res.status, tooLarge: true, size: declared };
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > maxBytes) {
      await res.body.cancel().catch(() => {});
      return { status: res.status, tooLarge: true, size };
    }
    chunks.push(chunk);
  }
  return { status: res.status, bytes: Buffer.concat(chunks), type: res.headers.get('content-type') || '' };
}

// Small wrapper around the NOPEEP site so every command builds URLs the same way.
export function siteClient(base) {
  const origin = String(base).replace(/\/+$/, '');
  return {
    origin,
    url: (path) => origin + path,
    json: (path, opts) => getJson(origin + path, opts).then((r) => r.body),
    jsonWithStatus: (path, opts) => getJson(origin + path, opts),
    bytes: (path, opts) => getBytes(origin + path, opts),
  };
}
