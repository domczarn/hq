// Setter module: today's bookings with the 5-minute clock, weekly scorecard, AI call reviews, end-of-day form, pay and setup.
import { useEffect, useState } from 'preact/hooks';
import { api, useAsync, useStore, Link, ago, fmtDate, Sheet, ErrorBox, toast } from '../core.jsx';
import { Icon } from '../icons.jsx';

const TABS = [['today', 'Today'], ['scorecard', 'Scorecard'], ['calls', 'Call reviews'], ['eod', 'End of day'], ['pay', 'Pay', true], ['setup', 'Setup', true]];
const STATUS = { new: ['Booked', ''], confirmed: ['Confirmed', ''], booked: ['Booked', ''], showed: ['Showed', 'ok'], noshow: ['No-show', 'bad'], cancelled: ['Cancelled', 'warn'], invalid: ['Invalid', 'warn'] };
const theirTime = (ms, tz) => ms ? new Date(ms).toLocaleString('en-US', { timeZone: tz || 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '';
const ukTime = ms => ms ? new Date(ms).toLocaleString('en-GB', { timeZone: 'Europe/London', weekday: 'short', hour: '2-digit', minute: '2-digit' }) : '';
const gbp = n => n == null ? '–' : '£' + Math.round(n).toLocaleString('en-GB');
const v = (x, unit = '%') => x == null ? '–' : x + unit;

export function Setter({ tab }) {
  const user = useStore(s => s.user);
  const admin = user.role === 'admin';
  const tabs = TABS.filter(t => !t[2] || admin);
  const t = tabs.some(x => x[0] === tab) ? tab : 'today';
  return (
    <div class="page-enter">
      <div class="ph"><div><h1>Setter</h1><p>Every booking, call and show, pulled from GHL automatically. Alerts go to WhatsApp.</p></div>
        <div class="actions"><Link href="/pipeline" class="btn"><Icon name="route" />Pipeline</Link></div></div>
      <nav class="tabs">{tabs.map(([k, l]) => <Link key={k} href={'/setter/' + k} class={t === k ? 'on' : ''}>{t === k && <span class="pill" />}{l}</Link>)}</nav>
      {t === 'today' && <Today admin={admin} />}
      {t === 'scorecard' && <Scorecard />}
      {t === 'calls' && <Calls />}
      {t === 'eod' && <Eod admin={admin} />}
      {t === 'pay' && <Pay />}
      {t === 'setup' && <Setup />}
    </div>
  );
}

function NotConnected({ admin, error }) {
  return <section class="setcard rise empty" style="padding:40px 20px"><Icon name="mic" /><p>{error ? 'GHL sync problem: ' + error : 'Connect the Booked & Paid GHL sub-account to start tracking.'}</p>{admin && <Link href="/setter/setup" class="btn violet"><Icon name="settings" />Open setup</Link>}</section>;
}

// ---------- Today ----------
function Clock({ b, now }) {
  if (b.status === 'cancelled') return <span class="chip warn">Cancelled</span>;
  if (b.first_call_at) {
    const mins = Math.max(0, Math.round((b.first_call_at - b.due_at) / 60000));
    return <span class={'chip ' + (mins <= 5 ? 'ok' : 'bad')}><Icon name="clock" />Called in {mins} min</span>;
  }
  if (b.due_at > now) return <span class="chip"><Icon name="clock" />Call from {theirTime(b.due_at, b.tz)} their time</span>;
  const left = b.due_at + 300000 - now;
  if (left > 0) { const s = Math.ceil(left / 1000); return <span class="chip warn pulse"><Icon name="clock" />Call now: {Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')} left</span>; }
  return <span class="chip bad pulse"><Icon name="alert" />Overdue {Math.round(-left / 60000)} min</span>;
}

function Today({ admin }) {
  const q = useAsync(() => api('/api/setter/today'), []);
  const wk = useAsync(() => api('/api/setter/scorecard?weeks=1'), []);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const a = setInterval(() => setNow(Date.now()), 1000), b = setInterval(() => { if (!document.hidden) q.reload(); }, 30000); return () => { clearInterval(a); clearInterval(b); }; }, []);
  const d = q.data;
  if (q.error) return <ErrorBox error={q.error} />;
  if (!d) return <div class="empty"><span class="spinner" /></div>;
  if (!d.connected) return <NotConnected admin={admin} error={d.error} />;
  const waiting = d.bookings.filter(b => !b.first_call_at && b.status !== 'cancelled' && b.due_at <= now);
  const w = wk.data?.rows[0], T = wk.data?.targets || {};
  const toggleSaved = async b => { try { await api('/api/setter/bookings/' + b.id, { method: 'PATCH', body: { saved: !b.saved } }); q.reload(); } catch (e) { toast(e.message, 'bad'); } };
  const upcoming = d.bookings.filter(b => b.appt_at > now && b.status !== 'cancelled').sort((a, b) => a.appt_at - b.appt_at);
  return (
    <>
      {d.error && <div class="warn-box">Last GHL sync had a problem: {d.error}</div>}
      <div class="stats rise">
        <div><b class={waiting.length ? 'bad' : 'mint'}>{waiting.length}</b><small>Waiting for Call 1</small></div>
        <div><b class={w?.speed != null && w.speed > (T.speed || 5) ? 'bad' : ''}>{w?.speed != null ? w.speed + ' min' : '–'}</b><small>Avg mins to first call this week</small></div>
        <div><b class={w?.saved != null && w.saved < (T.saved || 90) ? 'bad' : ''}>{v(w?.saved)}</b><small>"Dom with Jobs" saved this week</small></div>
        <div><b class={w?.show != null && w.show < (T.show || 80) ? 'bad' : ''}>{v(w?.show)}</b><small>Show rate this week</small></div>
      </div>
      <div class="section-title"><h2><Icon name="clock" />Bookings, last 48 hours and coming up</h2><span class="dim" style="font-size:12.5px">{d.last_sync ? 'GHL synced ' + ago(d.last_sync) : ''}</span></div>
      <div class="card"><div class="rows">
        {d.bookings.map(b => {
          const st = STATUS[b.status] || [b.status, ''];
          return (
            <div key={b.id} class="row bk">
              <span class="fi"><Icon name={b.first_call_at ? 'check' : 'clock'} /></span>
              <span class="t"><b>{b.name || 'New lead'}{b.company && <span class="dim"> · {b.company}</span>}</b>
                <small>{b.area ? b.area + ' · ' : ''}Booked {ago(b.created_at)} · Call {theirTime(b.appt_at, b.tz)} their time ({ukTime(b.appt_at)} UK){b.setter ? ' · ' + b.setter : ''}</small>
                <span class="bkchips"><Clock b={b} now={now} />
                  {b.first_call_at && <span class={'chip ' + (b.connected ? 'ok' : '')}>{b.connected ? 'Connected' : 'Not connected yet'}</span>}
                  <button class={'chip tap ' + (b.saved ? 'ok' : '')} onClick={() => toggleSaved(b)} title="Did they save the number as Dom with Jobs?">{b.saved ? <><Icon name="check" />Saved as Dom with Jobs</> : 'Tap when saved'}</button>
                  <span class={'chip ' + st[1]}>{st[0]}</span>{b.recovered ? <span class="chip ok">Recovered</span> : null}{b.opp_status === 'won' && <span class="chip ok">Won</span>}
                </span>
              </span>
              <a class="btn sm" href={b.ghl} target="_blank" rel="noopener noreferrer"><Icon name="ext" />GHL</a>
            </div>);
        })}
        {!d.bookings.length && <div class="empty">No bookings in the last 48 hours. New ones appear here within a minute or two (instantly with the webhook).</div>}
      </div></div>
      {upcoming.length > 0 && <p class="fine" style="margin-top:10px">Next call: {upcoming[0].name || 'lead'} at {ukTime(upcoming[0].appt_at)} UK. Prep the area numbers 5 minutes before (Setter Script, section 4).</p>}
    </>
  );
}

// ---------- Scorecard ----------
function Cell({ val, unit = '%', target, low }) {
  const cls = val == null || target == null ? '' : (low ? val <= target : val >= target) ? 'good' : 'badc';
  return <span class={cls}>{v(val, unit)}</span>;
}
function Scorecard() {
  const [setter, setSetter] = useState('');
  const q = useAsync(() => api('/api/setter/scorecard?weeks=12' + (setter ? '&setter=' + setter : '')), [setter]);
  const d = q.data;
  if (q.error) return <ErrorBox error={q.error} />;
  if (!d) return <div class="empty"><span class="spinner" /></div>;
  const T = d.targets;
  return (
    <>
      {d.people.length > 1 && <div class="segmented filt" style="max-width:520px;margin:0 0 14px">{[['', 'Everyone'], ...d.people.map(p => [p.id, p.name])].map(([k, l]) => <button key={k} class={setter === k ? 'on' : ''} onClick={() => setSetter(k)}>{l}</button>)}</div>}
      <section class="setcard rise">
        <h2>Weekly scorecard</h2>
        <p>Green is on target, red is below. Targets: first call within {T.speed} min, {T.saved}% saved contacts, {T.show}% show rate. The rest build a baseline first.</p>
        <div class="stable">
          <div class="shd"><span>Week</span><span>Bookings</span><span>Mins to call</span><span>≤5 min</span><span>Connected</span><span>Saved</span><span>Show rate</span><span>Recovered</span><span>Won</span><span>Call score</span></div>
          {d.rows.map(r => (
            <div key={r.week} class="srw"><span>{fmtDate(r.week)}</span><span>{r.bookings}</span><Cell val={r.speed} unit=" min" target={T.speed} low /><Cell val={r.fast} target={80} /><span>{v(r.contact)}</span>
              <Cell val={r.saved} target={T.saved} /><Cell val={r.show} target={T.show} /><span>{v(r.recovered)}</span><span>{r.won}</span><span>{v(r.score)}</span></div>))}
        </div>
        <p class="fine" style="margin-top:10px">If show rate drops, check in this order: mins to first call, saved contacts, days between booking and call, then lead quality from the ads.</p>
      </section>
      <section class="setcard rise" style="--i:1;margin-top:14px">
        <h2>Top objections, last 4 weeks</h2>
        <p>Pulled from the AI call reviews. If one keeps coming up, add or sharpen its card in the Setter Script.</p>
        {d.objections.length ? <div class="list">{d.objections.map(o => <div key={o.text} class="li"><Icon name="quote" /><div class="t"><b style="white-space:normal">{o.text}</b></div><span class="chip">{o.n}×</span></div>)}</div> : <div class="empty">None yet. They appear once calls are recorded and reviewed.</div>}
      </section>
    </>
  );
}

// ---------- Calls ----------
function Calls() {
  const q = useAsync(() => api('/api/setter/calls'), []);
  const [open, setOpen] = useState(null);
  const d = q.data;
  if (q.error) return <ErrorBox error={q.error} />;
  if (!d) return <div class="empty"><span class="spinner" /></div>;
  return (
    <>
      {!d.ai && <div class="warn-box">Add the ANTHROPIC_API_KEY secret in Cloudflare to turn on AI call reviews.</div>}
      <section class="setcard rise">
        <h2>Call reviews</h2>
        <p>Every Call 1 over a minute is transcribed and scored against the 7 script steps. Worst scores are the ones to listen to.</p>
        <div class="rows">{d.calls.map(c => (
          <button key={c.id} class="row" style="width:100%;text-align:left;background:none;border:0;color:inherit" onClick={() => c.review_state === 'done' && setOpen(c)}>
            <span class="fi"><Icon name="mic" /></span>
            <span class="t"><b>{c.name || 'Call'}{c.company ? <span class="dim"> · {c.company}</span> : null}</b>
              <small>{ago(c.at)} · {Math.round(c.secs / 60 * 10) / 10} min · {c.kind === 'set' ? 'Call 1' : c.kind === 'sales' ? 'Booked call' : c.kind}{c.setter ? ' · ' + c.setter : ''}{c.review?.top_fix ? ' · Fix: ' + c.review.top_fix : c.error ? ' · ' + c.error : ''}</small></span>
            <span class="meta">{c.review_state === 'done' ? <span class={'chip ' + (c.score >= 70 ? 'ok' : c.score >= 50 ? 'warn' : 'bad')}>{c.score}%</span> : c.kind === 'set' && c.secs >= 60 ? <span class="chip">{c.review_state === 'todo' ? 'Queued' : c.review_state === 'none' ? 'No recording' : 'Error'}</span> : <span class="chip">Not scored</span>}</span>
          </button>))}
          {!d.calls.length && <div class="empty">No calls yet in the last 30 days.</div>}
        </div>
      </section>
      {open && <CallSheet call={open} steps={d.steps} onClose={() => setOpen(null)} onDone={q.reload} />}
    </>
  );
}
function CallSheet({ call, steps, onClose, onDone }) {
  const full = useAsync(() => api('/api/setter/calls/' + call.id), [call.id]);
  const [showT, setShowT] = useState(false);
  const r = call.review;
  const rescore = async close => { await api(`/api/setter/calls/${call.id}/rescore`, { method: 'POST', body: {} }); toast('Queued for a fresh review'); close(); onDone(); };
  return (
    <Sheet open wide onClose={onClose} title={`${call.name || 'Call'}: ${call.score}%`} sub={r.summary}
      footer={close => <><button class="btn ghost" style="margin-right:auto" onClick={() => rescore(close)}><Icon name="refresh" />Score again</button><a class="btn" href={call.ghl} target="_blank" rel="noopener noreferrer"><Icon name="ext" />Recording in GHL</a></>}>
      <div class="scorebars">{steps.map(([k, l]) => <div key={k}><span>{l}</span><i><b style={`width:${(r.scores[k] || 0) * 20}%`} class={r.scores[k] >= 4 ? 'g' : r.scores[k] >= 3 ? 'm' : 'r'} /></i><em>{r.scores[k]}/5</em></div>)}</div>
      <div class="g2" style="margin-top:14px">
        <div class="ok-box"><b>Done well</b><br />{r.good || '–'}</div>
        <div class="warn-box" style="margin:0"><b>Fix next call</b><br />{r.top_fix || '–'}</div>
      </div>
      {r.objections?.length > 0 && <><h3 style="margin:16px 0 8px;font-size:14px">Objections raised</h3><div class="ziplist">{r.objections.map(o => <span key={o} class="chip">{o}</span>)}</div></>}
      <button class="btn ghost sm" style="margin-top:14px" onClick={() => setShowT(!showT)}><Icon name="doc" />{showT ? 'Hide' : 'Show'} transcript</button>
      {showT && <pre class="log" style="white-space:pre-wrap;max-height:340px">{full.data?.transcript || 'Loading…'}</pre>}
    </Sheet>
  );
}

// ---------- End of day ----------
function Eod({ admin }) {
  const [who, setWho] = useState('');
  const q = useAsync(() => api('/api/setter/eod' + (who ? '?setter=' + who : '')), [who]);
  const [f, setF] = useState({ extra_dials: '', hours: '', rating: '', objections: '', blockers: '', review_call: '' }), [busy, setBusy] = useState(false);
  const d = q.data;
  useEffect(() => { if (d?.saved) setF({ extra_dials: d.saved.extra_dials ?? '', hours: d.saved.hours ?? '', rating: d.saved.rating ?? '', objections: d.saved.objections || '', blockers: d.saved.blockers || '', review_call: d.saved.review_call || '' }); }, [d?.saved]);
  if (q.error) return <ErrorBox error={q.error} />;
  if (!d) return <div class="empty"><span class="spinner" /></div>;
  const set = k => e => setF({ ...f, [k]: e.target.value });
  const submit = async e => { e.preventDefault(); setBusy(true); try { await api('/api/setter/eod', { method: 'POST', body: { ...f, date: d.date, setter_id: d.person?.id } }); toast('End of day saved'); q.reload(); } catch (x) { toast(x.message, 'bad'); } setBusy(false); };
  const a = d.auto;
  return (
    <div class="two">
      <form class="setcard rise" onSubmit={submit}>
        <h2>End of day · {fmtDate(d.date)}</h2>
        <p>Your numbers come from GHL. Add what no system can count. One minute.</p>
        {admin && d.people.length > 1 && <div class="field"><span>Setter</span><select class="input" value={who || d.person?.id || ''} onChange={e => setWho(e.target.value)}>{d.people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>}
        {!d.person ? <div class="warn-box">Your HQ login isn't linked to a setter yet. An admin links it in Setter → Setup.</div> : <>
          <div class="stats" style="grid-template-columns:repeat(3,1fr)">
            <div><b>{a.dials}</b><small>Calls to booked leads</small></div><div><b>{a.bookings}</b><small>Bookings</small></div><div><b>{a.showed}<span class="of"> / {a.showed + a.noshow}</span></b><small>Showed</small></div>
          </div>
          <div class="g2">
            <label class="field"><span>Other dials (not to booked leads)</span><input class="input" inputMode="numeric" value={f.extra_dials} onInput={set('extra_dials')} placeholder="0" /></label>
            <label class="field"><span>Hours worked</span><input class="input" inputMode="decimal" value={f.hours} onInput={set('hours')} placeholder="4" /></label>
          </div>
          <div class="field"><span>Rate your day</span><div class="segmented">{[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => <button type="button" key={n} class={String(f.rating) === String(n) ? 'on' : ''} onClick={() => setF({ ...f, rating: n })}>{n}</button>)}</div></div>
          <label class="field"><span>Objections you heard most (word for word)</span><textarea class="input" rows={3} value={f.objections} onInput={set('objections')} /></label>
          <label class="field"><span>What blocked you or slowed you down?</span><textarea class="input" rows={2} value={f.blockers} onInput={set('blockers')} /></label>
          <label class="field"><span>One call Dom should listen to, and why</span><input class="input" value={f.review_call} onInput={set('review_call')} placeholder="Paste the GHL link + one line" /></label>
          <button class="btn violet block" disabled={busy}>{busy ? <span class="spinner" /> : <><Icon name="check" />{d.saved ? 'Update' : 'Submit'} end of day</>}</button>
        </>}
      </form>
      <section class="setcard rise" style="--i:1">
        <h2>Recent reports</h2>
        <div class="list">{d.history.map(h => <div key={h.date + h.setter_id} class="li"><Icon name="doc" /><div class="t"><b>{fmtDate(h.date)} · {h.name}</b>
          <small>{(h.data.auto?.dials || 0) + (h.data.extra_dials || 0)} dials · {h.data.auto?.bookings || 0} bookings · {h.data.auto?.showed || 0} shows{h.data.rating ? ' · ' + h.data.rating + '/10' : ''}</small>
          {h.data.blockers && <small style="white-space:normal">Blocker: {h.data.blockers}</small>}</div></div>)}
          {!d.history.length && <div class="empty">No reports yet.</div>}</div>
      </section>
    </div>
  );
}

// ---------- Pay ----------
function Pay() {
  const q = useAsync(() => api('/api/setter/pay'), []);
  const d = q.data;
  if (q.error) return <ErrorBox error={q.error} />;
  if (!d) return <div class="empty"><span class="spinner" /></div>;
  return (
    <section class="setcard rise">
      <h2>Setter pay</h2>
      <p>Base + per shown call + per closed client, counted from GHL by appointment month. Paying per show (never per booking) keeps the setter chasing what you get paid for. Set rates in Setup.</p>
      {d.months.map(m => (
        <div key={m.month} style="margin-bottom:14px">
          <div class="eyebrow" style="margin-bottom:6px">{new Date(m.month + '-01T00:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</div>
          <div class="list">{m.people.map(p => <div key={p.id} class="li"><Icon name="users" /><div class="t"><b>{p.name}</b><small>{p.shows} shows × {gbp(p.per_show)} · {p.closes} closes × {gbp(p.per_close)} · base {gbp(p.base)}{!p.rates_set ? ' · rates not set' : ''}</small></div><b class="mono">{gbp(p.total)}</b></div>)}</div>
        </div>))}
    </section>
  );
}

// ---------- Setup ----------
const blankPerson = () => ({ id: null, name: '', ghl_user_id: '', phone: '', cmb_key: '', hq_user_id: '', base: '', per_show: '', per_close: '', active: true });
function Setup() {
  const q = useAsync(() => api('/api/setter/setup'), []);
  const d = q.data;
  const [conn, setConn] = useState(null), [people, setPeople] = useState(null), [test, setTest] = useState(null), [busy, setBusy] = useState('');
  useEffect(() => {
    if (!d) return;
    setConn({ location_id: d.location_id || '', token: '', calendar_ids: d.calendar_ids || '', eod_hour: d.eod_hour, report_on: d.report_on, targets: { ...d.targets }, default_person: d.default_person || '' });
    setPeople(d.people.length ? d.people.map(p => ({ ...p, cmb_key: '', base: p.base ?? '', per_show: p.per_show ?? '', per_close: p.per_close ?? '' })) : [{ ...blankPerson(), name: 'Dom' }]);
  }, [d]);
  if (q.error) return <ErrorBox error={q.error} />;
  if (!d || !conn || !people) return <div class="empty"><span class="spinner" /></div>;
  const hookUrl = d.hook ? location.origin + d.hook : null;
  const saveConn = async (extra = {}) => {
    setBusy('conn');
    try { const body = { ...conn, ...extra }; if (!body.token) delete body.token; await api('/api/setter/setup', { method: 'PATCH', body }); toast('Saved'); q.reload(); } catch (e) { toast(e.message, 'bad'); }
    setBusy('');
  };
  const runTest = async () => { setBusy('test'); try { await saveConn(); setTest(await api('/api/setter/setup/test', { method: 'POST', body: {} })); } catch (e) { toast(e.message, 'bad'); } setBusy(''); };
  const savePeople = async () => { setBusy('people'); try { await api('/api/setter/setup/people', { method: 'POST', body: { people } }); toast('Setters saved'); q.reload(); } catch (e) { toast(e.message, 'bad'); } setBusy(''); };
  const testWa = async p => { try { await api(`/api/setter/setup/people/${p.id}/test`, { method: 'POST', body: {} }); toast('Sent. Check WhatsApp.'); } catch (e) { toast(e.message, 'bad', 6000); } };
  const setP = (i, k) => e => setPeople(people.map((p, j) => j === i ? { ...p, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value } : p));
  const addCal = id => { const ids = new Set(conn.calendar_ids.split(',').map(s => s.trim()).filter(Boolean)); ids.has(id) ? ids.delete(id) : ids.add(id); setConn({ ...conn, calendar_ids: [...ids].join(',') }); };
  return (
    <div class="setgrid" style="max-width:920px">
      <section class="setcard rise">
        <h2>1. Connect GHL <span class={'chip ' + (d.connected ? 'ok' : '')} style="margin-left:6px">{d.connected ? 'Connected' : 'Not connected'}</span></h2>
        <p>Use Booked &amp; Paid's own sub-account (the one your Home Pro Solutions ads book into), not a client's.</p>
        <ol class="how">
          <li>In GHL open the sub-account → <b>Settings → Private Integrations → Create new integration</b>, name it "HQ Setter".</li>
          <li>Tick these scopes: <b>View Calendars, View Calendar Events, View Contacts, View Conversations, View Conversation Messages, View Opportunities, View Users</b>.</li>
          <li>Copy the token. The location ID is in <b>Settings → Business Profile</b> (or the URL after /location/).</li>
        </ol>
        <div class="g2">
          <label class="field"><span>Location ID</span><input class="input mono" value={conn.location_id} onInput={e => setConn({ ...conn, location_id: e.target.value })} /></label>
          <label class="field"><span>Private Integration token</span><input class="input mono" type="password" value={conn.token} onInput={e => setConn({ ...conn, token: e.target.value })} placeholder={d.connected ? 'Saved. Paste a new one to replace it.' : 'pit-…'} /></label>
        </div>
        <label class="field"><span>Discovery calendar IDs</span><input class="input mono" value={conn.calendar_ids} onInput={e => setConn({ ...conn, calendar_ids: e.target.value })} placeholder="Blank = every calendar. Test the connection to pick." /></label>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn violet" onClick={runTest} disabled={!!busy || !conn.location_id}>{busy === 'test' ? <span class="spinner" /> : <><Icon name="refresh" />Save and test connection</>}</button></div>
        {test && <div style="margin-top:14px">
          <div class="list">{test.checks.map(c => <div key={c.label} class="li"><Icon name={c.ok ? 'check' : 'alert'} /><div class="t"><b>{c.label}</b><small>{c.note}</small></div><span class={'chip ' + (c.ok ? 'ok' : 'bad')}>{c.ok ? 'OK' : 'Failed'}</span></div>)}</div>
          {test.calendars.length > 0 && <><p class="fine" style="margin:12px 0 6px">Tap the discovery calendar(s), then Save and test again:</p><div class="ziplist">{test.calendars.map(c => <button key={c.id} class={'chip tap ' + (conn.calendar_ids.includes(c.id) ? 'ok' : '')} onClick={() => addCal(c.id)}>{c.name}</button>)}</div></>}
          {test.ghl_users.length > 0 && <p class="fine" style="margin-top:12px">GHL users (copy the ID into a setter below): {test.ghl_users.map(u => <span key={u.id} class="chip code" style="margin:2px">{u.name}: {u.id}</span>)}</p>}
        </div>}
      </section>

      <section class="setcard rise" style="--i:1">
        <h2>2. Setters and WhatsApp</h2>
        <p>Each person gets their own alerts. WhatsApp runs through CallMeBot, a free service that can only message the person who switches it on (that's why each setter activates their own).</p>
        <ol class="how">
          <li>On the setter's phone, open <a href="https://www.callmebot.com/blog/free-api-whatsapp-messages/" target="_blank" rel="noopener noreferrer">callmebot.com's WhatsApp page</a> and save the bot number it shows as a contact.</li>
          <li>WhatsApp it: <b>I allow callmebot to send me messages</b></li>
          <li>Paste the API key it replies with below, with the phone number in international format (+44…).</li>
        </ol>
        {people.map((p, i) => (
          <div key={p.id || i} class="person">
            <div class="g3">
              <label class="field"><span>Name</span><input class="input" value={p.name} onInput={setP(i, 'name')} /></label>
              <label class="field"><span>WhatsApp number</span><input class="input mono" value={p.phone} onInput={setP(i, 'phone')} placeholder="+447…" /></label>
              <label class="field"><span>CallMeBot key</span><input class="input mono" type="password" value={p.cmb_key} onInput={setP(i, 'cmb_key')} placeholder={p.whatsapp ? 'Saved' : '123456'} /></label>
              <label class="field"><span>GHL user ID</span><input class="input mono" value={p.ghl_user_id} onInput={setP(i, 'ghl_user_id')} placeholder="From the connection test" /></label>
              <div class="field"><span>HQ login</span><select class="input" value={p.hq_user_id || ''} onChange={setP(i, 'hq_user_id')}><option value="">Not linked</option>{d.users.map(u => <option key={u.id} value={u.id}>{u.name || u.email}</option>)}</select></div>
              <label class="field"><span>Base pay / month (£)</span><input class="input" inputMode="decimal" value={p.base} onInput={setP(i, 'base')} /></label>
              <label class="field"><span>Per shown call (£)</span><input class="input" inputMode="decimal" value={p.per_show} onInput={setP(i, 'per_show')} /></label>
              <label class="field"><span>Per closed client (£)</span><input class="input" inputMode="decimal" value={p.per_close} onInput={setP(i, 'per_close')} /></label>
              <div class="field"><span>&nbsp;</span><div style="display:flex;gap:8px">{p.id && p.whatsapp && <button class="btn sm" onClick={() => testWa(p)}><Icon name="send" />Test WhatsApp</button>}<button class="btn sm danger" onClick={() => setPeople(people.filter((_, j) => j !== i))}><Icon name="trash" /></button></div></div>
            </div>
          </div>))}
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn" onClick={() => setPeople([...people, blankPerson()])}><Icon name="plus" />Add setter</button>
          <button class="btn violet" onClick={savePeople} disabled={!!busy}>{busy === 'people' ? <span class="spinner" /> : <><Icon name="check" />Save setters</>}</button>
        </div>
        {people.length > 1 && <div class="field" style="margin-top:14px"><span>Unassigned bookings and the Monday report go to</span><select class="input" value={conn.default_person} onChange={e => setConn({ ...conn, default_person: e.target.value })} onBlur={() => saveConn()}>{d.people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>}
      </section>

      <section class="setcard rise" style="--i:2">
        <h2>3. Instant bookings (webhook)</h2>
        <p>Optional. Without it HQ checks GHL every 2 minutes. With it, a booking alert hits WhatsApp within seconds.</p>
        {hookUrl ? <>
          <div style="display:flex;gap:8px"><input class="input mono" readOnly value={hookUrl} onFocus={e => e.target.select()} /><button class="btn" onClick={() => { navigator.clipboard.writeText(hookUrl); toast('Webhook URL copied'); }}><Icon name="copy" /></button></div>
          <ol class="how" style="margin-top:14px">
            <li>GHL → <b>Automation → Workflows → Create Workflow → Start from scratch</b></li>
            <li>Trigger: <b>Customer Booked Appointment</b> → filter Calendar is your discovery calendar</li>
            <li>Action: <b>Webhook</b> → Method POST → URL: paste the one above → Save</li>
            <li>Optional second trigger in the same workflow: <b>Appointment Status</b> (any status) so Showed / No-show update instantly too</li>
            <li>Publish</li>
          </ol>
          <button class="btn ghost sm" onClick={() => { if (confirm('Make a new URL? The old one stops working.')) saveConn({ newHook: true }); }}>New URL</button>
        </> : <button class="btn" onClick={() => saveConn()}>Create webhook URL</button>}
      </section>

      <section class="setcard rise" style="--i:3">
        <h2>4. Reports and targets</h2>
        <div class="g3">
          <label class="field"><span>End-of-day reminder (UK hour)</span><input class="input" inputMode="numeric" value={conn.eod_hour} onInput={e => setConn({ ...conn, eod_hour: e.target.value })} /></label>
          <label class="field"><span>Mins to first call target</span><input class="input" inputMode="numeric" value={conn.targets.speed} onInput={e => setConn({ ...conn, targets: { ...conn.targets, speed: e.target.value } })} /></label>
          <label class="field"><span>Saved contact target (%)</span><input class="input" inputMode="numeric" value={conn.targets.saved} onInput={e => setConn({ ...conn, targets: { ...conn.targets, saved: e.target.value } })} /></label>
          <label class="field"><span>Show rate target (%)</span><input class="input" inputMode="numeric" value={conn.targets.show} onInput={e => setConn({ ...conn, targets: { ...conn.targets, show: e.target.value } })} /></label>
        </div>
        <label class="check" style="margin-bottom:14px"><input type="checkbox" checked={conn.report_on} onChange={e => setConn({ ...conn, report_on: e.target.checked })} />Send the scorecard to WhatsApp every Monday at 8am UK</label>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn violet" onClick={() => saveConn()} disabled={!!busy}><Icon name="check" />Save</button>
          <button class="btn" onClick={async () => { try { await api('/api/setter/setup/report', { method: 'POST', body: {} }); toast('Report sent to WhatsApp'); q.reload(); } catch (e) { toast(e.message, 'bad'); } }}><Icon name="send" />Send this week's report now</button>
        </div>
        <p class="fine" style="margin-top:12px">AI call reviews: {d.ai ? 'on' : 'off (add ANTHROPIC_API_KEY)'}. Transcripts: GHL's own when available, otherwise Cloudflare Workers AI{d.whisper ? '' : ' (not bound yet, redeploy)'}. Turn on call recording in GHL so there's something to review.</p>
      </section>

      {d.outbox.length > 0 && <section class="setcard rise" style="--i:4">
        <h2>Recent WhatsApp messages</h2>
        <div class="list">{d.outbox.map(m => <div key={m.id} class="li"><Icon name={m.sent_at ? 'check' : m.error ? 'alert' : 'clock'} /><div class="t"><b style="white-space:normal">{m.text.split('\n')[0]}</b><small>{ago(m.created_at)}{m.error ? ' · ' + m.error : m.sent_at ? ' · sent' : ' · waiting'}</small></div></div>)}</div>
      </section>}
    </div>
  );
}
