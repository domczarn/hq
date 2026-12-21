import { useEffect, useRef, useState } from 'preact/hooks';
import { api, store, useStore, navigate, useRoute, Link, Logo, initials, ago, useKey } from '../core.jsx';
import { Icon, mimeIcon, mimeClass } from '../icons.jsx';

const NAV = [
  { href: '/', icon: 'home', label: 'Home', match: p => p === '/' },
  { href: '/sops', icon: 'book', label: 'SOP Library', short: 'SOPs', match: p => p.startsWith('/sops') },
  { href: '/ask', icon: 'spark', label: 'Ask HQ', short: 'Ask', match: p => p.startsWith('/ask') },
  { href: '/clients', icon: 'users', label: 'Client Hub', short: 'Clients', match: p => p.startsWith('/clients') || p === '/zips', hub: true },
  { href: '/setter', icon: 'mic', label: 'Setter', match: p => p.startsWith('/setter'), hub: true, noTab: 'always' },
  { href: '/pipeline', icon: 'route', label: 'Pipeline', match: p => p.startsWith('/pipeline') || p.startsWith('/audit'), adminOnly: true, noTab: 'always' },
  { href: '/activity', icon: 'pulse', label: 'Activity', match: p => p.startsWith('/activity'), noTab: 'hub' },
  { href: '/settings', icon: 'settings', label: 'Settings', match: p => p.startsWith('/settings') },
];

export function SyncPill() {
  const d = useStore(s => s.drive);
  if (!d) return null;
  let cls = '', text = 'Drive synced ' + (d.lastSync ? ago(d.lastSync) : '');
  if (!d.connected) { cls = 'off'; text = 'Drive not connected'; }
  else if (d.broken) { cls = 'bad'; text = 'Reconnect Drive'; }
  else if (d.scanning || d.pending > 0) { cls = 'busy'; text = d.scanning ? 'Importing from Drive…' : `Syncing ${d.pending}…`; }
  return <Link href="/settings/drive" class={'syncpill ' + cls}><i />{text}</Link>;
}

export function Shell({ children }) {
  const r = useRoute();
  const user = useStore(s => s.user);
  const hub = ['admin', 'editor'].includes(user?.role);
  const alertCount = useStore(s => (s.alerts || []).length);
  const nav = NAV.filter(n => (!n.hub || hub) && (!n.adminOnly || user?.role === 'admin')), tabs = nav.filter(n => n.noTab !== 'always' && !(n.noTab === 'hub' && hub));
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => { const f = () => setScrolled(scrollY > 4); addEventListener('scroll', f, { passive: true }); return () => removeEventListener('scroll', f); }, []);
  useKey(e => (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k', e => { e.preventDefault(); store.set({ palette: !store.state.palette }); });
  useKey(e => e.key === '/' && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName) && !document.activeElement?.isContentEditable, e => { e.preventDefault(); store.set({ palette: true }); });
  return (
    <div class="shell">
      <aside class="side">
        <Link href="/" class="brandmark" style="text-decoration:none"><Logo sm /><div><small>Booked &amp; Paid</small><strong>Headquarters</strong></div></Link>
        <nav class="nav">
          {nav.map(n => <Link key={n.href} href={n.href} class={n.match(r.path) ? 'on' : ''}>{n.match(r.path) && <span class="pill" />}<Icon name={n.icon} />{n.label}{n.hub && alertCount > 0 && <span class="nbadge">{alertCount}</span>}</Link>)}
        </nav>
        <div class="side-foot">
          <Link href="/settings/profile" class="me"><span class="avatar">{initials(user?.name || user?.email)}</span><div><b>{user?.name || user?.email}</b><small>{user?.role}</small></div></Link>
        </div>
      </aside>
      <div class="main">
        <header class={'topbar' + (scrolled ? ' scrolled' : '')}>
          <Link href="/" class="hide-d" style="text-decoration:none" aria-label="Home"><Logo sm /></Link>
          <div class="grow"><button class="searchbtn" onClick={() => store.set({ palette: true })}><Icon name="search" /><span>Search SOPs or ask HQ…</span><span class="kbd">⌘K</span></button></div>
          <span class="hide-m"><SyncPill /></span>
        </header>
        <main class="content">{children}</main>
      </div>
      <nav class="tabbar" aria-label="Main">
        {tabs.map(n => <Link key={n.href} href={n.href} class={n.match(r.path) ? 'on' : ''}>{n.match(r.path) && <span class="pill" />}<Icon name={n.icon} />{n.short || n.label}{n.hub && alertCount > 0 && <span class="tdot" />}</Link>)}
      </nav>
      <Palette />
    </div>
  );
}

const highlight = s => {
  const esc = String(s || '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  return esc.replace(/\u0001/g, '<mark>').replace(/\u0002/g, '</mark>');
};

function Palette() {
  const open = useStore(s => s.palette);
  const [q, setQ] = useState(''), [res, setRes] = useState([]), [sel, setSel] = useState(0), [loading, setLoading] = useState(false), [closing, setClosing] = useState(false);
  const input = useRef(), list = useRef(), timer = useRef(), ctl = useRef();
  const role = useStore(s => s.user?.role);
  const close = () => { setClosing(true); setTimeout(() => { setClosing(false); store.set({ palette: false }); setQ(''); setRes([]); }, 140); };
  useEffect(() => { if (open) setTimeout(() => input.current?.focus(), 20); }, [open]);
  useEffect(() => {
    clearTimeout(timer.current); ctl.current?.abort();
    if (q.trim().length < 2) { setRes([]); setLoading(false); return; }
    setLoading(true);
    timer.current = setTimeout(async () => {
      ctl.current = new AbortController();
      try { const d = await api('/api/search?q=' + encodeURIComponent(q), { signal: ctl.current.signal }); setRes(d.results); setSel(0); } catch {}
      setLoading(false);
    }, 130);
  }, [q]);
  if (!open) return null;

  const actions = [];
  if (q.trim()) actions.push({ kind: 'ask', title: `Ask HQ: "${q.trim()}"`, sub: 'AI answer from your SOPs, with sources', go: () => navigate('/ask?q=' + encodeURIComponent(q.trim())) });
  const quick = q.trim() ? [] : [
    { kind: 'nav', icon: 'book', title: 'Open SOP Library', go: () => navigate('/sops') },
    { kind: 'nav', icon: 'spark', title: 'Ask HQ', go: () => navigate('/ask') },
    ...(role !== 'viewer' ? [{ kind: 'nav', icon: 'plus', title: 'New SOP', go: () => navigate('/sops?new=1') }] : []),
    { kind: 'nav', icon: 'pulse', title: 'Activity', go: () => navigate('/activity') },
    { kind: 'nav', icon: 'settings', title: 'Settings', go: () => navigate('/settings') },
  ];
  const docs = res.map(r => ({ kind: 'doc', r, go: () => navigate(`/sops/d/${r.id}${r.matches[0]?.anchor ? '#' + r.matches[0].anchor : ''}`) }));
  const items = [...actions, ...docs, ...quick];
  const pick = it => { close(); setTimeout(it.go, 60); };
  const onKey = e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel(s => Math.min(items.length - 1, s + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(s => Math.max(0, s - 1)); }
    else if (e.key === 'Enter' && items[sel]) { e.preventDefault(); pick(items[sel]); }
    else if (e.key === 'Tab' && q.trim()) { e.preventDefault(); pick(actions[0]); }
    else if (e.key === 'Escape') close();
  };
  setTimeout(() => list.current?.querySelector('.sel')?.scrollIntoView({ block: 'nearest' }));
  let i = -1;
  return (
    <>
      <div class={'scrim' + (closing ? ' closing' : '')} onClick={close} />
      <div class={'palette' + (closing ? ' closing' : '')} role="dialog" aria-label="Search">
        <div class="pin">{loading ? <span class="spinner" style="color:var(--violet)" /> : <Icon name="search" />}
          <input ref={input} value={q} onInput={e => setQ(e.target.value)} onKeyDown={onKey} placeholder="Search SOPs, codes, steps… or ask a question" aria-label="Search" />
          <button class="btn ghost sm hide-d" onClick={close}>Cancel</button>
        </div>
        <div class="res" ref={list}>
          {actions.map(a => { i++; const n = i; return <button key="ask" class={'it' + (sel === n ? ' sel' : '')} onMouseMove={() => setSel(n)} onClick={() => pick(a)}><span class="fi ai"><Icon name="spark" /></span><span class="t"><b>{a.title}</b><small>{a.sub} · <span class="kbd">Tab</span></small></span></button>; })}
          {docs.length > 0 && <div class="grp">SOPs</div>}
          {docs.map(d => { i++; const n = i, r = d.r, m = r.matches[0]; return (
            <button key={r.id} class={'it' + (sel === n ? ' sel' : '')} onMouseMove={() => setSel(n)} onClick={() => pick(d)}>
              <span class={'fi ' + mimeClass(r.mime)}><Icon name={mimeIcon(r.mime)} /></span>
              <span class="t"><b>{r.title}{r.code && <span class="chip code">{r.code}</span>}</b>
                <small>{r.crumbs.join(' › ')}{m?.heading ? ' › ' + m.heading : ''}</small>
                {m?.snippet && <span class="snip" dangerouslySetInnerHTML={{ __html: highlight(m.snippet) }} />}</span>
            </button>); })}
          {q.trim().length >= 2 && !loading && !docs.length && <div class="empty">No SOP matches that. Press Tab to ask HQ instead.</div>}
          {quick.length > 0 && <div class="grp">Go to</div>}
          {quick.map(a => { i++; const n = i; return <button key={a.title} class={'it' + (sel === n ? ' sel' : '')} onMouseMove={() => setSel(n)} onClick={() => pick(a)}><span class="fi"><Icon name={a.icon} /></span><span class="t"><b>{a.title}</b></span></button>; })}
        </div>
        <div class="foot"><span><span class="kbd">↑↓</span> move</span><span><span class="kbd">↵</span> open</span><span><span class="kbd">Tab</span> ask HQ</span><span><span class="kbd">esc</span> close</span></div>
      </div>
    </>
  );
}
