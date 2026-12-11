// Client Hub: clients, onboarding, Shown-Only Billing, performance and the ZIP Radius Finder.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { api, store, useStore, useAsync, Link, navigate, ago, fmtDate, Sheet, ErrorBox, toast, loadAlerts, Logo } from '../core.jsx';
import { Icon } from '../icons.jsx';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

const usd = (cents, dp = 0) => cents == null ? '–' : (cents < 0 ? '-$' : '$') + Math.abs(cents / 100).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const usdK = n => n == null ? '–' : n >= 1e6 ? '$' + (n / 1e6).toFixed(2).replace(/\.?0+$/, '') + 'M' : '$' + Math.round(n / 1000) + 'k';
const pct = (a, b) => b ? Math.round((a / b) * 100) + '%' : '–';
const STATUS = { prospect: ['Prospect', ''], onboarding: ['Onboarding', 'warn'], active: ['Active', 'ok'], paused: ['Paused', ''], churned: ['Churned', 'bad'] };
const today = () => new Date().toISOString().slice(0, 10);
const monday = (d = new Date()) => { const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); };
const weekLabel = w => new Date(w + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

// ---------- List ----------
export function Clients() {
  const user = useStore(s => s.user);
  const admin = user.role === 'admin';
  const q = useAsync(() => api('/api/clients'), []);
  const [adding, setAdding] = useState(false), [filter, setFilter] = useState('live'), [meta, setMeta] = useState(false);
  useEffect(() => { loadAlerts(); }, []);
  const list = q.data?.clients || [];
  const shown = list.filter(c => filter === 'all' ? true : filter === 'live' ? ['onboarding', 'active'].includes(c.status) : c.status === filter);
  const live = list.filter(c => ['onboarding', 'active'].includes(c.status));
  const monthShown = live.reduce((n, c) => n + (c.month?.shown || 0), 0), monthBooked = live.reduce((n, c) => n + (c.month?.booked || 0), 0);
  return (
    <div class="page-enter">
      <div class="ph">
        <div><h1>Client Hub</h1><p>Every client, their setup, billing and results in one place.</p></div>
        <div class="actions">{admin && <button class="btn" onClick={() => setMeta(true)}><Icon name="pulse" />Meta ads</button>}{admin && <Link href="/pipeline" class="btn"><Icon name="route" />Pipeline</Link>}<Link href="/audit" class="btn"><Icon name="spark" />Prospect audit</Link><Link href="/zips" class="btn"><Icon name="target" />ZIP Finder</Link><button class="btn primary" onClick={() => setAdding(true)}><Icon name="plus" />New client</button></div>
      </div>
      <div class="stats rise">
        <div><b>{list.filter(c => c.status === 'active').length}<span class="of"> / 8</span></b><small>Active clients (goal 8)</small></div>
        <div><b>{list.filter(c => c.status === 'onboarding').length}</b><small>Onboarding</small></div>
        <div><b>{monthShown}</b><small>Shown this month · {pct(monthShown, monthBooked)} show rate</small></div>
        {admin ? <div><b>{usd(live.reduce((n, c) => n + Math.max(0, c.owed || 0), 0))}</b><small>Fees owed to you</small></div> : <div><b>{monthBooked}</b><small>Booked this month</small></div>}
      </div>
      <AlertList />
      <div class="segmented filt" style="max-width:520px;margin:18px 0 12px">
        {[['live', 'Live'], ['prospect', 'Prospects'], ['paused', 'Paused'], ['churned', 'Churned'], ['all', 'All']].map(([k, l]) => <button key={k} class={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}</button>)}
      </div>
      <ErrorBox error={q.error} />
      <div class="card rise" style="--i:1">
        {q.loading && !q.data ? <div class="empty"><span class="spinner" /></div> : !shown.length ? (
          <div class="empty" style="padding:44px 14px">
            <Icon name="users" /><p style="margin:10px 0 14px">{list.length ? 'Nobody in this view.' : 'No clients yet. Add your first one to start the onboarding checklist.'}</p>
            {!list.length && <button class="btn violet" onClick={() => setAdding(true)}><Icon name="plus" />Add a client</button>}
          </div>
        ) : <div class="rows">{shown.map((c, i) => (
          <Link key={c.id} href={'/clients/' + c.id} class="row crow" style={`--i:${i}`}>
            <span class="cav" data-s={c.status}>{c.name.split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase()}</span>
            <div class="t"><b>{c.name}</b><small>{[c.owner, [c.city, c.state].filter(Boolean).join(', '), c.zips?.length ? `${c.zips.length} ZIPs` : null].filter(Boolean).join(' · ') || 'No details yet'}</small></div>
            <div class="cmeta hide-m">
              {c.status === 'onboarding' ? <span class="mini"><i style={`width:${Math.round(c.tasksDone / c.tasksTotal * 100)}%`} /></span> : null}
              {c.status === 'onboarding' ? <small>{c.tasksDone}/{c.tasksTotal} setup</small> : <small>{c.week ? `${c.week.shown || 0}/${c.week.booked || 0} shown this week` : 'No data this week'}</small>}
              {admin && (c.owed || 0) > 0 && <span class="chip warn">{usd(c.owed)} owed</span>}
              {c.ghl_error && <span class="chip bad">GHL error</span>}
              {c.constraint && <span class={'chip cons k-' + c.constraint.key} title="The stage capping this client's results">{c.constraint.key === 'scale' ? 'Ready to scale' : c.constraint.key === 'tracking' ? 'Needs data' : 'Constraint: ' + c.constraint.title}</span>}
            </div>
            {c.constraint?.health != null && <span class={'hbadge h-' + c.constraint.level} title="Health score">{c.constraint.health}</span>}
            <span class={'chip ' + STATUS[c.status][1]}>{STATUS[c.status][0]}</span>
            <Icon name="chevR" class="chev" />
          </Link>))}</div>}
      </div>
      <NewClient open={adding} onClose={() => setAdding(false)} />
      {meta && <MetaSheet onClose={() => { setMeta(false); q.reload(); }} />}
    </div>
  );
}

// ---------- Alerts ----------
export function AlertList({ compact }) {
  const alerts = useStore(s => s.alerts) || [];
  const [open, setOpen] = useState(false);
  if (!alerts.length) return null;
  const shown = compact && !open ? alerts.slice(0, 3) : alerts;
  const snooze = async (e, a) => {
    e.preventDefault(); e.stopPropagation();
    store.set({ alerts: store.state.alerts.filter(x => x.key !== a.key) });
    try { await api('/api/alerts/snooze', { method: 'POST', body: { key: a.key, days: 3 } }); toast('Snoozed for 3 days'); } catch (x) { toast(x.message, 'bad'); loadAlerts(); }
  };
  return (
    <section class={'alerts rise' + (compact ? ' compact' : '')}>
      <div class="ahead"><Icon name="bell" /><b>Needs attention</b><span class="chip">{alerts.length}</span>{compact && alerts.length > 3 && <button class="btn ghost sm" style="margin-left:auto" onClick={() => setOpen(!open)}>{open ? 'Show less' : `Show all ${alerts.length}`}</button>}</div>
      <div class="alist">{shown.map((a, i) => (
        <Link key={a.key} href={a.href} class={'arow ' + a.level} style={`--i:${i}`}>
          <span class="adot" />
          <div class="t"><b>{a.title}</b><small><span class="cn">{a.client.name}</span> · {a.detail}</small></div>
          <button class="btn ghost sm snz" title="Snooze for 3 days" onClick={e => snooze(e, a)}><Icon name="clock" /><span class="hide-m">Snooze</span></button>
        </Link>))}
      </div>
    </section>
  );
}

// ---------- Meta connection ----------
function MetaSheet({ onClose }) {
  const st = useAsync(() => api('/api/meta'), []);
  const [account, setAccount] = useState(''), [tok, setTok] = useState(''), [err, setErr] = useState(null), [busy, setBusy] = useState(false), [syncing, setSyncing] = useState(false);
  useEffect(() => { if (st.data?.account) setAccount(st.data.account); }, [st.data]);
  const save = async () => { setBusy(true); setErr(null); try { await api('/api/meta', { method: 'PUT', body: { account, token: tok } }); setTok(''); toast('Meta connected'); st.reload(); } catch (e) { setErr(e); } setBusy(false); };
  const sync = async () => { setSyncing(true); try { const r = await api('/api/meta/sync', { method: 'POST', body: {} }); toast(r.clients ? `Spend pulled for ${r.clients} client${r.clients === 1 ? '' : 's'}` : 'No clients have campaigns picked yet'); st.reload(); } catch (e) { toast(e.message, 'bad', 7000); } setSyncing(false); };
  const d = st.data;
  return (
    <Sheet open onClose={onClose} title="Meta ads" sub="Pulls ad spend from the Booked & Paid ad account every hour. It fills each client's weekly spend and takes it off their ad float.">
      {d?.connected && <p style="margin:0 0 14px">{d.error ? <span class="chip bad">Last sync failed</span> : <span class="chip ok">Connected</span>} {d.syncedAt ? `Synced ${ago(d.syncedAt)}` : 'Not synced yet'}</p>}
      {d?.error && <div class="error-box">{d.error}</div>}
      <ErrorBox error={err} />
      <ol class="how">
        <li>Meta Business Suite → <b>Settings</b> → <b>Users</b> → <b>System users</b> → <b>Add</b> → name it <b>HQ</b>, role <b>Employee</b></li>
        <li>Click HQ → <b>Assign assets</b> → <b>Ad accounts</b> → pick the Booked &amp; Paid ad account → tick <b>View performance</b> → <b>Assign</b></li>
        <li>Click <b>Generate token</b> → pick your app (or create one at developers.facebook.com → <b>My Apps</b> → <b>Create app</b> → <b>Other</b> → <b>Business</b>) → expiry <b>Never</b> → tick <b>ads_read</b> → <b>Generate</b> → copy it</li>
        <li>Ad account ID: Ads Manager → the account dropdown at the top left shows the number</li>
      </ol>
      <label class="field"><span>Ad account ID</span><input class="input mono" value={account} onInput={e => setAccount(e.target.value)} placeholder="1234567890123456" /></label>
      <label class="field"><span>System user access token</span><input class="input mono" type="password" autocomplete="off" value={tok} onInput={e => setTok(e.target.value)} placeholder={d?.connected ? 'Saved. Paste a new one to replace it.' : 'EAAG…'} /><small>Stored encrypted. HQ checks it works before saving.</small></label>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn violet" onClick={save} disabled={busy || !account || (!d?.connected && !tok)}>{busy ? <span class="spinner" /> : d?.connected ? 'Save' : 'Connect'}</button>
        {d?.connected && <button class="btn" onClick={sync} disabled={syncing}>{syncing ? <span class="spinner" /> : <><Icon name="refresh" />Sync now</>}</button>}
        {d?.connected && <button class="btn ghost" onClick={async () => { if (!confirm('Disconnect Meta?')) return; await api('/api/meta', { method: 'DELETE' }); st.reload(); }}>Disconnect</button>}
      </div>
      <p class="fine" style="margin-top:16px">Then open each client → <b>Details &amp; GHL</b> → <b>Meta campaigns</b> and tick their campaigns.</p>
    </Sheet>
  );
}

function MetaCampaigns({ c, patch }) {
  const st = useAsync(() => api('/api/meta'), []);
  const [list, setList] = useState(null), [err, setErr] = useState(null), [sel, setSel] = useState(() => new Set((c.meta_campaigns || '').split(',').filter(Boolean))), [busy, setBusy] = useState(false), [q, setQ] = useState('');
  useEffect(() => { if (st.data?.connected) api('/api/meta/campaigns').then(d => setList(d.campaigns), setErr); }, [st.data?.connected]);
  const save = async () => {
    setBusy(true);
    if (await patch({ meta_campaigns: [...sel].join(',') })) { try { await api('/api/meta/sync', { method: 'POST', body: {} }); toast('Saved. Spend pulled from Meta.'); } catch (e) { toast(e.message, 'bad', 6000); } }
    setBusy(false);
  };
  const shown = (list || []).filter(x => !q || x.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <section class="setcard rise" style="--i:1">
      <h2>Meta campaigns</h2>
      {!st.data ? <div class="empty"><span class="spinner" /></div> : !st.data.connected ? <p style="margin:0">Connect the ad account first: <Link href="/clients">Client Hub</Link> → <b>Meta ads</b>.</p> : <>
        <p>Tick this client's campaigns. Their spend fills the weekly numbers and comes off the ad float. {c.meta_synced_at ? `Last pulled ${ago(c.meta_synced_at)}.` : ''}</p>
        {c.meta_error && <div class="error-box">{c.meta_error}</div>}
        <ErrorBox error={err} />
        {list && list.length > 8 && <input class="input" style="margin-bottom:10px" placeholder="Filter campaigns" value={q} onInput={e => setQ(e.target.value)} />}
        {!list && !err ? <div class="empty"><span class="spinner" /></div> : <div class="camps">{shown.map(x => (
          <label key={x.id} class={'camp' + (sel.has(x.id) ? ' on' : '')}><input type="checkbox" checked={sel.has(x.id)} onChange={() => setSel(s => { const n = new Set(s); n.has(x.id) ? n.delete(x.id) : n.add(x.id); return n; })} />
            <div class="t"><b>{x.name}</b><small>{x.id}</small></div><span class={'chip ' + (x.status === 'ACTIVE' ? 'ok' : '')}>{x.status === 'ACTIVE' ? 'Active' : x.status?.toLowerCase().replace(/_/g, ' ')}</span></label>))}
          {list && !list.length && <div class="empty">No campaigns in this ad account.</div>}
        </div>}
        <button class="btn violet" style="margin-top:14px" onClick={save} disabled={busy || !list}>{busy ? <span class="spinner" /> : `Save ${sel.size} campaign${sel.size === 1 ? '' : 's'}`}</button>
      </>}
    </section>
  );
}

function ReportCard({ c, id, reload }) {
  const url = c.report_token ? `${location.origin}/r/${c.report_token}` : null;
  const set = async body => { try { await api(`/api/clients/${id}/report`, { method: 'POST', body }); reload(); } catch (e) { toast(e.message, 'bad'); } };
  return (
    <section class="setcard rise" style="--i:2">
      <h2>Client report link</h2>
      <p>A live, read-only page with their leads, appointments, show rate and ad spend. No login needed. Send it to the client or put it in your weekly update.</p>
      {url ? <>
        <div style="display:flex;gap:8px"><input class="input mono" readOnly value={url} onFocus={e => e.target.select()} style="font-size:13px" />
          <button class="btn" onClick={() => { navigator.clipboard.writeText(url); toast('Report link copied'); }}><Icon name="copy" />Copy</button></div>
        <label class="check" style="margin:14px 0"><input type="checkbox" checked={!!c.report_billing} onChange={e => set({ billing: e.target.checked })} />Show billing (fees this month, balance owed, ad float left)</label>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn" href={url} target="_blank" rel="noopener"><Icon name="ext" />Open</a><button class="btn ghost" onClick={() => confirm('Make a new link? The old one stops working.') && set({ rotate: true })}><Icon name="refresh" />New link</button><button class="btn ghost" onClick={() => set({ off: true })}>Turn off</button></div>
      </> : <button class="btn violet" onClick={() => set({})}><Icon name="link" />Create report link</button>}
    </section>
  );
}

// ---------- Public client report ----------
export function Report({ token }) {
  const q = useAsync(() => api('/api/report/' + token), [token]);
  const d = q.data;
  if (q.error) return <div class="report"><div class="rhead"><Logo /></div><div class="empty" style="padding:60px 0"><h2>Report unavailable</h2><p>{q.error.message}</p></div></div>;
  if (!d) return <div class="report"><div class="empty" style="padding:120px 0"><span class="spinner" /></div></div>;
  const weeks = d.metrics.slice().reverse();
  const m4 = sumWeeks(d.metrics, 4), all = sumWeeks(d.metrics, 12);
  const max = Math.max(4, ...weeks.map(w => w.booked || 0));
  const b = d.billing;
  return (
    <div class="report page-enter">
      <div class="rhead"><Logo /><div><small>Booked &amp; Paid</small><b>Results report</b></div>{d.updatedAt && <span class="chip ok" style="margin-left:auto">Live · updated {ago(d.updatedAt)}</span>}</div>
      <h1>{d.client.name}</h1>
      <p class="muted">{[d.client.owner, [d.client.city, d.client.state].filter(Boolean).join(', '), d.client.start_date ? 'with us since ' + fmtDate(d.client.start_date) : null].filter(Boolean).join(' · ')}</p>
      {d.brief?.client_text && <section class="setcard rbrief"><small>Update for the week of {weekLabel(d.brief.week)}</small><div class="btext">{d.brief.client_text}</div></section>}
      <h2 class="rsec">Last 4 weeks</h2>
      <div class="stats">
        <div><b>{m4.leads || '–'}</b><small>New leads</small></div>
        <div><b>{m4.booked}</b><small>Appointments booked</small></div>
        <div><b>{m4.shown}</b><small>Showed up · {pct(m4.shown, m4.booked)}</small></div>
        <div><b>{m4.hasSpend && m4.shown ? usd(Math.round(m4.ad_spend / m4.shown)) : '–'}</b><small>Ad cost per shown appointment</small></div>
      </div>
      <div class="stats">
        <div><b>{d.upcoming}</b><small>Upcoming appointments</small></div>
        <div><b>{m4.hasSpend ? usd(m4.ad_spend) : '–'}</b><small>Ad spend</small></div>
        <div><b>{all.jobs_won || '–'}</b><small>Jobs won (12 weeks)</small></div>
        <div><b>{all.revenue ? usd(all.revenue) : '–'}</b><small>Job revenue (12 weeks)</small></div>
      </div>
      <section class="setcard">
        <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap"><h2>Booked vs showed, by week</h2><div class="legend"><span><i class="lb" />Booked</span><span><i class="ls" />Showed</span></div></div>
        <div class="chart" style={`grid-template-columns:repeat(${Math.max(weeks.length, 4)},minmax(0,1fr))`}>{weeks.map(w => <div key={w.week} class="col"><div class="bars"><i class="lb" style={`height:${(w.booked || 0) / max * 100}%`} /><i class="ls" style={`height:${(w.shown || 0) / max * 100}%`} /></div><small>{weekLabel(w.week)}</small></div>)}</div>
      </section>
      {b && <section class="setcard" style="margin-top:14px">
        <h2>Billing this month</h2>
        <div class="kv" style="margin-top:12px">
          <div><span>Shown appointments billed</span><b>{Math.max(0, (b.month.fee?.n || 0) - (b.month.credit?.n || 0))} · {usd((b.month.fee?.amount || 0) - (b.month.credit?.amount || 0))}</b></div>
          <div><span>Payments received</span><b>{usd(b.month.payment?.amount || 0)}</b></div>
          <div><span>Balance due</span><b>{usd(Math.max(0, b.owed))}</b></div>
          <div><span>Ad budget left</span><b>{usd(b.floatLeft)}</b></div>
        </div>
        <p class="fine" style="margin-top:12px">You only pay for appointments that show up. No-shows and cancellations are credited automatically.</p>
      </section>}
      <p class="fine" style="margin:22px 0 40px">Service area: {d.client.zips} ZIP codes within {d.client.radius} miles. Numbers come straight from your calendar and the ad account.</p>
    </div>
  );
}

function NewClient({ open, onClose }) {
  const [f, setF] = useState({ name: '', owner: '', plan: 'intro', status: 'onboarding', start_date: today() }), [err, setErr] = useState(null), [busy, setBusy] = useState(false);
  const set = k => e => setF({ ...f, [k]: e.target ? e.target.value : e });
  const go = async close => {
    setBusy(true); setErr(null);
    try { const { id } = await api('/api/clients', { method: 'POST', body: f }); close(); navigate('/clients/' + id + '/onboarding'); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Sheet open={open} onClose={onClose} title="New client" sub="You can add the address, GHL connection and service area after."
      footer={close => <><button class="btn ghost" onClick={close}>Cancel</button><button class="btn primary" disabled={busy || !f.name.trim()} onClick={() => go(close)}>{busy ? <span class="spinner" /> : 'Create client'}</button></>}>
      <ErrorBox error={err} />
      <label class="field"><span>Business name</span><input class="input" value={f.name} onInput={set('name')} placeholder="Randall Decks & Outdoor" autoFocus /></label>
      <label class="field"><span>Owner</span><input class="input" value={f.owner} onInput={set('owner')} placeholder="Doug Randall" /></label>
      <div class="field"><span>Plan</span><div class="segmented">
        <button class={f.plan === 'intro' ? 'on' : ''} onClick={() => set('plan')('intro')}>Intro: $97 x first 10, then $147</button>
        <button class={f.plan === 'standard' ? 'on' : ''} onClick={() => set('plan')('standard')}>Standard: $147</button>
      </div></div>
      <div class="g2">
        <div class="field"><span>Status</span><select class="input" value={f.status} onChange={set('status')}>{Object.entries(STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <label class="field"><span>Start date</span><input class="input" type="date" value={f.start_date} onInput={set('start_date')} /></label>
      </div>
    </Sheet>
  );
}

// ---------- Client page ----------
export function ClientPage({ id, tab }) {
  const user = useStore(s => s.user);
  const admin = user.role === 'admin';
  const q = useAsync(() => api('/api/clients/' + id), [id]);
  const d = q.data, c = d?.client;
  const tabs = [['overview', 'Overview'], ['funnel', 'Funnel'], ['onboarding', 'Onboarding'], ...(admin ? [['billing', 'Billing']] : []), ['performance', 'Performance'], ['area', 'Service area'], ['details', 'Details & GHL']];
  const t = tabs.some(x => x[0] === tab) ? tab : 'overview';
  const patch = async body => { try { await api('/api/clients/' + id, { method: 'PATCH', body }); q.reload(); return true; } catch (e) { toast(e.message, 'bad', 5000); return false; } };
  if (q.error) return <div class="page-enter"><ErrorBox error={q.error} /><Link href="/clients" class="btn">Back to clients</Link></div>;
  if (!d) return <div class="empty" style="padding:80px 0"><span class="spinner" /></div>;
  const doneCount = Object.keys(d.done).length, total = d.tasks.reduce((n, g) => n + g.items.length, 0);
  return (
    <div class="page-enter">
      <Link href="/clients" class="back"><Icon name="chevR" style="transform:rotate(180deg)" />Client Hub</Link>
      <div class="ph">
        <div style="display:flex;gap:14px;align-items:center;min-width:0">
          <span class="cav lg" data-s={c.status}>{c.name.split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase()}</span>
          <div style="min-width:0"><h1 class="clip">{c.name}</h1><p>{[c.owner, [c.city, c.state].filter(Boolean).join(', '), c.plan === 'intro' ? 'Intro plan' : 'Standard plan', c.start_date ? 'since ' + fmtDate(c.start_date) : null].filter(Boolean).join(' · ')}</p></div>
        </div>
        <div class="actions">
          <select class={'input statsel s-' + c.status} value={c.status} onChange={e => patch({ status: e.target.value })} aria-label="Status">{Object.entries(STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
        </div>
      </div>
      <nav class="tabs">{tabs.map(([k, l]) => <Link key={k} href={`/clients/${id}/${k}`} class={t === k ? 'on' : ''}>{t === k && <span class="pill" />}{l}{k === 'onboarding' && doneCount < total ? <span class="tcount">{doneCount}/{total}</span> : null}</Link>)}</nav>
      {t === 'overview' && <Overview d={d} admin={admin} id={id} reload={q.reload} />}
      {t === 'funnel' && <Funnel c={c} id={id} />}
      {t === 'onboarding' && <Onboarding d={d} id={id} reload={q.reload} />}
      {t === 'billing' && admin && <Billing d={d} id={id} reload={q.reload} />}
      {t === 'performance' && <Performance d={d} id={id} reload={q.reload} />}
      {t === 'area' && <div class="rise"><ZipFinder client={c} onSaved={q.reload} /></div>}
      {t === 'details' && <Details d={d} admin={admin} id={id} patch={patch} reload={q.reload} />}
    </div>
  );
}

function sumWeeks(metrics, n) {
  const rows = metrics.slice(0, n);
  const s = k => rows.reduce((a, r) => a + (r[k] || 0), 0);
  return { leads: s('leads'), booked: s('booked'), shown: s('shown'), no_shows: s('no_shows'), ad_spend: s('ad_spend'), jobs_won: s('jobs_won'), revenue: s('revenue'), hasSpend: rows.some(r => r.ad_spend != null) };
}

function Overview({ d, admin, id, reload }) {
  const c = d.client, m4 = sumWeeks(d.metrics, 4);
  const next = d.tasks.flatMap(g => g.items).filter(([k]) => !d.done[k]).slice(0, 4);
  const [syncing, setSyncing] = useState(false);
  const sync = async () => { setSyncing(true); try { const r = await api(`/api/clients/${id}/ghl/sync`, { method: 'POST', body: {} }); toast(`Pulled ${r.events} appointments from GHL`); reload(); } catch (e) { toast(e.message, 'bad', 6000); } setSyncing(false); };
  return (
    <div class="setgrid wide">
      <ConstraintCard id={id} />
      <div class="two">
        <HealthCard id={id} />
        <BriefCard id={id} admin={admin} />
      </div>
      <CheckIns id={id} />
      <div class="stats rise" style="margin:0">
        <div><b>{m4.shown}</b><small>Shown, last 4 weeks</small></div>
        <div><b>{pct(m4.shown, m4.booked)}</b><small>Show rate ({m4.booked} booked)</small></div>
        <div><b>{m4.hasSpend && m4.shown ? usd(Math.round(m4.ad_spend / m4.shown)) : '–'}</b><small>Ad cost per shown appt</small></div>
        {admin ? <div><b>{usd(d.balance.floatLeft)}</b><small>Ad float left{c.float_monthly ? ` of ${usd(c.float_monthly)}/mo` : ''}</small></div> : <div><b>{m4.leads || '–'}</b><small>Leads, last 4 weeks</small></div>}
      </div>
      <div class="two">
        <section class="setcard rise" style="--i:1">
          <h2>Next setup steps</h2>
          {next.length ? <><p>{Object.keys(d.done).length} of {d.tasks.reduce((n, g) => n + g.items.length, 0)} done.</p>
            <div class="list">{next.map(([k, l]) => <Link key={k} href={`/clients/${id}/onboarding`} class="li link"><span class="tick" /><div class="t"><b>{l}</b></div><Icon name="chevR" class="chev" /></Link>)}</div></>
            : <p style="margin:0">Setup complete. Every onboarding step is done.</p>}
        </section>
        <section class="setcard rise" style="--i:2">
          <h2>GoHighLevel</h2>
          {c.ghl_connected ? <>
            <p>{c.ghl_error ? <span class="chip bad">Last sync failed</span> : <span class="chip ok">Connected</span>} {c.ghl_synced_at ? `Synced ${ago(c.ghl_synced_at)}` : 'Not synced yet'}. Appointments sync every 30 minutes{c.ghl_autobill && admin ? ' and bill automatically' : ''}.</p>
            {c.ghl_error && <div class="error-box">{c.ghl_error}</div>}
            <div class="upnext"><b>{d.upcoming.count}</b><span>upcoming appointment{d.upcoming.count === 1 ? '' : 's'}{d.upcoming.next ? <> · next {new Date(d.upcoming.next).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</> : null}</span></div>
            <button class="btn" onClick={sync} disabled={syncing}>{syncing ? <span class="spinner" /> : <><Icon name="refresh" />Sync now</>}</button>
          </> : <><p>Connect the client's sub-account to pull appointments, show-ups and leads automatically.</p><Link href={`/clients/${id}/details`} class="btn violet"><Icon name="link" />Connect GHL</Link></>}
        </section>
        <section class="setcard rise" style="--i:3">
          <h2>Service area</h2>
          {c.zips.length ? <><p>{c.zips.length} ZIP codes within {c.radius_miles || 30} miles of {c.area_center?.label || 'the base'}.</p><div class="ziplist">{c.zips.slice(0, 24).map(z => <span key={z} class="chip code">{z}</span>)}{c.zips.length > 24 && <span class="chip">+{c.zips.length - 24}</span>}</div>
            <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap"><button class="btn" onClick={() => { navigator.clipboard.writeText(c.zips.join('\n')); toast(`${c.zips.length} ZIPs copied for Meta`); }}><Icon name="copy" />Copy for Meta</button><Link href={`/clients/${id}/area`} class="btn ghost">Edit</Link></div></>
            : <><p>No ZIPs saved yet. Build The 30-Mile Lock from their address.</p><Link href={`/clients/${id}/area`} class="btn violet"><Icon name="target" />Find ZIPs</Link></>}
        </section>
        <section class="setcard rise" style="--i:4">
          <h2>Contact</h2>
          <div class="kv">
            {[['Owner', c.owner], ['Phone', c.phone && <a href={'tel:' + c.phone}>{c.phone}</a>], ['Email', c.email && <a href={'mailto:' + c.email}>{c.email}</a>], ['Website', c.website && <a href={/^https?:/.test(c.website) ? c.website : 'https://' + c.website} target="_blank" rel="noopener noreferrer">{c.website.replace(/^https?:\/\//, '')}</a>], ['Address', [c.address, c.city, c.state, c.zip].filter(Boolean).join(', ')]]
              .map(([k, v]) => <div key={k}><span>{k}</span><b>{v || <em>Not set</em>}</b></div>)}
          </div>
          {c.notes && <p class="notes">{c.notes}</p>}
        </section>
      </div>
    </div>
  );
}

function Onboarding({ d, id, reload }) {
  const [done, setDone] = useState(d.done);
  useEffect(() => setDone(d.done), [d]);
  const total = d.tasks.reduce((n, g) => n + g.items.length, 0), n = Object.keys(done).length;
  const toggle = async k => {
    const on = !done[k];
    const next = { ...done }; if (on) next[k] = { at: Date.now(), by: 'You' }; else delete next[k];
    setDone(next);
    try { const r = await api(`/api/clients/${id}/tasks`, { method: 'POST', body: { key: k, done: on } }); if (r.done === r.total) { toast('Onboarding complete. Client marked active.'); reload(); } }
    catch (e) { toast(e.message, 'bad'); setDone(done); }
  };
  return (
    <div class="setgrid">
      <section class="setcard rise">
        <div style="display:flex;justify-content:space-between;align-items:baseline;gap:10px"><h2>Onboarding</h2><b class="mono">{n}/{total}</b></div>
        <div class="progress"><i style={`width:${n / total * 100}%`} /></div>
        <p style="margin:0">Tick each step as it's done. When everything is ticked the client moves to Active.</p>
      </section>
      {d.tasks.map((g, gi) => (
        <section key={g.group} class="setcard rise" style={`--i:${gi + 1}`}>
          <h2>{g.group}</h2>
          <div class="list" style="margin-top:12px">{g.items.map(([k, l]) => (
            <button key={k} class={'li task' + (done[k] ? ' on' : '')} onClick={() => toggle(k)}>
              <span class="tick">{done[k] && <Icon name="check" />}</span>
              <div class="t"><b>{l}</b>{done[k] && <small>Done {ago(done[k].at)}{done[k].by ? ' by ' + done[k].by : ''}</small>}</div>
            </button>))}
          </div>
        </section>))}
    </div>
  );
}

const KIND_SIGN = { float_paid: 1, ad_spend: -1, fee: 1, credit: -1, payment: -1, adjust: 1 };
function Billing({ d, id, reload }) {
  const b = d.balance, c = d.client;
  const [add, setAdd] = useState(null);
  const del = async e => { if (!confirm('Delete this entry?')) return; await api(`/api/clients/${id}/ledger/${e.id}`, { method: 'DELETE' }); reload(); };
  return (
    <div class="setgrid wide">
      <div class="stats rise" style="margin:0">
        <div><b class={b.owed > 0 ? 'amber' : ''}>{usd(b.owed)}</b><small>Fees owed to you</small></div>
        <div><b>{usd(b.floatLeft)}</b><small>Ad float left</small></div>
        <div><b>{b.charged}</b><small>Appointments charged</small></div>
        <div><b>{usd(d.nextFee)}</b><small>Next appointment fee{c.plan === 'intro' && b.charged < 10 ? ` (${10 - b.charged} intro left)` : ''}</small></div>
      </div>
      <section class="setcard rise" style="--i:1">
        <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:flex-start">
          <div><h2>Ledger</h2><p style="margin:0 0 14px">Shown-Only Billing: a fee is added once each appointment time passes, and credited back if it's marked no-show or cancelled. {c.ghl_connected && c.ghl_autobill ? 'GHL adds these automatically.' : 'Connect GHL to add these automatically.'}</p></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn" onClick={() => setAdd('fee')}><Icon name="plus" />Fee</button>
            <button class="btn" onClick={() => setAdd('payment')}><Icon name="card" />Payment</button>
            <button class="btn" onClick={() => setAdd('float_paid')}><Icon name="plus" />Float</button>
            <button class="btn ghost" onClick={() => setAdd('ad_spend')}>Ad spend</button>
          </div>
        </div>
        {!d.ledger.length ? <div class="empty">No entries yet.</div> : <div class="ledger">{d.ledger.map(e => (
          <div key={e.id} class="lrow">
            <span class={'dot k-' + e.kind} />
            <div class="t"><b>{d.kinds[e.kind]}</b><small>{fmtDate(e.at)}{e.note ? ' · ' + e.note : ''}{e.source === 'ghl' ? ' · from GHL' : e.by_name ? ' · ' + e.by_name : ''}</small></div>
            <b class={'amt ' + (KIND_SIGN[e.kind] < 0 ? 'neg' : '')}>{KIND_SIGN[e.kind] < 0 ? '−' : '+'}{usd(Math.abs(e.amount), 2)}</b>
            <button class="btn ghost icon sm" aria-label="Delete" onClick={() => del(e)}><Icon name="trash" /></button>
          </div>))}</div>}
      </section>
      {add && <LedgerSheet kind={add} kinds={d.kinds} nextFee={d.nextFee} id={id} onClose={() => setAdd(null)} onDone={reload} />}
    </div>
  );
}

function LedgerSheet({ kind: k0, kinds, nextFee, id, onClose, onDone }) {
  const [kind, setKind] = useState(k0), [amount, setAmount] = useState(k0 === 'fee' ? String(nextFee / 100) : ''), [date, setDate] = useState(today()), [note, setNote] = useState(''), [err, setErr] = useState(null);
  const go = async close => { setErr(null); try { await api(`/api/clients/${id}/ledger`, { method: 'POST', body: { kind, amount, date, note } }); close(); onDone(); } catch (e) { setErr(e); } };
  return (
    <Sheet open onClose={onClose} title="Add to ledger" footer={close => <><button class="btn ghost" onClick={close}>Cancel</button><button class="btn primary" onClick={() => go(close)}>Add</button></>}>
      <ErrorBox error={err} />
      <div class="field"><span>Type</span><select class="input" value={kind} onChange={e => { setKind(e.target.value); if (e.target.value === 'fee') setAmount(String(nextFee / 100)); }}>{Object.entries(kinds).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
      <div class="g2">
        <label class="field"><span>Amount (USD)</span><input class="input" inputMode="decimal" value={amount} onInput={e => setAmount(e.target.value.replace(/[^\d.-]/g, ''))} placeholder="147" /></label>
        <label class="field"><span>Date</span><input class="input" type="date" value={date} onInput={e => setDate(e.target.value)} /></label>
      </div>
      <label class="field"><span>Note</span><input class="input" value={note} onInput={e => setNote(e.target.value)} placeholder="Optional" /></label>
    </Sheet>
  );
}

function Performance({ d, id, reload }) {
  const [edit, setEdit] = useState(null);
  const weeks = useMemo(() => {
    const have = new Map(d.metrics.map(m => [m.week, m]));
    const out = []; const start = new Date(monday() + 'T12:00:00Z');
    for (let i = 0; i < 12; i++) { const w = new Date(start - i * 7 * 86400000).toISOString().slice(0, 10); out.push(have.get(w) || { week: w }); }
    return out;
  }, [d.metrics]);
  const max = Math.max(4, ...weeks.map(w => w.booked || 0));
  const all = sumWeeks(d.metrics, 26);
  return (
    <div class="setgrid wide">
      <section class="setcard rise">
        <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap"><div><h2>Booked vs shown</h2><p>Last 12 weeks. {d.client.ghl_connected ? 'Appointments come from GHL. Add ad spend, jobs won and revenue yourself.' : 'Enter numbers per week, or connect GHL to fill them in.'}</p></div>
          <div class="legend"><span><i class="lb" />Booked</span><span><i class="ls" />Shown</span></div></div>
        <div class="chart" role="img" aria-label="Booked and shown appointments per week">
          {weeks.slice().reverse().map(w => (
            <button key={w.week} class="col" onClick={() => setEdit(w)} title={`Week of ${weekLabel(w.week)}: ${w.booked || 0} booked, ${w.shown || 0} shown`}>
              <div class="bars"><i class="lb" style={`height:${(w.booked || 0) / max * 100}%`} /><i class="ls" style={`height:${(w.shown || 0) / max * 100}%`} /></div>
              <small>{weekLabel(w.week)}</small>
            </button>))}
        </div>
      </section>
      <section class="setcard rise" style="--i:1">
        <h2>All time (last 26 weeks)</h2>
        <div class="stats" style="grid-template-columns:repeat(auto-fit,minmax(130px,1fr))">
          <div><b>{all.leads || '–'}</b><small>Leads</small></div>
          <div><b>{all.booked}</b><small>Booked</small></div>
          <div><b>{all.shown}</b><small>Shown · {pct(all.shown, all.booked)}</small></div>
          <div><b>{all.jobs_won || '–'}</b><small>Jobs won · {pct(all.jobs_won, all.shown)}</small></div>
          <div><b>{all.revenue ? usd(all.revenue) : '–'}</b><small>Client revenue{all.revenue && all.ad_spend ? ` · ${(all.revenue / all.ad_spend).toFixed(1)}x ROAS` : ''}</small></div>
        </div>
      </section>
      <section class="setcard rise" style="--i:2">
        <h2>Weekly numbers</h2><p>Tap a week to edit it.</p>
        <div class="wtable">
          <div class="wh"><span>Week</span><span>Leads</span><span>Booked</span><span>Shown</span><span>No-shows</span><span>Spend</span><span>Jobs</span></div>
          {weeks.map(w => <button key={w.week} class="wr" onClick={() => setEdit(w)}><span>{weekLabel(w.week)}</span><span>{w.leads ?? '–'}</span><span>{w.booked ?? '–'}</span><span>{w.shown ?? '–'}</span><span>{w.no_shows ?? '–'}</span><span>{w.ad_spend != null ? usd(w.ad_spend) : '–'}</span><span>{w.jobs_won ?? '–'}</span></button>)}
        </div>
      </section>
      <SeasonCard id={id} />
      {edit && <WeekSheet w={edit} id={id} onClose={() => setEdit(null)} onDone={reload} />}
    </div>
  );
}

function WeekSheet({ w, id, onClose, onDone }) {
  const keys = [['leads', 'Leads'], ['booked', 'Booked'], ['shown', 'Shown'], ['no_shows', 'No-shows'], ['cancelled', 'Cancelled'], ['ad_spend', 'Ad spend ($)'], ['jobs_won', 'Jobs won'], ['revenue', 'Revenue from jobs ($)']];
  const [f, setF] = useState(Object.fromEntries(keys.map(([k]) => [k, w[k] == null ? '' : ['ad_spend', 'revenue'].includes(k) ? String(w[k] / 100) : String(w[k])])));
  const go = async close => { try { await api(`/api/clients/${id}/metrics`, { method: 'PUT', body: { week: w.week, ...f } }); close(); onDone(); } catch (e) { toast(e.message, 'bad'); } };
  return (
    <Sheet open onClose={onClose} title={`Week of ${weekLabel(w.week)}`} sub="GHL overwrites booked, shown, no-shows and cancelled on its next sync if it's connected."
      footer={close => <><button class="btn ghost" onClick={close}>Cancel</button><button class="btn primary" onClick={() => go(close)}>Save</button></>}>
      <div class="g2">{keys.map(([k, l]) => <label key={k} class="field"><span>{l}</span><input class="input" inputMode="decimal" value={f[k]} onInput={e => setF({ ...f, [k]: e.target.value.replace(/[^\d.]/g, '') })} /></label>)}</div>
    </Sheet>
  );
}

function Details({ d, admin, id, patch, reload }) {
  const c = d.client;
  const pick = ['name', 'owner', 'email', 'phone', 'website', 'address', 'city', 'state', 'zip', 'plan', 'start_date', 'notes', 'ghl_location_id', 'ghl_calendar_id'];
  const [f, setF] = useState(() => ({ ...Object.fromEntries(pick.map(k => [k, c[k] ?? ''])), float_monthly: c.float_monthly != null ? String(c.float_monthly / 100) : '' }));
  const [token, setToken] = useState(''), [busy, setBusy] = useState(false), [syncing, setSyncing] = useState(false);
  const set = k => e => setF({ ...f, [k]: e.target.value });
  const save = async () => { setBusy(true); if (await patch({ ...f, ...(admin ? {} : { float_monthly: undefined }) })) toast('Saved'); setBusy(false); };
  const connect = async () => {
    setSyncing(true);
    const ok = await patch({ ghl_location_id: f.ghl_location_id, ghl_calendar_id: f.ghl_calendar_id, ...(token ? { ghl_token: token } : {}) });
    if (ok) { setToken(''); try { const r = await api(`/api/clients/${id}/ghl/sync`, { method: 'POST', body: {} }); toast(`Connected. Pulled ${r.events} appointments.`); } catch (e) { toast(e.message, 'bad', 7000); } reload(); }
    setSyncing(false);
  };
  const remove = async () => { if (!confirm(`Delete ${c.name} and all their billing and performance data? This can't be undone.`)) return; await api('/api/clients/' + id, { method: 'DELETE' }); navigate('/clients'); };
  return (
    <div class="setgrid">
      <section class="setcard rise">
        <h2>Business</h2><p>Used across HQ and for the service-area search.</p>
        <div class="g2">
          <label class="field"><span>Business name</span><input class="input" value={f.name} onInput={set('name')} /></label>
          <label class="field"><span>Owner</span><input class="input" value={f.owner} onInput={set('owner')} /></label>
          <label class="field"><span>Phone</span><input class="input" type="tel" value={f.phone} onInput={set('phone')} /></label>
          <label class="field"><span>Email</span><input class="input" type="email" value={f.email} onInput={set('email')} /></label>
        </div>
        <label class="field"><span>Website</span><input class="input" value={f.website} onInput={set('website')} /></label>
        <label class="field"><span>Street address</span><input class="input" value={f.address} onInput={set('address')} placeholder="1234 Oak St" /></label>
        <div class="g3">
          <label class="field"><span>City</span><input class="input" value={f.city} onInput={set('city')} /></label>
          <label class="field"><span>State</span><input class="input" value={f.state} onInput={set('state')} maxLength={2} placeholder="NC" style="text-transform:uppercase" /></label>
          <label class="field"><span>ZIP</span><input class="input" value={f.zip} onInput={set('zip')} inputMode="numeric" maxLength={5} /></label>
        </div>
        <div class="g2">
          <div class="field"><span>Plan</span><select class="input" value={f.plan} onChange={set('plan')}><option value="intro">Intro: $97 first 10, then $147</option><option value="standard">Standard: $147</option></select></div>
          <label class="field"><span>Start date</span><input class="input" type="date" value={f.start_date} onInput={set('start_date')} /><small>Only appointments from this date are billed.</small></label>
        </div>
        {admin && <label class="field"><span>Monthly ad float (USD)</span><input class="input" inputMode="decimal" value={f.float_monthly} onInput={e => setF({ ...f, float_monthly: e.target.value.replace(/[^\d.]/g, '') })} placeholder="1500" /></label>}
        <label class="field"><span>Notes</span><textarea class="input" rows={4} style="height:auto;padding:12px 14px" value={f.notes} onInput={set('notes')} /></label>
        <button class="btn primary" onClick={save} disabled={busy}>{busy ? <span class="spinner" /> : 'Save details'}</button>
      </section>
      <section class="setcard rise" style="--i:1">
        <h2>GoHighLevel connection</h2>
        <p>{c.ghl_connected ? <><span class="chip ok">Connected</span> {c.ghl_synced_at ? `Last synced ${ago(c.ghl_synced_at)}.` : ''}</> : 'Pulls appointments and show-ups from the client\'s sub-account every 30 minutes.'}</p>
        {c.ghl_error && <div class="error-box">{c.ghl_error}</div>}
        {c.ghl_warn && !c.ghl_error && <div class="warn-box">{c.ghl_warn}</div>}
        <ol class="how">
          <li>In GHL, switch to the client's sub-account → <b>Settings</b> → <b>Private Integrations</b> → <b>Create new integration</b></li>
          <li>Name it <b>Booked &amp; Paid HQ</b>, tick <b>View Calendars</b>, <b>View Calendar Events</b>, <b>View Contacts</b>, <b>View Conversations</b>, <b>View Conversation Messages</b> and <b>View Opportunities</b> → <b>Create</b> → copy the token</li>
          <li>Location ID: <b>Settings</b> → <b>Business Profile</b> → copy <b>Location ID</b> (it's also the code after <b>/location/</b> in the browser address bar)</li>
        </ol>
        <label class="field"><span>Location ID</span><input class="input mono" value={f.ghl_location_id} onInput={set('ghl_location_id')} placeholder="e.g. ve9EPM428h8vShlRW1KT" /></label>
        {admin && <label class="field"><span>Private Integration token</span><input class="input mono" type="password" autocomplete="off" value={token} onInput={e => setToken(e.target.value)} placeholder={c.ghl_connected ? 'Saved. Paste a new one to replace it.' : 'pit-…'} /><small>Stored encrypted. Never shown again.</small></label>}
        <label class="field"><span>Calendar IDs (optional)</span><input class="input mono" value={f.ghl_calendar_id} onInput={set('ghl_calendar_id')} placeholder="Leave blank to use every calendar" /></label>
        {admin && <label class="check" style="margin-bottom:16px"><input type="checkbox" checked={!!c.ghl_autobill} onChange={e => patch({ ghl_autobill: e.target.checked })} />Bill appointments automatically (Shown-Only Billing)</label>}
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn violet" onClick={connect} disabled={syncing || !f.ghl_location_id || (!c.ghl_connected && !token)}>{syncing ? <span class="spinner" /> : <><Icon name="link" />{c.ghl_connected ? 'Save and sync' : 'Connect and sync'}</>}</button>
          {admin && c.ghl_connected && <button class="btn ghost" onClick={() => patch({ ghl_token: null }).then(ok => ok && toast('Disconnected'))}>Disconnect</button>}
        </div>
      </section>
      {admin && <MetaCampaigns c={c} patch={patch} />}
      {admin && <ReportCard c={c} id={id} reload={reload} />}
      {admin && <section class="setcard rise" style="--i:3"><h2>Delete client</h2><p>Removes the client with their billing, performance and setup history.</p><button class="btn danger" onClick={remove}><Icon name="trash" />Delete {c.name}</button></section>}
    </div>
  );
}

// ---------- ZIP Radius Finder ----------
export function ZipPage() {
  return (
    <div class="page-enter">
      <Link href="/clients" class="back"><Icon name="chevR" style="transform:rotate(180deg)" />Client Hub</Link>
      <div class="ph"><div><h1>ZIP Finder</h1><p>Every ZIP inside a radius, ranked by how likely the homeowners are to pay for a deck.</p></div></div>
      <ZipFinder />
    </div>
  );
}

const scoreColor = s => s == null ? '#52525b' : s >= 70 ? '#6ee7b7' : s >= 45 ? '#fbbf24' : '#fb7185';

function ZipLoader({ status, onDone }) {
  const user = useStore(s => s.user);
  const [st, setSt] = useState(status.load), [err, setErr] = useState(null), [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true); setErr(null);
    try {
      let s = await api('/api/zips/load', { method: 'POST', body: { restart: !st || !!st.done } }); setSt(s);
      while (!s.done) { s = await api('/api/zips/load', { method: 'POST', body: {} }); setSt(s); }
      toast(`${s.total.toLocaleString()} ZIP codes loaded`); onDone();
    } catch (e) { setErr(e); }
    setBusy(false);
  };
  return (
    <section class="setcard rise">
      <h2>Load the US ZIP data</h2>
      <p>One-time download from the US Census: every ZIP's location, median household income, median home value and homeownership rate. Takes about a minute.</p>
      {!status.keySet && <>
        <div class="error-box" style="margin-bottom:14px">Needs a free Census API key first.</div>
        <ol class="how">
          <li>Go to <b>api.census.gov/data/key_signup.html</b> → enter <b>Booked &amp; Paid</b> and your email → <b>Request Key</b> → open the email and click the activation link</li>
          <li>Cloudflare → <b>Workers &amp; Pages</b> → <b>hq</b> → <b>Settings</b> → <b>Variables and Secrets</b> → <b>Add</b></li>
          <li>Type <b>Secret</b>, name <b>CENSUS_API_KEY</b>, paste the key → <b>Deploy</b></li>
          <li>Come back here and refresh</li>
        </ol>
      </>}
      <ErrorBox error={err} />
      {st && !st.done && st.total ? <div class="progress"><i style={`width:${st.offset / st.total * 100}%`} /></div> : null}
      {user.role === 'admin' ? <button class="btn violet" onClick={run} disabled={busy || !status.keySet}>{busy ? <><span class="spinner" />{st?.total ? `Loading ${st.offset.toLocaleString()} / ${st.total.toLocaleString()}` : 'Downloading from the Census…'}</> : <><Icon name="drive" />Load ZIP data</>}</button> : <p class="muted">Ask an admin to load it.</p>}
    </section>
  );
}

export function ZipFinder({ client, onSaved }) {
  const status = useAsync(() => api('/api/zips/status'), []);
  const clientsQ = useAsync(() => client ? Promise.resolve(null) : api('/api/clients'), [client?.id]);
  const defaultQuery = client ? ([client.address, client.city, client.state].filter(Boolean).join(', ') + (client.zip ? ' ' + client.zip : '')).trim() || client.zip || '' : '';
  const [query, setQuery] = useState(client?.area_center?.label && !defaultQuery ? client.area_center.label : defaultQuery);
  const [miles, setMiles] = useState(client?.radius_miles || 30);
  const [res, setRes] = useState(null), [sel, setSel] = useState(() => new Set(client?.zips || [])), [busy, setBusy] = useState(false), [err, setErr] = useState(null);
  const [target, setTarget] = useState(client?.id || ''), [saving, setSaving] = useState(false), [topN, setTopN] = useState('saved');
  const mapEl = useRef(), map = useRef(), layer = useRef();

  const search = async (e, opts = {}) => {
    e?.preventDefault(); setBusy(true); setErr(null);
    try {
      const r = await api('/api/zips/search', { method: 'POST', body: { query, miles, ...opts } });
      setRes(r);
      if (!opts.keepSel) { const scored = r.zips.filter(z => z.score != null); setSel(new Set(scored.filter(z => z.score >= 50).map(z => z.zip))); setTopN('50'); }
    } catch (x) { setErr(x); }
    setBusy(false);
  };
  // A client with saved ZIPs opens on their saved area.
  useEffect(() => {
    if (status.data?.count && client?.zips?.length && client.area_center) {
      setQuery(client.area_center.label);
      search(null, { lat: client.area_center.lat, lng: client.area_center.lng, label: client.area_center.label, keepSel: true });
    }
  }, [status.data?.count]);

  useEffect(() => {
    if (!res || !mapEl.current) return;
    if (!map.current) {
      map.current = L.map(mapEl.current, { zoomControl: true, attributionControl: true, scrollWheelZoom: false, preferCanvas: true }).setView([res.center.lat, res.center.lng], 9);
      // OpenStreetMap tiles (no key needed), darkened in CSS to match HQ.
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors', className: 'hq-tiles' }).addTo(map.current);
      map.current.on('focus', () => map.current.scrollWheelZoom.enable());
      map.current.on('blur', () => map.current.scrollWheelZoom.disable());
    }
    layer.current?.remove();
    const g = L.layerGroup().addTo(map.current);
    L.circle([res.center.lat, res.center.lng], { radius: res.miles * 1609.34, color: '#a78bfa', weight: 1.5, fillColor: '#a78bfa', fillOpacity: .05, dashArray: '4 6', interactive: false }).addTo(g);
    L.circleMarker([res.center.lat, res.center.lng], { radius: 6, color: '#fff', weight: 2, fillColor: '#a78bfa', fillOpacity: 1 }).addTo(g).bindTooltip(res.center.label);
    for (const z of res.zips) {
      const on = sel.has(z.zip);
      L.circleMarker([z.lat, z.lng], { radius: on ? 8 : 5, color: scoreColor(z.score), weight: on ? 2 : 1, fillColor: scoreColor(z.score), fillOpacity: on ? .55 : .12, opacity: on ? 1 : .55 })
        .addTo(g).bindTooltip(`<b>${z.zip}</b> · score ${z.score ?? 'n/a'}<br>${usdK(z.home_value)} home · ${usdK(z.income)} income · ${z.owner_pct ?? '–'}% own`, { direction: 'top' })
        .on('click', () => toggle(z.zip));
    }
    layer.current = g;
    if (map.current._hqFit !== res) { map.current.fitBounds(L.latLng(res.center.lat, res.center.lng).toBounds(res.miles * 1609.34 * 2), { padding: [10, 10], animate: false }); map.current._hqFit = res; }
    setTimeout(() => map.current?.invalidateSize(), 50);
  }, [res, sel]);
  useEffect(() => () => { map.current?.remove(); map.current = null; }, []);

  const toggle = zip => setSel(s => { const n = new Set(s); n.has(zip) ? n.delete(zip) : n.add(zip); return n; });
  const pickTop = v => {
    setTopN(v); if (!res) return;
    const scored = res.zips.filter(z => z.score != null);
    setSel(new Set((v === 'all' ? res.zips : v === '50' ? scored.filter(z => z.score >= 50) : scored.slice(0, Number(v))).map(z => z.zip)));
  };
  const picked = res ? res.zips.filter(z => sel.has(z.zip)) : [];
  const copy = () => { navigator.clipboard.writeText(picked.map(z => z.zip).join('\n')); toast(`${picked.length} ZIPs copied. Paste into Meta → Locations → Add locations in bulk.`, 'ok', 5000); };
  const csv = () => {
    const head = 'zip,score,miles,median_home_value,median_household_income,homeownership_pct,population,selected';
    const rows = res.zips.map(z => [z.zip, z.score ?? '', z.dist, z.home_value ?? '', z.income ?? '', z.owner_pct ?? '', z.pop ?? '', sel.has(z.zip) ? 'yes' : 'no'].join(','));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([head + '\n' + rows.join('\n')], { type: 'text/csv' }));
    a.download = `zips-${(client?.name || res.center.label).replace(/[^\w]+/g, '-').slice(0, 40)}-${res.miles}mi.csv`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  const save = async () => {
    if (!target) return toast('Pick a client first', 'bad');
    setSaving(true);
    try {
      await api('/api/clients/' + target, { method: 'PATCH', body: { zips: picked.map(z => z.zip), radius_miles: res.miles, area_center: res.center } });
      toast(`${picked.length} ZIPs saved to ${client?.name || clientsQ.data?.clients.find(c => c.id === target)?.name}`); onSaved?.();
    } catch (e) { toast(e.message, 'bad'); }
    setSaving(false);
  };

  if (status.loading && !status.data) return <div class="empty"><span class="spinner" /></div>;
  if (status.data && !status.data.count) return <ZipLoader status={status.data} onDone={status.reload} />;
  const avg = k => { const v = picked.map(z => z[k]).filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  return (
    <div class="zipf">
      <form class="zipbar setcard" onSubmit={search}>
        <label class="field grow"><span>Business address, city or ZIP</span><input class="input" value={query} onInput={e => setQuery(e.target.value)} placeholder="1234 Oak St, Charlotte, NC or 28202" /></label>
        <label class="field mi"><span>Radius: <b>{miles} miles</b></span><input type="range" min="5" max="60" step="5" value={miles} onInput={e => setMiles(Number(e.target.value))} /></label>
        <button class="btn violet lg" disabled={busy || !query.trim()}>{busy ? <span class="spinner" /> : <><Icon name="target" />Find ZIPs</>}</button>
      </form>
      <ErrorBox error={err} />
      {res && <>
        <div class="zipgrid">
          <div class="mapwrap rise"><div ref={mapEl} class="map" /><div class="mapkey"><span><i style="background:#6ee7b7" />70+</span><span><i style="background:#fbbf24" />45 to 69</span><span><i style="background:#fb7185" />Under 45</span><span><i style="background:#52525b" />No data</span></div></div>
          <div class="ziplist-wrap rise" style="--i:1">
            <div class="ziphead">
              <div><b>{picked.length}</b> of {res.zips.length} ZIPs selected</div>
              <select class="input sm" value={topN} onChange={e => pickTop(e.target.value)} aria-label="Select">
                {topN === 'saved' && <option value="saved">Saved selection</option>}
                <option value="50">Score 50+</option><option value="10">Top 10</option><option value="25">Top 25</option><option value="all">All in radius</option>
              </select>
            </div>
            <div class="ziprows">{res.zips.map(z => (
              <label key={z.zip} class={'zr' + (sel.has(z.zip) ? ' on' : '') + (z.score == null ? ' nodata' : '')}>
                <input type="checkbox" checked={sel.has(z.zip)} onChange={() => toggle(z.zip)} />
                <span class="sc" style={`--c:${scoreColor(z.score)}`}>{z.score ?? '–'}</span>
                <span class="zc mono">{z.zip}</span>
                <span class="zd">{usdK(z.home_value)}<small>home</small></span>
                <span class="zd">{usdK(z.income)}<small>income</small></span>
                <span class="zd hide-xs">{z.owner_pct != null ? Math.round(z.owner_pct) + '%' : '–'}<small>own</small></span>
                <span class="zd dim">{z.dist}<small>mi</small></span>
              </label>))}</div>
          </div>
        </div>
        <div class="zipout setcard rise" style="--i:2">
          <div class="zsum">
            <div><b>{picked.length}</b><small>ZIPs</small></div>
            <div><b>{usdK(avg('home_value'))}</b><small>Avg home value</small></div>
            <div><b>{usdK(avg('income'))}</b><small>Avg income</small></div>
            <div><b>{picked.reduce((n, z) => n + (z.households || 0), 0).toLocaleString()}</b><small>Households</small></div>
          </div>
          <div class="zact">
            <button class="btn primary" onClick={copy} disabled={!picked.length}><Icon name="copy" />Copy for Meta</button>
            <button class="btn" onClick={csv}><Icon name="down" />CSV</button>
            {!client && <select class="input" style="height:40px;width:auto;min-width:160px" value={target} onChange={e => setTarget(e.target.value)} aria-label="Client"><option value="">Save to client…</option>{clientsQ.data?.clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}
            <button class="btn violet" onClick={save} disabled={saving || !picked.length || !target}>{saving ? <span class="spinner" /> : <><Icon name="check" />{client ? 'Save as service area' : 'Save'}</>}</button>
          </div>
          <p class="fine">Score 0 to 100 against the other ZIPs in this radius: 40% median home value, 35% household income, 25% homeownership. ZIPs under 300 people are left unscored. Census ACS {status.data?.load?.acsYear ? `${status.data.load.acsYear - 4}–${status.data.load.acsYear}` : '5-year'} estimates.</p>
        </div>
      </>}
    </div>
  );
}


// ---------- Constraint engine UI ----------
const money = c => c == null ? '–' : '$' + Math.round(c / 100).toLocaleString('en-US');
const fmtStage = st => st.value == null ? '–' : st.unit === '$' ? '$' + Math.round(st.value) : st.unit === 'min' ? (st.value < 60 ? st.value + ' min' : r0(st.value / 60) + ' h') : st.value + '%';
const fmtTarget = st => st.unit === '$' ? '$' + st.target : st.unit === 'min' ? st.target + ' min' : st.target + '%';
const r0 = x => Math.round(x * 10) / 10;

export function ConstraintCard({ id, compact }) {
  const q = useAsync(() => api(`/api/clients/${id}/funnel`), [id]);
  if (q.error) return null;
  if (!q.data) return <section class="ccard rise skeleton" style="height:150px" />;
  return <ConstraintView k={q.data.constraint} missing={q.data.missing} href={`/clients/${id}/funnel`} compact={compact} />;
}

export function ConstraintView({ k, missing = [], href, compact, eyebrow, noAsk, prospect }) {
  const gate = ['tracking', 'capacity', 'budget'].includes(k.key);
  return (
    <section class={'ccard rise k-' + k.key}>
      <div class="cc-top">
        <span class="cc-eyebrow">{eyebrow || (k.key === 'scale' || k.key === 'volume' ? 'No constraint found' : gate ? 'Fix first' : 'The constraint')}</span>
        {href && <Link href={href} class="btn ghost sm">Full funnel<Icon name="chevR" /></Link>}
      </div>
      <h2>{k.title}{k.stage && k.stage.value != null && !gate ? <span class="cc-val"> {fmtStage(k.stage)} <small>vs {fmtTarget(k.stage)} target</small></span> : null}</h2>
      <p class="cc-why">{k.why}</p>
      {(k.extraShown || k.extraJobs || k.extraWinsPct) ? <div class="cc-win">
        {k.extraShown ? <div><b>+{k.extraShown}</b><small>shown appts / month</small></div> : null}
        {k.extraJobs ? <div><b>+{k.extraJobs}</b><small>{prospect ? 'more jobs / month' : 'jobs / month for the client'}</small></div> : null}
        {k.clientRevenue ? <div><b>{money(k.clientRevenue)}</b><small>{prospect ? 'more revenue / month' : 'client revenue / month'}</small></div> : null}
        {k.yourFees ? <div><b>{money(k.yourFees)}</b><small>your fees / month</small></div> : null}
        {k.extraWinsPct ? <div><b>+{k.extraWinsPct}%</b><small>more signed clients</small></div> : null}
      </div> : null}
      {!compact && <ul class="cc-fix">{k.fixes.map(f => <li key={f}><Icon name="check" />{f}</li>)}</ul>}
      {!noAsk && <div class="cc-act">
        {k.sop ? <Link href={`/sops/d/${k.sop.id}`} class="btn violet"><Icon name="book" />Open SOP: {k.sop.title}</Link> : <Link href={`/ask?q=${encodeURIComponent('How do I fix ' + k.title.toLowerCase() + ' for a deck builder client?')}`} class="btn violet"><Icon name="spark" />Ask HQ how to fix it</Link>}
        {missing.length ? <span class="cc-miss">For a sharper diagnosis: {missing.join(' · ')}</span> : null}
      </div>}
    </section>
  );
}

// ---------- Health ----------
export function Ring({ score, level, size = 76 }) {
  const r = size / 2 - 6, c = 2 * Math.PI * r;
  return (
    <svg class={'ring h-' + level} width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`Health ${score} out of 100`}>
      <circle cx={size / 2} cy={size / 2} r={r} class="rt" />
      <circle cx={size / 2} cy={size / 2} r={r} class="rv" style={`stroke-dasharray:${c};stroke-dashoffset:${c * (1 - score / 100)}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      <text x="50%" y="52%" text-anchor="middle" dominant-baseline="middle">{score}</text>
    </svg>
  );
}

function HealthCard({ id }) {
  const q = useAsync(() => api(`/api/clients/${id}/health`), [id]);
  const h = q.data;
  if (!h) return <section class="setcard rise skeleton" style="height:220px" />;
  return (
    <section class="setcard rise" style="--i:1">
      <div style="display:flex;gap:16px;align-items:center;margin-bottom:14px">
        <Ring score={h.score} level={h.level} />
        <div><h2>Health {h.level === 'healthy' ? 'good' : h.level === 'watch' ? 'needs watching' : 'at risk'}</h2>
          <p style="margin:0" class="muted">{h.first90 ? `Day ${h.startedDays} of the first 90, the window that decides whether clients stay.` : 'Early warning for churn, from results, trend, contact, billing and syncs.'}</p></div>
      </div>
      <div class="hparts">{h.parts.map(p => (
        <div key={p.key}><span>{p.label}</span><i><b style={`width:${p.score / p.max * 100}%`} class={p.score >= p.max * 0.75 ? 'ok' : p.score >= p.max * 0.4 ? 'warn' : 'bad'} /></i><small>{p.note}</small></div>))}
      </div>
    </section>
  );
}

function CheckIns({ id }) {
  const q = useAsync(() => api(`/api/clients/${id}/notes`), [id]);
  const [open, setOpen] = useState(false);
  const del = async n => { if (!confirm('Delete this check-in?')) return; await api(`/api/clients/${id}/notes/${n.id}`, { method: 'DELETE' }); q.reload(); };
  const notes = q.data?.notes || [];
  return (
    <section class="setcard rise" style="--i:2">
      <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap">
        <div><h2>Check-ins</h2><p>Log every call or message with the client. Going quiet is the first churn signal.</p></div>
        <button class="btn primary sm" onClick={() => setOpen(true)}><Icon name="plus" />Log a check-in</button>
      </div>
      {!notes.length ? <div class="empty">No check-ins yet.</div> : <div class="notes-list">{notes.slice(0, 8).map(n => (
        <div key={n.id} class="nrow"><span class={'mood m-' + n.mood} title={n.mood} />
          <div class="t"><b>{n.kind === 'call' ? 'Call' : n.kind === 'meeting' ? 'Meeting' : n.kind === 'message' ? 'Message' : 'Note'}<span class="dim"> · {ago(n.at)}{n.by_name ? ' · ' + n.by_name : ''}</span></b>{n.text && <p>{n.text}</p>}</div>
          <button class="btn ghost icon sm" aria-label="Delete" onClick={() => del(n)}><Icon name="trash" /></button></div>))}
      </div>}
      {open && <CheckInSheet id={id} onClose={() => setOpen(false)} onDone={q.reload} />}
    </section>
  );
}

function CheckInSheet({ id, onClose, onDone }) {
  const [kind, setKind] = useState('call'), [mood, setMood] = useState('good'), [text, setText] = useState(''), [date, setDate] = useState(today());
  const go = async close => { try { await api(`/api/clients/${id}/notes`, { method: 'POST', body: { kind, mood, text, date } }); toast('Check-in logged'); close(); onDone(); } catch (e) { toast(e.message, 'bad'); } };
  return (
    <Sheet open onClose={onClose} title="Log a check-in" footer={close => <><button class="btn ghost" onClick={close}>Cancel</button><button class="btn primary" onClick={() => go(close)}>Save</button></>}>
      <div class="field"><span>Type</span><div class="segmented">{[['call', 'Call'], ['message', 'Message'], ['meeting', 'Meeting'], ['note', 'Note']].map(([k, l]) => <button key={k} class={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{l}</button>)}</div></div>
      <div class="field"><span>How did it go?</span><div class="segmented">{[['good', 'Good'], ['ok', 'Neutral'], ['bad', 'Bad']].map(([k, l]) => <button key={k} class={mood === k ? 'on' : ''} onClick={() => setMood(k)}>{l}</button>)}</div></div>
      <label class="field"><span>Notes</span><textarea class="input" rows={4} style="height:auto;padding:12px 14px" value={text} onInput={e => setText(e.target.value)} placeholder="What did they say? Anything to act on?" /></label>
      <label class="field"><span>Date</span><input class="input" type="date" value={date} max={today()} onInput={e => setDate(e.target.value)} /></label>
    </Sheet>
  );
}

// ---------- Weekly brief ----------
function BriefCard({ id, admin }) {
  const q = useAsync(() => api(`/api/clients/${id}/brief`), [id]);
  const [busy, setBusy] = useState(false), [edit, setEdit] = useState(null);
  const b = q.data?.brief;
  const gen = async () => { setBusy(true); try { await api(`/api/clients/${id}/brief`, { method: 'POST', body: {} }); q.reload(); toast('Brief written'); } catch (e) { toast(e.message, 'bad', 6000); } setBusy(false); };
  const save = async () => { await api(`/api/clients/${id}/brief`, { method: 'POST', body: { edit } }); setEdit(null); q.reload(); toast('Saved'); };
  return (
    <section class="setcard rise" style="--i:2">
      <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start">
        <div><h2>Weekly brief</h2><p style="margin:0 0 12px">{b ? `Week of ${weekLabel(b.week)}, written ${ago(b.created_at)}` : 'AI writes the client update and your to-do list from the numbers. Auto-drafted every Monday. Never sent.'}</p></div>
        <button class="btn sm" onClick={gen} disabled={busy}>{busy ? <span class="spinner" /> : <><Icon name="spark" />{b ? 'Rewrite' : 'Write now'}</>}</button>
      </div>
      {b && <>
        {edit != null ? <textarea class="input btext-edit" rows={8} value={edit} onInput={e => setEdit(e.target.value)} /> : <div class="btext">{b.client_text}</div>}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin:12px 0">
          {edit != null ? <><button class="btn primary sm" onClick={save}>Save</button><button class="btn ghost sm" onClick={() => setEdit(null)}>Cancel</button></> :
            <><button class="btn sm" onClick={() => { navigator.clipboard.writeText(b.client_text); toast('Copied'); }}><Icon name="copy" />Copy</button><button class="btn ghost sm" onClick={() => setEdit(b.client_text)}><Icon name="edit" />Edit</button></>}
          {admin && <label class="check" style="font-size:13px;margin-left:auto"><input type="checkbox" checked={!!q.data.onReport} onChange={async e => { await api(`/api/clients/${id}/brief`, { method: 'POST', body: { onReport: e.target.checked } }); q.reload(); }} />Show on report link</label>}
        </div>
        {b.internal?.length > 0 && <><small class="muted">Your actions this week</small><ul class="cc-fix" style="margin:8px 0 0">{b.internal.map(x => <li key={x}><Icon name="check" />{x}</li>)}</ul></>}
      </>}
    </section>
  );
}

// ---------- What-if simulator ----------
export function Simulator({ inputs = {}, targets = {}, fee = 14700, title = 'What-if simulator', sub = 'Drag any stage and watch the month change. Starts from the last 28 days.' }) {
  const start = () => ({
    spend: Math.round((inputs.spend || 150000) / 100), cpl: Math.round(inputs.cpl || targets.cpl || 43),
    book: Math.round(inputs.book != null ? inputs.book * 100 : targets.book || 30), show: Math.round(inputs.show != null ? inputs.show * 100 : targets.show || 85),
    close: Math.round(inputs.close != null ? inputs.close * 100 : targets.close || 27), job: Math.round((inputs.avgJob || 1400000) / 100),
  });
  const [v, setV] = useState(start);
  const base = useMemo(start, [inputs]);
  const calc = x => {
    const leads = x.cpl > 0 ? x.spend / x.cpl : 0, booked = leads * x.book / 100, shown = booked * x.show / 100, jobs = shown * x.close / 100;
    const revenue = jobs * x.job, fees = shown * fee / 100;
    return { leads, booked, shown, jobs, revenue, fees, cps: shown ? (x.spend + fees) / shown : 0, roas: x.spend + fees > 0 ? revenue / (x.spend + fees) : 0 };
  };
  const now = calc(v), was = calc(base);
  const rows = [['spend', 'Monthly ad spend', 0, 10000, 100, '$'], ['cpl', 'Cost per lead', 10, 200, 1, '$'], ['book', 'Lead → booked', 5, 80, 1, '%'], ['show', 'Show rate', 30, 100, 1, '%'], ['close', 'Close rate', 5, 60, 1, '%'], ['job', 'Average job', 2000, 50000, 500, '$']];
  const toTarget = () => setV({ ...v, cpl: targets.cpl || 43, book: targets.book || 30, show: targets.show || 85, close: targets.close || 27 });
  const delta = (a, b, f = x => Math.round(x * 10) / 10) => { const d = a - b; return Math.abs(d) < 0.05 ? null : <em class={d > 0 ? 'pos' : 'neg'}>{d > 0 ? '+' : ''}{f(d)}</em>; };
  const usd0 = x => '$' + Math.round(x).toLocaleString('en-US');
  return (
    <section class="setcard rise sim" style="--i:2">
      <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap">
        <div><h2>{title}</h2><p>{sub}</p></div>
        <div style="display:flex;gap:8px"><button class="btn sm" onClick={toTarget}>All stages to target</button><button class="btn ghost sm" onClick={() => setV(base)}>Reset</button></div>
      </div>
      <div class="simgrid">
        <div class="sliders">{rows.map(([k, l, min, max, step, u]) => (
          <label key={k} class="sl"><span>{l}<b>{u === '$' ? '$' + Number(v[k]).toLocaleString('en-US') : v[k] + '%'}</b></span>
            <input type="range" min={min} max={max} step={step} value={v[k]} onInput={e => setV({ ...v, [k]: Number(e.target.value) })} /></label>))}
        </div>
        <div class="simout">
          <div><small>Leads</small><b>{Math.round(now.leads * 10) / 10}</b>{delta(now.leads, was.leads)}</div>
          <div><small>Booked</small><b>{Math.round(now.booked * 10) / 10}</b>{delta(now.booked, was.booked)}</div>
          <div><small>Shown</small><b>{Math.round(now.shown * 10) / 10}</b>{delta(now.shown, was.shown)}</div>
          <div><small>Jobs won</small><b>{Math.round(now.jobs * 10) / 10}</b>{delta(now.jobs, was.jobs)}</div>
          <div class="wide"><small>Client revenue / month</small><b class="mint">{usd0(now.revenue)}</b>{delta(now.revenue, was.revenue, usd0)}</div>
          <div><small>Return on spend + fees</small><b>{now.roas.toFixed(1)}x</b>{delta(now.roas, was.roas, x => x.toFixed(1) + 'x')}</div>
          <div><small>Cost per shown appt</small><b>{usd0(now.cps)}</b></div>
          <div class="wide"><small>Your fees / month</small><b class="violet">{usd0(now.fees)}</b>{delta(now.fees, was.fees, usd0)}</div>
        </div>
      </div>
    </section>
  );
}

// ---------- Season plan ----------
function SeasonCard({ id }) {
  const q = useAsync(() => api(`/api/clients/${id}/season`), [id]);
  const d = q.data;
  if (!d) return null;
  const max = Math.max(...d.months.map(m => m.index));
  const cur = d.months[0];
  return (
    <section class="setcard rise" style="--i:3">
      <h2>Season plan</h2>
      <p>Ad budget and offer by month, around {money(d.base)} / month average. Curve: {d.source}.</p>
      <div class="season">{d.months.map((m, i) => (
        <div key={m.month} class={'sm' + (i === 0 ? ' now' : '')} title={m.theme}>
          <div class="sb"><i style={`height:${m.index / max * 100}%`} /></div>
          <b>{money(m.budget)}</b><small>{m.label}</small>
        </div>))}
      </div>
      <div class="snow"><span class="chip code">This month</span> Budget <b>{money(cur.budget)}</b> · Offer: <b>{cur.theme}</b></div>
    </section>
  );
}

function Funnel({ c, id }) {
  const q = useAsync(() => api(`/api/clients/${id}/funnel`), [id]);
  const lq = useAsync(() => api(`/api/clients/${id}/leads`), [id]);
  const bq = useAsync(() => api('/api/benchmarks'), []);
  const own = bq.data?.stages || {};
  const [edit, setEdit] = useState(false), [filter, setFilter] = useState('all');
  const d = q.data;
  if (q.error) return <ErrorBox error={q.error} />;
  if (!d) return <div class="empty"><span class="spinner" /></div>;
  const leads = (lq.data?.leads || []).filter(l => filter === 'all' ? true : filter === 'slow' ? (l.touched_at ? (l.touched_at - l.created_at) > 5 * 60000 : true) : filter === 'unbooked' ? !l.booked_at : filter === 'noshow' ? l.appt_status === 'noshow' : filter === 'won' ? l.opp_status === 'won' : true);
  const mins = l => l.touched_at ? Math.max(0, Math.round((l.touched_at - l.created_at) / 60000)) : null;
  return (
    <div class="setgrid wide">
      <ConstraintCard id={id} />
      <section class="setcard rise" style="--i:1">
        <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap">
          <div><h2>Funnel, last 28 days</h2><p>Every stage against its target. Red is far off, amber is close, green is on target.</p></div>
          <button class="btn sm" onClick={() => setEdit(true)}><Icon name="settings" />Targets</button>
        </div>
        {d.warn && <div class="warn-box">{d.warn}</div>}
        <div class="fstrip">{d.stages.map((st, i) => (
          <div key={st.key} class={'fst s-' + st.status + (d.constraint.key === st.key ? ' is-c' : '')} style={`--i:${i}`} title={st.source}>
            <small>{st.label}</small>
            <b>{fmtStage(st)}</b>
            <span class="tg">target {fmtTarget(st)}</span>
            <span class="ct">{st.status === 'nodata' ? 'not enough data' : st.counts}</span>
            {st.key === 'show' && st.gapDays != null && <span class="ct">booked {st.gapDays} days out</span>}
            {own[st.key] && <span class="own">your clients: {st.unit === '$' ? '$' + Math.round(own[st.key].median) : own[st.key].median + (st.unit === 'min' ? ' min' : '%')}</span>}
            {d.constraint.key === st.key && <span class="cflag">Constraint</span>}
          </div>))}
        </div>
        <div class="fflow">
          <span><b>{d.flow.leads}</b> leads</span><Icon name="chevR" /><span><b>{d.flow.shown}</b> shown / mo</span><Icon name="chevR" /><span><b>{d.flow.jobs}</b> jobs / mo</span>
          {d.flow.avgJob ? <><Icon name="chevR" /><span><b>{money(d.flow.jobs * d.flow.avgJob)}</b> client revenue</span></> : null}
          {d.flow.spend ? <span class="dim" style="margin-left:auto">{money(d.flow.spend)} ad spend</span> : null}
        </div>
      </section>
      <Simulator inputs={d.inputs} targets={d.targets} fee={d.inputs?.fee || 14700} />
      {d.ads?.length > 0 && <section class="setcard rise" style="--i:2">
        <h2>Ads, last 7 days</h2><p>Tired = click rate down 20%+ on the week before while people see it 2+ times. Replace those first.</p>
        <div class="adtable">
          <div class="ah"><span>Ad</span><span>Spend</span><span>CTR</span><span>vs last wk</span><span>Freq</span><span>Leads</span><span>CPL</span></div>
          {d.ads.map(a => { const ch = a.ctr_prev ? (a.ctr / a.ctr_prev - 1) * 100 : null; return (
            <div key={a.ad_id} class={'ar' + (a.tired ? ' tired' : '')}>
              <span class="an">{a.name}{a.tired && <span class="chip warn">Tired</span>}</span>
              <span>{money(a.spend)}</span><span>{a.ctr != null ? (a.ctr * 100).toFixed(2) + '%' : '–'}</span>
              <span class={ch == null ? '' : ch < -15 ? 'neg' : ch > 5 ? 'pos' : ''}>{ch == null ? '–' : (ch > 0 ? '+' : '') + Math.round(ch) + '%'}</span>
              <span>{a.frequency ? a.frequency.toFixed(1) : '–'}</span><span>{a.leads || 0}</span><span>{a.leads ? money(a.spend / a.leads) : '–'}</span>
            </div>); })}
        </div>
      </section>}
      <section class="setcard rise" style="--i:3">
        <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap">
          <div><h2>Lead timeline</h2><p>Every lead from GHL: how fast they got a reply, whether they booked, showed and bought.</p></div>
          <div class="segmented filt" style="width:auto">{[['all', 'All'], ['slow', 'Slow reply'], ['unbooked', 'Not booked'], ['noshow', 'No-show'], ['won', 'Won']].map(([k, l]) => <button key={k} class={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}</button>)}</div>
        </div>
        {!lq.data ? <div class="empty"><span class="spinner" /></div> : !leads.length ? <div class="empty">{c.ghl_connected ? 'No leads in this view.' : 'Connect GHL to see every lead here.'}</div> :
          <div class="ltable">
            <div class="lh"><span>Lead</span><span>Came in</span><span>First reply</span><span>Booked</span><span>Appointment</span><span>Outcome</span></div>
            {leads.slice(0, 150).map(l => { const mn = mins(l); return (
              <div key={l.contact_id} class="lr">
                <span class="ln"><b>{l.name}</b><small>{[l.source, l.ad].filter(Boolean).join(' · ') || 'Unknown source'}</small></span>
                <span>{new Date(l.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span>
                <span>{mn == null ? <span class="chip">{l.created_at < Date.now() - 21 * 86400000 ? 'Not tracked' : 'No reply yet'}</span> : <span class={'chip ' + (mn <= 5 ? 'ok' : mn <= 30 ? 'warn' : 'bad')}>{mn < 60 ? mn + ' min' : Math.round(mn / 60) + ' h'}{l.touch_auto ? ' · auto' : ''}</span>}</span>
                <span>{l.booked_at ? <span class="chip ok">Booked</span> : <span class="dim">–</span>}</span>
                <span>{l.appt_at ? new Date(l.appt_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '–'}</span>
                <span>{l.opp_status === 'won' ? <span class="chip ok">Won {l.value ? money(l.value) : ''}</span> : l.appt_status === 'showed' ? <span class="chip">Showed</span> : l.appt_status === 'noshow' ? <span class="chip bad">No-show</span> : l.appt_status === 'cancelled' ? <span class="chip">Cancelled</span> : l.opp_status === 'lost' ? <span class="chip">Lost</span> : <span class="dim">Open</span>}</span>
              </div>); })}
          </div>}
      </section>
      {edit && <TargetsSheet c={c} d={d} id={id} onClose={() => setEdit(false)} onDone={() => { q.reload(); }} />}
    </div>
  );
}

function TargetsSheet({ c, d, id, onClose, onDone }) {
  const keys = [['ctr', 'Ad click rate (%)'], ['cvr', 'Click → lead (%)'], ['cpl', 'Cost per lead ($)'], ['speed', 'Speed to lead (minutes)'], ['book', 'Lead → booked (%)'], ['show', 'Show rate (%)'], ['close', 'Close rate (%)']];
  const [f, setF] = useState({ ...Object.fromEntries(keys.map(([k]) => [k, String(d.targets[k])])), avg_job_value: c.avg_job_value != null ? String(c.avg_job_value / 100) : '', booked_out_weeks: c.booked_out_weeks != null ? String(c.booked_out_weeks) : '' });
  const set = k => e => setF({ ...f, [k]: e.target.value.replace(/[^\d.]/g, '') });
  const go = async close => { try { await api(`/api/clients/${id}/targets`, { method: 'PUT', body: f }); toast('Targets saved'); close(); onDone(); } catch (e) { toast(e.message, 'bad'); } };
  const bq = useAsync(() => api('/api/benchmarks'), []);
  const own = bq.data?.stages || {};
  const useOwn = () => setF({ ...f, ...Object.fromEntries(Object.entries(own).map(([k, v]) => [k, String(v.median)])) });
  return (
    <Sheet open onClose={onClose} title="Targets and client facts" sub="Defaults come from 2026 industry benchmarks. Change any to fit this client."
      footer={close => <><button class="btn ghost" onClick={close}>Cancel</button><button class="btn primary" onClick={() => go(close)}>Save</button></>}>
      <div class="g2">
        <label class="field"><span>Average job value ($)</span><input class="input" inputMode="decimal" value={f.avg_job_value} onInput={set('avg_job_value')} placeholder="14000" /><small>Used until GHL has 2+ won jobs with values.</small></label>
        <label class="field"><span>Weeks booked out</span><input class="input" inputMode="numeric" value={f.booked_out_weeks} onInput={set('booked_out_weeks')} placeholder="3" /><small>6+ makes capacity the constraint.</small></label>
      </div>
      {Object.keys(own).length > 0 && <button class="btn sm" style="margin-bottom:14px" onClick={useOwn}>Use my clients' medians ({Object.keys(own).length} stages)</button>}
      <div class="g2">{keys.map(([k, l]) => <label key={k} class="field"><span>{l}</span><input class="input" inputMode="decimal" value={f[k]} onInput={set(k)} /><small>{d.stages.find(s => s.key === k)?.source}{own[k] ? ` · your clients: ${own[k].median}` : ''}</small></label>)}</div>
    </Sheet>
  );
}
