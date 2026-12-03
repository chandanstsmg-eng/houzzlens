import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, queryClient } from '../api.ts';
import { navigate } from '../ui.tsx';
import { BRAND, TAGLINE, Logo } from '../brand.tsx';
import { Icon } from '../icons.tsx';
import type { Bootstrap } from '../../../shared/types.ts';

const refreshBoot = () => queryClient.invalidateQueries({ queryKey: ['boot'] });

function Brand({ msg, shop }: { msg: string; shop?: { name: string; addr: string } | null }) {
  return (
    <div className="login-l">
      <div className="in">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><Logo size={34} onDark /><h1>{BRAND}</h1></div>
        <div style={{ marginTop: '18vh' }}>
          <p className="lede">Bills, stock and the day’s cash, all at the counter.</p>
          <p>{msg}</p>
        </div>
      </div>
      {shop && <div className="shop"><b>{shop.name}</b>{shop.addr}</div>}
    </div>
  );
}

/** Maker's credit, shown under every sign-in screen. */
function MadeBy() {
  return (
    <a className="madeby" href="https://dhishaai.com" target="_blank" rel="noopener noreferrer" aria-label="A product by Dhishaai">
      <span>A product by</span><img src="/dhishaai.png" alt="Dhishaai" width={136} height={40} />
    </a>
  );
}

function Password({ id, label, value, onChange, auto }: { id: string; label: string; value: string; onChange: (v: string) => void; auto: string }) {
  const [show, setShow] = useState(false);
  return (
    <label className="fld"><span>{label}</span>
      <span className="pw"><input className="inp" id={id} type={show ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)} autoComplete={auto} required maxLength={200} />
        <button type="button" className="linkbtn" onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</button></span>
    </label>
  );
}

function useSubmit(fn: () => Promise<void>) {
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (busy) return;
    setBusy(true); setErr('');
    try { await fn(); } catch (x) { setErr(x instanceof Error ? x.message : 'Something went wrong.'); } finally { setBusy(false); }
  };
  return { busy, err, submit, setErr };
}

export function SetupScreen() {
  const [f, setF] = useState({ shop: '', name: '', pin: '', password: '', confirm: '' });
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const s = useSubmit(async () => {
    if (!/^\d{4}$/.test(f.pin)) throw new Error('The PIN must be 4 digits.');
    if (f.password.length < 8) throw new Error('The owner password must be at least 8 characters.');
    if (f.password !== f.confirm) throw new Error('The two passwords do not match.');
    await api('POST', '/api/setup', { shop: f.shop, name: f.name, pin: f.pin, password: f.password, counter: 'Main counter' });
    navigate('/products', true);
    await refreshBoot();
  });
  return (
    <div className="login">
      <Brand msg={TAGLINE} />
      <div className="login-r">
        <form className="login-box" onSubmit={s.submit}>
          <h2>Set up your shop</h2>
          <p className="muted">This takes a minute. You can change everything later.</p>
          <div className="stack" style={{ marginTop: 14 }}>
            <label className="fld"><span>Shop name</span><input className="inp" id="su-shop" value={f.shop} onChange={(e) => set('shop')(e.target.value)} required maxLength={60} autoFocus /></label>
            <label className="fld"><span>Owner name</span><input className="inp" id="su-name" value={f.name} onChange={(e) => set('name')(e.target.value)} required maxLength={30} /></label>
            <label className="fld"><span>Owner PIN, 4 digits (to unlock the counter every day)</span><input className="inp" id="su-pin" value={f.pin} onChange={(e) => set('pin')(e.target.value.replace(/\D/g, ''))} required inputMode="numeric" maxLength={4} autoComplete="off" /></label>
            <Password id="su-pw" label="Owner password, 8 or more characters (to connect a new counter)" value={f.password} onChange={set('password')} auto="new-password" />
            <Password id="su-pw2" label="Type the password again" value={f.confirm} onChange={set('confirm')} auto="new-password" />
            <div className="form-err" role="alert">{s.err}</div>
            <button className="btn pri big" type="submit" disabled={s.busy}>{s.busy ? <span className="spin sm" /> : 'Create shop'}</button>
          </div>
        </form>
        <MadeBy />
      </div>
    </div>
  );
}

/** On a platform server: which shop is this browser for? Asked once; the shop code comes from HouzzLens. */
export function CompanyScreen() {
  const [code, setCode] = useState('');
  const s = useSubmit(async () => {
    await api('POST', '/api/company/select', { code: code.trim() });
    await refreshBoot();
  });
  return (
    <div className="login">
      <Brand msg={TAGLINE} />
      <div className="login-r">
        <form className="login-box" onSubmit={s.submit}>
          <h2>Open your shop</h2>
          <p className="muted">Enter the shop code you got when HouzzLens was set up for your shop. This is asked only once on each computer.</p>
          <div className="stack" style={{ marginTop: 14 }}>
            <label className="fld"><span>Shop code</span><input className="inp" id="co-code" value={code} onChange={(e) => setCode(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))} required maxLength={30} autoFocus autoCapitalize="none" autoComplete="organization" spellCheck={false} placeholder="for example sri-balaji" /></label>
            <div className="form-err" role="alert">{s.err}</div>
            <button className="btn pri big" type="submit" disabled={s.busy}>{s.busy ? <span className="spin sm" /> : 'Continue'}</button>
          </div>
        </form>
        <MadeBy />
      </div>
    </div>
  );
}

/** Lets a counter that was set up for the wrong shop start again. */
export function SwitchShop() {
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" className="linkbtn small" disabled={busy} style={{ marginTop: 12 }} onClick={async () => {
      setBusy(true);
      try { await api('POST', '/api/company/leave'); } finally { setBusy(false); await refreshBoot(); }
    }}>Not your shop? Use a different shop code</button>
  );
}

/** The shop's account is paused or closed by the platform. */
export function BlockedScreen({ boot }: { boot: Bootstrap }) {
  const b = boot.blocked!;
  return (
    <div className="login">
      <Brand msg={TAGLINE} shop={boot.shop} />
      <div className="login-r">
        <div className="login-box">
          <h2>{b.status === 'suspended' ? 'This shop is paused' : 'This shop is closed'}</h2>
          <p className="muted">{b.message}</p>
          {(b.support.phone || b.support.email) && (
            <p style={{ marginTop: 12 }}>Support: {b.support.phone && <a href={`tel:${b.support.phone}`}>{b.support.phone}</a>}{b.support.phone && b.support.email && ' · '}{b.support.email && <a href={`mailto:${b.support.email}`}>{b.support.email}</a>}</p>
          )}
          <button className="btn" type="button" style={{ marginTop: 14 }} onClick={() => refreshBoot()}>Check again</button>
          <div><SwitchShop /></div>
        </div>
        <MadeBy />
      </div>
    </div>
  );
}

export function ConnectScreen({ shop, platform }: { shop: { name: string; addr: string }; platform?: boolean }) {
  const [pw, setPw] = useState(''), [name, setName] = useState('');
  const s = useSubmit(async () => {
    await api('POST', '/api/counter/connect', { password: pw, counter: name.trim() });
    await refreshBoot();
  });
  return (
    <div className="login">
      <Brand msg={TAGLINE} shop={shop} />
      <div className="login-r">
        <form className="login-box" onSubmit={s.submit}>
          <h2>Connect this counter</h2>
          <p className="muted">The owner does this once on each computer or tablet used at the shop. After that, staff sign in with their PIN.</p>
          <div className="stack" style={{ marginTop: 14 }}>
            <Password id="cn-pw" label="Owner password" value={pw} onChange={setPw} auto="current-password" />
            <label className="fld"><span>Name for this counter (optional)</span><input className="inp" id="cn-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Front counter, Owner laptop…" /></label>
            <div className="form-err" role="alert">{s.err}</div>
            <button className="btn pri big" type="submit" disabled={s.busy}>{s.busy ? <span className="spin sm" /> : 'Connect counter'}</button>
            {platform && <SwitchShop />}
          </div>
        </form>
        <MadeBy />
      </div>
    </div>
  );
}

export function PinScreen({ boot }: { boot: Bootstrap }) {
  const [sel, setSel] = useState<string | null>(boot.staff.length === 1 ? boot.staff[0].id : null);
  const [pin, setPin] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(false), [shake, setShake] = useState(0);
  const person = boot.staff.find((p) => p.id === sel);

  const press = (k: string) => {
    if (busy) return;
    setErr('');
    if (k === 'back') return setPin((p) => p.slice(0, -1));
    setPin((p) => (p.length >= 4 ? p : p + k));
  };
  useEffect(() => {
    if (pin.length !== 4 || !sel) return;
    setBusy(true);
    api<{ me: { role: string } }>('POST', '/api/login', { staffId: sel, pin })
      .then((r) => { navigate(r.me.role === 'owner' ? '/dashboard' : '/billing', true); return refreshBoot(); })
      .catch((e) => { setErr(e.message); setPin(''); setShake((n) => n + 1); setBusy(false); });
  }, [pin, sel]);
  useEffect(() => {
    if (!sel) return;
    const key = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') press('back');
      else if (e.key === 'Escape') { setSel(null); setPin(''); setErr(''); }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  });

  let right: ReactNode;
  if (!person) {
    right = <>
      <h2>Who is at the counter?</h2>
      <p className="muted" style={{ margin: '6px 0 0' }}>Pick your name, then enter your 4-digit PIN.</p>
      <div className="people">
        {boot.staff.map((p) => (
          <button key={p.id} type="button" onClick={() => { setSel(p.id); setPin(''); setErr(''); }}>
            <span className="av" aria-hidden="true" style={p.role === 'owner' ? undefined : { background: 'var(--line2)', color: 'var(--ink2)' }}>{p.name.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase()}</span>
            <span className="nm">{p.name}<span className="small muted" style={{ display: 'block', fontWeight: 400 }}>{p.role === 'owner' ? 'Owner' : 'Cashier'}</span></span>
            <Icon name="arrow" size={16} />
          </button>
        ))}
      </div>
    </>;
  } else {
    right = <>
      <h2>Enter your PIN</h2>
      <p className="muted" style={{ margin: '6px 0 0' }}>Signing in as <b style={{ color: 'var(--ink)' }}>{person.name}</b></p>
      <div className={'dots' + (shake ? ' shake' : '')} key={shake} aria-label={`${pin.length} of 4 digits entered`}>{[0, 1, 2, 3].map((i) => <i key={i} className={i < pin.length ? 'on' : ''} />)}</div>
      <div className="small" style={{ minHeight: 20, color: 'var(--bad)' }} role="alert">{busy ? <span className="spin sm" /> : err}</div>
      <div className="pad3">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((n) => <button key={n} type="button" onClick={() => press(n)}>{n}</button>)}
        {boot.staff.length > 1 ? <button type="button" className="txt" onClick={() => { setSel(null); setPin(''); setErr(''); }}>Not you?</button> : <span />}
        <button type="button" onClick={() => press('0')}>0</button>
        <button type="button" className="txt" aria-label="Delete last digit" onClick={() => press('back')}>Delete</button>
      </div>
      <p className="note" style={{ marginTop: 12 }}>You can also type the PIN on the keyboard.</p>
    </>;
  }
  return (
    <div className="login">
      <Brand msg={TAGLINE} shop={boot.shop} />
      <div className="login-r"><div className="login-box">{right}</div><MadeBy /></div>
    </div>
  );
}
