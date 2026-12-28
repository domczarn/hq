import { useEffect, useRef, useState, useCallback } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { Icon } from './icons.jsx';

// Overlays render at the end of <body> so page animations never trap them.
export const Portal = ({ children }) => createPortal(children, document.body);

// ---------- API ----------
export async function api(path, { method = 'GET', body, signal } = {}) {
  const res = await fetch(path, {
    method, signal, credentials: 'same-origin',
    headers: { 'x-hq': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    const e = new Error(data?.error || `Something went wrong (${res.status}).`);
    e.status = res.status; e.data = data;
    if (res.status === 401 && !path.startsWith('/api/auth') && !path.startsWith('/api/passkey')) store.set({ user: null });
    throw e;
  }
  return data;
}

// ---------- Tiny global store ----------
const subs = new Set();
export const store = {
  state: { user: null, booted: false, library: null, drive: null, toasts: [], palette: false },
  set(patch) { this.state = { ...this.state, ...patch }; subs.forEach(f => f(this.state)); },
};
export function useStore(sel = s => s) {
  const [v, setV] = useState(() => sel(store.state));
  useEffect(() => { const f = s => setV(() => sel(s)); subs.add(f); return () => subs.delete(f); }, []);
  return v;
}

let toastId = 0;
export function toast(text, kind = 'ok', ms = 3200) {
  const id = ++toastId;
  store.set({ toasts: [...store.state.toasts, { id, text, kind }] });
  setTimeout(() => store.set({ toasts: store.state.toasts.filter(t => t.id !== id) }), ms);
}

export async function loadLibrary(force = false) {
  if (store.state.library && !force) return store.state.library;
  const lib = await api('/api/library');
  store.set({ library: lib });
  return lib;
}
export async function loadAlerts() {
  if (!['admin', 'editor'].includes(store.state.user?.role)) return;
  try { store.set({ alerts: (await api('/api/alerts')).alerts }); } catch {}
}
export async function loadDrive() {
  try { store.set({ drive: await api('/api/drive/status') }); } catch {}
}

// ---------- Router ----------
const routeSubs = new Set();
const parse = () => ({ path: location.pathname, hash: decodeURIComponent(location.hash.slice(1)), query: new URLSearchParams(location.search) });
export let route = parse();
const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
let guard = null;
// A transition can be skipped (tab hidden, rotation); that is fine, so swallow its rejections.
const quiet = vt => { vt.ready?.catch(() => {}); vt.finished?.catch(() => {}); vt.updateCallbackDone?.catch(() => {}); };
export function setGuard(fn) { guard = fn; }
export function navigate(to, { replace = false, transition = true } = {}) {
  if (guard && !guard()) return;
  const apply = () => {
    history[replace ? 'replaceState' : 'pushState'](null, '', to);
    route = parse(); routeSubs.forEach(f => f(route));
    if (!route.hash) window.scrollTo({ top: 0 });
  };
  if (transition && document.startViewTransition && !reduce()) quiet(document.startViewTransition(() => new Promise(r => { apply(); setTimeout(r, 30); })));
  else apply();
}
addEventListener('popstate', () => {
  route = parse();
  const go = () => routeSubs.forEach(f => f(route));
  if (document.startViewTransition && !reduce()) quiet(document.startViewTransition(() => new Promise(r => { go(); setTimeout(r, 30); }))); else go();
});
export function useRoute() {
  const [r, setR] = useState(route);
  useEffect(() => { const f = x => setR(x); routeSubs.add(f); return () => routeSubs.delete(f); }, []);
  return r;
}
export function Link({ href, children, ...rest }) {
  const external = /^https?:/.test(href || '');
  const onClick = e => {
    rest.onClick?.(e);
    if (e.defaultPrevented || external || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0 || rest.target) return;
    e.preventDefault(); rest.onNav?.(); navigate(href);
  };
  const { onNav, onClick: _oc, ...pass } = rest;
  return <a href={href} onClick={onClick} {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})} {...pass}>{children}</a>;
}

// ---------- Time ----------
const rtf = new Intl.RelativeTimeFormat('en-GB', { numeric: 'auto' });
export function ago(t) {
  if (!t) return '';
  const ms = typeof t === 'string' ? Date.parse(t) : t;
  const s = (ms - Date.now()) / 1000, a = Math.abs(s);
  if (a < 45) return 'just now';
  if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (a < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  if (a < 86400 * 30) return rtf.format(Math.round(s / 86400), 'day');
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: new Date(ms).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}
export const fmtDate = t => t ? new Date(typeof t === 'string' ? Date.parse(t) : t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
export function dueLabel(due) {
  if (!due) return null;
  const days = Math.round((due - Date.now()) / 86400000);
  if (days < 0) return { text: `Review overdue ${-days}d`, cls: 'bad' };
  if (days <= 14) return { text: `Review in ${days}d`, cls: 'warn' };
  return { text: `Reviewed`, cls: 'ok' };
}
export const initials = s => String(s || '?').split(/[\s@.]+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('');

// ---------- Hooks ----------
export function useAsync(fn, deps) {
  const [st, setSt] = useState({ loading: true, data: null, error: null });
  const reload = useCallback(() => {
    let live = true;
    setSt(s => ({ ...s, loading: true, error: null }));
    fn().then(data => live && setSt({ loading: false, data, error: null }), error => live && setSt({ loading: false, data: null, error }));
    return () => { live = false; };
  }, deps);
  useEffect(reload, [reload]);
  return { ...st, reload };
}
export function useKey(key, fn, deps = []) {
  useEffect(() => {
    const h = e => { if (key(e)) fn(e); };
    addEventListener('keydown', h); return () => removeEventListener('keydown', h);
  }, deps);
}

// ---------- Overlays ----------
export function Sheet({ open, onClose, title, sub, wide, children, footer }) {
  const [closing, setClosing] = useState(false);
  const ref = useRef(), drag = useRef(null);
  const close = () => { setClosing(true); setTimeout(() => { setClosing(false); onClose(); }, 190); };
  useKey(e => e.key === 'Escape' && open, close, [open]);
  useEffect(() => { if (open) { document.body.style.overflow = 'hidden'; return () => { document.body.style.overflow = ''; }; } }, [open]);
  if (!open) return null;
  const down = e => { drag.current = { y: e.clientY, t: Date.now() }; e.currentTarget.setPointerCapture(e.pointerId); };
  const move = e => { if (!drag.current) return; const dy = Math.max(0, e.clientY - drag.current.y); ref.current.style.transform = `translateY(${dy}px)`; ref.current.style.transition = 'none'; };
  const up = e => {
    if (!drag.current) return;
    const dy = e.clientY - drag.current.y, v = dy / (Date.now() - drag.current.t);
    drag.current = null; ref.current.style.transition = 'transform .45s var(--spring)';
    if (dy > 120 || v > .6) close(); else ref.current.style.transform = '';
  };
  return (
    <Portal>
      <div class={'scrim' + (closing ? ' closing' : '')} onClick={close} />
      <div ref={ref} class={'sheet' + (wide ? ' wide' : '') + (closing ? ' closing' : '')} role="dialog" aria-modal="true" aria-label={title}>
        <div class="grip" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
        <button class="btn ghost icon sm sheet-x" onClick={close} aria-label="Close"><Icon name="x" /></button>
        {title && <h2>{title}</h2>}
        {sub && <p class="sub">{sub}</p>}
        {children}
        {footer && <div class="foot">{footer(close)}</div>}
      </div>
    </Portal>
  );
}

export function Menu({ items, align = 'right' }) {
  const [open, setOpen] = useState(false);
  const ref = useRef();
  useEffect(() => {
    if (!open) return;
    const h = e => { if (!ref.current?.contains(e.target)) setOpen(false); };
    setTimeout(() => addEventListener('pointerdown', h));
    return () => removeEventListener('pointerdown', h);
  }, [open]);
  useKey(e => e.key === 'Escape' && open, () => setOpen(false), [open]);
  return (
    <div ref={ref} style="position:relative">
      <button class="btn icon" aria-label="More" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="more" /></button>
      {open && <div class="menu" style={align === 'right' ? 'right:0;top:46px' : 'left:0;top:46px;transform-origin:top left'}>
        {items.filter(Boolean).map((it, i) => it === '-' ? <hr key={i} /> :
          it.href ? <a key={i} href={it.href} target="_blank" rel="noopener noreferrer" onClick={() => setOpen(false)}><Icon name={it.icon} />{it.label}</a> :
          <button key={i} onClick={() => { setOpen(false); it.onClick(); }}><Icon name={it.icon} />{it.label}</button>)}
      </div>}
    </div>
  );
}

export function Toasts() {
  const toasts = useStore(s => s.toasts);
  return <div class="toasts" aria-live="polite">{toasts.map(t => <div key={t.id} class={'toast ' + t.kind}><Icon name={t.kind === 'bad' ? 'alert' : 'check'} />{t.text}</div>)}</div>;
}

export function ErrorBox({ error }) { return error ? <div class="error-box" role="alert">{error.message || String(error)}</div> : null; }

// Drifting constellation, like Stockroom's header.
export function Stars({ density = 46 }) {
  const ref = useRef();
  useEffect(() => {
    const c = ref.current, ctx = c.getContext('2d');
    let w, h, raf, pts;
    const dpr = Math.min(2, devicePixelRatio || 1);
    const size = () => {
      w = c.clientWidth; h = c.clientHeight; c.width = w * dpr; c.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const n = Math.round(density * Math.min(1.6, (w * h) / 300000 + .4));
      pts = Array.from({ length: n }, () => ({ x: Math.random() * w, y: Math.random() * h, vx: (Math.random() - .5) * .12, vy: (Math.random() - .5) * .12, r: Math.random() * 1.3 + .4 }));
    };
    size();
    const still = reduce();
    const draw = () => {
      ctx.clearRect(0, 0, w, h);
      for (const p of pts) { if (!still) { p.x += p.vx; p.y += p.vy; } if (p.x < 0 || p.x > w) p.vx *= -1; if (p.y < 0 || p.y > h) p.vy *= -1; }
      for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
        const a = pts[i], b = pts[j], d = Math.hypot(a.x - b.x, a.y - b.y);
        if (d < 120) { ctx.strokeStyle = `rgba(167,139,250,${(1 - d / 120) * .22})`; ctx.lineWidth = .7; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
      }
      for (const p of pts) { ctx.fillStyle = 'rgba(221,214,254,.75)'; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 7); ctx.fill(); }
      if (!still) raf = requestAnimationFrame(draw);
    };
    draw();
    const ro = new ResizeObserver(() => { size(); if (still) draw(); });
    ro.observe(c);
    const vis = () => { cancelAnimationFrame(raf); if (!document.hidden && !still) raf = requestAnimationFrame(draw); };
    document.addEventListener('visibilitychange', vis);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); document.removeEventListener('visibilitychange', vis); };
  }, []);
  return <canvas ref={ref} class="stars" aria-hidden="true" />;
}

export function Logo({ sm, size }) { return <div class={'logo' + (sm ? ' sm' : '')} style={size ? { width: size, height: size } : null} aria-hidden="true"><img src="/logo.png?v=2" alt="" decoding="async" /></div>; }

// Pointer-follow glow for tiles.
export function glow(e) {
  const r = e.currentTarget.getBoundingClientRect();
  e.currentTarget.style.setProperty('--mx', `${e.clientX - r.left}px`);
  e.currentTarget.style.setProperty('--my', `${e.clientY - r.top}px`);
}

export function deviceAuthLabel() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad/.test(ua)) return { name: 'Face ID', icon: 'face' };
  if (/Macintosh/.test(ua)) return { name: 'Touch ID', icon: 'fingerprint' };
  if (/Android/.test(ua)) return { name: 'fingerprint', icon: 'fingerprint' };
  if (/Windows/.test(ua)) return { name: 'Windows Hello', icon: 'face' };
  return { name: 'passkey', icon: 'key' };
}
export async function platformAuthAvailable() {
  try { return !!window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); } catch { return false; }
}

// ---------- Phone apps ----------
export const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
// Try the app; if nothing takes over within a moment, fall back to the website.
export function openApp(app, web) {
  let left = false;
  const hide = () => { if (document.hidden) left = true; };
  document.addEventListener('visibilitychange', hide);
  addEventListener('pagehide', hide);
  location.href = app;
  setTimeout(() => {
    document.removeEventListener('visibilitychange', hide); removeEventListener('pagehide', hide);
    // Safari blocks pop-ups opened from a timer, so the fallback opens in this tab.
    if (!left && !document.hidden && web) location.href = web;
  }, 1600);
}
