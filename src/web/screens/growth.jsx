// Prospect audit (sales tool), public audit page and Booked & Paid's own sales pipeline.
import { useEffect, useState } from 'preact/hooks';
import { api, useAsync, Link, navigate, ago, fmtDate, Sheet, ErrorBox, toast, Logo } from '../core.jsx';
import { Icon } from '../icons.jsx';
import { ConstraintView, Simulator } from './clients.jsx';

const money = c => c == null ? '–' : '$' + Math.round(c / 100).toLocaleString('en-US');
const usdK = n => n == null ? '–' : n >= 1e6 ? '$' + (n / 1e6).toFixed(2).replace(/\.?0+$/, '') + 'M' : '$' + Math.round(n / 1000) + 'k';
const fmtStage = st => st.value == null ? '–' : st.unit === '$' ? '$' + Math.round(st.value) : st.unit === 'min' ? (st.value < 60 ? st.value + ' min' : Math.round(st.value / 6) / 10 + ' h') : st.value + '%';
const fmtTarget = st => st.unit === '$' ? '$' + st.target : st.unit === 'min' ? st.target + ' min' : st.target + '%';

function Stages({ stages, ckey }) {
  return (
    <div class="fstrip">{stages.filter(s => s.status !== 'nodata').map((st, i) => (
      <div key={st.key} class={'fst s-' + st.status + (ckey === st.key ? ' is-c' : '')} style={`--i:${i}`}>
        <small>{st.label}</small><b>{fmtStage(st)}</b><span class="tg">target {fmtTarget(st)}</span>
        {ckey === st.key && <span class="cflag">Constraint</span>}
      </div>))}
    </div>
  );
}

// ---------- Prospect audit ----------
const BLANK = { name: '', owner: '', address: '', miles: '30', leads_mo: '', spend_mo: '', reply_mins: '', book_pct: '', show_pct: '', close_pct: '', avg_job: '' };

export function Audit({ id }) {
  const list = useAsync(() => api('/api/audits'), []);
  const [f, setF] = useState(BLANK), [res, setRes] = useState(null), [busy, setBusy] = useState(false), [err, setErr] = useState(null), [auditId, setAuditId] = useState(id || null), [tok, setTok] = useState(null), [clientId, setClientId] = useState(null);
  useEffect(() => {
    if (!id) return;
    api('/api/audits/' + id).then(a => { setF({ ...BLANK, ...a.inputs }); setRes({ result: a.result, zips: a.zips }); setTok(a.token); setClientId(a.client_id); setAuditId(a.id); }, setErr);
  }, [id]);
  const set = k => e => setF({ ...f, [k]: e.target.value });
  const run = async e => {
    e?.preventDefault(); setBusy(true); setErr(null);
    try { const r = await api('/api/audits', { method: 'POST', body: { ...f, id: auditId } }); setRes(r); setAuditId(r.id); list.reload(); if (!id) history.replaceState(null, '', '/audit/' + r.id); }
    catch (x) { setErr(x); }
    setBusy(false);
  };
  const share = async () => { const r = await api(`/api/audits/${auditId}/share`, { method: 'POST', body: {} }); setTok(r.token); const url = `${location.origin}/a/${r.token}`; navigator.clipboard.writeText(url); toast('Audit link copied. Send it before the call.', 'ok', 4500); };
  const prospect = async () => { const r = await api(`/api/audits/${auditId}/prospect`, { method: 'POST', body: {} }); setClientId(r.client_id); toast('Added to the Client Hub as a prospect'); };
  const n = (k, l, ph, unit) => <label class="field"><span>{l}</span><div class="unit">{unit === '$' && <i>$</i>}<input class="input" inputMode="decimal" value={f[k]} onInput={set(k)} placeholder={ph} />{unit && unit !== '$' && <i class="r">{unit}</i>}</div></label>;
  const r = res?.result, z = res?.zips;
  return (
    <div class="page-enter">
      <Link href="/clients" class="back"><Icon name="chevR" style="transform:rotate(180deg)" />Client Hub</Link>
      <div class="ph"><div><h1>Prospect audit</h1><p>Their rough numbers in, their constraint and the money they're leaving on the table out. Run it before or during the discovery call.</p></div>
        {auditId && <div class="actions"><button class="btn" onClick={() => { setF(BLANK); setRes(null); setAuditId(null); setTok(null); setClientId(null); history.replaceState(null, '', '/audit'); }}><Icon name="plus" />New audit</button></div>}</div>
      <div class="auditgrid">
        <form class="setcard rise" onSubmit={run}>
          <h2>The prospect</h2><p>Ask these on the call. Leave anything they don't know blank.</p>
          <ErrorBox error={err} />
          <div class="g2">
            <label class="field"><span>Business</span><input class="input" value={f.name} onInput={set('name')} placeholder="Summit Decks" required /></label>
            <label class="field"><span>Owner</span><input class="input" value={f.owner} onInput={set('owner')} placeholder="Gary" /></label>
          </div>
          <div class="g2">
            <label class="field"><span>Address, city or ZIP</span><input class="input" value={f.address} onInput={set('address')} placeholder="Charlotte, NC" /></label>
            {n('miles', 'Service radius', '30', 'mi')}
          </div>
          <div class="g2">{n('leads_mo', 'Leads a month', '40')}{n('spend_mo', 'Ad spend a month', '2500', '$')}</div>
          <div class="g2">{n('reply_mins', 'Typical first reply', '60', 'min')}{n('book_pct', 'Leads that book', '20', '%')}</div>
          <div class="g2">{n('show_pct', 'Booked that show up', '70', '%')}{n('close_pct', 'Shown that buy', '25', '%')}</div>
          {n('avg_job', 'Average job value', '15000', '$')}
          <button class="btn violet lg block" disabled={busy || !f.name.trim()}>{busy ? <span class="spinner" /> : <><Icon name="spark" />{res ? 'Update audit' : 'Run audit'}</>}</button>
        </form>
        <div class="auditout">
          {!r ? <div class="setcard rise empty" style="padding:60px 20px"><Icon name="target" /><p>Fill in what you know and run the audit. You get their constraint, what fixing it is worth, and the best ZIP codes in their area.</p></div> : <>
            <ConstraintView k={r.constraint} eyebrow={`${f.name}'s constraint`} noAsk />
            <section class="setcard rise" style="--i:1">
              <h2>Their funnel</h2>
              <Stages stages={r.stages} ckey={r.constraint.key} />
              <div class="compare">
                <div><small>Now</small><b>{r.flow.shown}</b><span>shown appts / mo</span><b>{r.flow.jobs}</b><span>jobs / mo</span>{r.current?.revenue != null && <><b>{money(r.current.revenue)}</b><span>revenue / mo</span></>}</div>
                <Icon name="chevR" />
                <div class="bm"><small>At benchmark, same spend</small><b>{r.benchmark.shown}</b><span>shown appts / mo</span><b>{r.benchmark.jobs}</b><span>jobs / mo</span>{r.benchmark.revenue != null && <><b>{money(r.benchmark.revenue)}</b><span>revenue / mo</span></>}</div>
              </div>
              <p class="fine" style="margin-top:10px">Benchmark: $43 per lead, 30% book, 85% show, 27% close (2026 home improvement data). A scenario, not a promise.</p>
            </section>
            {z && !z.error && <section class="setcard rise" style="--i:2">
              <h2>Their best ZIP codes</h2>
              <p>{z.total} ZIPs within {z.miles} miles of {z.center?.label}. Top 15 average {usdK(z.avgHome)} homes, {usdK(z.avgIncome)} income, {z.households.toLocaleString()} households.</p>
              <div class="ziplist">{z.top.map(x => <span key={x.zip} class="chip code" title={`Score ${x.score} · ${usdK(x.home_value)} home`}>{x.zip}</span>)}</div>
            </section>}
            {z?.error && <div class="warn-box">ZIPs: {z.error}</div>}
            <Simulator inputs={{ spend: (Number(f.spend_mo) || 0) * 100, cpl: r.inputs.cpl, book: r.inputs.book, show: r.inputs.show, close: r.inputs.close, avgJob: r.inputs.avgJob }} targets={r.targets} title="Show them the maths" sub="Drag on the call: what their month looks like when each stage is fixed." />
            <div class="auditact rise">
              <button class="btn primary" onClick={share}><Icon name="link" />{tok ? 'Copy audit link' : 'Share audit link'}</button>
              {tok && <a class="btn" href={`/a/${tok}`} target="_blank" rel="noopener"><Icon name="ext" />Open</a>}
              {clientId ? <Link href={'/clients/' + clientId} class="btn"><Icon name="users" />Open in Client Hub</Link> : <button class="btn" onClick={prospect}><Icon name="plus" />Add as prospect</button>}
            </div>
          </>}
        </div>
      </div>
      {list.data?.audits.length > 0 && <>
        <div class="section-title"><h2><Icon name="history" />Past audits</h2></div>
        <div class="card"><div class="rows">{list.data.audits.map(a => (
          <Link key={a.id} href={'/audit/' + a.id} class="row"><span class="fi"><Icon name="target" /></span>
            <span class="t"><b>{a.name}</b><small>{a.constraint ? 'Constraint: ' + a.constraint : ''}{a.extraJobs ? ` · +${a.extraJobs} jobs/mo if fixed` : ''} · {ago(a.created_at)}</small></span>
            <span class="meta">{a.token && <span class="chip">Shared</span>}{a.client_id && <span class="chip ok">Prospect</span>}</span><Icon name="chevR" class="chev" /></Link>))}
        </div></div>
      </>}
    </div>
  );
}

export function PublicAudit({ token }) {
  const q = useAsync(() => api('/api/audit/' + token), [token]);
  const d = q.data;
  if (q.error) return <div class="report"><div class="rhead"><Logo /></div><div class="empty" style="padding:60px 0"><h2>Audit unavailable</h2><p>{q.error.message}</p></div></div>;
  if (!d) return <div class="report"><div class="empty" style="padding:120px 0"><span class="spinner" /></div></div>;
  const gain = d.benchmark.jobs - d.flow.jobs;
  return (
    <div class="report page-enter">
      <div class="rhead"><Logo /><div><small>Booked &amp; Paid</small><b>Growth audit</b></div><span class="chip" style="margin-left:auto">{fmtDate(d.created_at)}</span></div>
      <h1>{d.name}</h1>
      <p class="muted">Where your leads are leaking, and what fixing it is worth.</p>
      <div style="margin-top:22px"><ConstraintView k={d.constraint} eyebrow="Your biggest constraint" noAsk prospect /></div>
      <h2 class="rsec">Your funnel today</h2>
      <section class="setcard" style="margin-top:12px"><Stages stages={d.stages} ckey={d.constraint.key} /></section>
      <h2 class="rsec">Today vs benchmark</h2>
      <div class="stats">
        <div><b>{d.flow.shown}</b><small>Shown appointments / month today</small></div>
        <div><b class="mint">{d.benchmark.shown}</b><small>At benchmark, same ad spend</small></div>
        <div><b>{d.flow.jobs}</b><small>Jobs / month today</small></div>
        <div><b class="mint">{gain > 0 ? '+' + Math.round(gain * 10) / 10 : d.benchmark.jobs}</b><small>{gain > 0 ? 'More jobs a month at benchmark' : 'Jobs at benchmark'}</small></div>
      </div>
      {d.benchmark.revenue != null && d.current?.revenue != null && <div class="stats" style="grid-template-columns:1fr 1fr"><div><b>{money(d.current.revenue)}</b><small>Revenue / month today</small></div><div><b class="mint">{money(d.benchmark.revenue)}</b><small>At benchmark</small></div></div>}
      {d.zips && <>
        <h2 class="rsec">Your best areas</h2>
        <section class="setcard" style="margin-top:12px">
          <p style="margin:0 0 12px">{d.zips.total} ZIP codes within {d.zips.miles} miles. The top ones average {usdK(d.zips.avgHome)} homes and {usdK(d.zips.avgIncome)} household income.</p>
          <div class="ziptable">{d.zips.top.map(z => <div key={z.zip}><b class="mono">{z.zip}</b><span>{usdK(z.home_value)} home</span><span>{usdK(z.income)} income</span><span>{z.dist} mi</span></div>)}</div>
        </section>
      </>}
      <section class="setcard rcta"><h2>Only pay for appointments that show up</h2><p>No retainer. No setup fee. We run the ads, book the appointments and remind homeowners until they turn up. You pay per shown appointment.</p></section>
      <p class="fine" style="margin:22px 0 40px">Benchmarks: WordStream 2026 (Meta home improvement), MIT/InsideSales lead response study, Siro 2026 close rates. Scenarios are estimates, not guarantees.</p>
    </div>
  );
}

// ---------- Pipeline ----------
const STAGE_LABEL = { lead: 'Lead', contacted: 'Replied', booked: 'Call booked', held: 'Call held', proposal: 'Proposal', won: 'Signed', lost: 'Lost' };
const NEXT = { lead: 'contacted', contacted: 'booked', booked: 'held', held: 'proposal', proposal: 'won' };

export function Pipeline() {
  const q = useAsync(() => api('/api/pipeline'), []);
  const [edit, setEdit] = useState(null), [adding, setAdding] = useState(false), [showLost, setShowLost] = useState(false);
  const d = q.data;
  const move = async (deal, stage) => { try { await api('/api/pipeline/' + deal.id, { method: 'PATCH', body: { stage } }); q.reload(); } catch (e) { toast(e.message, 'bad'); } };
  if (q.error) return <div class="page-enter"><ErrorBox error={q.error} /></div>;
  const st = d?.stats;
  const cols = d ? d.stages.filter(s => s !== 'lost' || showLost) : [];
  return (
    <div class="page-enter">
      <div class="ph"><div><h1>Pipeline</h1><p>Booked &amp; Paid's own sales, run through the same constraint engine. Goal: 8 clients.</p></div>
        <div class="actions"><Link href="/audit" class="btn"><Icon name="spark" />Prospect audit</Link><button class="btn primary" onClick={() => setAdding(true)}><Icon name="plus" />New prospect</button></div></div>
      {!d ? <div class="empty"><span class="spinner" /></div> : <>
        <div class="stats rise">
          <div><b>{st.active}<span class="of"> / 8</span></b><small>Active clients</small></div>
          <div><b>{st.goal.winsPerMonth}</b><small>Signings / month to hit 8 in 3 months</small></div>
          <div><b>{st.goal.callsPerMonth}</b><small>Discovery calls / month that takes</small></div>
          <div><b>{st.goal.prospectsPerMonth}</b><small>New prospects / month ({st.goal.leadToWin}% lead to signed)</small></div>
        </div>
        {st.constraint && <div style="margin:14px 0"><ConstraintView k={st.constraint} eyebrow="Your sales constraint" noAsk /></div>}
        <section class="setcard rise" style="margin-bottom:14px">
          <h2>Your sales funnel, last 90 days</h2>
          <p>Targets are HQ defaults for an agency selling to contractors.</p>
          <Stages stages={st.stages.map(s => ({ ...s, status: s.status }))} ckey={st.constraint?.key} />
          {st.stages.every(s => s.status === 'nodata') && <div class="empty">Add prospects and move them through the stages. Rates show once there are a few at each step.</div>}
        </section>
        <div style="display:flex;justify-content:flex-end;margin-bottom:8px"><label class="check" style="font-size:13px"><input type="checkbox" checked={showLost} onChange={e => setShowLost(e.target.checked)} />Show lost</label></div>
        <div class="board">{cols.map(s => {
          const deals = d.deals.filter(x => x.stage === s);
          return (
            <div key={s} class={'bcol c-' + s}>
              <div class="bh"><b>{STAGE_LABEL[s]}</b><span>{deals.length}</span></div>
              {deals.map(x => (
                <div key={x.id} class="deal" onClick={() => setEdit(x)}>
                  <b>{x.company || x.name}</b><small>{x.company ? x.name : ''}{x.source ? (x.company ? ' · ' : '') + x.source : ''}</small>
                  {x.next_at && <small class={x.next_at < Date.now() ? 'over' : ''}>Next: {fmtDate(x.next_at)}</small>}
                  <div class="dact" onClick={e => e.stopPropagation()}>
                    {NEXT[s] && <button class="btn sm" onClick={() => move(x, NEXT[s])}>{STAGE_LABEL[NEXT[s]]}<Icon name="chevR" /></button>}
                    {s === 'won' && !x.client_id && <button class="btn sm violet" onClick={async () => { const r = await api('/api/pipeline/' + x.id, { method: 'PATCH', body: { makeClient: true } }); toast('Client created'); navigate('/clients/' + r.client_id + '/onboarding'); }}>Create client</button>}
                    {s === 'won' && x.client_id && <Link class="btn sm" href={'/clients/' + x.client_id}>Open client</Link>}
                  </div>
                </div>))}
              {!deals.length && <div class="bempty">Empty</div>}
            </div>);
        })}</div>
      </>}
      {(adding || edit) && <DealSheet deal={edit} onClose={() => { setAdding(false); setEdit(null); }} onDone={q.reload} />}
    </div>
  );
}

function DealSheet({ deal, onClose, onDone }) {
  const [f, setF] = useState(() => ({ name: deal?.name || '', company: deal?.company || '', phone: deal?.phone || '', email: deal?.email || '', source: deal?.source || '', stage: deal?.stage || 'lead', value: deal?.value != null ? String(deal.value / 100) : '', notes: deal?.notes || '', lost_reason: deal?.lost_reason || '', next_at: deal?.next_at ? new Date(deal.next_at).toISOString().slice(0, 10) : '' }));
  const set = k => e => setF({ ...f, [k]: e.target.value });
  const go = async close => {
    try { if (deal) await api('/api/pipeline/' + deal.id, { method: 'PATCH', body: f }); else await api('/api/pipeline', { method: 'POST', body: f }); close(); onDone(); }
    catch (e) { toast(e.message, 'bad'); }
  };
  const del = async close => { if (!confirm('Delete this prospect?')) return; await api('/api/pipeline/' + deal.id, { method: 'DELETE' }); close(); onDone(); };
  return (
    <Sheet open onClose={onClose} title={deal ? deal.company || deal.name : 'New prospect'}
      footer={close => <>{deal && <button class="btn danger" style="margin-right:auto" onClick={() => del(close)}><Icon name="trash" /></button>}<button class="btn ghost" onClick={close}>Cancel</button><button class="btn primary" onClick={() => go(close)} disabled={!f.name.trim()}>Save</button></>}>
      <div class="g2">
        <label class="field"><span>Name</span><input class="input" value={f.name} onInput={set('name')} placeholder="Gary Smith" /></label>
        <label class="field"><span>Company</span><input class="input" value={f.company} onInput={set('company')} placeholder="Summit Decks" /></label>
        <label class="field"><span>Phone</span><input class="input" type="tel" value={f.phone} onInput={set('phone')} /></label>
        <label class="field"><span>Email</span><input class="input" type="email" value={f.email} onInput={set('email')} /></label>
        <label class="field"><span>Source</span><input class="input" value={f.source} onInput={set('source')} placeholder="Cold email, referral, Facebook group" /></label>
        <div class="field"><span>Stage</span><select class="input" value={f.stage} onChange={set('stage')}>{Object.entries(STAGE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <label class="field"><span>Expected monthly fees ($)</span><input class="input" inputMode="decimal" value={f.value} onInput={set('value')} placeholder="600" /></label>
        <label class="field"><span>Next follow-up</span><input class="input" type="date" value={f.next_at} onInput={set('next_at')} /></label>
      </div>
      {f.stage === 'lost' && <label class="field"><span>Why lost</span><input class="input" value={f.lost_reason} onInput={set('lost_reason')} placeholder="Price, timing, went with another agency…" /></label>}
      <label class="field"><span>Notes</span><textarea class="input" rows={3} style="height:auto;padding:12px 14px" value={f.notes} onInput={set('notes')} /></label>
    </Sheet>
  );
}
