// Client Hub: client records, onboarding checklist, Shown-Only Billing ledger, weekly performance, GHL sync.
import { HttpError, json, readJson, now, uid, token, logActivity, seal, unseal, getSetting, setSetting } from './util.js';
import { syncLeads } from './funnel.js';

export const TASKS = [
  { group: 'Paperwork & money', items: [
    ['csa', 'Client Services Agreement signed'],
    ['float', 'First ad-spend float paid (min $1,500/month)'],
    ['card', 'Card on file in Stripe for appointment fees'],
  ] },
  { group: 'Systems', items: [
    ['subaccount', 'GHL sub-account created (country US, timezone US Eastern)'],
    ['a2p', 'A2P 10DLC brand and campaign approved in TextGrid'],
    ['number', 'Local area-code number connected'],
    ['calendar', 'Calendar and booking page live (contact\'s timezone)'],
    ['pixel', 'Pixel Schedule event fires only on the booking confirmation page'],
    ['speed', 'The 60-Second Rule: speed-to-lead workflow live'],
    ['showup', 'The Show-Up Sequence: six reminder touches live'],
  ] },
  { group: 'Launch', items: [
    ['area', 'The 30-Mile Lock: service-area ZIPs saved'],
    ['creatives', 'Ad creatives approved by the client'],
    ['campaign', 'Meta campaign live on the Booked & Paid ad account'],
    ['kickoff', 'Onboarding call done'],
  ] },
  { group: 'First 14 days', items: [
    ['firstappt', 'First appointment shown'],
    ['review14', 'Day-14 review call done'],
  ] },
];
const TASK_KEYS = TASKS.flatMap(g => g.items.map(i => i[0]));
const STATUSES = ['prospect', 'onboarding', 'active', 'paused', 'churned'];
const KINDS = { float_paid: 'Ad-spend float received', ad_spend: 'Ad spend used', fee: 'Shown-appointment fee', credit: 'No-show credit', payment: 'Fee payment received', adjust: 'Adjustment' };
const canHub = u => u.role === 'admin' || u.role === 'editor';
const GHL = 'https://services.leadconnectorhq.com';

export const feeFor = (plan, chargedSoFar) => plan === 'intro' && chargedSoFar < 10 ? 9700 : 14700;
export function mondayOf(ms) {
  const d = new Date(ms); d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

function shape(c, admin) {
  const out = { ...c, zips: c.zips ? JSON.parse(c.zips) : [], area_center: c.area_center ? JSON.parse(c.area_center) : null, ghl_connected: !!c.ghl_token };
  delete out.ghl_token;
  if (!admin) { delete out.float_monthly; delete out.report_token; }
  return out;
}

async function balances(env, clientId) {
  const r = await env.DB.prepare(`SELECT
      SUM(CASE WHEN kind='float_paid' THEN amount WHEN kind='ad_spend' THEN -amount ELSE 0 END) AS float_left,
      SUM(CASE WHEN kind='fee' THEN amount WHEN kind IN ('credit','payment') THEN -amount WHEN kind='adjust' THEN amount ELSE 0 END) AS owed,
      SUM(CASE WHEN kind='fee' THEN 1 ELSE 0 END) - SUM(CASE WHEN kind='credit' THEN 1 ELSE 0 END) AS charged
    FROM ledger WHERE client_id = ?`).bind(clientId).first();
  return { floatLeft: r.float_left || 0, owed: r.owed || 0, charged: r.charged || 0 };
}

async function getClient(env, id) {
  const c = await env.DB.prepare('SELECT * FROM clients WHERE id = ?').bind(id).first();
  if (!c) throw new HttpError(404, 'That client no longer exists.');
  return c;
}

// ---------- GHL ----------
export async function ghl(token, path, init = {}) {
  const res = await fetch(GHL + path, { ...init, headers: { authorization: 'Bearer ' + token, version: '2021-07-28', accept: 'application/json', 'content-type': 'application/json', ...(init.headers || {}) } });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!res.ok) throw new Error(`GHL ${res.status}: ${data?.message || data?.msg || text.slice(0, 140)}`);
  return data;
}

// Pull 8 weeks of appointments and leads; keep weekly numbers and (optionally) the Shown-Only Billing ledger in step.
export async function syncGhl(env, c, { weeks = 8 } = {}) {
  if (!c.ghl_token || !c.ghl_location_id) throw new Error('Add the GHL location ID and Private Integration token first.');
  const token = await unseal(env, c.ghl_token);
  const end = Date.now() + 30 * 86400000, start = Date.parse(mondayOf(Date.now() - (weeks - 1) * 7 * 86400000));
  let calendarIds = c.ghl_calendar_id ? c.ghl_calendar_id.split(',').map(s => s.trim()).filter(Boolean) : [];
  if (!calendarIds.length) calendarIds = ((await ghl(token, `/calendars/?locationId=${c.ghl_location_id}`)).calendars || []).map(x => x.id);
  if (!calendarIds.length) throw new Error('No calendars found in this sub-account.');
  const events = [];
  for (const cal of calendarIds) {
    const d = await ghl(token, `/calendars/events?${new URLSearchParams({ locationId: c.ghl_location_id, calendarId: cal, startTime: String(start), endTime: String(end) })}`);
    events.push(...(d.events || []));
  }
  const weeksMap = new Map();
  const bump = (w, k) => { const m = weeksMap.get(w) || { booked: 0, shown: 0, no_shows: 0, cancelled: 0 }; m[k]++; weeksMap.set(w, m); };
  const stmts = [];
  for (const e of events) {
    const at = typeof e.startTime === 'number' ? e.startTime : Date.parse(e.startTime);
    const status = String(e.appointmentStatus || e.status || 'new').toLowerCase();
    if (!Number.isFinite(at)) continue;
    const w = mondayOf(at);
    if (at <= Date.now()) {
      if (status === 'cancelled' || status === 'invalid') bump(w, 'cancelled');
      else { bump(w, 'booked'); if (status === 'showed') bump(w, 'shown'); if (status === 'noshow') bump(w, 'no_shows'); }
    }
    const added = e.dateAdded ? Date.parse(e.dateAdded) : null;
    stmts.push(env.DB.prepare(`INSERT INTO appts (client_id, id, start_at, status, contact, contact_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(client_id, id) DO UPDATE SET start_at = excluded.start_at, status = excluded.status, contact_id = COALESCE(excluded.contact_id, appts.contact_id),
      created_at = COALESCE(appts.created_at, excluded.created_at), updated_at = excluded.updated_at`)
      .bind(c.id, String(e.id), at, status, e.title || null, e.contactId || null, Number.isFinite(added) ? added : null, now()));
  }
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));

  // Leads per week: contacts added in each week.
  for (let i = 0; i < weeks; i++) {
    const ws = Date.parse(mondayOf(Date.now() - i * 7 * 86400000)), we = ws + 7 * 86400000 - 1;
    try {
      const d = await ghl(token, '/contacts/search/count', { method: 'POST', body: JSON.stringify({ locationId: c.ghl_location_id, filters: [{ field: 'dateAdded', operator: 'range', value: { gte: new Date(ws).toISOString(), lte: new Date(we).toISOString() } }] }) });
      const w = mondayOf(ws); const m = weeksMap.get(w) || { booked: 0, shown: 0, no_shows: 0, cancelled: 0 };
      m.leads = d.total ?? d.count ?? null; weeksMap.set(w, m);
    } catch { break; } // leads are optional: needs the contacts.readonly scope
  }
  const ms = [];
  for (const [week, m] of weeksMap) ms.push(env.DB.prepare(`INSERT INTO metrics (client_id, week, leads, booked, shown, no_shows, cancelled, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(client_id, week) DO UPDATE SET leads = COALESCE(excluded.leads, metrics.leads), booked = excluded.booked, shown = excluded.shown,
    no_shows = excluded.no_shows, cancelled = excluded.cancelled, updated_at = excluded.updated_at`).bind(c.id, week, m.leads ?? null, m.booked, m.shown, m.no_shows, m.cancelled, now()));
  if (ms.length) await env.DB.batch(ms);

  if (c.ghl_autobill) await autobill(env, c);
  // Lead timeline (contacts, first reply, opportunities). Optional: missing scopes only produce a warning.
  let leads = null, warn = null;
  try { leads = await syncLeads(env, c, token); } catch (e) { warn = String(e.message).slice(0, 300); }
  await env.DB.prepare('UPDATE clients SET ghl_synced_at = ?, ghl_error = NULL, ghl_warn = ? WHERE id = ?').bind(now(), warn, c.id).run();
  return { events: events.length, weeks: weeksMap.size, leads, warn };
}

// Shown-Only Billing: charged once the appointment time passes, credited if it's marked no-show or cancelled. Only for appointments
// on or after the client's start date, and only once per appointment (the ledger ref is unique).
async function autobill(env, c) {
  const from = c.start_date ? Date.parse(c.start_date) : 0;
  // Billed once the appointment time has passed; future bookings aren't owed yet.
  const { results } = await env.DB.prepare('SELECT id, start_at, status FROM appts WHERE client_id = ? AND start_at >= ? AND start_at <= ? ORDER BY start_at').bind(c.id, from, now()).all();
  let { charged } = await balances(env, c.id);
  for (const a of results) {
    const billable = ['new', 'confirmed', 'showed', 'booked'].includes(a.status);
    const lost = ['noshow', 'cancelled', 'invalid'].includes(a.status);
    const fee = await env.DB.prepare('SELECT amount FROM ledger WHERE client_id = ? AND ref = ?').bind(c.id, 'appt:' + a.id).first();
    if (billable && !fee) {
      const amount = feeFor(c.plan, charged);
      await env.DB.prepare('INSERT OR IGNORE INTO ledger (client_id, at, kind, amount, note, ref, source) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(c.id, a.start_at, 'fee', amount, `Appointment ${new Date(a.start_at).toISOString().slice(0, 10)}`, 'appt:' + a.id, 'ghl').run();
      charged++;
    } else if (billable && fee) { // marked no-show by mistake, then corrected: undo the credit
      await env.DB.prepare('DELETE FROM ledger WHERE client_id = ? AND ref = ?').bind(c.id, 'credit:' + a.id).run();
    } else if (lost && fee) {
      await env.DB.prepare('INSERT OR IGNORE INTO ledger (client_id, at, kind, amount, note, ref, source) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(c.id, a.start_at, 'credit', fee.amount, `${a.status === 'noshow' ? 'No-show' : 'Cancelled'} ${new Date(a.start_at).toISOString().slice(0, 10)}`, 'credit:' + a.id, 'ghl').run();
    }
  }
}

// Cron: sync one client whose data is older than 30 minutes.
export async function ghlTick(env) {
  const c = await env.DB.prepare(`SELECT * FROM clients WHERE ghl_token IS NOT NULL AND status IN ('onboarding','active') AND (ghl_synced_at IS NULL OR ghl_synced_at < ?) ORDER BY ghl_synced_at LIMIT 1`)
    .bind(now() - 30 * 60000).first();
  if (!c) return;
  try { await syncGhl(env, c, { weeks: 3 }); }
  catch (e) { await env.DB.prepare('UPDATE clients SET ghl_synced_at = ?, ghl_error = ? WHERE id = ?').bind(now(), String(e.message).slice(0, 300), c.id).run(); }
}

// ---------- API ----------
const FIELDS = ['name', 'owner', 'email', 'phone', 'website', 'address', 'city', 'state', 'zip', 'status', 'plan', 'start_date', 'radius_miles', 'notes', 'ghl_location_id', 'ghl_calendar_id', 'meta_campaigns'];

export async function handleClients(request, env, path, user) {
  if (!path.startsWith('/api/clients')) return null;
  if (!canHub(user)) throw new HttpError(403, 'The Client Hub is for admins and editors.');
  const admin = user.role === 'admin', method = request.method;
  let m;

  if (path === '/api/clients' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT * FROM clients ORDER BY CASE status WHEN \'active\' THEN 0 WHEN \'onboarding\' THEN 1 WHEN \'prospect\' THEN 2 WHEN \'paused\' THEN 3 ELSE 4 END, name').all();
    const week = mondayOf(Date.now()), month = new Date().toISOString().slice(0, 7);
    const [tasks, wk, mo, ledger] = await Promise.all([
      env.DB.prepare('SELECT client_id, COUNT(*) AS n FROM client_tasks WHERE done_at IS NOT NULL GROUP BY client_id').all(),
      env.DB.prepare('SELECT client_id, booked, shown FROM metrics WHERE week = ?').bind(week).all(),
      env.DB.prepare("SELECT client_id, SUM(shown) AS shown, SUM(booked) AS booked FROM metrics WHERE substr(week, 1, 7) = ? GROUP BY client_id").bind(month).all(),
      env.DB.prepare(`SELECT client_id, SUM(CASE WHEN kind='float_paid' THEN amount WHEN kind='ad_spend' THEN -amount ELSE 0 END) AS float_left,
        SUM(CASE WHEN kind='fee' THEN amount WHEN kind IN ('credit','payment') THEN -amount WHEN kind='adjust' THEN amount ELSE 0 END) AS owed FROM ledger GROUP BY client_id`).all(),
    ]);
    const by = (list, k = 'client_id') => new Map(list.results.map(r => [r[k], r]));
    const { diagnose } = await import('./funnel.js');
    const { health } = await import('./health.js');
    const C = new Map(await Promise.all(results.filter(c => ['onboarding', 'active'].includes(c.status)).map(async c => {
      try { const d = await diagnose(env, c); const h = await health(env, c, d); return [c.id, { key: d.constraint.key, title: d.constraint.title, gate: d.gate, health: h.score, level: h.level }]; } catch { return [c.id, null]; }
    })));
    const T = by(tasks), W = by(wk), M = by(mo), Lg = by(ledger);
    return json({
      clients: results.map(c => ({ ...shape(c, admin), tasksDone: T.get(c.id)?.n || 0, tasksTotal: TASK_KEYS.length,
        week: W.get(c.id) || null, month: M.get(c.id) || null, constraint: C.get(c.id) || null, ...(admin ? { owed: Lg.get(c.id)?.owed || 0, floatLeft: Lg.get(c.id)?.float_left || 0 } : {}) })),
      tasks: TASKS,
    });
  }
  if (path === '/api/clients' && method === 'POST') {
    const b = await readJson(request);
    if (!String(b.name || '').trim()) throw new HttpError(400, 'Give the client a name.');
    const id = uid();
    await env.DB.prepare('INSERT INTO clients (id, name, owner, status, plan, start_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, String(b.name).trim().slice(0, 120), String(b.owner || '').slice(0, 120) || null, STATUSES.includes(b.status) ? b.status : 'onboarding', b.plan === 'intro' ? 'intro' : 'standard', b.start_date || new Date().toISOString().slice(0, 10), now(), now()).run();
    await logActivity(env, user.id, 'client-added', null, String(b.name).slice(0, 120));
    return json({ id });
  }

  if (!(m = path.match(/^\/api\/clients\/([\w-]+)(\/.*)?$/))) return null;
  const c = await getClient(env, m[1]);
  const sub = m[2] || '';

  if (!sub && method === 'GET') {
    const [tasks, metrics, ledger, bal] = await Promise.all([
      env.DB.prepare('SELECT t.key, t.done_at, u.name AS by FROM client_tasks t LEFT JOIN users u ON u.id = t.done_by WHERE t.client_id = ?').bind(c.id).all(),
      env.DB.prepare('SELECT * FROM metrics WHERE client_id = ? ORDER BY week DESC LIMIT 26').bind(c.id).all(),
      admin ? env.DB.prepare('SELECT l.*, u.name AS by_name FROM ledger l LEFT JOIN users u ON u.id = l.by WHERE l.client_id = ? ORDER BY l.at DESC, l.id DESC LIMIT 300').bind(c.id).all() : { results: [] },
      balances(env, c.id),
    ]);
    const up = await env.DB.prepare("SELECT COUNT(*) AS n, MIN(start_at) AS next FROM appts WHERE client_id = ? AND start_at > ? AND status NOT IN ('cancelled','invalid','noshow')").bind(c.id, now()).first();
    return json({ client: shape(c, admin), upcoming: { count: up.n, next: up.next }, tasks: TASKS, done: Object.fromEntries(tasks.results.map(t => [t.key, { at: t.done_at, by: t.by }])),
      metrics: metrics.results, ledger: ledger.results, kinds: KINDS, ...(admin ? { balance: bal, nextFee: feeFor(c.plan, bal.charged) } : {}) });
  }
  if (!sub && method === 'PATCH') {
    const b = await readJson(request);
    const sets = [], vals = [];
    for (const f of FIELDS) if (f in b) {
      let v = b[f] == null ? null : String(b[f]).trim().slice(0, f === 'notes' ? 5000 : f === 'meta_campaigns' ? 2000 : 300);
      if (f === 'status' && !STATUSES.includes(v)) continue;
      if (f === 'plan' && !['intro', 'standard'].includes(v)) continue;
      if (f === 'radius_miles') v = Math.max(1, Math.min(100, Number(v) || 30));
      sets.push(`${f} = ?`); vals.push(v === '' ? null : v);
    }
    if ('float_monthly' in b && admin) { sets.push('float_monthly = ?'); vals.push(b.float_monthly == null || b.float_monthly === '' ? null : Math.round(Number(b.float_monthly) * 100)); }
    if ('ghl_autobill' in b && admin) { sets.push('ghl_autobill = ?'); vals.push(b.ghl_autobill ? 1 : 0); }
    if ('ghl_token' in b && admin) { sets.push('ghl_token = ?'); vals.push(b.ghl_token ? await seal(env, String(b.ghl_token).trim()) : null); }
    if (Array.isArray(b.zips)) { sets.push('zips = ?'); vals.push(JSON.stringify(b.zips.filter(z => /^\d{5}$/.test(z)).slice(0, 2000))); }
    if (b.area_center) { sets.push('area_center = ?'); vals.push(JSON.stringify({ lat: Number(b.area_center.lat), lng: Number(b.area_center.lng), label: String(b.area_center.label || '').slice(0, 200) })); }
    if (!sets.length) return json({ ok: true });
    sets.push('updated_at = ?'); vals.push(now());
    await env.DB.prepare(`UPDATE clients SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, c.id).run();
    if (Array.isArray(b.zips) && b.zips.length) await env.DB.prepare('INSERT INTO client_tasks (client_id, key, done_at, done_by) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING').bind(c.id, 'area', now(), user.id).run();
    return json({ ok: true });
  }
  if (!sub && method === 'DELETE') {
    if (!admin) throw new HttpError(403, 'Admins only.');
    await env.DB.batch(['clients|id', 'client_tasks|client_id', 'ledger|client_id', 'metrics|client_id', 'appts|client_id'].map(x => { const [t, k] = x.split('|'); return env.DB.prepare(`DELETE FROM ${t} WHERE ${k} = ?`).bind(c.id); }));
    await logActivity(env, user.id, 'client-removed', null, c.name);
    return json({ ok: true });
  }
  if (sub === '/tasks' && method === 'POST') {
    const { key, done } = await readJson(request);
    if (!TASK_KEYS.includes(key)) throw new HttpError(400, 'Unknown checklist item.');
    if (done) await env.DB.prepare('INSERT INTO client_tasks (client_id, key, done_at, done_by) VALUES (?, ?, ?, ?) ON CONFLICT(client_id, key) DO UPDATE SET done_at = excluded.done_at, done_by = excluded.done_by').bind(c.id, key, now(), user.id).run();
    else await env.DB.prepare('DELETE FROM client_tasks WHERE client_id = ? AND key = ?').bind(c.id, key).run();
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM client_tasks WHERE client_id = ?').bind(c.id).first();
    if (n === TASK_KEYS.length && c.status === 'onboarding') await env.DB.prepare("UPDATE clients SET status = 'active' WHERE id = ?").bind(c.id).run();
    return json({ ok: true, done: n, total: TASK_KEYS.length });
  }
  if (sub === '/ledger' && method === 'POST') {
    if (!admin) throw new HttpError(403, 'Only admins can change billing.');
    const b = await readJson(request);
    if (!KINDS[b.kind]) throw new HttpError(400, 'Pick what kind of entry this is.');
    let amount = Math.round(Number(b.amount) * 100);
    if (b.kind === 'fee' && !b.amount) amount = feeFor(c.plan, (await balances(env, c.id)).charged);
    if (!Number.isFinite(amount) || (b.kind !== 'adjust' && amount <= 0)) throw new HttpError(400, 'Enter an amount.');
    const at = b.date ? Date.parse(b.date) : now();
    await env.DB.prepare('INSERT INTO ledger (client_id, at, kind, amount, note, source, by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(c.id, Number.isFinite(at) ? at : now(), b.kind, amount, String(b.note || '').slice(0, 300) || null, 'manual', user.id).run();
    return json({ ok: true });
  }
  if ((m = sub.match(/^\/ledger\/(\d+)$/)) && method === 'DELETE') {
    if (!admin) throw new HttpError(403, 'Only admins can change billing.');
    await env.DB.prepare('DELETE FROM ledger WHERE id = ? AND client_id = ?').bind(Number(m[1]), c.id).run();
    return json({ ok: true });
  }
  if (sub === '/metrics' && method === 'PUT') {
    const b = await readJson(request);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.week || '')) throw new HttpError(400, 'Bad week.');
    const week = mondayOf(Date.parse(b.week));
    const cur = (await env.DB.prepare('SELECT * FROM metrics WHERE client_id = ? AND week = ?').bind(c.id, week).first()) || {};
    // Fields left out of the request keep their current value.
    const n = (v, k) => v === undefined ? (cur[k] ?? null) : v === '' || v == null ? null : Math.max(0, Math.round(Number(v)));
    const cents = (v, k) => v === undefined ? (cur[k] ?? null) : v === '' || v == null ? null : Math.max(0, Math.round(Number(v) * 100));
    await env.DB.prepare(`INSERT INTO metrics (client_id, week, leads, booked, shown, no_shows, cancelled, ad_spend, jobs_won, revenue, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(client_id, week) DO UPDATE SET leads = excluded.leads, booked = excluded.booked, shown = excluded.shown, no_shows = excluded.no_shows,
      cancelled = excluded.cancelled, ad_spend = excluded.ad_spend, jobs_won = excluded.jobs_won, revenue = excluded.revenue, updated_at = excluded.updated_at`)
      .bind(c.id, week, n(b.leads, 'leads'), n(b.booked, 'booked'), n(b.shown, 'shown'), n(b.no_shows, 'no_shows'), n(b.cancelled, 'cancelled'), cents(b.ad_spend, 'ad_spend'), n(b.jobs_won, 'jobs_won'), cents(b.revenue, 'revenue'), now()).run();
    return json({ ok: true });
  }
  if (sub === '/report' && method === 'POST') {
    if (!admin) throw new HttpError(403, 'Admins only.');
    const b = await readJson(request);
    if (b.off) await env.DB.prepare('UPDATE clients SET report_token = NULL WHERE id = ?').bind(c.id).run();
    else if (b.rotate || !c.report_token) await env.DB.prepare('UPDATE clients SET report_token = ? WHERE id = ?').bind(token(24), c.id).run();
    if ('billing' in b) await env.DB.prepare('UPDATE clients SET report_billing = ? WHERE id = ?').bind(b.billing ? 1 : 0, c.id).run();
    return json({ ok: true });
  }
  if (sub === '/ghl/sync' && method === 'POST') {
    try { const r = await syncGhl(env, c); return json({ ok: true, ...r }); }
    catch (e) {
      await env.DB.prepare('UPDATE clients SET ghl_synced_at = ?, ghl_error = ? WHERE id = ?').bind(now(), String(e.message).slice(0, 300), c.id).run();
      throw new HttpError(502, e.message);
    }
  }
  return null;
}

// ---------- Alerts ----------
// Worked out live from the data, so they clear themselves once the problem is fixed. Snoozes last 3 days.
export async function computeAlerts(env, user) {
  const admin = user.role === 'admin';
  const { results: clients } = await env.DB.prepare("SELECT * FROM clients WHERE status IN ('onboarding','active','paused')").all();
  if (!clients.length) return [];
  const [ledger, recent, wk4, floats] = await Promise.all([
    env.DB.prepare(`SELECT client_id, SUM(CASE WHEN kind='float_paid' THEN amount WHEN kind='ad_spend' THEN -amount ELSE 0 END) AS float_left,
      SUM(CASE WHEN kind='fee' THEN amount WHEN kind IN ('credit','payment') THEN -amount WHEN kind='adjust' THEN amount ELSE 0 END) AS owed,
      MIN(CASE WHEN kind IN ('fee') AND amount > 0 THEN at END) AS first_fee FROM ledger GROUP BY client_id`).all(),
    env.DB.prepare("SELECT client_id, COUNT(*) AS n FROM appts WHERE start_at > ? AND status NOT IN ('cancelled','invalid') GROUP BY client_id").bind(now() - 7 * 86400000).all(),
    env.DB.prepare('SELECT client_id, SUM(booked) AS booked, SUM(shown) AS shown, SUM(ad_spend) AS spend FROM metrics WHERE week >= ? GROUP BY client_id').bind(mondayOf(now() - 3 * 7 * 86400000)).all(),
    env.DB.prepare("SELECT client_id, COUNT(*) AS n FROM ledger WHERE kind = 'float_paid' GROUP BY client_id").all(),
  ]);
  const by = r => new Map(r.results.map(x => [x.client_id, x]));
  const Lg = by(ledger), Rc = by(recent), W4 = by(wk4), Fl = by(floats);
  const { results: taskRows } = await env.DB.prepare('SELECT client_id, COUNT(*) AS n FROM client_tasks GROUP BY client_id').all();
  const { results: tiredRows } = await env.DB.prepare(`SELECT client_id, COUNT(*) AS n, GROUP_CONCAT(name, ', ') AS names FROM ads
    WHERE impressions > 0 AND ctr_prev > 0 AND impressions_prev >= 1000 AND ctr <= ctr_prev * 0.8 AND frequency >= 2 GROUP BY client_id`).all();
  const Tired = new Map(tiredRows.map(r => [r.client_id, { n: r.n, names: String(r.names || '').slice(0, 120) }]));
  const { health } = await import('./health.js');
  const T = new Map(taskRows.map(r => [r.client_id, r.n]));
  const snoozed = await getSetting(env, 'alerts_snoozed', {});
  const out = [];
  const add = (c, key, level, title, detail, tab) => { const k = `${c.id}:${key}`; if ((snoozed[k] || 0) > now()) return; out.push({ key: k, level, client: { id: c.id, name: c.name }, title, detail, href: `/clients/${c.id}${tab ? '/' + tab : ''}` }); };
  const money = cents => '$' + Math.round(cents / 100).toLocaleString('en-US');
  for (const c of clients) {
    const lg = Lg.get(c.id) || {}, w4 = W4.get(c.id) || {};
    if (c.ghl_error) add(c, 'ghl', 'bad', 'GHL sync is failing', c.ghl_error, 'details');
    else if (c.ghl_token && c.ghl_synced_at && now() - c.ghl_synced_at > 3 * 3600000) add(c, 'ghlstale', 'warn', 'GHL hasn\'t synced for 3 hours', 'Open the client and press Sync now.', 'details');
    if (c.meta_error) add(c, 'meta', 'bad', 'Meta spend sync is failing', c.meta_error, 'details');
    if (admin && Fl.get(c.id)) {
      const left = lg.float_left || 0, daily = (w4.spend || 0) / 28;
      if (left <= 0) add(c, 'float0', 'bad', 'Ad float used up', `${money(-left)} over. Collect the next float before ads stop.`, 'billing');
      else if ((daily > 0 && left < daily * 7) || (c.float_monthly && left < c.float_monthly * 0.25))
        add(c, 'floatlow', 'warn', 'Ad float running low', `${money(left)} left${daily > 0 ? `, about ${Math.max(1, Math.floor(left / daily))} days at the current spend` : ''}.`, 'billing');
    }
    if (admin && (lg.owed || 0) >= 50000) add(c, 'owed', 'warn', `${money(lg.owed)} in fees owed`, 'Charge or chase the outstanding appointment fees.', 'billing');
    if (c.status === 'active' && c.ghl_token && !Rc.get(c.id)) add(c, 'quiet', 'warn', 'No appointments in 7 days', 'Check the ads, the calendar and the speed-to-lead workflow.', 'performance');
    if ((w4.booked || 0) >= 5 && (w4.shown || 0) / w4.booked < 0.5) add(c, 'showrate', 'warn', `Show rate ${Math.round(w4.shown / w4.booked * 100)}% over 4 weeks`, 'Check The Show-Up Sequence is firing.', 'performance');
    if (c.status === 'onboarding' && c.start_date && now() - Date.parse(c.start_date) > 14 * 86400000)
      add(c, 'stalled', 'warn', 'Onboarding past 14 days', `${T.get(c.id) || 0} of ${TASK_KEYS.length} steps done.`, 'onboarding');
    const tired = Tired.get(c.id);
    if (tired) add(c, 'tired', 'warn', `${tired.n} tired ad${tired.n === 1 ? '' : 's'}`, `${tired.names} lost 20%+ of its click rate. Replace the creative.`, 'funnel');
    if (c.status === 'active') {
      try {
        const h = await health(env, c);
        if (h.level === 'risk') add(c, 'health', 'bad', `At risk: health ${h.score}/100`, h.parts.filter(p => p.score < p.max * 0.5).map(p => p.note).join('. ') + '.', '');
      } catch {}
    }
  }
  return out.sort((a, b) => (a.level === 'bad' ? 0 : 1) - (b.level === 'bad' ? 0 : 1));
}

export async function handleAlerts(request, env, path, user) {
  if (!path.startsWith('/api/alerts')) return null;
  if (!canHub(user)) return json({ alerts: [] });
  if (request.method === 'GET') return json({ alerts: await computeAlerts(env, user) });
  if (request.method === 'POST' && path === '/api/alerts/snooze') {
    const { key, days = 3 } = await readJson(request);
    const s = await getSetting(env, 'alerts_snoozed', {});
    for (const k of Object.keys(s)) if (s[k] < now()) delete s[k];
    s[String(key).slice(0, 120)] = now() + Math.min(30, Math.max(1, Number(days) || 3)) * 86400000;
    await setSetting(env, 'alerts_snoozed', s);
    return json({ ok: true });
  }
  return null;
}

// ---------- Client report (public, read-only) ----------
export async function handleReport(request, env, path) {
  const m = path.match(/^\/api\/report\/([\w-]{20,})$/);
  if (!m || request.method !== 'GET') return null;
  const c = await env.DB.prepare('SELECT * FROM clients WHERE report_token = ?').bind(m[1]).first();
  if (!c) throw new HttpError(404, 'This report link has been turned off.');
  const [metrics, up, bal, month] = await Promise.all([
    env.DB.prepare('SELECT week, leads, booked, shown, no_shows, ad_spend, jobs_won, revenue FROM metrics WHERE client_id = ? ORDER BY week DESC LIMIT 12').bind(c.id).all(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM appts WHERE client_id = ? AND start_at > ? AND status NOT IN ('cancelled','invalid','noshow')").bind(c.id, now()).first(),
    c.report_billing ? balances(env, c.id) : null,
    c.report_billing ? env.DB.prepare("SELECT kind, SUM(amount) AS amount, COUNT(*) AS n FROM ledger WHERE client_id = ? AND at >= ? GROUP BY kind").bind(c.id, Date.parse(new Date().toISOString().slice(0, 7) + '-01')).all() : null,
  ]);
  const brief = c.report_brief ? await env.DB.prepare('SELECT week, client_text FROM briefs WHERE client_id = ? ORDER BY week DESC LIMIT 1').bind(c.id).first() : null;
  return json({
    brief: brief || null,
    client: { name: c.name, owner: c.owner, city: c.city, state: c.state, start_date: c.start_date, zips: c.zips ? JSON.parse(c.zips).length : 0, radius: c.radius_miles },
    metrics: metrics.results, upcoming: up.n, updatedAt: Math.max(c.ghl_synced_at || 0, c.meta_synced_at || 0) || null,
    billing: c.report_billing ? { owed: bal.owed, floatLeft: bal.floatLeft, month: Object.fromEntries(month.results.map(r => [r.kind, { amount: r.amount, n: r.n }])) } : null,
  }, 200, { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' });
}
