// Funnel + constraint engine. Builds a lead-by-lead timeline from GHL, measures every stage of the client's funnel against
// targets, and names the single stage that caps their results (Theory of Constraints), with what fixing it is worth.
import { HttpError, json, readJson, now } from './util.js';
import { ghl, feeFor } from './clients.js';
import { search, terms } from './search.js';

const DAY = 86400000;
const CONV_VERSION = { headers: { version: '2021-04-15' } };
const NOT_A_TOUCH = /ACTIVITY|INTERNAL|LIVE_CHAT_INFO/;

// ---------- GHL lead timeline ----------
export async function syncLeads(env, c, token) {
  const loc = c.ghl_location_id, since = now() - 60 * DAY;
  // 1) Contacts created in the last 60 days.
  const contacts = [];
  for (let page = 1; page <= 5; page++) {
    const d = await ghl(token, '/contacts/search', { method: 'POST', body: JSON.stringify({
      locationId: loc, page, pageLimit: 100,
      filters: [{ field: 'dateAdded', operator: 'range', value: { gte: new Date(since).toISOString(), lte: new Date().toISOString() } }],
      sort: [{ field: 'dateAdded', direction: 'desc' }],
    }) });
    contacts.push(...(d.contacts || []));
    if ((d.contacts || []).length < 100) break;
  }
  const up = [];
  for (const ct of contacts) {
    const created = Date.parse(ct.dateAdded || ct.createdAt);
    if (!Number.isFinite(created)) continue;
    const name = [ct.firstName, ct.lastName].filter(Boolean).join(' ') || ct.contactName || ct.name || ct.email || ct.phone || 'Unknown';
    const attr = (ct.attributions || []).find(a => a?.isFirst) || (ct.attributions || [])[0] || ct.attributionSource || {};
    const ad = attr.adName || attr.utmContent || attr.utmCampaign || attr.campaign || attr.adId || attr.utmAdId || null;
    const source = attr.utmSessionSource || attr.sessionSource || attr.medium || ct.source || null;
    up.push(env.DB.prepare(`INSERT INTO leads (client_id, contact_id, name, source, ad, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(client_id, contact_id) DO UPDATE SET name = excluded.name, source = COALESCE(excluded.source, leads.source), ad = COALESCE(excluded.ad, leads.ad), updated_at = excluded.updated_at`)
      .bind(c.id, String(ct.id), String(name).slice(0, 120), source ? String(source).slice(0, 80) : null, ad ? String(ad).slice(0, 160) : null, created, now()));
  }
  for (let i = 0; i < up.length; i += 50) await env.DB.batch(up.slice(i, i + 50));

  // 2) Appointments already synced: first booking per contact.
  await env.DB.prepare(`UPDATE leads SET
      booked_at = (SELECT MIN(COALESCE(a.created_at, a.start_at)) FROM appts a WHERE a.client_id = leads.client_id AND a.contact_id = leads.contact_id AND a.status NOT IN ('invalid')),
      appt_at = (SELECT MIN(a.start_at) FROM appts a WHERE a.client_id = leads.client_id AND a.contact_id = leads.contact_id AND a.status NOT IN ('invalid','cancelled')),
      appt_status = (SELECT a.status FROM appts a WHERE a.client_id = leads.client_id AND a.contact_id = leads.contact_id ORDER BY (a.status = 'showed') DESC, a.start_at DESC LIMIT 1)
    WHERE client_id = ?`).bind(c.id).run();

  // 3) Opportunities: won / lost and job value.
  let opps = 0, oppErr = null;
  try {
    const all = [];
    for (let page = 1; page <= 5; page++) {
      const d = await ghl(token, `/opportunities/search?${new URLSearchParams({ location_id: loc, status: 'all', limit: '100', page: String(page) })}`);
      all.push(...(d.opportunities || []));
      if ((d.opportunities || []).length < 100) break;
    }
    const st = [];
    for (const o of all) {
      const cid = o.contactId || o.contact?.id; if (!cid) continue;
      const status = String(o.status || 'open').toLowerCase();
      const changed = Date.parse(o.lastStatusChangeAt || o.updatedAt || o.createdAt);
      st.push(env.DB.prepare('UPDATE leads SET opp_status = ?, value = ?, won_at = ? WHERE client_id = ? AND contact_id = ?')
        .bind(status, o.monetaryValue != null ? Math.round(Number(o.monetaryValue) * 100) : null, status === 'won' && Number.isFinite(changed) ? changed : null, c.id, String(cid)));
    }
    for (let i = 0; i < st.length; i += 50) await env.DB.batch(st.slice(i, i + 50));
    opps = all.length;
  } catch (e) { oppErr = e.message; }

  // 4) First reply per lead, from the conversation. Capped per sync so it stays inside GHL's rate limits.
  const { results: todo } = await env.DB.prepare(`SELECT contact_id, created_at FROM leads WHERE client_id = ? AND touched_at IS NULL AND checks < 4 AND created_at > ?
    ORDER BY created_at DESC LIMIT 15`).bind(c.id, now() - 21 * DAY).all();
  let touched = 0, convErr = null;
  for (const l of todo) {
    try {
      const cs = await ghl(token, `/conversations/search?${new URLSearchParams({ locationId: loc, contactId: l.contact_id, limit: '5' })}`, CONV_VERSION);
      let first = null, call = null, replied = 0;
      for (const conv of (cs.conversations || []).slice(0, 3)) {
        const md = await ghl(token, `/conversations/${conv.id}/messages?limit=60`, CONV_VERSION);
        const msgs = md.messages?.messages || md.messages || [];
        for (const m of msgs) {
          const t = Date.parse(m.dateAdded); if (!Number.isFinite(t) || t < l.created_at - 60000) continue;
          if (NOT_A_TOUCH.test(m.messageType || '')) continue;
          if (m.direction === 'outbound') {
            if (!first || t < first.t) first = { t, type: m.messageType, auto: ['workflow', 'campaign', 'bulk_actions'].includes(m.source) ? 1 : 0 };
            if (/CALL/.test(m.messageType || '') && (!call || t < call)) call = t;
          } else if (m.direction === 'inbound') replied = 1;
        }
      }
      await env.DB.prepare('UPDATE leads SET touched_at = ?, touch_type = ?, touch_auto = ?, call_at = ?, replied = ?, checks = checks + 1 WHERE client_id = ? AND contact_id = ?')
        .bind(first?.t ?? null, first?.type ?? null, first?.auto ?? null, call, replied, c.id, l.contact_id).run();
      if (first) touched++;
    } catch (e) {
      convErr = e.message;
      await env.DB.prepare('UPDATE leads SET checks = checks + 1 WHERE client_id = ? AND contact_id = ?').bind(c.id, l.contact_id).run();
      if (/401|403/.test(e.message)) break;
    }
  }
  const warn = [oppErr && 'Opportunities: ' + oppErr, convErr && 'Conversations: ' + convErr].filter(Boolean).join(' · ');
  if (warn) throw new Error(warn + '. Tick View Opportunities and View Conversations on the Private Integration.');
  return { contacts: contacts.length, opps, touched };
}

// ---------- Targets ----------
// Benchmarks: WordStream 2026 (Meta home improvement CTR, CVR, CPL), MIT/InsideSales lead response study (5 minutes),
// Threekit 2026 (top in-home companies run under 10% no-shows), Siro 2026 (26.9% home improvement close rate).
// Book rate has no public benchmark, so it is an HQ default to set per client.
export const DEFAULT_TARGETS = { ctr: 1.9, cvr: 5.3, cpl: 43, speed: 5, book: 30, show: 85, close: 27 };
export const TARGET_SOURCES = {
  ctr: 'WordStream 2026, home improvement lead ads', cvr: 'WordStream 2026, home improvement', cpl: 'WordStream 2026 median, home improvement',
  speed: 'MIT / InsideSales lead response study', book: 'HQ default (no public benchmark)', show: 'Top in-home companies (Threekit 2026)', close: 'Siro 2026 home improvement average',
};

const PLAYBOOK = {
  tracking: { title: 'Tracking gap', why: 'HQ can\'t see part of the funnel, so it can\'t diagnose it yet.', sop: 'pixel tracking GHL setup', fixes: ['Connect GHL with all scopes ticked', 'Tick this client\'s Meta campaigns', 'Check the pixel Schedule event fires only on the confirmation page'] },
  capacity: { title: 'Capacity', why: 'The client is booked out. More leads now just pile up in front of a full calendar.', sop: 'capacity booked out pricing', fixes: ['Hold ad spend, don\'t scale', 'Raise the client\'s prices or minimum job size', 'Tighten the service area to the highest-value ZIPs'] },
  budget: { title: 'Ad budget', why: 'The ad float has run out, so delivery is at risk.', sop: 'ad spend float', fixes: ['Collect the next float today', 'Pause the weakest ad sets until it lands'] },
  ctr: { title: 'Ad attention', why: 'Too few people who see the ads click them. Usually tired creative or a weak hook.', sop: 'ad creative hooks', fixes: ['Launch 3 new hooks on the best-performing angle', 'Swap in fresh before/after photos of real jobs', 'Kill ads whose CTR fell 20%+ vs their 2-week average'] },
  cvr: { title: 'Lead conversion', why: 'People click but don\'t become leads. The problem is after the click: the form, page or offer.', sop: 'landing page lead form offer', fixes: ['Cut the form to the fewest questions that still qualify', 'Make the offer specific (free design consult, price range)', 'Check the page loads fast on mobile'] },
  cpl: { title: 'Cost per lead', why: 'Leads cost more than the benchmark even though each stage looks fine.', sop: 'cost per lead targeting', fixes: ['Widen the audience or the ZIP list', 'Test a lead form vs the funnel page'] },
  speed: { title: 'Speed to lead', why: 'Leads wait too long for a first reply. Contact odds collapse after 5 minutes.', sop: '60-Second Rule speed to lead', fixes: ['Make sure the instant SMS + call workflow fires on every new lead', 'Add a missed-call text back', 'Route leads to whoever is free, not one person'] },
  book: { title: 'Booking', why: 'Leads get contacted but don\'t book an appointment.', sop: 'appointment setting script booking', fixes: ['Tighten the booking script around one clear next step', 'Offer two specific time slots, not an open calendar', 'Run a 7-day follow-up sequence for leads that went quiet'] },
  show: { title: 'Show-up', why: 'Booked homeowners aren\'t turning up. Long gaps between booking and visit make it worse.', sop: 'Show-Up Sequence reminders no-show', fixes: ['Check all six Show-Up Sequence touches are live', 'Book within 3 to 5 days, not 2 weeks out', 'Confirm every decision-maker will be there'] },
  close: { title: 'Closing', why: 'Appointments happen but too few turn into jobs. This is the client\'s sales process.', sop: 'sales process closing quote follow up', fixes: ['Send the quote within 24 hours of the visit', 'Add financing options to every quote', 'Follow up 3 times over 10 days on open quotes'] },
  scale: { title: 'Volume', why: 'Every stage is at or above target. The only limit left is how many people the ads reach.', sop: 'scaling ad spend', fixes: ['Raise the daily budget 20% at a time', 'Widen the service area with the ZIP Finder', 'Add a second offer angle'] },
};

// ---------- Engine ----------
const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const r1 = x => x == null ? null : Math.round(x * 10) / 10;

// Pure engine: takes funnel numbers (rates as fractions, null when unknown) and returns stages + the constraint.
// Used for live clients (diagnose), prospect audits and what-if.
export function engine(x, T0 = {}) {
  const T = { ...DEFAULT_TARGETS, ...T0 };
  const stage = (key, label, value, target, unit, lowerIsBetter, n, extra = {}) => {
    let status = 'nodata', ratio = null;
    if (value != null && Number.isFinite(value)) {
      ratio = lowerIsBetter ? (value <= 0 ? 2 : target / value) : value / target;
      status = ratio >= 0.95 ? 'ok' : ratio >= 0.7 ? 'warn' : 'bad';
    }
    return { key, label, value: unit === '%' && value != null ? r1(value * 100) : r1(value), target: unit === '%' ? r1(target * 100) : target, unit, lowerIsBetter, status, ratio, n, source: TARGET_SOURCES[key], ...extra };
  };
  const ct = x.counts || {};
  const stages = [
    stage('ctr', 'Ad click rate', x.ctr, T.ctr / 100, '%', false, ct.imp || 0, { counts: ct.ctr }),
    stage('cvr', 'Click → lead', x.cvr, T.cvr / 100, '%', false, ct.clk || 0, { counts: ct.cvr }),
    stage('cpl', 'Cost per lead', x.cpl, T.cpl, '$', true, x.leads || 0, { counts: ct.cpl }),
    stage('speed', 'Speed to lead', x.speed, T.speed, 'min', true, ct.speedN || 0, { counts: ct.speed }),
    stage('book', 'Lead → booked', x.book, T.book / 100, '%', false, ct.bookN || 0, { counts: ct.book }),
    stage('show', 'Show rate', x.show, T.show / 100, '%', false, ct.showN || 0, { counts: ct.show, gapDays: x.gapDays ?? null }),
    stage('close', 'Close rate', x.close, T.close / 100, '%', false, ct.closeN || 0, { counts: ct.close }),
  ];
  const leads = x.leads || 0;
  const bookR = x.book ?? T.book / 100, showR = x.show ?? T.show / 100, closeR = x.close ?? T.close / 100;
  const shownMo = leads * bookR * showR, jobsMo = shownMo * closeR;
  let pick = null, best = 0;
  for (const st of stages) {
    if (st.status === 'nodata' || st.status === 'ok' || !st.ratio || ['cpl', 'speed'].includes(st.key)) continue;
    const u = jobsMo * (1 / st.ratio - 1); // raising this stage to target multiplies everything after it
    if (u > best) { best = u; pick = st.key; }
  }
  const sp = stages.find(st => st.key === 'speed');
  if (pick === 'book' && sp.status === 'bad') pick = 'speed';
  if (!pick && sp.status === 'bad' && x.book == null) pick = 'speed';
  if (!pick && stages.find(st => st.key === 'cpl').status === 'bad') pick = 'cpl';
  const gate = x.gate || null;
  const key = gate || pick || (stages.filter(st => st.status !== 'nodata').length >= 4 ? 'scale' : 'tracking');
  const p = PLAYBOOK[key];
  const fee = x.fee ?? 14700;
  const extraJobs = gate || !best ? null : best;
  const extraShown = gate || !best ? null : key === 'close' ? 0 : best / closeR;
  return {
    stages, targets: T, gate,
    flow: { leads, shown: r1(shownMo), jobs: r1(jobsMo), spend: x.spend || 0, avgJob: x.avgJob || null, gapDays: x.gapDays ?? null },
    constraint: {
      key, title: p.title, why: p.why, fixes: p.fixes, sopQuery: p.sop,
      stage: stages.find(st => st.key === key) || null,
      extraShown: extraShown != null ? r1(extraShown) : null, extraJobs: extraJobs != null ? r1(extraJobs) : null,
      clientRevenue: extraJobs && x.avgJob ? Math.round(extraJobs * x.avgJob) : null,
      yourFees: extraShown ? Math.round(extraShown * fee) : null,
    },
  };
}

export async function findSop(env, user, query) {
  try {
    // Only link an SOP that clearly matches; otherwise the card offers Ask HQ instead of a wrong document.
    const words = terms(query), r = await search(env, user, query, 3);
    for (const h of r) {
      const text = (h.title + ' ' + h.matches.map(x => x.heading + ' ' + x.snippet).join(' ')).toLowerCase();
      if (h.titleHit || words.filter(w => text.includes(w.toLowerCase())).length >= Math.min(2, words.length)) return { id: h.id, title: h.title, code: h.code };
    }
  } catch {}
  return null;
}

export async function gather(env, c) {
  const t = now(), w28 = t - 28 * DAY;
  const monday28 = new Date(w28 - ((new Date(w28).getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10);
  const [m, leadRows, appts, won, bal] = await Promise.all([
    env.DB.prepare('SELECT SUM(impressions) AS imp, SUM(clicks) AS clk, SUM(meta_leads) AS mleads, SUM(ad_spend) AS spend, SUM(leads) AS gleads, SUM(shown) AS shown, SUM(booked) AS booked, SUM(jobs_won) AS jobs FROM metrics WHERE client_id = ? AND week >= ?').bind(c.id, monday28).first(),
    env.DB.prepare('SELECT created_at, touched_at, booked_at FROM leads WHERE client_id = ? AND created_at > ?').bind(c.id, t - 42 * DAY).all(),
    env.DB.prepare("SELECT status, start_at, created_at FROM appts WHERE client_id = ? AND start_at > ? AND start_at <= ?").bind(c.id, t - 42 * DAY, t).all(),
    env.DB.prepare("SELECT COUNT(*) AS showed, SUM(CASE WHEN l.opp_status = 'won' THEN 1 ELSE 0 END) AS won, SUM(CASE WHEN l.opp_status IN ('won','lost','abandoned') THEN 1 ELSE 0 END) AS decided, AVG(CASE WHEN l.opp_status = 'won' AND l.value > 0 THEN l.value END) AS avg_value FROM leads l WHERE l.client_id = ? AND l.appt_status = 'showed' AND l.appt_at > ?").bind(c.id, t - 90 * DAY).first(),
    env.DB.prepare(`SELECT SUM(CASE WHEN kind='float_paid' THEN amount WHEN kind='ad_spend' THEN -amount ELSE 0 END) AS float_left, SUM(CASE WHEN kind='float_paid' THEN 1 ELSE 0 END) AS floats FROM ledger WHERE client_id = ?`).bind(c.id).first(),
  ]);
  const L = leadRows.results;
  const leads28 = L.filter(l => l.created_at > w28);
  const leadCount = leads28.length || m.gleads || 0;
  const speeds = leads28.filter(l => l.touched_at).map(l => Math.max(0, (l.touched_at - l.created_at) / 60000));
  const within5 = speeds.length ? speeds.filter(v => v <= 5).length / speeds.length : null;
  // Book rate: mature cohort (leads 7 to 42 days old), so leads that haven't had time to book are left out.
  const cohort = L.filter(l => l.created_at < t - 7 * DAY), booked = cohort.filter(l => l.booked_at).length;
  const A = appts.results, showed = A.filter(a => a.status === 'showed').length, noshow = A.filter(a => a.status === 'noshow').length;
  const gaps = A.filter(a => a.created_at && a.start_at > a.created_at).map(a => (a.start_at - a.created_at) / DAY);
  let close = null, closeSrc = null;
  if ((won.decided || 0) >= 3 || ((won.showed || 0) >= 5 && won.won)) { close = won.won / Math.max(won.showed, 1); closeSrc = 'GHL opportunities'; }
  else if ((m.jobs || 0) > 0 && (m.shown || 0) >= 4) { close = m.jobs / m.shown; closeSrc = 'weekly numbers'; }
  const ghlOn = !!c.ghl_token, metaOn = !!c.meta_campaigns;
  let gate = null;
  if (c.booked_out_weeks >= 6) gate = 'capacity';
  else if (bal.floats > 0 && (bal.float_left || 0) <= 0) gate = 'budget';
  else if (!ghlOn || (!metaOn && !leadCount)) gate = 'tracking';
  else if (metaOn && (m.mleads || 0) > 5 && !leadCount) gate = 'tracking';
  return {
    ctr: m.imp >= 1000 ? m.clk / m.imp : null,
    cvr: m.clk >= 50 && m.mleads != null ? (m.mleads || 0) / m.clk : null,
    cpl: m.spend > 0 && leadCount >= 3 ? m.spend / 100 / leadCount : null,
    speed: median(speeds), book: cohort.length >= 5 ? booked / cohort.length : null,
    show: showed + noshow >= 4 ? showed / (showed + noshow) : null, close,
    leads: leadCount, spend: m.spend || 0, gapDays: r1(median(gaps)),
    avgJob: won.avg_value && won.won >= 2 ? won.avg_value : c.avg_job_value || null,
    fee: feeFor(c.plan, 99), gate,
    counts: {
      imp: m.imp || 0, clk: m.clk || 0, speedN: speeds.length, bookN: cohort.length, showN: showed + noshow, closeN: won.showed || m.shown || 0,
      ctr: `${(m.clk || 0).toLocaleString()} clicks / ${(m.imp || 0).toLocaleString()} views`, cvr: `${m.mleads || 0} Meta leads`, cpl: `${leadCount} leads`,
      speed: speeds.length ? `${Math.round(within5 * 100)}% within 5 min` : 'no replies found yet', book: `${booked} of ${cohort.length} leads`,
      show: `${showed} showed, ${noshow} no-shows`, close: closeSrc ? `from ${closeSrc}` : 'add won jobs in GHL or weekly numbers',
    },
    missing: [!ghlOn && 'Connect GHL', !metaOn && 'Tick Meta campaigns', !(c.avg_job_value || (won.won >= 2 && won.avg_value)) && 'Set average job value', c.booked_out_weeks == null && 'Set weeks booked out'].filter(Boolean),
  };
}

export async function diagnose(env, c, { withSop = null } = {}) {
  const x = await gather(env, c);
  const out = engine(x, c.targets ? JSON.parse(c.targets) : {});
  out.missing = x.missing; out.inputs = { ctr: x.ctr, cvr: x.cvr, cpl: x.cpl, speed: x.speed, book: x.book, show: x.show, close: x.close, leads: x.leads, spend: x.spend, avgJob: x.avgJob, fee: x.fee };
  out.constraint.sop = withSop ? await findSop(env, withSop, out.constraint.sopQuery) : null;
  return out;
}

export async function handleFunnel(request, env, path, user) {
  const m = path.match(/^\/api\/clients\/([\w-]+)\/(funnel|leads|targets)$/);
  if (!m) return null;
  if (!['admin', 'editor'].includes(user.role)) throw new HttpError(403, 'The Client Hub is for admins and editors.');
  const c = await env.DB.prepare('SELECT * FROM clients WHERE id = ?').bind(m[1]).first();
  if (!c) throw new HttpError(404, 'That client no longer exists.');
  if (m[2] === 'funnel' && request.method === 'GET') {
    const d = await diagnose(env, c, { withSop: user });
    const { results: ads } = await env.DB.prepare('SELECT ad_id, name, spend, impressions, clicks, leads, frequency, ctr, ctr_prev, impressions_prev FROM ads WHERE client_id = ? AND impressions > 0 ORDER BY spend DESC LIMIT 30').bind(c.id).all();
    // Tired: click rate down 20%+ on the week before, with people seeing it 2+ times.
    for (const a of ads) a.tired = !!(a.ctr_prev && a.impressions_prev >= 1000 && a.ctr <= a.ctr_prev * 0.8 && (a.frequency || 0) >= 2);
    return json({ ...d, ads, warn: c.ghl_warn || null });
  }
  if (m[2] === 'leads' && request.method === 'GET') {
    const { results } = await env.DB.prepare('SELECT contact_id, name, source, ad, created_at, touched_at, touch_type, touch_auto, call_at, replied, booked_at, appt_at, appt_status, opp_status, value, won_at FROM leads WHERE client_id = ? ORDER BY created_at DESC LIMIT 300').bind(c.id).all();
    return json({ leads: results });
  }
  if (m[2] === 'targets' && request.method === 'PUT') {
    const b = await readJson(request);
    const out = {};
    for (const k of Object.keys(DEFAULT_TARGETS)) if (b[k] !== undefined && b[k] !== '' && Number.isFinite(Number(b[k]))) out[k] = Math.max(0, Number(b[k]));
    const sets = ['targets = ?'], vals = [Object.keys(out).length ? JSON.stringify(out) : null];
    if ('avg_job_value' in b) { sets.push('avg_job_value = ?'); vals.push(b.avg_job_value === '' || b.avg_job_value == null ? null : Math.round(Number(b.avg_job_value) * 100)); }
    if ('booked_out_weeks' in b) { sets.push('booked_out_weeks = ?'); vals.push(b.booked_out_weeks === '' || b.booked_out_weeks == null ? null : Math.max(0, Math.round(Number(b.booked_out_weeks)))); }
    await env.DB.prepare(`UPDATE clients SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, c.id).run();
    return json({ ok: true });
  }
  return null;
}
