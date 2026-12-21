// Booked & Paid HQ: Cloudflare Worker entry. Static app from ./dist, API under /api, Drive sync every minute.
import { ensureSchema } from './db.js';
import { HttpError, json } from './util.js';
import { currentUser, handleAuth, handleUsers } from './auth.js';
import { handleGoogleAuth } from './google.js';
import { handleSearch } from './search.js';
import { handleSops } from './sops.js';
import { handleOrganise, organiseStep } from './organise.js';
import { getSetting, setSetting } from './util.js';
import { syncTick } from './sync.js';
import { handleClients, handleAlerts, handleReport, ghlTick } from './clients.js';
import { handleMeta, metaTick } from './meta.js';
import { handleFunnel } from './funnel.js';
import { handleHealth, briefTick } from './health.js';
import { handleAudits, handlePublicAudit, handlePipeline, handleBenchmarks } from './growth.js';
import { handleZips } from './zips.js';
import { handleSetter, handleSetterHook, setterTick } from './setter.js';

const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'content-security-policy': [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "font-src 'self'",
    "img-src 'self' data: https:", "connect-src 'self'", "frame-src https://drive.google.com https://docs.google.com",
    "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; '),
};
function secure(res) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY)) if (!out.headers.has(k)) out.headers.set(k, v);
  return out;
}

async function api(request, env, ctx, path) {
  await ensureSchema(env);
  // GHL workflow webhooks: no session and no custom header, authenticated by the secret in the URL.
  if (path.startsWith('/api/hooks/')) return (await handleSetterHook(request, env, path, ctx)) || json({ error: 'Not found' }, 404);
  const user = await currentUser(request, env);
  // Changes need a custom header, which a cross-site form or image tag cannot send.
  if (!['GET', 'HEAD'].includes(request.method) && request.headers.get('x-hq') !== '1') throw new HttpError(403, 'Blocked.');
  const pre = (await handleReport(request, env, path)) || (await handlePublicAudit(request, env, path)) || (await handleGoogleAuth(request, env, path, user)) || (await handleAuth(request, env, path, user));
  if (pre) return pre;
  if (!user) throw new HttpError(401, 'Sign in first.');
  return (await handleUsers(request, env, path, user))
    || (await handleOrganise(request, env, path, user))
    || (await handleSearch(request, env, path, user))
    || (await handleFunnel(request, env, path, user))
    || (await handleHealth(request, env, path, user))
    || (await handleAudits(request, env, path, user))
    || (await handlePipeline(request, env, path, user))
    || (await handleBenchmarks(request, env, path, user))
    || (await handleClients(request, env, path, user))
    || (await handleAlerts(request, env, path, user))
    || (await handleMeta(request, env, path, user))
    || (await handleZips(request, env, path, user))
    || (await handleSetter(request, env, path, user))
    || (await handleSops(request, env, path, user, ctx))
    || json({ error: 'Not found' }, 404);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try { return secure(await api(request, env, ctx, url.pathname)); }
      catch (e) {
        if (e instanceof HttpError) return secure(json({ error: e.message, ...(e.extra || {}) }, e.status));
        console.error('HQ error', url.pathname, e.stack || e);
        return secure(json({ error: 'Something went wrong on our side. Try again.' }, 500));
      }
    }
    return secure(await env.ASSETS.fetch(request));
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      await ensureSchema(env);
      try {
        const req = await getSetting(env, 'organise_request');
        if (req && !req.done) {
          const st = await organiseStep(env, req.by || null);
          if (st.finished) await setSetting(env, 'organise_request', { ...req, done: Date.now() });
          return;
        }
        await syncTick(env, { docs: 12, budgetMs: 25000 });
      }
      catch (e) { console.error('sync failed', e.stack || e); }
      try { await ghlTick(env); }
      catch (e) { console.error('GHL sync failed', e.stack || e); }
      try { await metaTick(env); }
      catch (e) { console.error('Meta sync failed', e.stack || e); }
      try { await briefTick(env); }
      catch (e) { console.error('Weekly brief failed', e.stack || e); }
      try { await setterTick(env); }
      catch (e) { console.error('Setter tick failed', e.stack || e); }
    })());
  },
};
