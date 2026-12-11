// Client health (churn early warning), check-in log, AI weekly brief and the seasonal budget plan.
import { HttpError, json, readJson, now } from './util.js';
import { mondayOf } from './clients.js';
import { diagnose } from './funnel.js';

const DAY = 86400000;
const canHub = u => u.role === 'admin' || u.role === 'editor';
const clean = s => String(s || '').replace(/\s*—\s*/g, ', ').replace(/–/g, '-');

// ---------- Health score ----------
// 100 points: results vs targets 30, trend 20, contact 20, billing 15, operations 15.
export async function health(env, c, d = null) {
  d = d || await diagnose(env, c);
  const t = now();
  const [trend, note, bal] = await Promise.all([
    env.DB.prepare('SELECT SUM(CASE WHEN week >= ? THEN shown ELSE 0 END) AS cur, SUM(CASE WHEN week < ? THEN shown ELSE 0 END) AS prev, COUNT(*) AS n FROM metrics WHERE client_id = ? AND week >= ?')
      .bind(mondayOf(t - 27 * DAY), mondayOf(t - 27 * DAY), c.id, mondayOf(t - 55 * DAY)).first(),
    env.DB.prepare('SELECT at, mood FROM client_notes WHERE client_id = ? ORDER BY at DESC LIMIT 1').bind(c.id).first(),
    env.DB.prepare(`SELECT SUM(CASE WHEN kind='fee' THEN amount WHEN kind IN ('credit','payment') THEN -amount WHEN kind='adjust' THEN amount ELSE 0 END) AS owed,
      SUM(CASE WHEN kind='float_paid' THEN amount WHEN kind='ad_spend' THEN -amount ELSE 0 END) AS float_left, SUM(CASE WHEN kind='float_paid' THEN 1 ELSE 0 END) AS floats FROM ledger WHERE client_id = ?`).bind(c.id).first(),
  ]);
  const parts = [];
  // Results
  const scored = d.stages.filter(s => s.status !== 'nodata');
  const res = scored.length >= 3 ? Math.round(30 * scored.reduce((a, s) => a + (s.status === 'ok' ? 1 : s.status === 'warn' ? 0.5 : 0), 0) / scored.length) : 15;
  parts.push({ key: 'results', label: 'Results vs targets', score: res, max: 30, note: scored.length >= 3 ? `${scored.filter(s => s.status === 'ok').length} of ${scored.length} stages on target` : 'Not enough data yet' });
  // Trend
  let tr = 12, trNote = 'No earlier month to compare';
  if ((trend.prev || 0) > 0) {
    const r = (trend.cur || 0) / trend.prev;
    tr = r >= 1 ? 20 : r >= 0.8 ? 14 : r >= 0.6 ? 8 : 2;
    trNote = `Shown appointments ${r >= 1 ? 'up' : 'down'} ${Math.abs(Math.round((r - 1) * 100))}% on the 4 weeks before`;
  }
  parts.push({ key: 'trend', label: 'Trend', score: tr, max: 20, note: trNote });
  // Contact
  const days = note ? Math.floor((t - note.at) / DAY) : null;
  let ct = days == null ? 6 : days <= 7 ? 20 : days <= 14 ? 14 : days <= 21 ? 8 : 2;
  if (note?.mood === 'bad') ct = Math.max(0, ct - 8);
  parts.push({ key: 'contact', label: 'Contact', score: ct, max: 20, note: days == null ? 'No check-ins logged' : `Last check-in ${days === 0 ? 'today' : days + ' days ago'}${note.mood === 'bad' ? ', and it went badly' : note.mood === 'good' ? ', went well' : ''}` });
  // Billing
  const owed = bal.owed || 0;
  const bl = owed <= 0 ? 15 : owed < 50000 ? 12 : owed < 150000 ? 6 : 0;
  parts.push({ key: 'billing', label: 'Billing', score: bl, max: 15, note: owed > 0 ? `$${Math.round(owed / 100).toLocaleString('en-US')} in fees owed` : 'Nothing owed' });
  // Operations
  let op = 15; const opNotes = [];
  if (c.ghl_error) { op -= 7; opNotes.push('GHL sync failing'); }
  if (c.meta_error) { op -= 7; opNotes.push('Meta sync failing'); }
  if (bal.floats > 0 && (bal.float_left || 0) <= 0) { op -= 6; opNotes.push('ad float used up'); }
  if (d.missing.length >= 3) { op -= 3; opNotes.push('data missing'); }
  op = Math.max(0, op);
  parts.push({ key: 'ops', label: 'Operations', score: op, max: 15, note: opNotes.length ? opNotes.join(', ') : 'Syncs healthy' });
  const score = parts.reduce((a, p) => a + p.score, 0);
  const startedDays = c.start_date ? Math.floor((t - Date.parse(c.start_date)) / DAY) : null;
  return { score, level: score >= 75 ? 'healthy' : score >= 50 ? 'watch' : 'risk', parts, first90: startedDays != null && startedDays >= 0 && startedDays < 90, startedDays };
}

// ---------- Weekly brief (AI) ----------
const BRIEF_SYSTEM = `You write the weekly brief for Booked & Paid, a US agency that books shown appointments for deck builders. Return JSON only: {"client": string, "internal": string[]}.
"client": a short update to the business owner, from Dom. Plain, confident, specific numbers, no hype, no em dashes, US English, under 140 words. Say what happened this week, what it means, and the one thing being worked on next. Never invent numbers; if data is missing, leave it out.
"internal": 3 to 5 short action items for Dom for this week, most important first, based on the constraint and the data.`;

export async function generateBrief(env, c, by = null) {
  if (!env.ANTHROPIC_API_KEY) throw new HttpError(409, 'Add the ANTHROPIC_API_KEY secret to use AI briefs.');
  const d = await diagnose(env, c);
  const t = now(), week = mondayOf(t);
  const [w1, w4, up, notes] = await Promise.all([
    env.DB.prepare('SELECT leads, booked, shown, no_shows, ad_spend, jobs_won, revenue FROM metrics WHERE client_id = ? AND week = ?').bind(c.id, mondayOf(t - 7 * DAY)).first(),
    env.DB.prepare('SELECT SUM(leads) AS leads, SUM(booked) AS booked, SUM(shown) AS shown, SUM(no_shows) AS no_shows, SUM(ad_spend) AS spend, SUM(jobs_won) AS jobs FROM metrics WHERE client_id = ? AND week >= ?').bind(c.id, mondayOf(t - 27 * DAY)).first(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM appts WHERE client_id = ? AND start_at > ? AND start_at < ? AND status NOT IN ('cancelled','invalid','noshow')").bind(c.id, t, t + 7 * DAY).first(),
    env.DB.prepare('SELECT at, mood, text FROM client_notes WHERE client_id = ? ORDER BY at DESC LIMIT 3').bind(c.id).all(),
  ]);
  const data = {
    client: c.name, owner_first_name: (c.owner || '').split(' ')[0] || null, plan: c.plan,
    last_week: w1 || null, last_4_weeks: w4, upcoming_appointments_next_7_days: up.n,
    constraint: { title: d.constraint.title, why: d.constraint.why, fixes: d.constraint.fixes, extra_shown_per_month_if_fixed: d.constraint.extraShown },
    stages: d.stages.map(s => ({ stage: s.label, value: s.value, unit: s.unit, target: s.target, status: s.status })),
    recent_check_ins: notes.results.map(n => ({ date: new Date(n.at).toISOString().slice(0, 10), mood: n.mood, note: n.text })),
  };
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: env.AI_MODEL || 'claude-sonnet-5-5', max_tokens: 1000, system: BRIEF_SYSTEM, messages: [{ role: 'user', content: 'Data (cents for money):\n' + JSON.stringify(data) }] }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(502, 'AI brief failed: ' + (body.error?.message || res.status));
  const text = (body.content || []).map(b => b.text || '').join('');
  let out;
  try { out = JSON.parse(text.replace(/^[\s\S]*?(\{[\s\S]*\})[\s\S]*$/, '$1')); } catch { out = { client: text, internal: [] }; }
  const clientText = clean(out.client), internal = (out.internal || []).map(clean).slice(0, 6);
  await env.DB.prepare(`INSERT INTO briefs (client_id, week, client_text, internal, created_at, by) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(client_id, week) DO UPDATE SET client_text = excluded.client_text, internal = excluded.internal, created_at = excluded.created_at, by = excluded.by`)
    .bind(c.id, week, clientText, JSON.stringify(internal), t, by).run();
  return { week, client_text: clientText, internal, created_at: t };
}

// Monday from 08:00 UTC: one client per cron tick until every live client has this week's brief.
export async function briefTick(env) {
  const d = new Date();
  if (d.getUTCDay() !== 1 || d.getUTCHours() < 8 || !env.ANTHROPIC_API_KEY) return;
  const c = await env.DB.prepare(`SELECT * FROM clients WHERE status = 'active' AND NOT EXISTS (SELECT 1 FROM briefs b WHERE b.client_id = clients.id AND b.week = ?) LIMIT 1`).bind(mondayOf(now())).first();
  if (c) await generateBrief(env, c, null);
}

// ---------- Seasonal plan ----------
// Default deck-season demand curve (spring peak, winter trough), 1.0 = an average month. Replaced by the client's own
// lead history once 9+ months of weekly numbers exist.
const DECK_CURVE = [0.6, 0.8, 1.15, 1.35, 1.35, 1.2, 1.05, 0.95, 0.9, 0.8, 0.5, 0.35];
const THEMES = [
  'Book now for spring: lock this year\'s price', 'Design season: free 3D deck design', 'Spring rush: limited install slots', 'Peak: speed to lead and show-up matter most',
  'Peak: summer-ready installs', 'Summer entertaining: upgrade and extend', 'Railings, lighting and add-ons', 'Repair and refresh before fall',
  'Beat the spring rush: fall build discount', 'Fall builds: last slots before winter', 'Winter planning: design now, build in spring', 'Pre-book spring at this year\'s price',
];
export async function seasonPlan(env, c) {
  const { results } = await env.DB.prepare('SELECT week, leads, ad_spend FROM metrics WHERE client_id = ? AND week >= ?').bind(c.id, mondayOf(now() - 400 * DAY)).all();
  const byMonth = new Map();
  for (const r of results) { const m = Number(r.week.slice(5, 7)) - 1; const v = byMonth.get(m) || { leads: 0, spend: 0, n: 0 }; v.leads += r.leads || 0; v.spend += r.ad_spend || 0; v.n++; byMonth.set(m, v); }
  let curve = DECK_CURVE, source = 'Deck-season default (spring peak)';
  if (byMonth.size >= 9 && [...byMonth.values()].every(v => v.n >= 3)) {
    const vals = DECK_CURVE.map((def, m) => byMonth.has(m) ? byMonth.get(m).leads / byMonth.get(m).n : null);
    const known = vals.filter(v => v != null), avg = known.reduce((a, b) => a + b, 0) / known.length;
    if (avg > 0) { curve = vals.map((v, m) => v == null ? DECK_CURVE[m] : v / avg); source = `${c.name}'s own lead history`; }
  }
  const mean = curve.reduce((a, b) => a + b, 0) / 12;
  curve = curve.map(v => v / mean); // average month = 1.0, so the year's total budget is unchanged
  const recent = results.filter(r => r.week >= mondayOf(now() - 90 * DAY));
  const avgSpend = recent.length ? recent.reduce((a, r) => a + (r.ad_spend || 0), 0) / recent.length * 4.33 : 0;
  const base = c.float_monthly || Math.round(avgSpend) || 150000;
  const start = new Date().getUTCMonth();
  const months = Array.from({ length: 12 }, (_, i) => {
    const m = (start + i) % 12;
    return { month: m, label: new Date(Date.UTC(2026, m, 1)).toLocaleDateString('en-GB', { month: 'short' }), index: Math.round(curve[m] * 100) / 100, budget: Math.round(base * curve[m] / 100) * 100, theme: THEMES[m] };
  });
  return { base, source, months };
}

export async function handleHealth(request, env, path, user) {
  const m = path.match(/^\/api\/clients\/([\w-]+)\/(health|notes|brief|season)(?:\/(\d+))?$/);
  if (!m) return null;
  if (!canHub(user)) throw new HttpError(403, 'The Client Hub is for admins and editors.');
  const c = await env.DB.prepare('SELECT * FROM clients WHERE id = ?').bind(m[1]).first();
  if (!c) throw new HttpError(404, 'That client no longer exists.');
  const method = request.method;
  if (m[2] === 'health' && method === 'GET') return json(await health(env, c));
  if (m[2] === 'season' && method === 'GET') return json(await seasonPlan(env, c));
  if (m[2] === 'notes' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT n.*, u.name AS by_name FROM client_notes n LEFT JOIN users u ON u.id = n.by WHERE n.client_id = ? ORDER BY n.at DESC LIMIT 50').bind(c.id).all();
    return json({ notes: results });
  }
  if (m[2] === 'notes' && method === 'POST' && !m[3]) {
    const b = await readJson(request);
    const kind = ['call', 'message', 'meeting', 'note'].includes(b.kind) ? b.kind : 'note', mood = ['good', 'ok', 'bad'].includes(b.mood) ? b.mood : 'ok';
    const at = b.date ? Date.parse(b.date + 'T12:00:00Z') : now();
    await env.DB.prepare('INSERT INTO client_notes (client_id, at, kind, mood, text, by) VALUES (?, ?, ?, ?, ?, ?)').bind(c.id, Number.isFinite(at) ? Math.min(at, now()) : now(), kind, mood, String(b.text || '').slice(0, 2000) || null, user.id).run();
    return json({ ok: true });
  }
  if (m[2] === 'notes' && method === 'DELETE' && m[3]) {
    await env.DB.prepare('DELETE FROM client_notes WHERE id = ? AND client_id = ?').bind(Number(m[3]), c.id).run();
    return json({ ok: true });
  }
  if (m[2] === 'brief' && method === 'GET') {
    const b = await env.DB.prepare('SELECT * FROM briefs WHERE client_id = ? ORDER BY week DESC LIMIT 1').bind(c.id).first();
    return json({ brief: b ? { ...b, internal: JSON.parse(b.internal || '[]') } : null, onReport: !!c.report_brief });
  }
  if (m[2] === 'brief' && method === 'POST') {
    const b = await readJson(request);
    if ('onReport' in b) { await env.DB.prepare('UPDATE clients SET report_brief = ? WHERE id = ?').bind(b.onReport ? 1 : 0, c.id).run(); return json({ ok: true }); }
    if (b.edit != null) {
      const cur = await env.DB.prepare('SELECT week FROM briefs WHERE client_id = ? ORDER BY week DESC LIMIT 1').bind(c.id).first();
      if (!cur) throw new HttpError(404, 'Generate a brief first.');
      await env.DB.prepare('UPDATE briefs SET client_text = ? WHERE client_id = ? AND week = ?').bind(clean(String(b.edit).slice(0, 4000)), c.id, cur.week).run();
      return json({ ok: true });
    }
    return json(await generateBrief(env, c, user.id));
  }
  return null;
}
