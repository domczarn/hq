// Meta ad spend: one Booked & Paid ad account, each client mapped to its campaigns. Spend is pulled hourly into the
// client's weekly numbers and drawn down from their ad float in the billing ledger.
import { HttpError, json, readJson, now, getSetting, setSetting, delSetting, seal, unseal } from './util.js';
import { mondayOf } from './clients.js';

const graph = env => `https://graph.facebook.com/${env.META_API_VERSION || 'v26.0'}`;

async function config(env) {
  const m = await getSetting(env, 'meta', null);
  if (!m?.token || !m?.account) return null;
  return { account: m.account, token: await unseal(env, m.token), syncedAt: m.syncedAt, error: m.error };
}

async function mget(env, cfg, path, params = {}) {
  const url = path.startsWith('http') ? path : `${graph(env)}/${path}?${new URLSearchParams({ ...params, access_token: cfg.token })}`;
  const res = await fetch(url);
  const d = await res.json().catch(() => ({}));
  if (!res.ok || d.error) throw new Error('Meta: ' + (d.error?.error_user_msg || d.error?.message || res.status));
  return d;
}

const act = id => 'act_' + String(id).replace(/^act_/, '').trim();
const LEAD_TYPES = ['lead', 'onsite_conversion.lead_grouped', 'offsite_conversion.fb_pixel_lead'];
// Meta reports the same lead under several action types; take the first that exists.
function leadsOf(actions) {
  if (!Array.isArray(actions)) return 0;
  for (const t of LEAD_TYPES) { const a = actions.find(x => x.action_type === t); if (a) return Number(a.value || 0); }
  return 0;
}

async function insightsAll(env, cfg, params) {
  const out = [];
  let d = await mget(env, cfg, `${act(cfg.account)}/insights`, params);
  for (let i = 0; i < 20; i++) { out.push(...(d.data || [])); if (!d.paging?.next) break; d = await mget(env, cfg, d.paging.next); }
  return out;
}

async function syncAds(env, cfg, owner) {
  const ids = [...owner.keys()], day = 86400000, f = t => new Date(t).toISOString().slice(0, 10);
  const filtering = JSON.stringify([{ field: 'campaign.id', operator: 'IN', value: ids }]);
  const base = { level: 'ad', limit: '500', filtering };
  const [cur, prev] = await Promise.all([
    insightsAll(env, cfg, { ...base, fields: 'ad_id,ad_name,campaign_id,spend,impressions,inline_link_clicks,frequency,actions', time_range: JSON.stringify({ since: f(Date.now() - 7 * day), until: f(Date.now()) }) }),
    insightsAll(env, cfg, { ...base, fields: 'ad_id,impressions,inline_link_clicks', time_range: JSON.stringify({ since: f(Date.now() - 14 * day), until: f(Date.now() - 8 * day) }) }),
  ]);
  const P = new Map(prev.map(r => [r.ad_id, r]));
  const stmts = [];
  const seen = new Set();
  for (const r of cur) {
    const c = owner.get(String(r.campaign_id)); if (!c) continue;
    const imp = Number(r.impressions || 0), clk = Number(r.inline_link_clicks || 0), p = P.get(r.ad_id);
    const pImp = p ? Number(p.impressions || 0) : 0, pClk = p ? Number(p.inline_link_clicks || 0) : 0;
    seen.add(c.id + ':' + r.ad_id);
    stmts.push(env.DB.prepare(`INSERT INTO ads (client_id, ad_id, name, campaign_id, spend, impressions, clicks, leads, frequency, ctr, ctr_prev, impressions_prev, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(client_id, ad_id) DO UPDATE SET name = excluded.name, spend = excluded.spend, impressions = excluded.impressions, clicks = excluded.clicks, leads = excluded.leads,
      frequency = excluded.frequency, ctr = excluded.ctr, ctr_prev = excluded.ctr_prev, impressions_prev = excluded.impressions_prev, updated_at = excluded.updated_at`)
      .bind(c.id, String(r.ad_id), String(r.ad_name || '').slice(0, 200), String(r.campaign_id), Math.round(Number(r.spend || 0) * 100), imp, clk, leadsOf(r.actions),
        r.frequency != null ? Number(r.frequency) : null, imp ? clk / imp : null, pImp ? pClk / pImp : null, pImp, now()));
  }
  for (let i = 0; i < stmts.length; i += 80) await env.DB.batch(stmts.slice(i, i + 80));
  // Ads that stopped delivering this week: zero them so they drop off the live list.
  await env.DB.prepare('UPDATE ads SET impressions = 0, clicks = 0, spend = 0, leads = 0 WHERE updated_at < ?').bind(now() - 3 * 3600000).run();
  return stmts.length;
}

export async function listCampaigns(env) {
  const cfg = await config(env);
  if (!cfg) throw new HttpError(409, 'Connect Meta first: Client Hub → Meta ads.');
  const out = [];
  let d = await mget(env, cfg, `${act(cfg.account)}/campaigns`, { fields: 'id,name,effective_status', limit: '200' });
  for (let i = 0; i < 10; i++) { out.push(...(d.data || [])); if (!d.paging?.next) break; d = await mget(env, cfg, d.paging.next); }
  return out.map(c => ({ id: c.id, name: c.name, status: c.effective_status }));
}

// One request for every client: daily spend per campaign for the last 8 weeks, summed into Monday weeks.
export async function syncMeta(env, { weeks = 8 } = {}) {
  const cfg = await config(env);
  if (!cfg) return { skipped: true };
  const { results: clients } = await env.DB.prepare("SELECT id, start_date, meta_campaigns FROM clients WHERE meta_campaigns IS NOT NULL AND meta_campaigns != '' AND status IN ('onboarding','active','paused')").all();
  if (!clients.length) { await setSetting(env, 'meta', { ...(await getSetting(env, 'meta')), syncedAt: now(), error: null }); return { clients: 0 }; }
  const owner = new Map();
  for (const c of clients) for (const id of c.meta_campaigns.split(',').map(s => s.trim()).filter(Boolean)) owner.set(id, c);
  const since = mondayOf(Date.now() - (weeks - 1) * 7 * 86400000), until = new Date().toISOString().slice(0, 10);
  const rows = [];
  try {
    let d = await mget(env, cfg, `${act(cfg.account)}/insights`, {
      level: 'campaign', fields: 'campaign_id,spend,impressions,inline_link_clicks,actions', time_increment: '1', limit: '500',
      time_range: JSON.stringify({ since, until }),
      filtering: JSON.stringify([{ field: 'campaign.id', operator: 'IN', value: [...owner.keys()] }]),
    });
    for (let i = 0; i < 40; i++) { rows.push(...(d.data || [])); if (!d.paging?.next) break; d = await mget(env, cfg, d.paging.next); }
  } catch (e) {
    await setSetting(env, 'meta', { ...(await getSetting(env, 'meta')), syncedAt: now(), error: String(e.message).slice(0, 300) });
    await env.DB.batch(clients.map(c => env.DB.prepare('UPDATE clients SET meta_error = ?, meta_synced_at = ? WHERE id = ?').bind(String(e.message).slice(0, 300), now(), c.id)));
    throw e;
  }
  // client -> week -> totals
  const spend = new Map(clients.map(c => [c.id, new Map()]));
  for (const r of rows) {
    const c = owner.get(String(r.campaign_id)); if (!c) continue;
    const w = mondayOf(Date.parse(r.date_start + 'T12:00:00Z'));
    const m = spend.get(c.id), cur = m.get(w) || { cents: 0, imp: 0, clk: 0, leads: 0 };
    cur.cents += Math.round(Number(r.spend || 0) * 100); cur.imp += Number(r.impressions || 0); cur.clk += Number(r.inline_link_clicks || 0); cur.leads += leadsOf(r.actions);
    m.set(w, cur);
  }
  const stmts = [];
  for (const c of clients) {
    const startWeek = c.start_date ? mondayOf(Date.parse(c.start_date)) : '0000';
    for (let i = 0; i < weeks; i++) {
      const w = mondayOf(Date.now() - i * 7 * 86400000), wk = spend.get(c.id).get(w) || { cents: 0, imp: 0, clk: 0, leads: 0 }, cents = wk.cents;
      stmts.push(env.DB.prepare(`INSERT INTO metrics (client_id, week, ad_spend, impressions, clicks, meta_leads, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(client_id, week) DO UPDATE SET ad_spend = excluded.ad_spend, impressions = excluded.impressions, clicks = excluded.clicks, meta_leads = excluded.meta_leads, updated_at = excluded.updated_at`)
        .bind(c.id, w, cents, wk.imp, wk.clk, wk.leads, now()));
      if (w >= startWeek && cents > 0)
        stmts.push(env.DB.prepare(`INSERT INTO ledger (client_id, at, kind, amount, note, ref, source) VALUES (?, ?, 'ad_spend', ?, ?, ?, 'meta')
          ON CONFLICT(client_id, ref) DO UPDATE SET amount = excluded.amount`).bind(c.id, Date.parse(w + 'T12:00:00Z'), cents, `Meta spend, week of ${w}`, 'meta:' + w));
    }
    stmts.push(env.DB.prepare('UPDATE clients SET meta_synced_at = ?, meta_error = NULL WHERE id = ?').bind(now(), c.id));
  }
  for (let i = 0; i < stmts.length; i += 80) await env.DB.batch(stmts.slice(i, i + 80));
  // Ad level: last 7 days vs the 7 before, for creative fatigue and the attention stage.
  let ads = 0;
  try { ads = await syncAds(env, cfg, owner); } catch (e) { console.error('Meta ad-level sync', e.message); }
  await setSetting(env, 'meta', { ...(await getSetting(env, 'meta')), syncedAt: now(), error: null });
  return { clients: clients.length, rows: rows.length, ads };
}

export async function metaTick(env) {
  const m = await getSetting(env, 'meta', null);
  if (!m?.token || (m.syncedAt && now() - m.syncedAt < 60 * 60000)) return;
  try { await syncMeta(env); } catch (e) { console.error('Meta sync failed', e.message); }
}

export async function handleMeta(request, env, path, user) {
  if (!path.startsWith('/api/meta')) return null;
  if (user.role !== 'admin') throw new HttpError(403, 'Admins only.');
  if (path === '/api/meta' && request.method === 'GET') {
    const m = await getSetting(env, 'meta', null);
    return json({ connected: !!m?.token, account: m?.account || null, syncedAt: m?.syncedAt || null, error: m?.error || null });
  }
  if (path === '/api/meta' && request.method === 'PUT') {
    const b = await readJson(request);
    const cur = (await getSetting(env, 'meta', null)) || {};
    const account = String(b.account || cur.account || '').replace(/^act_/, '').replace(/\D/g, '');
    if (!account) throw new HttpError(400, 'Enter the ad account ID (numbers only).');
    const next = { ...cur, account, syncedAt: null, error: null };
    if (b.token) next.token = await seal(env, String(b.token).trim());
    if (!next.token) throw new HttpError(400, 'Paste the access token.');
    // Check it works before saving.
    try { await mget(env, { token: b.token ? String(b.token).trim() : await unseal(env, cur.token) }, act(account), { fields: 'name,currency' }); }
    catch (e) { throw new HttpError(400, e.message); }
    await setSetting(env, 'meta', next);
    return json({ ok: true });
  }
  if (path === '/api/meta' && request.method === 'DELETE') { await delSetting(env, 'meta'); return json({ ok: true }); }
  if (path === '/api/meta/campaigns' && request.method === 'GET') return json({ campaigns: await listCampaigns(env) });
  if (path === '/api/meta/sync' && request.method === 'POST') {
    try { return json(await syncMeta(env)); } catch (e) { throw new HttpError(502, e.message); }
  }
  return null;
}
