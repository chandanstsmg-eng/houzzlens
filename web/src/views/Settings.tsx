import { useEffect, useState, type FormEvent } from 'react';
import { useShop, useDevices, api, invalidate, queryClient, useWaStatus, useWaLog } from '../api.ts';
import { useFeature } from '../plan.tsx';
import { FEATURES } from '../../../shared/plans.ts';
import { PageHead, Confirm, toast, toastErr, download, Loading } from '../ui.tsx';
import { fmtDT } from '../format.ts';
import type { Shop, Device } from '../../../shared/types.ts';

export function Settings() {
  const shop = useShop();
  return <>
    <PageHead title="Shop details" sub="These appear on every bill." />
    <div className="pbody" style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 760 }}>
      {shop.data ? <ShopForm s={shop.data} /> : <div className="empty"><span className="spin" /></div>}
      {shop.data && <WhatsApp s={shop.data} />}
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

const hourLabel = (h: number) => (h === 0 ? '12 midnight' : h < 12 ? `${h} am` : h === 12 ? '12 noon' : `${h - 12} pm`);
const WA_KIND: Record<string, string> = { bill: 'Bill', daily: 'Daily summary', reminder: 'Payment reminder' };

/** WhatsApp: automatic bills and the daily closing summary on Pro; an explanation of links on Standard. */
function WhatsApp({ s }: { s: Shop }) {
  const pro = useFeature('whatsapp_auto');
  const st = useWaStatus();
  const init = () => ({ wa_auto_bill: !!s.wa_auto_bill, wa_daily: !!s.wa_daily, wa_owner_phone: s.wa_owner_phone || '', wa_daily_hour: s.wa_daily_hour ?? 21 });
  const [f, setF] = useState(init);
  useEffect(() => setF(init()), [s]);
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const save = async (e: FormEvent) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { await api('PUT', '/api/settings', { ...s, ...f }); invalidate(['settings']); toast('WhatsApp settings saved'); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  if (!pro) return (
    <section className="panel"><header><h2>WhatsApp <span className="pro-tag" style={{ marginLeft: 8 }}>Pro</span></h2></header><div className="pad stack">
      <p className="muted" style={{ margin: 0 }}>The WhatsApp button on a bill opens WhatsApp on this computer with the bill typed in, ready to send to the customer. Orders to suppliers work the same way.</p>
      <p style={{ margin: 0 }}><b>{FEATURES.whatsapp_auto.label}</b> <span className="muted">{FEATURES.whatsapp_auto.text} This is part of the Pro plan. Ask whoever set up HouzzLens for your shop to move it to Pro.</span></p>
    </div></section>
  );
  const ready = !!st.data?.configured;
  return (
    <form className="panel" onSubmit={save}><header><h2>WhatsApp</h2></header><div className="pad stack">
      <div className={'banner ' + (ready ? 'info' : 'warn')} role="status"><span>{ready
        ? 'Sending from the HouzzLens WhatsApp number. Messages go out by themselves; nobody needs WhatsApp open at the counter.'
        : 'Not set up on the platform yet — links will open WhatsApp on this computer instead.'}</span></div>
      <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
        <input type="checkbox" checked={f.wa_auto_bill} onChange={(e) => setF({ ...f, wa_auto_bill: e.target.checked })} style={{ marginTop: 3 }} />
        <span><b style={{ fontWeight: 500 }}>Send every bill to the customer</b><span className="note" style={{ display: 'block' }}>Right after the bill is saved, to the mobile number on the bill. Billing never waits for it.</span></span>
      </label>
      <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
        <input type="checkbox" checked={f.wa_daily} onChange={(e) => setF({ ...f, wa_daily: e.target.checked })} style={{ marginTop: 3 }} />
        <span><b style={{ fontWeight: 500 }}>Send me the day’s closing summary</b><span className="note" style={{ display: 'block' }}>Bills, sales, cash and UPI for the day, and what is running low. Once a day.</span></span>
      </label>
      <div className="row">
        <label className="fld"><span>Owner’s WhatsApp number</span><input className="inp" inputMode="tel" maxLength={20} placeholder="10-digit mobile" value={f.wa_owner_phone} onChange={(e) => setF({ ...f, wa_owner_phone: e.target.value })} /></label>
        <label className="fld"><span>Send the summary at</span><select className="inp" value={f.wa_daily_hour} onChange={(e) => setF({ ...f, wa_daily_hour: Number(e.target.value) })}>
          {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourLabel(h)}</option>)}</select></label>
      </div>
      {err && <div className="form-err" role="alert">{err}</div>}
      <div><button className="btn pri" type="submit" disabled={busy}>{busy ? <span className="spin sm" /> : 'Save WhatsApp settings'}</button></div>
      <WaLog />
    </div></form>
  );
}

function WaLog() {
  const q = useWaLog();
  const rows = q.data || [];
  return <>
    <h3 style={{ marginTop: 6 }}>Recent messages</h3>
    <div className="tw" style={{ maxHeight: 320 }}><table className="t">
      <thead><tr><th>When</th><th>Message</th><th>To</th><th>Status</th></tr></thead>
      <tbody>{!q.data ? <Loading cols={4} /> : rows.length ? rows.map((r) => (
        <tr key={r.id}>
          <td className="small">{fmtDT(r.ts)}</td>
          <td>{WA_KIND[r.kind] || r.kind}{r.ref && <span className="sub">{r.ref}</span>}</td>
          <td className="small">{r.to}</td>
          <td>{r.status === 'sent' ? <span className="pill ok">Sent</span> : r.status === 'link' ? <span className="pill plain">Opened WhatsApp</span>
            : <><span className="pill bad">Not sent</span>{r.error && <span className="sub" style={{ whiteSpace: 'normal' }}>{r.error}</span>}</>}</td>
        </tr>
      )) : <tr><td colSpan={4}><div className="empty">No WhatsApp messages yet.</div></td></tr>}</tbody>
    </table></div>
  </>;
}
