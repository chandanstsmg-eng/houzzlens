import { useState, type FormEvent } from 'react';
import { PageHead, Confirm, Modal, DlgHead, Loading, toast, toastErr } from '../ui.tsx';
import { queryClient } from '../api.ts';
import type { AdminRow } from '../../../shared/platform-api.ts';
import { useAccount, useAdmins, useMe, papi, refresh } from './papi.ts';
import { Section, Secret, ago, when } from './bits.tsx';

export function Account() {
  const me = useMe();
  return <>
    <PageHead title="Account" sub={me.data ? `${me.data.name} · ${me.data.email}` : undefined} />
    <div className="pbody stack">
      <TwoStep on={!!me.data?.totp} />
      <Password />
      <Sessions />
      <Admins />
    </div>
  </>;
}

const refreshMe = () => queryClient.invalidateQueries({ queryKey: ['pme'] });

function Password() {
  const [f, setF] = useState({ current: '', next: '', again: '' });
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr('');
    if (f.next.length < 10) return setErr('The new password must be at least 10 characters.');
    if (f.next !== f.again) return setErr('The two new passwords are not the same.');
    setBusy(true);
    try { await papi('POST', '/api/platform/account/password', { current: f.current, next: f.next }); setF({ current: '', next: '', again: '' }); refresh('p-account'); toast('Password changed. Other sessions were signed out.'); }
    catch (x) { setErr((x as Error).message); }
    setBusy(false);
  };
  return (
    <form onSubmit={submit}><Section title="Change password" sub="Changing it signs out your other sessions.">
      <div className="row">
        <label className="fld"><span>Current password</span><input className="inp" type="password" autoComplete="current-password" required value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></label>
        <label className="fld"><span>New password, 10 or more characters</span><input className="inp" type="password" autoComplete="new-password" required value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></label>
        <label className="fld"><span>New password again</span><input className="inp" type="password" autoComplete="new-password" required value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} /></label>
      </div>
      {err && <div className="form-err" role="alert">{err}</div>}
      <div style={{ marginTop: 10 }}><button className="btn pri" type="submit" disabled={busy}>{busy ? <span className="spin sm" /> : 'Change password'}</button></div>
    </Section></form>
  );
}

function TwoStep({ on }: { on: boolean }) {
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState(''), [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const run = async (fn: () => Promise<void>) => { setErr(''); setBusy(true); try { await fn(); } catch (x) { setErr((x as Error).message); } setBusy(false); };
  const start = () => run(async () => { setSetup(await papi('POST', '/api/platform/account/totp/setup')); setCode(''); });
  const enable = (e: FormEvent) => { e.preventDefault(); void run(async () => { await papi('POST', '/api/platform/account/totp/enable', { code }); setSetup(null); setCode(''); await refreshMe(); toast('Two-step sign-in is on'); }); };
  const disable = (e: FormEvent) => { e.preventDefault(); void run(async () => { await papi('POST', '/api/platform/account/totp/disable', { password: pw, code }); setPw(''); setCode(''); await refreshMe(); toast('Two-step sign-in is off'); }); };
  return (
    <Section title="Two-step sign-in" sub={on ? 'On: signing in needs your password and a code from your authenticator app.' : 'Off. Turn it on: anyone with this console can stop every shop.'}>
      {on ? (
        <form className="row" style={{ alignItems: 'flex-end' }} onSubmit={disable}>
          <label className="fld"><span>Password</span><input className="inp" type="password" autoComplete="current-password" required value={pw} onChange={(e) => setPw(e.target.value)} /></label>
          <label className="fld"><span>Authenticator code</span><input className="inp" inputMode="numeric" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></label>
          <div><button className="btn danger" type="submit" disabled={busy}>Turn off</button></div>
        </form>
      ) : !setup ? (
        <button className="btn pri" type="button" disabled={busy} onClick={start}>Set up two-step sign-in</button>
      ) : (
        <form className="stack" onSubmit={enable}>
          <p style={{ margin: 0 }}>1. In an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…) choose <b>Add account → Enter a setup key</b>, and type this key (time based):</p>
          <Secret label="Setup key" value={setup.secret.replace(/(.{4})/g, '$1 ').trim()} />
          <details><summary className="small muted">Or use the setup link</summary><Secret label="otpauth link" value={setup.uri} /></details>
          <p style={{ margin: 0 }}>2. Type the 6-digit code the app shows now.</p>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <label className="fld"><span>Authenticator code</span><input className="inp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></label>
            <div className="pacts"><button className="btn pri" type="submit" disabled={busy}>Turn on</button><button className="btn" type="button" onClick={() => setSetup(null)}>Cancel</button></div>
          </div>
        </form>
      )}
      {err && <div className="form-err" role="alert" style={{ marginTop: 8 }}>{err}</div>}
    </Section>
  );
}

function Sessions() {
  const q = useAccount();
  const [ask, setAsk] = useState(false);
  const others = (q.data?.sessions || []).filter((s) => !s.current).length;
  return <>
    <Section title="Where you are signed in" actions={others > 0 && <button className="btn sm" type="button" onClick={() => setAsk(true)}>Sign out other sessions</button>}>
      <div className="tw"><table className="t">
        <thead><tr><th>Signed in</th><th>Last used</th><th>Address</th><th /></tr></thead>
        <tbody>{!q.data ? <Loading cols={4} /> : q.data.sessions.map((s) => (
          <tr key={s.id}><td>{when(s.createdAt)}</td><td>{ago(s.lastSeen)}</td><td className="code">{s.ip}</td><td>{s.current && <span className="pill ok">This browser</span>}</td></tr>
        ))}</tbody>
      </table></div>
    </Section>
    {ask && <Confirm title="Sign out other sessions?" text={`${others} other ${others === 1 ? 'session' : 'sessions'} will have to sign in again.`} yes="Sign them out"
      onYes={async () => { await papi('POST', '/api/platform/account/sessions/revoke-others'); refresh('p-account'); toast('Other sessions signed out'); }} onClose={() => setAsk(false)} />}
  </>;
}

function Admins() {
  const q = useAdmins();
  const [add, setAdd] = useState(false);
  const [off, setOff] = useState<AdminRow | null>(null);
  const setActive = async (a: AdminRow, active: boolean) => {
    await papi('POST', `/api/platform/admins/${a.id}/active`, { active });
    refresh('p-admins'); toast(active ? `${a.name} can sign in again` : `${a.name} can no longer sign in`);
  };
  return <>
    <Section title="Administrators" sub="People who can use this console. Give each person their own account." actions={<button className="btn pri sm" type="button" onClick={() => setAdd(true)}>Add administrator</button>}>
      <div className="tw"><table className="t">
        <thead><tr><th>Name</th><th>E-mail</th><th>Two-step</th><th>Last sign-in</th><th>Status</th><th /></tr></thead>
        <tbody>{!q.data ? <Loading cols={6} /> : q.data.map((a) => (
          <tr key={a.id}>
            <td><b>{a.name}</b>{a.you && <span className="sub">You</span>}</td><td>{a.email}</td>
            <td>{a.totp ? <span className="pill ok">On</span> : <span className="pill warn">Off</span>}</td>
            <td>{ago(a.lastLogin)}</td>
            <td>{a.active ? <span className="pill ok">Active</span> : <span className="pill plain">Turned off</span>}</td>
            <td className="r">{!a.you && (a.active
              ? <button className="btn sm danger" type="button" onClick={() => setOff(a)}>Turn off</button>
              : <button className="btn sm" type="button" onClick={() => setActive(a, true).catch(toastErr)}>Turn on</button>)}</td>
          </tr>
        ))}</tbody>
      </table></div>
    </Section>
    {off && <Confirm title={`Turn off ${off.name}?`} text={`${off.email} is signed out everywhere and cannot sign in until turned on again.`} yes="Turn off" onYes={() => setActive(off, false)} onClose={() => setOff(null)} />}
    {add && <AddAdmin onClose={() => setAdd(false)} />}
  </>;
}

function AddAdmin({ onClose }: { onClose: () => void }) {
  const [f, setF] = useState({ name: '', email: '', password: '' });
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr('');
    if (f.password.length < 10) return setErr('The password must be at least 10 characters.');
    setBusy(true);
    try { await papi('POST', '/api/platform/admins', f); refresh('p-admins'); toast('Administrator added'); onClose(); }
    catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label="Add administrator">
      <form className="dlg" onSubmit={submit}>
        <DlgHead title="Add administrator" onClose={onClose} />
        <div className="body">
          <label className="fld"><span>Name</span><input className="inp" required maxLength={60} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="fld"><span>E-mail</span><input className="inp" type="email" required maxLength={200} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
          <label className="fld"><span>First password, 10 or more characters</span><input className="inp" type="text" autoComplete="new-password" required value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></label>
          <div className="note">Give them the password in person. They should change it and set up two-step sign-in on the Account page.</div>
          {err && <div className="form-err" role="alert">{err}</div>}
        </div>
        <footer><button className="btn" type="button" onClick={onClose}>Cancel</button><button className="btn pri" type="submit" disabled={busy}>{busy ? <span className="spin sm" /> : 'Add administrator'}</button></footer>
      </form>
    </Modal>
  );
}
