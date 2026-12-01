import { useState, type FormEvent } from 'react';
import { useStaff, api, invalidate } from '../api.ts';
import { PageHead, Modal, DlgHead, Confirm, toast, toastErr, Loading } from '../ui.tsx';
import { fmt } from '../format.ts';
import type { StaffRow } from '../../../shared/types.ts';

export function Staff() {
  const q = useStaff();
  const [dlg, setDlg] = useState<{ kind: 'new' } | { kind: 'pin' | 'block'; p: StaffRow } | null>(null);
  const toggle = async (p: StaffRow) => {
    try { await api('PATCH', `/api/staff/${p.id}`, { active: !p.active }); invalidate(['staff']); toast(p.active ? `${p.name} can no longer sign in` : `${p.name} can sign in again`); } catch (e) { toastErr(e); }
  };
  return <>
    <PageHead title="Staff" sub="Each person signs in with their own PIN, so every bill and stock entry carries a name."><button className="btn pri" type="button" onClick={() => setDlg({ kind: 'new' })}>Add cashier</button></PageHead>
    <div className="pbody">
      <div className="tw"><table className="t">
        <thead><tr><th>Name</th><th>Role</th><th>Can do</th><th className="r">Bills this month</th><th className="r">Sales this month</th><th>Status</th><th /></tr></thead>
        <tbody>{!q.data ? <Loading cols={7} /> : q.data.map((p) => (
          <tr key={p.id}>
            <td><b style={{ fontWeight: 600 }}>{p.name}</b></td><td>{p.role === 'owner' ? 'Owner' : 'Cashier'}</td>
            <td className="muted">{p.role === 'owner' ? 'Everything' : 'Billing, returns, exchange, price check'}</td>
            <td className="r">{p.bills}</td><td className="r">{fmt(p.total)}</td>
            <td>{!p.active ? <span className="pill plain">Cannot sign in</span> : p.locked ? <span className="pill warn">Locked, wrong PINs</span> : <span className="pill ok">Active</span>}</td>
            <td className="r" style={{ whiteSpace: 'nowrap' }}>
              <button className="btn sm" type="button" onClick={() => setDlg({ kind: 'pin', p })}>{p.locked ? 'Reset PIN' : 'Change PIN'}</button>
              {p.role !== 'owner' && <> <button className={'btn sm' + (p.active ? ' danger' : '')} type="button" onClick={() => (p.active ? setDlg({ kind: 'block', p }) : toggle(p))}>{p.active ? 'Block sign-in' : 'Allow sign-in'}</button></>}
            </td>
          </tr>
        ))}</tbody>
      </table></div>
    </div>
    {dlg?.kind === 'new' && <StaffForm onClose={() => setDlg(null)} />}
    {dlg?.kind === 'pin' && <StaffForm p={dlg.p} onClose={() => setDlg(null)} />}
    {dlg?.kind === 'block' && <Confirm title={`Block ${dlg.p.name}?`} text={`${dlg.p.name} will be signed out on every counter and cannot sign in until you allow it again. Their bills stay as they are.`} yes="Block sign-in" onYes={() => toggle(dlg.p)} onClose={() => setDlg(null)} />}
  </>;
}

function StaffForm({ p, onClose }: { p?: StaffRow; onClose: () => void }) {
  const [name, setName] = useState(''), [pin, setPin] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^\d{4}$/.test(pin)) return setErr('The PIN must be 4 digits.');
    setBusy(true);
    try {
      if (p) await api('PATCH', `/api/staff/${p.id}`, { pin });
      else await api('POST', '/api/staff', { name, pin });
      invalidate(['staff']);
      toast(p ? 'PIN changed' : 'Cashier added');
      onClose();
    } catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label={p ? 'New PIN' : 'Add cashier'}>
      <form className="dlg" onSubmit={submit}>
        <DlgHead title={p ? `New PIN for ${p.name}` : 'Add cashier'} onClose={onClose} />
        <div className="body">
          <div className="row">
            {!p && <label className="fld"><span>Name</span><input className="inp" required maxLength={30} value={name} onChange={(e) => setName(e.target.value)} /></label>}
            <label className="fld"><span>{p ? 'New PIN, 4 digits' : 'PIN, 4 digits'}</span><input className="inp" required inputMode="numeric" maxLength={4} autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} /></label>
          </div>
          {!p && <div className="note">Cashiers can bill, take returns and exchanges, and check prices and stock. They cannot see costs, profit or expenses.</div>}
          {err && <div className="form-err" role="alert">{err}</div>}
        </div>
        <footer><button className="btn" type="button" onClick={onClose}>Cancel</button><button className="btn pri" type="submit" disabled={busy}>{busy ? <span className="spin sm" /> : p ? 'Save PIN' : 'Add cashier'}</button></footer>
      </form>
    </Modal>
  );
}
