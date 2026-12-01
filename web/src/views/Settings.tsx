import { useEffect, useState, type FormEvent } from 'react';
import { useShop, useDevices, api, invalidate, queryClient } from '../api.ts';
import { PageHead, Confirm, toast, toastErr, download, Loading } from '../ui.tsx';
import { fmtDT } from '../format.ts';
import type { Shop, Device } from '../../../shared/types.ts';

export function Settings() {
  const shop = useShop();
  return <>
    <PageHead title="Shop details" sub="These appear on every bill." />
    <div className="pbody" style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 760 }}>
      {shop.data ? <ShopForm s={shop.data} /> : <div className="empty"><span className="spin" /></div>}
      <Counters />
      <Password />
      <section className="panel"><header><h2>Backup</h2></header><div className="pad">
        <p className="muted" style={{ margin: '0 0 10px' }}>The server keeps a copy of everything every day. Download one now to keep it somewhere safe, such as a pen drive or Google Drive.</p>
        <button className="btn" type="button" onClick={() => download('/api/backup')}>Download backup</button>
      </div></section>
    </div>
  </>;
}

function ShopForm({ s }: { s: Shop }) {
  const [f, setF] = useState(s);
  useEffect(() => setF(s), [s]);
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const set = (k: 'name' | 'addr' | 'phone' | 'gstin' | 'prefix' | 'footer' | 'tz' | 'paper') => (v: string) => setF({ ...f, [k]: v });
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { await api('PUT', '/api/settings', f); invalidate(['settings']); toast('Shop details saved'); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <form className="panel" onSubmit={submit}><div className="pad stack">
      <label className="fld"><span>Shop name</span><input className="inp" required maxLength={60} value={f.name} onChange={(e) => set('name')(e.target.value)} /></label>
      <label className="fld"><span>Address</span><input className="inp" maxLength={120} value={f.addr} onChange={(e) => set('addr')(e.target.value)} /></label>
      <div className="row">
        <label className="fld"><span>Phone</span><input className="inp" maxLength={20} value={f.phone} onChange={(e) => set('phone')(e.target.value)} /></label>
        <label className="fld"><span>GSTIN</span><input className="inp" maxLength={15} value={f.gstin} onChange={(e) => set('gstin')(e.target.value.toUpperCase())} placeholder="15 characters" /></label>
        <label className="fld"><span>Bill number prefix</span><input className="inp" required maxLength={6} pattern="[A-Za-z0-9]+" value={f.prefix} onChange={(e) => set('prefix')(e.target.value.toUpperCase())} /></label>
      </div>
      <label className="fld"><span>Line at the bottom of the bill</span><input className="inp" maxLength={140} value={f.footer} onChange={(e) => set('footer')(e.target.value)} /></label>
      <div className="row">
        <label className="fld"><span>Bill paper</span><select className="inp" value={f.paper} onChange={(e) => set('paper')(e.target.value)}><option value="a5">A5 (half page)</option><option value="a4">A4 (full page)</option><option value="80mm">80 mm receipt printer</option></select></label>
        <label className="fld"><span>Time zone</span><select className="inp" value={f.tz} onChange={(e) => set('tz')(e.target.value)}>
          {['Asia/Kolkata', 'Asia/Dubai', 'Asia/Kathmandu', 'Asia/Dhaka', 'Asia/Colombo', 'Asia/Singapore', 'UTC'].map((z) => <option key={z}>{z}</option>)}</select></label>
      </div>
      <div className="note">Changing the prefix affects new bills only. Bill numbers keep counting up. Without a GSTIN, bills print as a plain “Bill” with no GST breakdown.</div>
      <h3 style={{ marginTop: 6 }}>Pricing and stock</h3>
      <div className="row">
        <label className="fld"><span>GST rate for new products</span><select className="inp" value={f.default_gst} onChange={(e) => setF({ ...f, default_gst: Number(e.target.value) })}>{[0, 5, 12, 18, 28].map((g) => <option key={g} value={g}>{g}%</option>)}</select></label>
        <label className="fld"><span>Target margin on cost (%)</span><input className="inp r" inputMode="numeric" value={f.markup} onChange={(e) => setF({ ...f, markup: Number(e.target.value.replace(/\D/g, '')) || 0 })} /></label>
        <label className="fld"><span>Keep stock for (days)</span><input className="inp r" inputMode="numeric" value={f.cover_days} onChange={(e) => setF({ ...f, cover_days: Number(e.target.value.replace(/\D/g, '')) || 0 })} /></label>
      </div>
      <div className="note">The target margin is used for suggested prices. “Keep stock for” decides how much the reorder list suggests: enough for that many days of sales, plus the minimum.</div>
      {err && <div className="form-err" role="alert">{err}</div>}
      <div><button className="btn pri" type="submit" disabled={busy}>{busy ? <span className="spin sm" /> : 'Save shop details'}</button></div>
    </div></form>
  );
}

function Counters() {
  const q = useDevices();
  const [rm, setRm] = useState<Device | null>(null), [forget, setForget] = useState(false);
  return (
    <section className="panel"><header><h2>Connected counters</h2></header><div className="pad">
      <p className="muted" style={{ margin: '0 0 8px' }}>Computers and tablets where staff can sign in with a PIN. Remove one that is lost, sold or no longer used.</p>
      <table className="t"><tbody>{!q.data ? <Loading cols={3} /> : q.data.map((d) => (
        <tr key={d.id}><td><b style={{ fontWeight: 500 }}>{d.name}</b>{d.current && <> <span className="pill info">This counter</span></>}<span className="sub">Connected {fmtDT(d.created)}</span></td>
          <td className="muted small">Last used {fmtDT(d.lastSeen)}</td>
          <td className="r">{d.current ? <button className="btn sm" type="button" onClick={() => setForget(true)}>Disconnect</button> : <button className="btn sm danger" type="button" onClick={() => setRm(d)}>Remove</button>}</td></tr>
      ))}</tbody></table>
      {rm && <Confirm title={`Remove ${rm.name}?`} text="Anyone signed in there is signed out now. Connecting it again needs the owner password." yes="Remove counter"
        onYes={async () => { await api('DELETE', `/api/devices/${rm.id}`); invalidate(['devices']); toast('Counter removed'); }} onClose={() => setRm(null)} />}
      {forget && <Confirm title="Disconnect this counter?" text="Use this on a shared or borrowed computer. You will need the owner password to use Galla here again." yes="Disconnect"
        onYes={async () => { await api('POST', '/api/counter/forget'); queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'boot' }); await queryClient.refetchQueries({ queryKey: ['boot'] }); }} onClose={() => setForget(false)} />}
    </div></section>
  );
}

function Password() {
  const [f, setF] = useState({ current: '', next: '', again: '' }), [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (f.next.length < 8) return toast('The new password must be at least 8 characters.', true);
    if (f.next !== f.again) return toast('The two new passwords do not match.', true);
    setBusy(true);
    try { await api('POST', '/api/settings/password', { current: f.current, next: f.next }); setF({ current: '', next: '', again: '' }); toast('Owner password changed'); } catch (x) { toastErr(x); } finally { setBusy(false); }
  };
  return (
    <form className="panel" onSubmit={submit}><header><h2>Owner password</h2></header><div className="pad stack">
      <p className="muted" style={{ margin: 0 }}>Needed to connect a new counter. Counters already connected keep working.</p>
      <div className="row">
        <label className="fld"><span>Current password</span><input className="inp" type="password" autoComplete="current-password" required value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></label>
        <label className="fld"><span>New password</span><input className="inp" type="password" autoComplete="new-password" required value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></label>
        <label className="fld"><span>New password again</span><input className="inp" type="password" autoComplete="new-password" required value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} /></label>
      </div>
      <div><button className="btn" type="submit" disabled={busy}>{busy ? <span className="spin sm" /> : 'Change password'}</button></div>
    </div></form>
  );
}
