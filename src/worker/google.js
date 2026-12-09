// Google OAuth (one admin connects their Drive once) and a small Drive v3 client with automatic token refresh.
import { HttpError, json, token, getSetting, setSetting, delSetting, seal, unseal, now, logActivity } from './util.js';

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
export const DRIVE = 'https://www.googleapis.com/drive/v3';
export const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const SCOPES = 'https://www.googleapis.com/auth/drive openid email';

const redirectUri = (env, request) => (env.APP_ORIGIN || new URL(request.url).origin) + '/api/google/callback';

export async function handleGoogleAuth(request, env, path, user) {
  if (path === '/api/google/connect' && request.method === 'GET') {
    if (!user || user.role !== 'admin') return Response.redirect((env.APP_ORIGIN || '') + '/login', 302);
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) throw new HttpError(500, 'Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Cloudflare first.');
    const state = token(16);
    const url = new URL(AUTH);
    url.search = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID, redirect_uri: redirectUri(env, request), response_type: 'code', scope: SCOPES,
      access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state,
    });
    return new Response(null, { status: 302, headers: { location: url.toString(), 'set-cookie': `hq_g=${state}; Path=/api/google; HttpOnly; Secure; SameSite=Lax; Max-Age=600` } });
  }
  if (path === '/api/google/callback' && request.method === 'GET') {
    const url = new URL(request.url);
    const back = (q) => new Response(null, { status: 302, headers: { location: '/settings/drive?' + q, 'set-cookie': 'hq_g=; Path=/api/google; Max-Age=0' } });
    if (!user || user.role !== 'admin') return back('error=' + encodeURIComponent('Sign in as an admin first.'));
    const expected = (request.headers.get('cookie') || '').match(/(?:^|;\s*)hq_g=([^;]+)/)?.[1];
    if (!expected || expected !== url.searchParams.get('state')) return back('error=' + encodeURIComponent('Google sign-in expired. Try again.'));
    if (url.searchParams.get('error')) return back('error=' + encodeURIComponent('Google said: ' + url.searchParams.get('error')));
    const res = await fetch(TOKEN, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code: url.searchParams.get('code') || '', client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: redirectUri(env, request), grant_type: 'authorization_code' }),
    });
    const data = await res.json();
    if (!res.ok || !data.refresh_token) return back('error=' + encodeURIComponent('Google did not return access: ' + (data.error_description || data.error || 'no refresh token')));
    if (!String(data.scope || '').includes('auth/drive')) return back('error=' + encodeURIComponent('Tick the Google Drive permission on the Google screen, then try again.'));
    let email = null;
    try { email = JSON.parse(atob(data.id_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).email; } catch {}
    await setSetting(env, 'google', { refresh: await seal(env, data.refresh_token), email, connectedAt: now(), by: user.id });
    await setSetting(env, 'google_access', { token: await seal(env, data.access_token), exp: now() + (data.expires_in - 120) * 1000 });
    await delSetting(env, 'changes_token');
    await setSetting(env, 'scan', { queue: null, started: null }); // forces a full scan on the next sync
    await logActivity(env, user.id, 'drive-connected', null, email);
    return back('connected=1');
  }
  if (path === '/api/google/disconnect' && request.method === 'POST') {
    if (!user || user.role !== 'admin') throw new HttpError(403, 'Admins only.');
    await delSetting(env, 'google'); await delSetting(env, 'google_access'); await delSetting(env, 'changes_token');
    await logActivity(env, user.id, 'drive-disconnected');
    return json({ ok: true });
  }
  return null;
}

export async function googleConnected(env) { return !!(await getSetting(env, 'google')); }

async function accessToken(env, force = false) {
  const cached = await getSetting(env, 'google_access');
  if (!force && cached && cached.exp > now()) return unseal(env, cached.token);
  const g = await getSetting(env, 'google');
  if (!g) throw new HttpError(409, 'Google Drive is not connected yet. Settings → Google Drive → Connect.');
  const res = await fetch(TOKEN, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, refresh_token: await unseal(env, g.refresh), grant_type: 'refresh_token' }),
  });
  const data = await res.json();
  if (!res.ok) {
    if (data.error === 'invalid_grant') await setSetting(env, 'google', { ...g, broken: 'Google access was revoked or expired. Reconnect Drive.' });
    throw new HttpError(502, 'Google refused the refresh: ' + (data.error_description || data.error));
  }
  await setSetting(env, 'google_access', { token: await seal(env, data.access_token), exp: now() + (data.expires_in - 120) * 1000 });
  if (g.broken) { delete g.broken; await setSetting(env, 'google', g); }
  return data.access_token;
}

// fetch() against Google APIs with bearer auth, one retry on 401 and simple backoff on rate limits.
export async function gfetch(env, url, init = {}, attempt = 0) {
  const tok = await accessToken(env, attempt === 1);
  const res = await fetch(url, { ...init, headers: { ...(init.headers || {}), authorization: 'Bearer ' + tok } });
  if (res.status === 401 && attempt === 0) return gfetch(env, url, init, 1);
  if ((res.status === 429 || res.status === 403 && (await res.clone().text()).includes('rateLimitExceeded')) && attempt < 3) {
    await new Promise(r => setTimeout(r, 600 * (attempt + 1)));
    return gfetch(env, url, init, attempt + 2);
  }
  return res;
}
export async function gjson(env, url, init) {
  const res = await gfetch(env, url, init);
  const text = await res.text();
  let data; try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!res.ok) {
    const msg = data?.error?.message || data?.error_description || res.statusText;
    const err = new HttpError(res.status === 404 ? 404 : 502, 'Google Drive: ' + msg);
    err.google = data?.error; throw err;
  }
  return data;
}

export const FILE_FIELDS = 'id,name,mimeType,parents,trashed,modifiedTime,version,webViewLink,size,ownedByMe,capabilities(canEdit,canRename,canMoveItemWithinDrive)';

export function q(params) { return '?' + new URLSearchParams(params).toString(); }
