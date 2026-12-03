/* The platform console at /platform: for the people who run HouzzLens, not for shops. */
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { navigate, useRoute, Toasts, toastErr } from '../ui.tsx';
import { queryClient } from '../api.ts';
import { BRAND, Logo } from '../brand.tsx';
import { Icon, type IconName } from '../icons.tsx';
import { useMe, papi, type PAdmin } from './papi.ts';
import { Overview } from './Overview.tsx';
import { Companies, NewCompany } from './Companies.tsx';
import { CompanyPage } from './Company.tsx';
import { Billing } from './Billing.tsx';
import { Plans } from './Plans.tsx';
import { Audit } from './Audit.tsx';
import { Settings } from './Settings.tsx';
import { Account } from './Account.tsx';
import './platform.css';

type Page = { path: string; label: string; icon: IconName };
const PAGES: Page[] = [
  { path: '/platform', label: 'Overview', icon: 'dashboard' },
  { path: '/platform/companies', label: 'Companies', icon: 'shop' },
  { path: '/platform/billing', label: 'Billing', icon: 'expenses' },
  { path: '/platform/plans', label: 'Plans', icon: 'products' },
  { path: '/platform/audit', label: 'Audit log', icon: 'bills' },
  { path: '/platform/settings', label: 'Settings', icon: 'reports' },
  { path: '/platform/account', label: 'Account', icon: 'lock' },
];

export function PlatformApp() {
  const me = useMe();
  const path = useRoute();
  useEffect(() => { document.title = `${BRAND} platform`; }, []);
  useEffect(() => {
    if (me.data === null && path !== '/platform/login') navigate('/platform/login', true);
    if (me.data && path === '/platform/login') navigate('/platform', true);
  }, [me.data, path]);
  let body: ReactNode;
  if (me.isPending) body = <div className="boot"><span className="spin" />Opening the console…</div>;
  else if (me.isError) body = <div className="boot"><p>{me.error.message}</p><button className="btn" onClick={() => me.refetch()}>Try again</button></div>;
  else if (!me.data) body = <Login />;
  else body = <Shell me={me.data} path={path} />;
  return <>{body}<Toasts /></>;
}

function Login() {
  const [f, setF] = useState({ email: '', password: '', code: '' });
  const [step, setStep] = useState<'pw' | 'code'>('pw');
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try {
      const r = await papi<{ needCode?: boolean; admin?: PAdmin }>('POST', '/api/platform/login', { email: f.email, password: f.password, code: step === 'code' ? f.code : undefined });
      if (r.needCode) { setStep('code'); setBusy(false); return; }
      queryClient.setQueryData(['pme'], r.admin);
      navigate('/platform', true);
    } catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  return (
    <div className="login">
      <div className="login-l">
        <div className="in">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><Logo size={34} onDark /><h1>{BRAND} platform</h1></div>
          <div style={{ marginTop: '18vh' }}>
            <p className="lede">Every customer company, in one place.</p>
            <p>Plans, renewals, payments and support for every shop on {BRAND}.</p>
          </div>
        </div>
      </div>
      <div className="login-r">
        <form className="login-box" onSubmit={submit}>
          <h2>{step === 'pw' ? 'Platform sign-in' : 'Authenticator code'}</h2>
          <p className="muted">{step === 'pw'
            ? <>For {BRAND}’s own administrators. Shop owners and staff sign in on the shop’s own screen at <a href="/">/</a>.</>
            : 'Open the authenticator app on your phone and type the 6-digit code shown for HouzzLens Platform.'}</p>
          <div className="stack" style={{ marginTop: 14 }}>
            {step === 'pw' ? <>
              <label className="fld"><span>E-mail</span><input className="inp" type="email" autoComplete="username" required autoFocus value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
              <label className="fld"><span>Password</span><input className="inp" type="password" autoComplete="current-password" required value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></label>
            </> : (
              <label className="fld"><span>Authenticator code</span><input className="inp" inputMode="numeric" autoComplete="one-time-code" required autoFocus maxLength={6} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.replace(/\D/g, '') })} /></label>
            )}
            <div className="form-err" role="alert">{err}</div>
            <button className="btn pri big" type="submit" disabled={busy}>{busy ? <span className="spin sm" /> : step === 'pw' ? 'Sign in' : 'Verify'}</button>
            {step === 'code' && <button className="linkbtn" type="button" onClick={() => { setStep('pw'); setF({ ...f, code: '' }); setErr(''); }}>Use a different account</button>}
          </div>
        </form>
      </div>
    </div>
  );
}

function route(path: string): ReactNode {
  if (path === '/platform' || path === '/platform/') return <Overview />;
  if (path === '/platform/companies') return <Companies />;
  if (path === '/platform/companies/new') return <NewCompany />;
  const m = /^\/platform\/companies\/([^/]+)$/.exec(path);
  if (m) return <CompanyPage id={decodeURIComponent(m[1])} key={m[1]} />;
  if (path === '/platform/billing') return <Billing />;
  if (path === '/platform/plans') return <Plans />;
  if (path === '/platform/audit') return <Audit />;
  if (path === '/platform/settings') return <Settings />;
  if (path === '/platform/account') return <Account />;
  return null;
}

function Shell({ me, path }: { me: PAdmin; path: string }) {
  const page = route(path);
  useEffect(() => { if (!page) navigate('/platform', true); }, [page]);
  const [menu, setMenu] = useState(false);
  useEffect(() => { setMenu(false); }, [path]);
  const active = PAGES.slice().reverse().find((p) => path === p.path || (p.path !== '/platform' && path.startsWith(p.path + '/')));
  const signOut = async () => {
    try { await papi('POST', '/api/platform/logout'); } catch (e) { toastErr(e); }
    queryClient.clear();
    queryClient.setQueryData(['pme'], null);
    navigate('/platform/login', true);
  };
  return (
    <div className="shell pshell">
      <header className="topbar">
        <button className="icon-btn" type="button" onClick={() => setMenu(true)} aria-label="Open menu" aria-expanded={menu}><Icon name="menu" size={20} /></button>
        <div className="tb-title"><Logo size={26} /><span>{active?.label ?? 'Platform'}</span></div>
      </header>
      {menu && <div className="scrim" onClick={() => setMenu(false)} aria-hidden="true" />}
      <aside className={'rail' + (menu ? ' open' : '')}>
        <div className="brand">
          <Logo size={30} />
          <div className="brand-t"><b>{BRAND}</b><span>Platform console</span></div>
        </div>
        <nav className="nav" aria-label="Platform">
          {PAGES.map((p) => (
            <button key={p.path} type="button" aria-current={active?.path === p.path ? 'page' : undefined} onClick={() => navigate(p.path)}>
              <Icon name={p.icon} /><span className="lbl">{p.label}</span>
            </button>
          ))}
        </nav>
        <div className="rail-foot">
          <div className="who">
            <span className="av" aria-hidden="true">{(me.name || me.email).slice(0, 2).toUpperCase()}</span>
            <div className="who-t"><b>{me.name}</b><span title={me.email}>{me.email}</span></div>
            <button className="icon-btn" type="button" onClick={signOut} title="Sign out" aria-label="Sign out"><Icon name="arrow" /></button>
          </div>
        </div>
      </aside>
      <main className="main" id="main">
        {!me.totp && path !== '/platform/account' && (
          <div className="offline pnote">Two-step sign-in is off for your account. <button className="linkbtn" type="button" onClick={() => navigate('/platform/account')}>Set up two-step sign-in</button></div>
        )}
        {page}
      </main>
    </div>
  );
}
