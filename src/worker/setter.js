// Setter module: tracks Booked & Paid's own appointment setting from its GHL sub-account. Bookings, speed to lead, first-call
// connects, show / no-show, recoveries, wins, AI call reviews, end-of-day reports, setter pay, and WhatsApp alerts.
// Most of it runs from the every-minute cron; a GHL workflow webhook makes new bookings show up instantly.
import { HttpError, json, readJson, now, uid, token, getSetting, setSetting, seal, unseal } from './util.js';
import { ghl, mondayOf } from './clients.js';

const MIN = 60000, HOUR = 3600000, DAY = 86400000;
const CONV = { headers: { version: '2021-04-15' } };
const CFG_KEY = 'setter_cfg';
const UK = 'Europe/London';
export const SETTER_TARGETS = { speed: 5, saved: 90, show: 80 };
const STEPS = [
  ['opener', 'Opener'], ['confirm', 'Confirmed form answers'], ['gap', 'Gap questions'], ['promise', 'Promise (area numbers)'],
  ['saved', '"Dom with Jobs" saved'], ['objections', 'Objection handling'], ['tone', 'Tone and pace'],
];

export { SETTER_SCHEMA } from './setter_schema.js';

// ---------- Config ----------
// Stored in settings: GHL location + sealed token, discovery calendars, webhook secret, people (setters) with WhatsApp, report times.
export async function getCfg(env) {
  const c = await getSetting(env, CFG_KEY, null);
  return {
    location_id: '', token: null, calendar_ids: '', hook: null, people: [], default_person: null, eod_hour: 21, report_on: true,
    targets: { ...SETTER_TARGETS }, connected_at: null, error: null, last_sync: null, opps_at: null, ...(c || {}),
  };
}
const saveCfg = (env, c) => setSetting(env, CFG_KEY, c);
const publicCfg = c => ({
  location_id: c.location_id, calendar_ids: c.calendar_ids, connected: !!c.token, eod_hour: c.eod_hour, report_on: c.report_on, targets: c.targets,
  default_person: c.default_person, error: c.error, last_sync: c.last_sync, connected_at: c.connected_at,
  hook: c.hook ? `/api/hooks/setter/${c.hook}` : null,
  people: c.people.map(p => ({ id: p.id, name: p.name, ghl_user_id: p.ghl_user_id || '', phone: p.phone || '', whatsapp: !!p.cmb_key, hq_user_id: p.hq_user_id || '', base: p.base ?? null, per_show: p.per_show ?? null, per_close: p.per_close ?? null, active: p.active !== false })),
});

// ---------- Time helpers ----------
function localParts(ms, tz) {
  try {
    const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'America/New_York', hour: 'numeric', hourCycle: 'h23', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit' });
    const p = Object.fromEntries(f.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
    return { hour: Number(p.hour), date: `${p.year}-${p.month}-${p.day}`, weekday: p.weekday };
  } catch { return localParts(ms, 'America/New_York'); }
}
// Leads are only called 8am to 8pm in their own time zone, so the 5-minute clock starts at the first moment inside that window.
export function windowStart(ms, tz) {
  let t = ms;
  for (let i = 0; i < 300 && !(localParts(t, tz).hour >= 8 && localParts(t, tz).hour < 20); i++) t += 5 * MIN;
  return t;
}
const ukDate = ms => localParts(ms, UK).date;
const fmtWhen = (ms, tz) => new Date(ms).toLocaleString('en-US', { timeZone: tz || 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' });
const ghlLink = (c, contactId) => `https://get.bookednpaid.com/v2/location/${c.location_id}/contacts/detail/${contactId}`;
const appLink = path => 'https://hq.bookednpaid.com' + path;

// ---------- WhatsApp (CallMeBot: free, sends only to the person who activated the key) ----------
async function queue(env, personId, text) {
  if (!personId) return;
  await env.DB.prepare('INSERT INTO setter_outbox (person_id, text, created_at) VALUES (?, ?, ?)').bind(personId, String(text).slice(0, 1500), now()).run();
}
async function sendWhatsApp(env, person, text) {
  if (!person?.phone || !person?.cmb_key) throw new Error('No WhatsApp set up for ' + (person?.name || 'this person'));
  const key = await unseal(env, person.cmb_key);
  const url = `https://api.callmebot.com/whatsapp.php?${new URLSearchParams({ phone: person.phone.replace(/\s+/g, ''), text, apikey: key })}`;
  const res = await fetch(url);
  const body = await res.text();
  if (!res.ok || /error|invalid|not\s+activated/i.test(body.slice(0, 400)) && !/queued|sent/i.test(body)) throw new Error('WhatsApp: ' + body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160));
}
async function flushOutbox(env, cfg, max = 2) {
  const { results } = await env.DB.prepare('SELECT * FROM setter_outbox WHERE sent_at IS NULL AND tries < 3 ORDER BY id LIMIT ?').bind(max).all();
  for (const m of results) {
    const p = cfg.people.find(x => x.id === m.person_id);
    try { await sendWhatsApp(env, p, m.text); await env.DB.prepare('UPDATE setter_outbox SET sent_at = ?, error = NULL WHERE id = ?').bind(now(), m.id).run(); }
    catch (e) { await env.DB.prepare('UPDATE setter_outbox SET tries = tries + 1, error = ? WHERE id = ?').bind(String(e.message).slice(0, 300), m.id).run(); }
  }
}
const owner = (cfg, b) => b?.setter_id || cfg.default_person || cfg.people[0]?.id || null;
const adminPerson = cfg => cfg.default_person || cfg.people[0]?.id || null;

// ---------- GHL sync ----------
async function tokenOf(env, cfg) { if (!cfg.token || !cfg.location_id) throw new Error('Connect the Booked & Paid GHL sub-account first.'); return unseal(env, cfg.token); }
async function calendarIds(env, cfg, tok) {
  let ids = String(cfg.calendar_ids || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!ids.length) ids = ((await ghl(tok, `/calendars/?locationId=${cfg.location_id}`)).calendars || []).map(x => x.id);
  return ids;
}
const evStatus = e => String(e.appointmentStatus || e.status || 'new').toLowerCase().replace(/[^a-z]/g, '');
const evTime = v => typeof v === 'number' ? v : Date.parse(v);
const setterFor = (cfg, userId) => userId ? cfg.people.find(p => p.ghl_user_id && p.ghl_user_id === userId)?.id || null : null;

async function enrichContact(env, cfg, tok, b) {
  try {
    const d = await ghl(tok, `/contacts/${b.contact_id}`);
    const ct = d.contact || d;
    const name = [ct.firstName, ct.lastName].filter(Boolean).join(' ') || ct.contactName || ct.name || b.name;
    const area = [ct.city, ct.state].filter(Boolean).join(', ') || null;
    const tz = ct.timezone || null;
    await env.DB.prepare('UPDATE setter_bookings SET name = ?, company = ?, phone = ?, area = ?, tz = COALESCE(?, tz) WHERE id = ?')
      .bind(name ? String(name).slice(0, 120) : null, ct.companyName ? String(ct.companyName).slice(0, 120) : null, ct.phone || null, area, tz, b.id).run();
    return { ...b, name, company: ct.companyName || null, phone: ct.phone || null, area, tz: tz || b.tz };
  } catch { return b; }
}

// Upsert one appointment. Returns the booking row and whether it is new.
async function upsertEvent(env, cfg, tok, e) {
  const at = evTime(e.startTime); if (!Number.isFinite(at) || !e.contactId) return null;
  const created = e.dateAdded ? Date.parse(e.dateAdded) : now();
  const status = evStatus(e);
  const prev = await env.DB.prepare('SELECT * FROM setter_bookings WHERE id = ?').bind(String(e.id)).first();
  const tz = prev?.tz || 'America/New_York';
  if (!prev) {
    const due = windowStart(created, tz);
    await env.DB.prepare(`INSERT INTO setter_bookings (id, contact_id, name, created_at, due_at, appt_at, calendar_id, status, assigned_user, setter_id, tz, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(String(e.id), String(e.contactId), e.title ? String(e.title).slice(0, 120) : null, created, due, at, e.calendarId || null, status,
      e.assignedUserId || null, setterFor(cfg, e.assignedUserId), tz, now()).run();
    let b = await env.DB.prepare('SELECT * FROM setter_bookings WHERE id = ?').bind(String(e.id)).first();
    b = await enrichContact(env, cfg, tok, b);
    if (b.tz !== tz) await env.DB.prepare('UPDATE setter_bookings SET due_at = ? WHERE id = ?').bind(windowStart(created, b.tz), b.id).run();
    await advanceDeal(env, b, 'booked');
    return { b, isNew: true };
  }
  await env.DB.prepare('UPDATE setter_bookings SET appt_at = ?, status = ?, assigned_user = COALESCE(?, assigned_user), updated_at = ? WHERE id = ?')
    .bind(at, status, e.assignedUserId || null, now(), prev.id).run();
  if (status === 'showed' && prev.status !== 'showed') await advanceDeal(env, prev, 'held');
  return { b: { ...prev, appt_at: at, status }, isNew: false };
}

async function alertNew(env, cfg, b) {
  if (b.alert_new || b.status === 'cancelled') return;
  const whoFor = owner(cfg, b);
  const inWindow = b.due_at <= now() + MIN;
  await queue(env, whoFor, `📅 New booking: ${b.name || 'New lead'}${b.company ? ' (' + b.company + ')' : ''}${b.area ? ', ' + b.area : ''}\nCall: ${fmtWhen(b.appt_at, b.tz)} their time\n${inWindow ? '➜ Call them now (5 min clock started)' : '➜ Outside 8am to 8pm their time. Call from ' + fmtWhen(b.due_at, b.tz)}\n${ghlLink(cfg, b.contact_id)}`);
  await env.DB.prepare('UPDATE setter_bookings SET alert_new = 1 WHERE id = ?').bind(b.id).run();
}

async function syncAppointments(env, cfg, tok) {
  const start = now() - 14 * DAY, end = now() + 45 * DAY;
  let n = 0;
  for (const cal of await calendarIds(env, cfg, tok)) {
    const d = await ghl(tok, `/calendars/events?${new URLSearchParams({ locationId: cfg.location_id, calendarId: cal, startTime: String(start), endTime: String(end) })}`);
    for (const e of d.events || []) {
      const r = await upsertEvent(env, cfg, tok, e); if (!r) continue; n++;
      // Only alert on fresh bookings, not on the first import of old ones.
      if (r.isNew && r.b.created_at > now() - 2 * HOUR) await alertNew(env, cfg, await env.DB.prepare('SELECT * FROM setter_bookings WHERE id = ?').bind(r.b.id).first());
    }
  }
  return n;
}

// Calls on a contact, from its conversations. The first outbound call after booking is Call 1.
async function checkCalls(env, cfg, tok, b) {
  const cs = await ghl(tok, `/conversations/search?${new URLSearchParams({ locationId: cfg.location_id, contactId: b.contact_id, limit: '3' })}`, CONV);
  const up = [];
  let first = null, connected = 0;
  for (const conv of (cs.conversations || []).slice(0, 2)) {
    const md = await ghl(tok, `/conversations/${conv.id}/messages?limit=60`, CONV);
    for (const m of md.messages?.messages || md.messages || []) {
      if (!/CALL/.test(m.messageType || '')) continue;
      const t = Date.parse(m.dateAdded); if (!Number.isFinite(t) || t < b.created_at - MIN) continue;
      const call = m.meta?.call || {};
      const secs = Number(call.duration ?? m.meta?.duration ?? 0) || 0;
      const status = String(call.status || m.status || '').toLowerCase();
      const kind = m.direction !== 'outbound' ? 'inbound' : t < (b.appt_at || Infinity) - 10 * MIN ? 'set' : 'sales';
      up.push(env.DB.prepare(`INSERT INTO setter_calls (id, contact_id, booking_id, at, direction, secs, status, user_id, setter_id, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET secs = excluded.secs, status = excluded.status`).bind(String(m.id), b.contact_id, b.id, t, m.direction || null, secs, status || null, m.userId || null, setterFor(cfg, m.userId) || b.setter_id || null, kind));
      if (kind === 'set') {
        if (!first || t < first.t) first = { t, id: String(m.id), secs, user: m.userId };
        if (secs >= 30) connected = 1;
      }
    }
  }
  if (up.length) await env.DB.batch(up);
  const setter = b.setter_id || setterFor(cfg, first?.user) || null;
  await env.DB.prepare(`UPDATE setter_bookings SET first_call_at = COALESCE(first_call_at, ?), first_call_id = COALESCE(first_call_id, ?), call1_secs = COALESCE(?, call1_secs),
    connected = MAX(connected, ?), setter_id = COALESCE(setter_id, ?), last_check = ?, checks = checks + 1 WHERE id = ?`)
    .bind(first?.t ?? null, first?.id ?? null, first?.secs ?? null, connected, setter, now(), b.id).run();
}

async function syncOpps(env, cfg, tok) {
  const all = [];
  for (let page = 1; page <= 3; page++) {
    const d = await ghl(tok, `/opportunities/search?${new URLSearchParams({ location_id: cfg.location_id, status: 'all', limit: '100', page: String(page) })}`);
    all.push(...(d.opportunities || []));
    if ((d.opportunities || []).length < 100) break;
  }
  for (const o of all) {
    const cid = o.contactId || o.contact?.id; if (!cid) continue;
    const status = String(o.status || 'open').toLowerCase();
    const changed = Date.parse(o.lastStatusChangeAt || o.updatedAt || o.createdAt);
    const value = o.monetaryValue != null ? Math.round(Number(o.monetaryValue) * 100) : null;
    const r = await env.DB.prepare(`UPDATE setter_bookings SET opp_status = ?, value = COALESCE(?, value), won_at = CASE WHEN ? = 'won' THEN COALESCE(won_at, ?) ELSE NULL END
      WHERE contact_id = ? AND id = (SELECT id FROM setter_bookings WHERE contact_id = ? ORDER BY (status = 'showed') DESC, appt_at DESC LIMIT 1)`)
      .bind(status, value, status, Number.isFinite(changed) ? changed : now(), String(cid), String(cid)).run();
    if (status === 'won' && r.meta?.changes) { const b = await env.DB.prepare('SELECT * FROM setter_bookings WHERE contact_id = ? ORDER BY appt_at DESC LIMIT 1').bind(String(cid)).first(); if (b) await advanceDeal(env, b, 'won'); }
  }
}

// A no-show counts as recovered when the same contact later has an appointment that showed.
async function markRecovered(env) {
  await env.DB.prepare(`UPDATE setter_bookings SET recovered = 1 WHERE status = 'noshow' AND recovered = 0 AND EXISTS (
    SELECT 1 FROM setter_bookings b2 WHERE b2.contact_id = setter_bookings.contact_id AND b2.appt_at > setter_bookings.appt_at AND b2.status = 'showed')`).run();
}

// Booked & Paid's Pipeline board moves itself: booked, held, won.
const DEAL_ORDER = { lead: 0, contacted: 1, booked: 2, held: 3, proposal: 4, won: 5, lost: -1 };
async function advanceDeal(env, b, stage) {
  if (!b?.contact_id) return;
  let d = await env.DB.prepare('SELECT * FROM deals WHERE ghl_contact_id = ?').bind(b.contact_id).first();
  const t = now();
  if (!d) {
    const at = {}; for (const s of Object.keys(DEAL_ORDER)) if (DEAL_ORDER[s] > 0 && DEAL_ORDER[s] <= DEAL_ORDER[stage]) at[s] = t;
    await env.DB.prepare('INSERT INTO deals (id, name, company, phone, source, stage, stage_at, ghl_contact_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(uid(), b.name || 'New lead', b.company || null, b.phone || null, 'Meta - Home Pro Solutions', stage, JSON.stringify(at), b.contact_id, b.created_at || t, t).run();
    return;
  }
  if (d.stage === 'lost' || DEAL_ORDER[d.stage] >= DEAL_ORDER[stage]) return;
  const at = d.stage_at ? JSON.parse(d.stage_at) : {};
  for (const s of Object.keys(DEAL_ORDER)) if (DEAL_ORDER[s] > 0 && DEAL_ORDER[s] <= DEAL_ORDER[stage] && !at[s]) at[s] = t;
  await env.DB.prepare('UPDATE deals SET stage = ?, stage_at = ?, updated_at = ? WHERE id = ?').bind(stage, JSON.stringify(at), t, d.id).run();
}

// ---------- Alerts ----------
async function speedAndStatusAlerts(env, cfg, tok) {
  const t = now();
  const { results: slow } = await env.DB.prepare(`SELECT * FROM setter_bookings WHERE first_call_at IS NULL AND alert_speed = 0 AND status NOT IN ('cancelled','invalid')
    AND due_at + 300000 < ? AND created_at > ? LIMIT 2`).bind(t, t - 2 * DAY).all();
  for (const b of slow) {
    // Re-check first: the call may have happened since the last poll.
    try { await checkCalls(env, cfg, tok, b); } catch {}
    if ((await env.DB.prepare('SELECT first_call_at FROM setter_bookings WHERE id = ?').bind(b.id).first())?.first_call_at) continue;
    const mins = Math.round((t - b.due_at) / MIN);
    await queue(env, owner(cfg, b), `⚠️ ${mins} min and no call yet: ${b.name || 'new lead'}${b.company ? ' (' + b.company + ')' : ''}. Booked for ${fmtWhen(b.appt_at, b.tz)}.\n${ghlLink(cfg, b.contact_id)}`);
    if (owner(cfg, b) !== adminPerson(cfg) && mins >= 15) await queue(env, adminPerson(cfg), `⚠️ ${b.name || 'A lead'} still hasn't had Call 1 after ${mins} min.`);
    await env.DB.prepare('UPDATE setter_bookings SET alert_speed = 1 WHERE id = ?').bind(b.id).run();
  }
  const { results: unmarked } = await env.DB.prepare(`SELECT * FROM setter_bookings WHERE status IN ('new','confirmed','booked') AND alert_status = 0 AND appt_at + 3600000 < ? AND appt_at > ? LIMIT 5`)
    .bind(t, t - 3 * DAY).all();
  for (const b of unmarked) {
    await queue(env, owner(cfg, b), `🕐 Mark ${b.name || 'this call'} as Showed or No-show in GHL (call was ${fmtWhen(b.appt_at, b.tz)}). No-shows start the recovery texts.\n${ghlLink(cfg, b.contact_id)}`);
    await env.DB.prepare('UPDATE setter_bookings SET alert_status = 1 WHERE id = ?').bind(b.id).run();
  }
}

// ---------- AI call review ----------
const REVIEW_SYSTEM = `You score appointment-setting calls for Booked & Paid, a US agency that books shown appointments for deck builders. The setter calls a contractor who just booked a discovery call.
The script: open warmly and confirm they have two minutes; confirm their form answers instead of re-asking; ask two gap questions (close rate on qualified homeowners, job types wanted); promise to pull their area numbers before the call and mention one builder per area; ask them to save the number as "Dom with Jobs"; handle objections by agreeing, answering in one or two lines and asking a question back; confirm the time and hang up. No fake urgency, no invented claims.
Return JSON only: {"scores": {"opener":1-5,"confirm":1-5,"gap":1-5,"promise":1-5,"saved":1-5,"objections":1-5,"tone":1-5}, "saved_contact": true|false, "objections": [short quotes or paraphrases of each objection the contractor raised], "summary": "one sentence", "top_fix": "one specific thing to do differently next call", "good": "one thing done well"}.
Score a step 3 if it was not needed or not reached. No em dashes.`;

async function transcriptFor(env, cfg, tok, call) {
  try {
    const d = await ghl(tok, `/conversations/locations/${cfg.location_id}/messages/${call.id}/transcription`);
    const segs = Array.isArray(d) ? d : d.transcription || d.transcriptions || d.data || [];
    const text = Array.isArray(segs) ? segs.map(s => `${s.mediaChannel === 2 || s.channel === 2 ? 'Contractor' : 'Setter'}: ${s.transcript || s.text || ''}`).join('\n') : String(segs || '');
    if (text.replace(/\W/g, '').length > 40) return text;
  } catch {}
  if (!env.AI) return null;
  const res = await fetch(`https://services.leadconnectorhq.com/conversations/messages/${call.id}/locations/${cfg.location_id}/recording`, { headers: { authorization: 'Bearer ' + tok, version: '2021-07-28' } });
  if (!res.ok) return null;
  const buf = await res.arrayBuffer();
  if (buf.byteLength < 2000 || buf.byteLength > 12_000_000) return null;
  let bin = ''; const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const out = await env.AI.run('@cf/openai/whisper-large-v3-turbo', { audio: btoa(bin), language: 'en' });
  return out?.text || null;
}

async function reviewOne(env, cfg, tok) {
  if (!env.ANTHROPIC_API_KEY) return;
  const c = await env.DB.prepare(`SELECT * FROM setter_calls WHERE review_state = 'todo' AND kind = 'set' AND secs >= 60 AND at < ? AND at > ? ORDER BY at DESC LIMIT 1`).bind(now() - 3 * MIN, now() - 10 * DAY).first();
  if (!c) return;
  const mark = (state, extra = {}) => env.DB.prepare('UPDATE setter_calls SET review_state = ?, transcript = COALESCE(?, transcript), score = ?, review = ?, reviewed_at = ?, error = ? WHERE id = ?')
    .bind(state, extra.transcript || null, extra.score ?? null, extra.review || null, now(), extra.error || null, c.id).run();
  try {
    const text = await transcriptFor(env, cfg, tok, c);
    if (!text) return mark('none', { error: 'No recording or transcript. Turn on call recording in GHL.' });
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: env.AI_MODEL || 'claude-sonnet-5-5', max_tokens: 700, system: REVIEW_SYSTEM, messages: [{ role: 'user', content: 'Transcript:\n' + text.slice(0, 14000) }] }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error('AI review: ' + (body.error?.message || res.status));
    const raw = (body.content || []).map(b => b.text || '').join('');
    const r = JSON.parse(raw.replace(/^[\s\S]*?(\{[\s\S]*\})[\s\S]*$/, '$1'));
    const vals = STEPS.map(([k]) => Math.min(5, Math.max(1, Number(r.scores?.[k]) || 3)));
    const score = Math.round(vals.reduce((a, b) => a + b, 0) / (vals.length * 5) * 100);
    const clean = s => String(s || '').replace(/\s*—\s*/g, ', ').slice(0, 400);
    const review = { scores: Object.fromEntries(STEPS.map(([k], i) => [k, vals[i]])), saved_contact: !!r.saved_contact, objections: (r.objections || []).map(clean).slice(0, 6), summary: clean(r.summary), top_fix: clean(r.top_fix), good: clean(r.good) };
    await mark('done', { transcript: text.slice(0, 60000), score, review: JSON.stringify(review) });
    // The transcript tells us whether "Dom with Jobs" was saved, so nobody has to tap it.
    if (review.saved_contact && c.booking_id) await env.DB.prepare('UPDATE setter_bookings SET saved = 1, saved_at = COALESCE(saved_at, ?) WHERE id = ?').bind(now(), c.booking_id).run();
    if (review.objections[0] && c.booking_id) await env.DB.prepare('UPDATE setter_bookings SET objection = COALESCE(objection, ?) WHERE id = ?').bind(review.objections[0], c.booking_id).run();
  } catch (e) { await mark('error', { error: String(e.message).slice(0, 300) }); }
}

// ---------- Numbers ----------
const pct = (a, b) => b ? Math.round(a / b * 100) : null;
export async function scorecard(env, from, to, setterId = null) {
  const S = setterId ? ' AND setter_id = ?' : '';
  const bind = (...v) => setterId ? [...v, setterId] : v;
  const bk = await env.DB.prepare(`SELECT COUNT(*) AS n, SUM(CASE WHEN first_call_at IS NOT NULL THEN 1 ELSE 0 END) AS called,
      AVG(CASE WHEN first_call_at IS NOT NULL THEN MAX(0, first_call_at - due_at) END) AS avg_ms,
      SUM(CASE WHEN first_call_at IS NOT NULL AND first_call_at - due_at <= 300000 THEN 1 ELSE 0 END) AS fast,
      SUM(connected) AS connected, SUM(saved) AS saved
    FROM setter_bookings WHERE created_at >= ? AND created_at < ? AND status NOT IN ('invalid')${S}`).bind(...bind(from, to)).first();
  const ap = await env.DB.prepare(`SELECT SUM(CASE WHEN status = 'showed' THEN 1 ELSE 0 END) AS showed, SUM(CASE WHEN status = 'noshow' THEN 1 ELSE 0 END) AS noshow,
      SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled, SUM(CASE WHEN status = 'noshow' AND recovered = 1 THEN 1 ELSE 0 END) AS recovered,
      SUM(CASE WHEN opp_status = 'won' THEN 1 ELSE 0 END) AS won
    FROM setter_bookings WHERE appt_at >= ? AND appt_at < ?${S}`).bind(...bind(from, to)).first();
  const cl = await env.DB.prepare(`SELECT COUNT(*) AS dials, SUM(CASE WHEN secs >= 30 THEN 1 ELSE 0 END) AS connects, AVG(score) AS score, SUM(CASE WHEN score IS NOT NULL THEN 1 ELSE 0 END) AS scored
    FROM setter_calls WHERE direction = 'outbound' AND at >= ? AND at < ?${S}`).bind(...bind(from, to)).first();
  const n = bk.n || 0;
  return {
    from, to, bookings: n, called: bk.called || 0,
    speed: bk.avg_ms != null ? Math.round(bk.avg_ms / MIN * 10) / 10 : null, fast: pct(bk.fast || 0, bk.called || 0),
    contact: pct(bk.connected || 0, n), saved: pct(bk.saved || 0, n),
    showed: ap.showed || 0, noshow: ap.noshow || 0, cancelled: ap.cancelled || 0, show: pct(ap.showed || 0, (ap.showed || 0) + (ap.noshow || 0)),
    recovered: pct(ap.recovered || 0, ap.noshow || 0), won: ap.won || 0, close: pct(ap.won || 0, ap.showed || 0),
    dials: cl.dials || 0, connects: cl.connects || 0, score: cl.score != null ? Math.round(cl.score) : null, scored: cl.scored || 0,
  };
}
const weekStart = ms => Date.parse(mondayOf(ms) + 'T00:00:00Z');

async function objectionTally(env, from) {
  const { results } = await env.DB.prepare(`SELECT review FROM setter_calls WHERE review_state = 'done' AND at >= ?`).bind(from).all();
  const tally = new Map();
  for (const r of results) for (const o of JSON.parse(r.review || '{}').objections || []) {
    const k = o.toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60); if (!k) continue;
    const v = tally.get(k) || { text: o, n: 0 }; v.n++; tally.set(k, v);
  }
  return [...tally.values()].sort((a, b) => b.n - a.n).slice(0, 8);
}

async function payFor(env, cfg, monthStart) {
  const end = Date.UTC(new Date(monthStart).getUTCFullYear(), new Date(monthStart).getUTCMonth() + 1, 1);
  const out = [];
  for (const p of cfg.people) {
    const r = await env.DB.prepare(`SELECT SUM(CASE WHEN status = 'showed' THEN 1 ELSE 0 END) AS shows, SUM(CASE WHEN opp_status = 'won' THEN 1 ELSE 0 END) AS closes
      FROM setter_bookings WHERE setter_id = ? AND appt_at >= ? AND appt_at < ?`).bind(p.id, monthStart, end).first();
    const shows = r.shows || 0, closes = r.closes || 0;
    const base = Number(p.base) || 0, ps = Number(p.per_show) || 0, pc = Number(p.per_close) || 0;
    out.push({ id: p.id, name: p.name, shows, closes, base, per_show: ps, per_close: pc, total: base + shows * ps + closes * pc, rates_set: p.per_show != null || p.per_close != null || p.base != null });
  }
  return { month: new Date(monthStart).toISOString().slice(0, 7), people: out };
}

// ---------- Monday report + end-of-day prompt ----------
async function weeklyReport(env, cfg) {
  const thisWeek = weekStart(now()), from = thisWeek - 7 * DAY;
  const s = await scorecard(env, from, thisWeek), prev = await scorecard(env, from - 7 * DAY, from);
  const T = cfg.targets;
  const mark = (v, t, unit = '%', low = false) => v == null ? '–' : `${v}${unit} ${(low ? v <= t : v >= t) ? '✅' : '🔴'}`;
  const objs = await objectionTally(env, from);
  const { results: worst } = await env.DB.prepare(`SELECT c.*, b.name FROM setter_calls c LEFT JOIN setter_bookings b ON b.id = c.booking_id WHERE c.review_state = 'done' AND c.at >= ? AND c.at < ? ORDER BY c.score LIMIT 3`).bind(from, thisWeek).all();
  const arrow = (a, b) => a == null || b == null ? '' : a > b ? ' ↑' : a < b ? ' ↓' : '';
  const lines = [
    `📊 Setter scorecard, week of ${new Date(from).toISOString().slice(0, 10)}`,
    `Bookings: ${s.bookings}${arrow(s.bookings, prev.bookings)}`,
    `Mins to first call: ${mark(s.speed, T.speed, ' min', true)} (target ≤${T.speed})`,
    `Called within 5 min: ${s.fast != null ? s.fast + '%' : '–'}`,
    `Call 1 connected: ${s.contact != null ? s.contact + '%' : '–'}`,
    `Dom with Jobs saved: ${mark(s.saved, T.saved)} (target ${T.saved}%)`,
    `Show rate: ${mark(s.show, T.show)} (${s.showed} showed, ${s.noshow} no-show)`,
    `No-shows recovered: ${s.recovered != null ? s.recovered + '%' : '–'}`,
    `Won: ${s.won}${s.close != null ? ` (${s.close}% of shows)` : ''}`,
    s.score != null ? `Avg call score: ${s.score}% over ${s.scored} calls` : null,
  ].filter(Boolean);
  const fix = s.speed != null && s.speed > T.speed ? 'Speed to lead is the fix this week: call within 5 minutes of every booking.'
    : s.saved != null && s.saved < T.saved ? 'Contact saves are low: ask every lead to save "Dom with Jobs" before hanging up.'
    : s.show != null && s.show < T.show ? 'Show rate is below target: check the Show-Up Sequence texts are going out and the homework page is being sent.'
    : s.bookings ? 'Every tracked stage is on target. More bookings is the lever.' : 'No bookings yet this week.';
  lines.push('', '➜ ' + fix);
  if (objs.length) lines.push('', 'Top objections:', ...objs.slice(0, 3).map(o => `• ${o.text} (${o.n})`));
  if (worst.length) lines.push('', 'Calls to listen to:', ...worst.map(c => `• ${c.name || 'Call'} ${c.score}%: ${ghlLink(cfg, c.contact_id)}`));
  lines.push('', appLink('/setter/scorecard'));
  await queue(env, adminPerson(cfg), lines.join('\n'));
}

async function eodPrompt(env, cfg) {
  const today = ukDate(now());
  for (const p of cfg.people.filter(x => x.active !== false && x.cmb_key)) {
    const done = await env.DB.prepare('SELECT 1 FROM setter_eod WHERE date = ? AND setter_id = ?').bind(today, p.id).first();
    if (done) continue;
    const from = Date.parse(today + 'T00:00:00Z') - HOUR, s = await scorecard(env, from, now(), p.id);
    if (!s.dials && !s.bookings) continue; // nothing happened today, no form needed
    await queue(env, p.id, `📝 End of day, ${p.name}. Your numbers are filled in, just add objections and blockers (1 minute):\n${appLink('/setter/eod')}`);
  }
}

// ---------- Cron ----------
export async function setterTick(env) {
  const cfg = await getCfg(env);
  if (!cfg.token) return;
  const t = now(), minute = new Date(t).getUTCMinutes();
  let tok;
  try { tok = await tokenOf(env, cfg); } catch { return; }
  try {
    if (minute % 2 === 0) { await syncAppointments(env, cfg, tok); cfg.last_sync = t; cfg.error = null; }
    else {
      // Bookings still waiting for Call 1 (checked every minute or two), then ones whose call window is open.
      const { results } = await env.DB.prepare(`SELECT * FROM setter_bookings WHERE status NOT IN ('cancelled','invalid') AND created_at > ? AND (
          (first_call_at IS NULL AND (last_check IS NULL OR last_check < ?)) OR (appt_at > ? AND appt_at < ? AND (last_check IS NULL OR last_check < ?)))
        ORDER BY last_check IS NOT NULL, last_check LIMIT 4`).bind(t - 3 * DAY, t - 90000, t - DAY, t + DAY, t - 30 * MIN).all();
      for (const b of results) await checkCalls(env, cfg, tok, b);
    }
    if (!cfg.opps_at || t - cfg.opps_at > 30 * MIN) { await syncOpps(env, cfg, tok); cfg.opps_at = t; }
    await markRecovered(env);
    await speedAndStatusAlerts(env, cfg, tok);
    if (minute % 3 === 1) await reviewOne(env, cfg, tok);
  } catch (e) { cfg.error = String(e.message).slice(0, 300); }
  // Monday 08:00 UK report and the end-of-day prompt, once each.
  const uk = localParts(t, UK);
  const marks = await getSetting(env, 'setter_marks', {});
  if (cfg.report_on && uk.weekday === 'Mon' && uk.hour >= 8 && marks.report !== uk.date) { await weeklyReport(env, cfg); marks.report = uk.date; }
  if (uk.hour >= (Number(cfg.eod_hour) || 21) && marks.eod !== uk.date) { await eodPrompt(env, cfg); marks.eod = uk.date; }
  await setSetting(env, 'setter_marks', marks);
  await flushOutbox(env, cfg);
  // Re-read before saving so a Setup change made during this tick is never overwritten.
  const fresh = await getCfg(env);
  await saveCfg(env, { ...fresh, last_sync: cfg.last_sync, error: cfg.error, opps_at: cfg.opps_at });
}

// ---------- Webhook (GHL workflow → HQ, instant) ----------
export async function handleSetterHook(request, env, path, ctx) {
  const m = path.match(/^\/api\/hooks\/setter\/([\w-]{20,})$/);
  if (!m || request.method !== 'POST') return null;
  const cfg = await getCfg(env);
  if (!cfg.hook || cfg.hook !== m[1]) throw new HttpError(404, 'Not found');
  const b = await readJson(request, 200_000).catch(() => ({}));
  const contactId = b.contact_id || b.contactId || b.contact?.id || b.customData?.contact_id;
  if (!contactId || !cfg.token) return json({ ok: true, skipped: true });
  ctx.waitUntil((async () => {
    try {
      const tok = await tokenOf(env, cfg);
      const d = await ghl(tok, `/contacts/${contactId}/appointments`);
      const cals = new Set(String(cfg.calendar_ids || '').split(',').map(s => s.trim()).filter(Boolean));
      for (const e of d.events || d.appointments || []) {
        if (cals.size && !cals.has(e.calendarId)) continue;
        const r = await upsertEvent(env, cfg, tok, { ...e, contactId: e.contactId || contactId });
        if (r?.isNew && r.b.created_at > now() - 2 * HOUR) await alertNew(env, cfg, await env.DB.prepare('SELECT * FROM setter_bookings WHERE id = ?').bind(r.b.id).first());
      }
      const bk = await env.DB.prepare('SELECT * FROM setter_bookings WHERE contact_id = ? ORDER BY created_at DESC LIMIT 1').bind(String(contactId)).first();
      if (bk) await checkCalls(env, cfg, tok, bk);
      await flushOutbox(env, cfg, 3);
    } catch (e) { console.error('setter hook', e.stack || e); }
  })());
  return json({ ok: true });
}

// ---------- API ----------
const canSee = u => u.role === 'admin' || u.role === 'editor';
function myPerson(cfg, user) { return cfg.people.find(p => p.hq_user_id === user.id) || null; }

export async function handleSetter(request, env, path, user) {
  if (!path.startsWith('/api/setter')) return null;
  if (!canSee(user)) throw new HttpError(403, 'The Setter module is for admins and editors.');
  const method = request.method, admin = user.role === 'admin';
  const cfg = await getCfg(env);
  const url = new URL(request.url);

  if (path === '/api/setter/today' && method === 'GET') {
    const t = now();
    const { results } = await env.DB.prepare(`SELECT * FROM setter_bookings WHERE (created_at > ? OR (appt_at > ? AND appt_at < ?)) AND status NOT IN ('invalid') ORDER BY
      CASE WHEN first_call_at IS NULL AND status NOT IN ('cancelled') THEN 0 ELSE 1 END, appt_at LIMIT 80`).bind(t - 2 * DAY, t - DAY, t + 7 * DAY).all();
    const people = Object.fromEntries(cfg.people.map(p => [p.id, p.name]));
    return json({ bookings: results.map(b => ({ ...b, setter: people[b.setter_id] || null, ghl: ghlLink(cfg, b.contact_id) })), connected: !!cfg.token, error: cfg.error, last_sync: cfg.last_sync, now: t });
  }
  let m;
  if ((m = path.match(/^\/api\/setter\/bookings\/([\w-]+)$/)) && method === 'PATCH') {
    const b = await readJson(request);
    const row = await env.DB.prepare('SELECT * FROM setter_bookings WHERE id = ?').bind(m[1]).first();
    if (!row) throw new HttpError(404, 'Booking not found.');
    if ('saved' in b) await env.DB.prepare('UPDATE setter_bookings SET saved = ?, saved_at = ? WHERE id = ?').bind(b.saved ? 1 : 0, b.saved ? now() : null, row.id).run();
    if ('setter_id' in b && admin) await env.DB.prepare('UPDATE setter_bookings SET setter_id = ? WHERE id = ?').bind(b.setter_id || null, row.id).run();
    return json({ ok: true });
  }
  if (path === '/api/setter/scorecard' && method === 'GET') {
    const setter = url.searchParams.get('setter') || null, weeks = Math.min(26, Number(url.searchParams.get('weeks')) || 8);
    const cur = weekStart(now()), rows = [];
    for (let i = 0; i < weeks; i++) { const from = cur - i * 7 * DAY; rows.push({ week: new Date(from).toISOString().slice(0, 10), ...(await scorecard(env, from, from + 7 * DAY, setter)) }); }
    return json({ rows, targets: cfg.targets, people: cfg.people.map(p => ({ id: p.id, name: p.name })), objections: await objectionTally(env, cur - 28 * DAY) });
  }
  if (path === '/api/setter/calls' && method === 'GET') {
    const { results } = await env.DB.prepare(`SELECT c.id, c.contact_id, c.at, c.secs, c.kind, c.review_state, c.score, c.review, c.error, c.setter_id, b.name, b.company
      FROM setter_calls c LEFT JOIN setter_bookings b ON b.id = c.booking_id WHERE c.direction = 'outbound' AND c.at > ? ORDER BY c.at DESC LIMIT 100`).bind(now() - 30 * DAY).all();
    const people = Object.fromEntries(cfg.people.map(p => [p.id, p.name]));
    return json({ calls: results.map(c => ({ ...c, review: c.review ? JSON.parse(c.review) : null, setter: people[c.setter_id] || null, ghl: ghlLink(cfg, c.contact_id) })), steps: STEPS, ai: !!env.ANTHROPIC_API_KEY, whisper: !!env.AI });
  }
  if ((m = path.match(/^\/api\/setter\/calls\/([\w-]+)$/)) && method === 'GET') {
    const c = await env.DB.prepare('SELECT * FROM setter_calls WHERE id = ?').bind(m[1]).first();
    if (!c) throw new HttpError(404, 'Call not found.');
    return json({ ...c, review: c.review ? JSON.parse(c.review) : null });
  }
  if ((m = path.match(/^\/api\/setter\/calls\/([\w-]+)\/rescore$/)) && method === 'POST') {
    await env.DB.prepare("UPDATE setter_calls SET review_state = 'todo', error = NULL WHERE id = ?").bind(m[1]).run();
    return json({ ok: true });
  }
  if (path === '/api/setter/eod' && method === 'GET') {
    const date = url.searchParams.get('date') || ukDate(now());
    const me = myPerson(cfg, user) || cfg.people.find(p => p.id === url.searchParams.get('setter')) || (admin ? cfg.people.find(p => p.id === adminPerson(cfg)) : null);
    const from = Date.parse(date + 'T00:00:00Z') - HOUR, to = from + DAY;
    const auto = me ? await scorecard(env, from, to, me.id) : null;
    const saved = me ? await env.DB.prepare('SELECT data, created_at FROM setter_eod WHERE date = ? AND setter_id = ?').bind(date, me.id).first() : null;
    const { results: history } = await env.DB.prepare('SELECT date, setter_id, data, created_at FROM setter_eod ORDER BY date DESC LIMIT 30').all();
    const people = Object.fromEntries(cfg.people.map(p => [p.id, p.name]));
    return json({ date, person: me ? { id: me.id, name: me.name } : null, auto, saved: saved ? JSON.parse(saved.data) : null, people: cfg.people.map(p => ({ id: p.id, name: p.name })),
      history: history.map(h => ({ ...h, name: people[h.setter_id] || h.setter_id, data: JSON.parse(h.data || '{}') })) });
  }
  if (path === '/api/setter/eod' && method === 'POST') {
    const b = await readJson(request);
    const me = (admin && b.setter_id && cfg.people.find(p => p.id === b.setter_id)) || myPerson(cfg, user) || (admin ? cfg.people.find(p => p.id === adminPerson(cfg)) : null);
    if (!me) throw new HttpError(400, 'Link your HQ login to a setter in Setter → Setup first.');
    const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : ukDate(now());
    const from = Date.parse(date + 'T00:00:00Z') - HOUR, auto = await scorecard(env, from, from + DAY, me.id);
    const n = v => v === '' || v == null ? null : Math.max(0, Math.min(1000, Number(v) || 0));
    const data = { auto: { dials: auto.dials, connects: auto.connects, bookings: auto.bookings, showed: auto.showed, noshow: auto.noshow },
      extra_dials: n(b.extra_dials), hours: n(b.hours), rating: n(b.rating), objections: String(b.objections || '').slice(0, 2000), blockers: String(b.blockers || '').slice(0, 2000), review_call: String(b.review_call || '').slice(0, 500) };
    await env.DB.prepare('INSERT INTO setter_eod (date, setter_id, data, created_at, by) VALUES (?, ?, ?, ?, ?) ON CONFLICT(date, setter_id) DO UPDATE SET data = excluded.data, created_at = excluded.created_at, by = excluded.by')
      .bind(date, me.id, JSON.stringify(data), now(), user.id).run();
    if (me.id !== adminPerson(cfg)) await queue(env, adminPerson(cfg), `📝 ${me.name}'s end of day: ${auto.dials + (data.extra_dials || 0)} dials, ${auto.bookings} bookings, ${auto.showed} shows.${data.blockers ? '\nBlocker: ' + data.blockers.slice(0, 200) : ''}${data.objections ? '\nObjections: ' + data.objections.slice(0, 200) : ''}`);
    return json({ ok: true });
  }
  if (path === '/api/setter/pay' && method === 'GET') {
    if (!admin) throw new HttpError(403, 'Admins only.');
    const d = new Date(), months = [];
    for (let i = 0; i < 6; i++) months.push(await payFor(env, cfg, Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1)));
    return json({ months });
  }

  // ---- Setup (admin) ----
  if (!path.startsWith('/api/setter/setup')) return null;
  if (!admin) throw new HttpError(403, 'Admins only.');
  if (path === '/api/setter/setup' && method === 'GET') {
    const { results: outbox } = await env.DB.prepare('SELECT id, person_id, text, created_at, sent_at, error, tries FROM setter_outbox ORDER BY id DESC LIMIT 10').all();
    const { results: users } = await env.DB.prepare('SELECT id, name, email FROM users WHERE disabled = 0 ORDER BY name').all();
    return json({ ...publicCfg(cfg), outbox, users, ai: !!env.ANTHROPIC_API_KEY, whisper: !!env.AI });
  }
  if (path === '/api/setter/setup' && method === 'PATCH') {
    const b = await readJson(request);
    if ('location_id' in b) cfg.location_id = String(b.location_id || '').trim().slice(0, 60);
    if ('calendar_ids' in b) cfg.calendar_ids = String(b.calendar_ids || '').trim().slice(0, 400);
    if ('token' in b) { cfg.token = b.token ? await seal(env, String(b.token).trim()) : null; cfg.connected_at = b.token ? now() : null; cfg.error = null; }
    if ('eod_hour' in b) cfg.eod_hour = Math.min(23, Math.max(12, Number(b.eod_hour) || 21));
    if ('report_on' in b) cfg.report_on = !!b.report_on;
    if ('default_person' in b) cfg.default_person = b.default_person || null;
    if (b.targets) for (const k of Object.keys(SETTER_TARGETS)) if (b.targets[k] != null && Number.isFinite(Number(b.targets[k]))) cfg.targets[k] = Number(b.targets[k]);
    if (!cfg.hook) cfg.hook = token(24);
    if (b.newHook) cfg.hook = token(24);
    await saveCfg(env, cfg);
    return json(publicCfg(cfg));
  }
  if (path === '/api/setter/setup/test' && method === 'POST') {
    if (!cfg.token) throw new HttpError(400, 'Add the location ID and token first.');
    const tok = await tokenOf(env, cfg);
    const checks = [];
    const tryIt = async (label, fn) => { try { const v = await fn(); checks.push({ label, ok: true, note: v }); } catch (e) { checks.push({ label, ok: false, note: String(e.message).slice(0, 160) }); } };
    let cals = [];
    await tryIt('Calendars', async () => { cals = (await ghl(tok, `/calendars/?locationId=${cfg.location_id}`)).calendars || []; return `${cals.length} found`; });
    await tryIt('Appointments', async () => `${await syncAppointments(env, cfg, tok)} synced`);
    await tryIt('Conversations and calls', async () => { await ghl(tok, `/conversations/search?${new URLSearchParams({ locationId: cfg.location_id, limit: '1' })}`, CONV); return 'readable'; });
    await tryIt('Opportunities', async () => { await syncOpps(env, cfg, tok); return 'readable'; });
    let users = [];
    await tryIt('Users', async () => { users = (await ghl(tok, `/users/?locationId=${cfg.location_id}`)).users || []; return `${users.length} found`; });
    cfg.last_sync = now(); cfg.error = checks.find(c => !c.ok) ? checks.filter(c => !c.ok).map(c => c.label).join(', ') + ' failed' : null;
    await saveCfg(env, cfg);
    return json({ checks, calendars: cals.map(c => ({ id: c.id, name: c.name })), ghl_users: users.map(u => ({ id: u.id, name: u.name || [u.firstName, u.lastName].filter(Boolean).join(' '), email: u.email })) });
  }
  if (path === '/api/setter/setup/people' && method === 'POST') {
    const b = await readJson(request);
    const list = Array.isArray(b.people) ? b.people.slice(0, 12) : [];
    const next = [];
    for (const p of list) {
      const old = cfg.people.find(x => x.id === p.id);
      const num = v => v === '' || v == null ? null : Math.max(0, Number(v) || 0);
      next.push({ id: old?.id || uid(), name: String(p.name || 'Setter').slice(0, 60), ghl_user_id: String(p.ghl_user_id || '').trim().slice(0, 60), phone: String(p.phone || '').trim().slice(0, 24),
        cmb_key: p.cmb_key ? await seal(env, String(p.cmb_key).trim()) : p.clear_key ? null : old?.cmb_key || null, hq_user_id: p.hq_user_id || null,
        base: num(p.base), per_show: num(p.per_show), per_close: num(p.per_close), active: p.active !== false });
    }
    cfg.people = next;
    if (!cfg.default_person || !next.some(p => p.id === cfg.default_person)) cfg.default_person = next[0]?.id || null;
    await saveCfg(env, cfg);
    return json(publicCfg(cfg));
  }
  if ((m = path.match(/^\/api\/setter\/setup\/people\/([\w-]+)\/test$/)) && method === 'POST') {
    const p = cfg.people.find(x => x.id === m[1]);
    if (!p) throw new HttpError(404, 'Not found.');
    try { await sendWhatsApp(env, p, `✅ Booked & Paid HQ can message you here, ${p.name}. Booking alerts, speed warnings and the Monday scorecard will arrive in this chat.`); }
    catch (e) { throw new HttpError(400, e.message); }
    return json({ ok: true });
  }
  if (path === '/api/setter/setup/report' && method === 'POST') { await weeklyReport(env, cfg); await flushOutbox(env, cfg, 1); return json({ ok: true }); }
  return null;
}
