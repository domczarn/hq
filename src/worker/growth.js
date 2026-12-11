// Growth tools: prospect audits (sales weapon), Booked & Paid's own B2B pipeline, and benchmarks across your own clients.
import { HttpError, json, readJson, now, uid, token, getSetting, setSetting } from './util.js';
import { engine, diagnose, DEFAULT_TARGETS } from './funnel.js';
import { geocode, radius } from './zips.js';

const DAY = 86400000;
const num = (v, f = 1) => v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v) * f;

// ---------- Prospect audit ----------
function runAudit(i) {
  const leads = num(i.leads_mo), spend = num(i.spend_mo, 100);
  const x = {
    leads: leads || 0, spend: spend || 0,
    cpl: spend && leads ? spend / 100 / leads : null,
    speed: num(i.reply_mins), book: num(i.book_pct, 0.01), show: num(i.show_pct, 0.01), close: num(i.close_pct, 0.01),
    avgJob: num(i.avg_job, 100), fee: 14700,
    counts: { cpl: 'from what they told you', speed: 'their typical first reply', book: 'their estimate', show: 'their estimate', close: 'their estimate', bookN: 9, showN: 9, closeN: 9, speedN: 9 },
  };
  const out = engine(x);
  // "If every stage hit benchmark": same ad spend at benchmark cost per lead, then benchmark rates.
  const T = DEFAULT_TARGETS;
  const bLeads = x.spend ? x.spend / 100 / T.cpl : x.leads;
  const bShown = bLeads * T.book / 100 * T.show / 100, bJobs = bShown * T.close / 100;
  out.benchmark = { leads: Math.round(bLeads * 10) / 10, shown: Math.round(bShown * 10) / 10, jobs: Math.round(bJobs * 10) / 10, revenue: x.avgJob ? Math.round(bJobs * x.avgJob) : null };
  out.current = { revenue: x.avgJob ? Math.round(out.flow.jobs * x.avgJob) : null, costPerShown: x.spend && out.flow.shown ? Math.round(x.spend / out.flow.shown) : null };
  out.inputs = x;
  return out;
}

async function auditZips(env, i) {
  if (!i.address) return null;
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM zips').first();
  if (!n) return null;
  try {
    const center = await geocode(env, i.address);
    const r = await radius(env, center, num(i.miles) || 30);
    const top = r.zips.filter(z => z.score != null).slice(0, 15);
    const avg = k => { const v = top.map(z => z[k]).filter(Boolean); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null; };
    return { center, miles: r.miles, total: r.zips.length, top: top.map(z => ({ zip: z.zip, score: z.score, home_value: z.home_value, income: z.income, owner_pct: z.owner_pct, dist: z.dist, lat: z.lat, lng: z.lng, households: z.households })),
      avgHome: avg('home_value'), avgIncome: avg('income'), households: top.reduce((a, z) => a + (z.households || 0), 0) };
  } catch (e) { return { error: e.message }; }
}

const FIELDS = ['name', 'owner', 'address', 'miles', 'leads_mo', 'spend_mo', 'reply_mins', 'book_pct', 'show_pct', 'close_pct', 'avg_job'];

export async function handleAudits(request, env, path, user) {
  if (!path.startsWith('/api/audits')) return null;
  if (!['admin', 'editor'].includes(user.role)) throw new HttpError(403, 'Admins and editors only.');
  const method = request.method;
  if (path === '/api/audits' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT id, name, token, client_id, created_at, result FROM audits ORDER BY created_at DESC LIMIT 100').all();
    return json({ audits: results.map(a => { const r = JSON.parse(a.result || '{}'); return { id: a.id, name: a.name, token: a.token, client_id: a.client_id, created_at: a.created_at, constraint: r.constraint?.title, extraJobs: r.constraint?.extraJobs }; }) });
  }
  if (path === '/api/audits' && method === 'POST') {
    const b = await readJson(request);
    const i = Object.fromEntries(FIELDS.map(k => [k, b[k] == null ? '' : String(b[k]).slice(0, 200)]));
    if (!i.name.trim()) throw new HttpError(400, 'Give the prospect a name.');
    const result = runAudit(i), zips = await auditZips(env, i);
    const id = b.id && /^[\w-]+$/.test(b.id) ? b.id : uid();
    await env.DB.prepare(`INSERT INTO audits (id, name, inputs, result, zips, created_at, by) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, inputs = excluded.inputs, result = excluded.result, zips = excluded.zips`)
      .bind(id, i.name.trim(), JSON.stringify(i), JSON.stringify(result), zips ? JSON.stringify(zips) : null, now(), user.id).run();
    return json({ id, inputs: i, result, zips });
  }
  let m;
  if ((m = path.match(/^\/api\/audits\/([\w-]+)$/))) {
    const a = await env.DB.prepare('SELECT * FROM audits WHERE id = ?').bind(m[1]).first();
    if (!a) throw new HttpError(404, 'Audit not found.');
    if (method === 'GET') return json({ id: a.id, token: a.token, client_id: a.client_id, inputs: JSON.parse(a.inputs), result: JSON.parse(a.result), zips: a.zips ? JSON.parse(a.zips) : null, created_at: a.created_at });
    if (method === 'DELETE') { await env.DB.prepare('DELETE FROM audits WHERE id = ?').bind(a.id).run(); return json({ ok: true }); }
  }
  if ((m = path.match(/^\/api\/audits\/([\w-]+)\/(share|prospect)$/)) && method === 'POST') {
    const a = await env.DB.prepare('SELECT * FROM audits WHERE id = ?').bind(m[1]).first();
    if (!a) throw new HttpError(404, 'Audit not found.');
    if (m[2] === 'share') {
      const b = await readJson(request);
      const tok = b.off ? null : a.token || token(24);
      await env.DB.prepare('UPDATE audits SET token = ? WHERE id = ?').bind(tok, a.id).run();
      return json({ token: tok });
    }
    if (a.client_id) return json({ client_id: a.client_id });
    const i = JSON.parse(a.inputs), cid = uid();
    await env.DB.prepare(`INSERT INTO clients (id, name, owner, address, status, plan, avg_job_value, notes, created_at, updated_at) VALUES (?, ?, ?, ?, 'prospect', 'intro', ?, ?, ?, ?)`)
      .bind(cid, i.name, i.owner || null, i.address || null, num(i.avg_job, 100), 'Created from a prospect audit.', now(), now()).run();
    await env.DB.prepare('UPDATE audits SET client_id = ? WHERE id = ?').bind(cid, a.id).run();
    return json({ client_id: cid });
  }
  return null;
}

// Public audit page data.
export async function handlePublicAudit(request, env, path) {
  const m = path.match(/^\/api\/audit\/([\w-]{20,})$/);
  if (!m || request.method !== 'GET') return null;
  const a = await env.DB.prepare('SELECT name, inputs, result, zips, created_at FROM audits WHERE token = ?').bind(m[1]).first();
  if (!a) throw new HttpError(404, 'This audit link has been turned off.');
  const r = JSON.parse(a.result), z = a.zips ? JSON.parse(a.zips) : null;
  return json({ name: a.name, created_at: a.created_at, stages: r.stages, constraint: { ...r.constraint, sopQuery: undefined, yourFees: undefined }, flow: r.flow, benchmark: r.benchmark, current: r.current,
    zips: z && !z.error ? { miles: z.miles, total: z.total, top: z.top.slice(0, 10).map(({ lat, lng, ...rest }) => rest), avgHome: z.avgHome, avgIncome: z.avgIncome, households: z.households, center: z.center?.label } : null },
    200, { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' });
}

// ---------- Booked & Paid's own pipeline ----------
export const DEAL_STAGES = ['lead', 'contacted', 'booked', 'held', 'proposal', 'won', 'lost'];
const ORDER = { lead: 0, contacted: 1, booked: 2, held: 3, proposal: 4, won: 5, lost: -1 };
const B2B_TARGETS = { contact: 60, book: 35, show: 75, proposal: 70, close: 30 };
const B2B_PLAY = {
  contact: { title: 'Getting replies', why: 'Too few prospects ever reply, so nothing reaches a call.', fixes: ['Open with a specific number from their market (ZIP Finder)', 'Send a 60-second Loom audit instead of a pitch', 'Follow up 5 times over 12 days'] },
  book: { title: 'Booking calls', why: 'Prospects reply but don\'t book a discovery call.', fixes: ['Offer two specific times, not a calendar link alone', 'Lead with the free prospect audit as the reason to talk', 'Remove friction: book on the same message thread'] },
  show: { title: 'Call show-up', why: 'Booked discovery calls don\'t happen.', fixes: ['Confirm by text the morning of the call', 'Send the prospect audit link before the call', 'Book within 48 hours, not next week'] },
  proposal: { title: 'Getting to a proposal', why: 'Calls happen but don\'t end with a proposal.', fixes: ['Run the prospect audit live on the call', 'Close every call with the Shown-Only Billing offer', 'Use the objection vault for the top 3 objections'] },
  close: { title: 'Closing', why: 'Proposals go out but don\'t get signed.', fixes: ['Send the CSA the same day as the call', 'Lead with zero risk: they only pay for shown appointments', 'Follow up 3 times over 7 days with their audit numbers'] },
  volume: { title: 'Volume', why: 'Every stage is converting. You just need more prospects in the top.', fixes: ['Add 20 new deck builders to outreach this week', 'Ask each client for one referral', 'Post one build-in-public clip with a result'] },
};

function pipelineStats(deals, activeClients) {
  const since = now() - 90 * DAY;
  const recent = deals.filter(d => d.created_at >= since);
  const reached = s => recent.filter(d => { const at = d.stage_at ? JSON.parse(d.stage_at) : {}; return d.stage === s || at[s] || (ORDER[d.stage] >= ORDER[s] && d.stage !== 'lost'); }).length;
  const n = { lead: recent.length, contacted: reached('contacted'), booked: reached('booked'), held: reached('held'), proposal: reached('proposal'), won: reached('won') };
  const rate = (a, b, min = 4) => b >= min ? a / b : null;
  const rates = { contact: rate(n.contacted, n.lead), book: rate(n.booked, n.contacted), show: rate(n.held, n.booked), proposal: rate(n.proposal, n.held, 3), close: rate(n.won, n.proposal, 3) };
  const T = B2B_TARGETS;
  const stages = [['contact', 'Lead → replied'], ['book', 'Replied → call booked'], ['show', 'Call show-up'], ['proposal', 'Call → proposal'], ['close', 'Proposal → signed']].map(([k, label]) => {
    const v = rates[k], ratio = v == null ? null : v / (T[k] / 100);
    return { key: k, label, value: v == null ? null : Math.round(v * 1000) / 10, target: T[k], unit: '%', status: v == null ? 'nodata' : ratio >= 0.95 ? 'ok' : ratio >= 0.7 ? 'warn' : 'bad', ratio };
  });
  let pick = null, best = 0;
  for (const s of stages) if (s.ratio && s.ratio < 0.95) { const u = 1 / s.ratio - 1; if (u > best) { best = u; pick = s.key; } }
  const key = pick || (stages.filter(s => s.value != null).length >= 3 ? 'volume' : null);
  // Goal: 8 active clients. Wins needed per month to get there in 3 months, and the prospects that takes at current rates.
  const need = Math.max(0, 8 - activeClients);
  const r = k => rates[k] ?? T[k] / 100;
  const flow = r('contact') * r('book') * r('show') * r('proposal') * r('close');
  const winsPerMonth = need ? Math.ceil(need / 3 * 10) / 10 : 0;
  return {
    counts: n, stages, targets: T, active: activeClients, need,
    goal: { winsPerMonth, prospectsPerMonth: flow > 0 && need ? Math.ceil(winsPerMonth / flow) : 0, callsPerMonth: need ? Math.ceil(winsPerMonth / (r('proposal') * r('close'))) : 0, leadToWin: Math.round(flow * 1000) / 10 },
    constraint: key ? { key, ...B2B_PLAY[key], stage: stages.find(s => s.key === key) || null, extraWinsPct: pick ? Math.round(best * 100) : null } : null,
  };
}

export async function handlePipeline(request, env, path, user) {
  if (!path.startsWith('/api/pipeline')) return null;
  if (user.role !== 'admin') throw new HttpError(403, 'Admins only.');
  const method = request.method;
  if (path === '/api/pipeline' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT * FROM deals ORDER BY updated_at DESC').all();
    const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM clients WHERE status = 'active'").first();
    return json({ deals: results.map(d => ({ ...d, stage_at: d.stage_at ? JSON.parse(d.stage_at) : {} })), stats: pipelineStats(results, n), stages: DEAL_STAGES });
  }
  if (path === '/api/pipeline' && method === 'POST') {
    const b = await readJson(request);
    if (!String(b.name || '').trim()) throw new HttpError(400, 'Add a name.');
    const id = uid(), stage = DEAL_STAGES.includes(b.stage) ? b.stage : 'lead';
    await env.DB.prepare('INSERT INTO deals (id, name, company, phone, email, source, stage, value, stage_at, notes, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(id, String(b.name).trim().slice(0, 120), b.company || null, b.phone || null, b.email || null, b.source || null, stage, num(b.value, 100), JSON.stringify({ [stage]: now() }), b.notes || null, now(), now()).run();
    return json({ id });
  }
  let m;
  if ((m = path.match(/^\/api\/pipeline\/([\w-]+)$/))) {
    const d = await env.DB.prepare('SELECT * FROM deals WHERE id = ?').bind(m[1]).first();
    if (!d) throw new HttpError(404, 'Deal not found.');
    if (method === 'DELETE') { await env.DB.prepare('DELETE FROM deals WHERE id = ?').bind(d.id).run(); return json({ ok: true }); }
    if (method === 'PATCH') {
      const b = await readJson(request);
      const at = d.stage_at ? JSON.parse(d.stage_at) : {};
      let stage = d.stage;
      if (b.stage && DEAL_STAGES.includes(b.stage) && b.stage !== d.stage) {
        stage = b.stage; at[stage] = now();
        // Moving forward fills in skipped stages so conversion maths stays honest.
        if (ORDER[stage] > 0) for (const s of DEAL_STAGES) if (ORDER[s] > 0 && ORDER[s] < ORDER[stage] && !at[s]) at[s] = now();
      }
      const f = k => k in b ? (b[k] === '' ? null : String(b[k]).slice(0, 2000)) : d[k];
      let clientId = d.client_id;
      if (b.makeClient && stage === 'won' && !clientId) {
        clientId = uid();
        await env.DB.prepare("INSERT INTO clients (id, name, owner, email, phone, status, plan, start_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'onboarding', 'intro', ?, ?, ?)")
          .bind(clientId, f('company') || f('name'), f('name'), f('email'), f('phone'), new Date().toISOString().slice(0, 10), now(), now()).run();
      }
      await env.DB.prepare('UPDATE deals SET name = ?, company = ?, phone = ?, email = ?, source = ?, stage = ?, value = ?, stage_at = ?, lost_reason = ?, notes = ?, next_at = ?, client_id = ?, updated_at = ? WHERE id = ?')
        .bind(f('name') || d.name, f('company'), f('phone'), f('email'), f('source'), stage, 'value' in b ? num(b.value, 100) : d.value, JSON.stringify(at), f('lost_reason'), f('notes'),
          'next_at' in b ? (b.next_at ? Date.parse(b.next_at + 'T09:00:00Z') || null : null) : d.next_at, clientId, now(), d.id).run();
      return json({ ok: true, client_id: clientId });
    }
  }
  return null;
}

// ---------- Your own benchmarks ----------
export async function ownBenchmarks(env, { force = false } = {}) {
  const cached = await getSetting(env, 'own_bench', null);
  if (!force && cached && now() - cached.at < 6 * 3600000) return cached;
  const { results } = await env.DB.prepare("SELECT * FROM clients WHERE status IN ('active','onboarding','paused')").all();
  const vals = {};
  for (const c of results) {
    try { const d = await diagnose(env, c); for (const s of d.stages) if (s.value != null) (vals[s.key] ||= []).push(s.value); } catch {}
  }
  const med = a => { const s = [...a].sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
  const out = { at: now(), clients: results.length, stages: {} };
  for (const [k, a] of Object.entries(vals)) if (a.length >= 3) out.stages[k] = { median: Math.round(med(a) * 10) / 10, n: a.length };
  await setSetting(env, 'own_bench', out);
  return out;
}

export async function handleBenchmarks(request, env, path, user) {
  if (path !== '/api/benchmarks' || request.method !== 'GET') return null;
  if (!['admin', 'editor'].includes(user.role)) throw new HttpError(403, 'Admins and editors only.');
  return json(await ownBenchmarks(env, { force: new URL(request.url).searchParams.get('fresh') === '1' }));
}
