import { useEffect, useState } from 'preact/hooks';
import { startAuthentication, startRegistration, browserSupportsWebAuthnAutofill } from '@simplewebauthn/browser';
import { api, store, navigate, Stars, Logo, ErrorBox, deviceAuthLabel, platformAuthAvailable, Sheet, toast, route } from '../core.jsx';
import { Icon } from '../icons.jsx';

async function boot() {
  const s = await api('/api/auth/state');
  store.set({ user: s.user, setup: s.setup, passkeys: s.passkeys, booted: true });
  return s;
}
export { boot };

function Brand() {
  return <div class="brandmark"><Logo /><div><small>Booked &amp; Paid</small><strong>Headquarters</strong></div></div>;
}

export async function passkeySignIn({ autofill = false } = {}) {
  const { options, challengeId } = await api('/api/passkey/login/options', { method: 'POST', body: {} });
  const response = await startAuthentication({ optionsJSON: options, useBrowserAutofill: autofill });
  await api('/api/passkey/login/verify', { method: 'POST', body: { challengeId, response } });
  await boot();
}

export function Login() {
  const [email, setEmail] = useState(''), [password, setPassword] = useState('');
  const [busy, setBusy] = useState(null), [error, setError] = useState(null), [platform, setPlatform] = useState(false);
  const dev = deviceAuthLabel();
  useEffect(() => {
    platformAuthAvailable().then(setPlatform);
    // Passkeys also appear in the email field's autofill on supported browsers.
    browserSupportsWebAuthnAutofill().then(ok => { if (ok) passkeySignIn({ autofill: true }).then(done, () => {}); });
  }, []);
  const done = () => navigate(route.query.get('next') || '/', { replace: true });
  const submit = async e => {
    e.preventDefault(); setBusy('pw'); setError(null);
    try { await api('/api/auth/login', { method: 'POST', body: { email, password } }); await boot(); sessionStorage.setItem('hq_offer_pk', '1'); done(); }
    catch (err) { setError(err); setBusy(null); }
  };
  const face = async () => {
    setBusy('pk'); setError(null);
    try { await passkeySignIn(); done(); }
    catch (err) { setBusy(null); if (err.name !== 'NotAllowedError' && err.name !== 'AbortError') setError(err); }
  };
  return (
    <div class="auth">
      <Stars />
      <form class="auth-card" onSubmit={submit}>
        <Brand />
        <div><h1>Welcome back</h1><p class="lead">Sign in to run the business from one place.</p></div>
        <ErrorBox error={error} />
        {platform && <button type="button" class={'faceid' + (busy === 'pk' ? ' busy' : '')} onClick={face} disabled={!!busy}>
          <Icon name={dev.icon} />Sign in with {dev.name}
        </button>}
        {platform && <div class="or">or use your password</div>}
        <div>
          <label class="field"><span>Email</span>
            <input class="input" type="email" autocomplete="username webauthn" required value={email} onInput={e => setEmail(e.target.value)} placeholder="you@bookednpaid.com" /></label>
          <label class="field"><span>Password</span>
            <input class="input" type="password" autocomplete="current-password" required value={password} onInput={e => setPassword(e.target.value)} placeholder="••••••••••" /></label>
          <button class="btn primary lg block" disabled={!!busy}>{busy === 'pw' ? <span class="spinner" /> : 'Sign in'}</button>
        </div>
        <p class="auth-foot"><Icon name="lock" size={12} /> Private to the Booked &amp; Paid team</p>
      </form>
    </div>
  );
}

export function Setup() {
  const [f, setF] = useState({ key: '', name: '', email: '', password: '' });
  const [busy, setBusy] = useState(false), [error, setError] = useState(null);
  const set = k => e => setF({ ...f, [k]: e.target.value });
  const submit = async e => {
    e.preventDefault(); setBusy(true); setError(null);
    try { await api('/api/auth/setup', { method: 'POST', body: f }); await boot(); sessionStorage.setItem('hq_offer_pk', '1'); navigate('/settings/drive', { replace: true }); }
    catch (err) { setError(err); setBusy(false); }
  };
  return (
    <div class="auth"><Stars />
      <form class="auth-card" onSubmit={submit}>
        <Brand />
        <div><h1>Set up HQ</h1><p class="lead">Create the owner account. You only do this once.</p></div>
        <ErrorBox error={error} />
        <div>
          <label class="field"><span>Setup key</span><input class="input" type="password" required value={f.key} onInput={set('key')} autocomplete="off" /><small>The SETUP_KEY you saved in Cloudflare.</small></label>
          <label class="field"><span>Your name</span><input class="input" required value={f.name} onInput={set('name')} autocomplete="name" placeholder="Dom" /></label>
          <label class="field"><span>Email</span><input class="input" type="email" required value={f.email} onInput={set('email')} autocomplete="username" /></label>
          <label class="field"><span>Password</span><input class="input" type="password" required minLength={10} value={f.password} onInput={set('password')} autocomplete="new-password" /><small>At least 10 characters.</small></label>
          <button class="btn primary lg block" disabled={busy}>{busy ? <span class="spinner" /> : 'Create owner account'}</button>
        </div>
      </form>
    </div>
  );
}

export function Join() {
  const t = route.hash;
  const [info, setInfo] = useState(null), [error, setError] = useState(null), [busy, setBusy] = useState(false);
  const [name, setName] = useState(''), [password, setPassword] = useState('');
  useEffect(() => { api('/api/auth/invite-info', { method: 'POST', body: { token: t } }).then(setInfo, setError); }, []);
  const submit = async e => {
    e.preventDefault(); setBusy(true); setError(null);
    try { await api('/api/auth/join', { method: 'POST', body: { token: t, name, password } }); await boot(); sessionStorage.setItem('hq_offer_pk', '1'); navigate('/', { replace: true }); }
    catch (err) { setError(err); setBusy(false); }
  };
  const reset = info?.kind === 'reset';
  return (
    <div class="auth"><Stars />
      <form class="auth-card" onSubmit={submit}>
        <Brand />
        <div><h1>{reset ? 'Set a new password' : 'Join Booked & Paid HQ'}</h1><p class="lead">{info ? info.email : 'Checking your link…'}</p></div>
        <ErrorBox error={error} />
        {info && <div>
          {!reset && <label class="field"><span>Your name</span><input class="input" required value={name} onInput={e => setName(e.target.value)} autocomplete="name" /></label>}
          <label class="field"><span>{reset ? 'New password' : 'Choose a password'}</span><input class="input" type="password" required minLength={10} value={password} onInput={e => setPassword(e.target.value)} autocomplete="new-password" /><small>At least 10 characters.</small></label>
          <button class="btn primary lg block" disabled={busy}>{busy ? <span class="spinner" /> : reset ? 'Save and sign in' : 'Create my account'}</button>
        </div>}
      </form>
    </div>
  );
}

export async function addPasskey() {
  const dev = deviceAuthLabel();
  const { options, challengeId } = await api('/api/passkey/register/options', { method: 'POST', body: {} });
  const response = await startRegistration({ optionsJSON: options });
  const name = `${dev.name} on ${/iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : /Android/.test(navigator.userAgent) ? 'Android' : /Mac/.test(navigator.userAgent) ? 'Mac' : /Windows/.test(navigator.userAgent) ? 'Windows' : 'this device'}`;
  await api('/api/passkey/register/verify', { method: 'POST', body: { challengeId, response, name } });
  store.set({ passkeys: (store.state.passkeys || 0) + 1 });
}

// After a password sign-in on a phone or laptop with Face ID / Touch ID, offer to switch it on.
export function FaceIdOffer() {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false);
  const dev = deviceAuthLabel();
  useEffect(() => {
    if (sessionStorage.getItem('hq_offer_pk') !== '1' || localStorage.getItem('hq_pk_skip') === '1') return;
    sessionStorage.removeItem('hq_offer_pk');
    if (store.state.passkeys > 0 && !/iPhone|iPad|Android/.test(navigator.userAgent)) return;
    platformAuthAvailable().then(ok => ok && setTimeout(() => setOpen(true), 700));
  }, []);
  const on = async close => {
    setBusy(true);
    try { await addPasskey(); toast(`${dev.name} is on. Next time, just look at your phone.`); close(); }
    catch (e) { if (e.name !== 'NotAllowedError') toast(e.message, 'bad', 5000); setBusy(false); }
  };
  return (
    <Sheet open={open} onClose={() => setOpen(false)} title={`Sign in with ${dev.name}?`} sub={`Skip the password next time on this device. Your ${dev.name} data never leaves the device.`}
      footer={close => <>
        <button class="btn ghost" onClick={() => { localStorage.setItem('hq_pk_skip', '1'); close(); }}>Not now</button>
        <button class="btn violet" disabled={busy} onClick={() => on(close)}>{busy ? <span class="spinner" /> : <><Icon name={dev.icon} />Turn on {dev.name}</>}</button>
      </>}>
      <div style="display:grid;place-items:center;padding:10px 0 4px"><div class="faceid" style="width:auto;margin:0;padding:22px 30px;pointer-events:none"><Icon name={dev.icon} /></div></div>
    </Sheet>
  );
}
