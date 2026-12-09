// Shared helpers: responses, errors, hashing, ids, rate limits, activity log.

export class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

export const enc = new TextEncoder();
export const dec = new TextDecoder();
export const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
export const sha256 = async text => hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
export const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromB64url = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=')), c => c.charCodeAt(0));
export const token = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));
export const uid = () => crypto.randomUUID();
export const now = () => Date.now();

export async function readJson(request, max = 2_000_000) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > max) throw new HttpError(413, 'That is too large to save in one go.');
  const text = await request.text();
  if (text.length > max) throw new HttpError(413, 'That is too large to save in one go.');
  try { return text ? JSON.parse(text) : {}; } catch { throw new HttpError(400, 'Bad request.'); }
}

export function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = enc.encode(a), y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

// Fixed-window limiter in D1. Throws 429 once `max` is passed inside `windowMs`.
export async function rateLimit(env, key, max, windowMs = 600_000, message = 'Too many attempts. Wait a few minutes and try again.') {
  const win = Math.floor(Date.now() / windowMs);
  const row = await env.DB.prepare(
    'INSERT INTO rate (key, win, n) VALUES (?, ?, 1) ON CONFLICT(key) DO UPDATE SET n = CASE WHEN win = excluded.win THEN n + 1 ELSE 1 END, win = excluded.win RETURNING n'
  ).bind(key, win).first();
  if (row.n > max) throw new HttpError(429, message);
}

export async function logActivity(env, userId, kind, docId = null, detail = null) {
  await env.DB.prepare('INSERT INTO activity (at, user_id, kind, doc_id, detail) VALUES (?, ?, ?, ?, ?)')
    .bind(now(), userId, kind, docId, detail == null ? null : (typeof detail === 'string' ? detail : JSON.stringify(detail))).run().catch(() => {});
}

export async function getSetting(env, key, fallback = null) {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  if (!row) return fallback;
  try { return JSON.parse(row.value); } catch { return row.value; }
}
export async function setSetting(env, key, value) {
  await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(key, JSON.stringify(value)).run();
}
export async function delSetting(env, key) { await env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(key).run(); }

export const escapeHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// AES-GCM for secrets at rest (the Google refresh token). Key comes from the HQ_SECRET Worker secret.
async function aesKey(env) {
  if (!env.HQ_SECRET || env.HQ_SECRET.length < 24) throw new HttpError(500, 'HQ_SECRET is missing or too short. Add it in Cloudflare → Workers → hq → Settings → Variables and Secrets.');
  const raw = await crypto.subtle.digest('SHA-256', enc.encode('hq-aes:' + env.HQ_SECRET));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function seal(env, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(env), enc.encode(text));
  return b64url(iv) + '.' + b64url(ct);
}
export async function unseal(env, sealed) {
  const [iv, ct] = String(sealed).split('.');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64url(iv) }, await aesKey(env), fromB64url(ct));
  return dec.decode(pt);
}
