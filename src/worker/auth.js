// Sign-in for HQ: email + password everywhere, passkeys (Face ID / Touch ID / fingerprint) on any device that has one.
// Sessions are random tokens in an HttpOnly cookie; only their SHA-256 hash is stored.
import {
  generateRegistrationOptions, verifyRegistrationResponse,
  generateAuthenticationOptions, verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import { HttpError, json, readJson, sha256, token, uid, now, b64url, fromB64url, enc, hex, rateLimit, logActivity, timingSafeEqual } from './util.js';

const COOKIE = 'hq_s';
const SESSION_DAYS = 45;
const ROUNDS = 20000; // keeps a sign-in well inside the Workers CPU budget; stored with each hash so it can be raised later

const normEmail = v => typeof v === 'string' ? v.trim().toLowerCase() : '';
const validEmail = e => e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
const ip = req => req.headers.get('cf-connecting-ip') || 'local';

function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 10) throw new HttpError(400, 'Use at least 10 characters for your password.');
  if (pw.length > 200) throw new HttpError(400, 'That password is too long.');
}

async function pbkdf2(password, salt, rounds, pepper = '') {
  const key = await crypto.subtle.importKey('raw', enc.encode(password + pepper), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: rounds }, key, 256));
}
export async function hashPassword(env, password) {
  const salt = token(16);
  return `pbkdf2$${ROUNDS}$${salt}$${await pbkdf2(password, salt, ROUNDS, env.HQ_SECRET || '')}`;
}
async function verifyPassword(env, password, stored) {
  if (!stored) return false;
  const [, rounds, salt, hash] = stored.split('$');
  return timingSafeEqual(await pbkdf2(password, salt, Number(rounds), env.HQ_SECRET || ''), hash);
}

const cookie = (value, maxAge) => `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
function readCookie(request, name) {
  const m = (request.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : null;
}

async function startSession(env, userId, request) {
  const t = token();
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, device) VALUES (?, ?, ?, ?, ?)')
    .bind(await sha256(t), userId, now(), now() + SESSION_DAYS * 86400000, (request.headers.get('user-agent') || '').slice(0, 160)).run();
  await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now()).run();
  await env.DB.prepare('UPDATE users SET last_seen = ? WHERE id = ?').bind(now(), userId).run();
  return cookie(t, SESSION_DAYS * 86400);
}

export async function currentUser(request, env) {
  const t = readCookie(request, COOKIE);
  if (!t || t.length > 100) return null;
  const u = await env.DB.prepare(
    'SELECT u.id, u.email, u.name, u.role, u.folder_scope, u.disabled FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?'
  ).bind(await sha256(t), now()).first();
  if (!u || u.disabled) return null;
  return { ...u, scope: u.folder_scope ? JSON.parse(u.folder_scope) : null };
}

export const publicUser = u => u && ({ id: u.id, email: u.email, name: u.name, role: u.role, scope: u.scope ?? (u.folder_scope ? JSON.parse(u.folder_scope) : null) });

function rp(env, request) {
  const origin = env.APP_ORIGIN || new URL(request.url).origin;
  return { origin, rpID: env.RP_ID || new URL(origin).hostname };
}

export async function handleAuth(request, env, path, user) {
  const method = request.method;

  if (path === '/api/auth/state' && method === 'GET') {
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
    let passkeys = 0;
    if (user) passkeys = (await env.DB.prepare('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?').bind(user.id).first()).n;
    return json({ setup: n === 0, user: publicUser(user), passkeys });
  }

  // First run only: creates the owner (admin) account. Guarded by the SETUP_KEY secret.
  if (path === '/api/auth/setup' && method === 'POST') {
    await rateLimit(env, 'setup:' + ip(request), 8);
    const body = await readJson(request);
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
    if (n > 0) throw new HttpError(403, 'HQ is already set up. Sign in instead.');
    if (!env.SETUP_KEY) throw new HttpError(500, 'Add a SETUP_KEY secret in Cloudflare first (Workers → hq → Settings → Variables and Secrets).');
    if (!timingSafeEqual(String(body.key || ''), env.SETUP_KEY)) throw new HttpError(403, 'That setup key is wrong.');
    const email = normEmail(body.email);
    if (!validEmail(email)) throw new HttpError(400, 'Enter a valid email.');
    checkPassword(body.password);
    const id = uid();
    await env.DB.prepare('INSERT INTO users (id, email, name, role, pw, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(id, email, String(body.name || '').slice(0, 80) || email.split('@')[0], 'admin', await hashPassword(env, body.password), now()).run();
    await logActivity(env, id, 'setup');
    return json({ ok: true }, 200, { 'set-cookie': await startSession(env, id, request) });
  }

  if (path === '/api/auth/login' && method === 'POST') {
    const body = await readJson(request);
    const email = normEmail(body.email);
    await rateLimit(env, 'login-ip:' + ip(request), 30);
    await rateLimit(env, 'login:' + email, 8, 600000, 'Too many tries for this account. Wait 10 minutes.');
    const u = await env.DB.prepare('SELECT id, pw, disabled FROM users WHERE email = ?').bind(email).first();
    // Hash anyway on a miss so response time does not reveal which emails exist.
    const ok = u ? await verifyPassword(env, String(body.password || ''), u.pw) : (await pbkdf2('x', 'y', ROUNDS), false);
    if (!ok || u.disabled) throw new HttpError(401, 'Email or password is wrong.');
    await logActivity(env, u.id, 'login', null, 'password');
    return json({ ok: true }, 200, { 'set-cookie': await startSession(env, u.id, request) });
  }

  if (path === '/api/auth/logout' && method === 'POST') {
    const t = readCookie(request, COOKIE);
    if (t) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(t)).run();
    return json({ ok: true }, 200, { 'set-cookie': cookie('', 0) });
  }

  // Invite and password-reset links: /join#<token>
  if (path === '/api/auth/invite-info' && method === 'POST') {
    const { token: t } = await readJson(request);
    const inv = await env.DB.prepare('SELECT email, kind, expires_at, used_at FROM invites WHERE token_hash = ?').bind(await sha256(String(t || ''))).first();
    if (!inv || inv.used_at || inv.expires_at < now()) throw new HttpError(404, 'This link has expired or was already used. Ask for a new one.');
    return json({ email: inv.email, kind: inv.kind });
  }
  if (path === '/api/auth/join' && method === 'POST') {
    await rateLimit(env, 'join:' + ip(request), 15);
    const body = await readJson(request);
    const th = await sha256(String(body.token || ''));
    const inv = await env.DB.prepare('SELECT * FROM invites WHERE token_hash = ?').bind(th).first();
    if (!inv || inv.used_at || inv.expires_at < now()) throw new HttpError(404, 'This link has expired or was already used. Ask for a new one.');
    checkPassword(body.password);
    const pw = await hashPassword(env, body.password);
    let id = inv.user_id;
    if (inv.kind === 'invite') {
      const existing = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(inv.email).first();
      if (existing) throw new HttpError(409, 'An account with this email already exists. Sign in instead.');
      id = uid();
      await env.DB.prepare('INSERT INTO users (id, email, name, role, pw, folder_scope, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(id, inv.email, String(body.name || '').slice(0, 80) || inv.email.split('@')[0], inv.role || 'viewer', pw, inv.folder_scope, now()).run();
      await logActivity(env, id, 'joined');
    } else {
      await env.DB.prepare('UPDATE users SET pw = ? WHERE id = ?').bind(pw, id).run();
      await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id).run();
      await logActivity(env, id, 'password-reset');
    }
    await env.DB.prepare('UPDATE invites SET used_at = ? WHERE token_hash = ?').bind(now(), th).run();
    return json({ ok: true }, 200, { 'set-cookie': await startSession(env, id, request) });
  }

  // ---- Passkey sign-in (no session needed) ----
  if (path === '/api/passkey/login/options' && method === 'POST') {
    await rateLimit(env, 'pk-opt:' + ip(request), 40);
    const { rpID } = rp(env, request);
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'required', allowCredentials: [] });
    const id = token(12);
    await env.DB.prepare('INSERT INTO challenges (id, challenge, expires_at) VALUES (?, ?, ?)').bind(id, options.challenge, now() + 300000).run();
    await env.DB.prepare('DELETE FROM challenges WHERE expires_at < ?').bind(now()).run();
    return json({ options, challengeId: id });
  }
  if (path === '/api/passkey/login/verify' && method === 'POST') {
    await rateLimit(env, 'pk-ver:' + ip(request), 40);
    const { challengeId, response } = await readJson(request);
    const ch = await env.DB.prepare('SELECT challenge, expires_at FROM challenges WHERE id = ?').bind(String(challengeId || '')).first();
    await env.DB.prepare('DELETE FROM challenges WHERE id = ?').bind(String(challengeId || '')).run();
    if (!ch || ch.expires_at < now()) throw new HttpError(400, 'That took too long. Try again.');
    const pk = await env.DB.prepare('SELECT p.*, u.disabled FROM passkeys p JOIN users u ON u.id = p.user_id WHERE p.id = ?').bind(String(response?.id || '')).first();
    if (!pk || pk.disabled) throw new HttpError(401, 'This Face ID / passkey is not linked to an HQ account. Sign in with your password, then turn on Face ID in Settings.');
    const { origin, rpID } = rp(env, request);
    let v;
    try {
      v = await verifyAuthenticationResponse({
        response, expectedChallenge: ch.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
        credential: { id: pk.id, publicKey: fromB64url(pk.public_key), counter: pk.counter, transports: pk.transports ? JSON.parse(pk.transports) : undefined },
      });
    } catch { throw new HttpError(401, 'Face ID / passkey check failed. Try again.'); }
    if (!v.verified) throw new HttpError(401, 'Face ID / passkey check failed. Try again.');
    await env.DB.prepare('UPDATE passkeys SET counter = ?, last_used = ? WHERE id = ?').bind(v.authenticationInfo.newCounter, now(), pk.id).run();
    await logActivity(env, pk.user_id, 'login', null, 'passkey');
    return json({ ok: true }, 200, { 'set-cookie': await startSession(env, pk.user_id, request) });
  }

  // ---- Everything below needs a signed-in user ----
  if (!user) throw new HttpError(401, 'Sign in first.');

  if (path === '/api/passkey/register/options' && method === 'POST') {
    const { rpID } = rp(env, request);
    const { results } = await env.DB.prepare('SELECT id, transports FROM passkeys WHERE user_id = ?').bind(user.id).all();
    const options = await generateRegistrationOptions({
      rpName: 'Booked & Paid HQ', rpID, userName: user.email, userDisplayName: user.name || user.email,
      userID: enc.encode(user.id), attestationType: 'none',
      excludeCredentials: results.map(r => ({ id: r.id, transports: r.transports ? JSON.parse(r.transports) : undefined })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    const id = token(12);
    await env.DB.prepare('INSERT INTO challenges (id, challenge, user_id, expires_at) VALUES (?, ?, ?, ?)').bind(id, options.challenge, user.id, now() + 300000).run();
    return json({ options, challengeId: id });
  }
  if (path === '/api/passkey/register/verify' && method === 'POST') {
    const { challengeId, response, name } = await readJson(request);
    const ch = await env.DB.prepare('SELECT challenge, user_id, expires_at FROM challenges WHERE id = ?').bind(String(challengeId || '')).first();
    await env.DB.prepare('DELETE FROM challenges WHERE id = ?').bind(String(challengeId || '')).run();
    if (!ch || ch.user_id !== user.id || ch.expires_at < now()) throw new HttpError(400, 'That took too long. Try again.');
    const { origin, rpID } = rp(env, request);
    let v;
    try { v = await verifyRegistrationResponse({ response, expectedChallenge: ch.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true }); }
    catch (e) { throw new HttpError(400, 'Could not turn on Face ID: ' + (e.message || 'unknown error')); }
    if (!v.verified) throw new HttpError(400, 'Could not verify this device.');
    const c = v.registrationInfo.credential;
    await env.DB.prepare('INSERT OR REPLACE INTO passkeys (id, user_id, public_key, counter, transports, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(c.id, user.id, b64url(c.publicKey), c.counter, JSON.stringify(c.transports || []), String(name || 'This device').slice(0, 60), now()).run();
    await logActivity(env, user.id, 'passkey-added');
    return json({ ok: true });
  }
  if (path === '/api/passkeys' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT id, name, created_at, last_used FROM passkeys WHERE user_id = ? ORDER BY created_at').bind(user.id).all();
    return json({ passkeys: results });
  }
  if (path.startsWith('/api/passkeys/') && method === 'DELETE') {
    await env.DB.prepare('DELETE FROM passkeys WHERE id = ? AND user_id = ?').bind(decodeURIComponent(path.slice(14)), user.id).run();
    return json({ ok: true });
  }

  if (path === '/api/me' && method === 'PATCH') {
    const body = await readJson(request);
    if (body.name != null) await env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind(String(body.name).slice(0, 80), user.id).run();
    if (body.newPassword != null) {
      const row = await env.DB.prepare('SELECT pw FROM users WHERE id = ?').bind(user.id).first();
      if (!(await verifyPassword(env, String(body.currentPassword || ''), row.pw))) throw new HttpError(403, 'Your current password is wrong.');
      checkPassword(body.newPassword);
      await env.DB.prepare('UPDATE users SET pw = ? WHERE id = ?').bind(await hashPassword(env, body.newPassword), user.id).run();
      await logActivity(env, user.id, 'password-changed');
    }
    return json({ ok: true });
  }
  if (path === '/api/me/sessions' && method === 'DELETE') {
    await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id).run();
    return json({ ok: true }, 200, { 'set-cookie': cookie('', 0) });
  }

  return null;
}

// Admin: invites, roles, folder access, reset links.
export async function handleUsers(request, env, path, user) {
  if (!path.startsWith('/api/users')) return null;
  if (user.role !== 'admin') throw new HttpError(403, 'Only admins can manage the team.');
  const method = request.method;
  const origin = env.APP_ORIGIN || new URL(request.url).origin;

  if (path === '/api/users' && method === 'GET') {
    const { results } = await env.DB.prepare(
      `SELECT u.id, u.email, u.name, u.role, u.folder_scope, u.disabled, u.created_at, u.last_seen,
         (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id) AS passkeys FROM users u ORDER BY u.created_at`).all();
    const { results: pending } = await env.DB.prepare(
      `SELECT email, role, expires_at FROM invites WHERE kind = 'invite' AND used_at IS NULL AND expires_at > ? ORDER BY expires_at DESC`).bind(now()).all();
    return json({ users: results.map(u => ({ ...u, scope: u.folder_scope ? JSON.parse(u.folder_scope) : null, folder_scope: undefined })), pending });
  }
  if (path === '/api/users/invite' && method === 'POST') {
    const body = await readJson(request);
    const email = normEmail(body.email);
    if (!validEmail(email)) throw new HttpError(400, 'Enter a valid email.');
    if (await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) throw new HttpError(409, 'That person already has an account.');
    const role = ['admin', 'editor', 'viewer'].includes(body.role) ? body.role : 'viewer';
    const scope = Array.isArray(body.scope) && body.scope.length ? JSON.stringify(body.scope.slice(0, 50)) : null;
    const t = token();
    await env.DB.prepare('INSERT INTO invites (token_hash, email, role, folder_scope, kind, created_by, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(await sha256(t), email, role, scope, 'invite', user.id, now() + 7 * 86400000).run();
    await logActivity(env, user.id, 'invited', null, { email, role });
    return json({ link: `${origin}/join#${t}`, expiresInDays: 7 });
  }
  const m = path.match(/^\/api\/users\/([\w-]+)(\/reset)?$/);
  if (m) {
    const target = await env.DB.prepare('SELECT id, email, role FROM users WHERE id = ?').bind(m[1]).first();
    if (!target) throw new HttpError(404, 'No such user.');
    if (m[2] && method === 'POST') {
      const t = token();
      await env.DB.prepare('INSERT INTO invites (token_hash, email, kind, user_id, created_by, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(await sha256(t), target.email, 'reset', target.id, user.id, now() + 2 * 86400000).run();
      return json({ link: `${origin}/join#${t}`, expiresInDays: 2 });
    }
    if (!m[2] && method === 'PATCH') {
      const body = await readJson(request);
      if (target.id === user.id && (body.role && body.role !== 'admin' || body.disabled)) throw new HttpError(400, 'You cannot demote or disable yourself.');
      if (body.role && ['admin', 'editor', 'viewer'].includes(body.role)) await env.DB.prepare('UPDATE users SET role = ? WHERE id = ?').bind(body.role, target.id).run();
      if ('scope' in body) await env.DB.prepare('UPDATE users SET folder_scope = ? WHERE id = ?')
        .bind(Array.isArray(body.scope) && body.scope.length ? JSON.stringify(body.scope.slice(0, 50)) : null, target.id).run();
      if ('disabled' in body) {
        await env.DB.prepare('UPDATE users SET disabled = ? WHERE id = ?').bind(body.disabled ? 1 : 0, target.id).run();
        if (body.disabled) await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(target.id).run();
      }
      await logActivity(env, user.id, 'user-updated', null, { email: target.email });
      return json({ ok: true });
    }
  }
  return null;
}
