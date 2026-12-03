import { useState, type FormEvent } from 'react';
import { useExpenses, api, invalidate } from '../api.ts';
import { PageHead, DateIn, Modal, DlgHead, Confirm, toast, Loading, Empty } from '../ui.tsx';
import { Icon } from '../icons.tsx';
import { fmt, fmt0, fmtDY, today, plural } from '../format.ts';
import { EXP_CATS, toP, sum } from '../../../shared/calc.ts';
import { HBars } from './Dashboard.tsx';
import type { Expense } from '../../../shared/types.ts';

export function Expenses() {
  const t = today();
  const [f, setF] = useState({ from: t.slice(0, 8) + '01', to: t, cat: '' });
  const [adding, setAdding] = useState(false), [del, setDel] = useState<Expense | null>(null);
  const from = f.from || t.slice(0, 8) + '01', to = f.to || t;
  const q = useExpenses({ from: from <= to ? from : to, to: from <= to ? to : from, cat: f.cat });
  const rows = q.data, tot = sum((rows || []).map((e) => e.amt));
  const cat: Record<string, number> = {};
  (rows || []).forEach((e) => { cat[e.cat] = (cat[e.cat] || 0) + e.amt; });
  return <>
    <PageHead title="Expenses" sub={`${fmtDY(from)} to ${fmtDY(to)}: ${fmt(tot)} spent`}><button className="btn pri" type="button" onClick={() => setAdding(true)}>Add expense</button></PageHead>
    <div className="pbody">
      <div className="bar">
        <DateIn label="From" value={f.from} onChange={(v) => setF({ ...f, from: v })} max={t} />
        <DateIn label="Up to" value={f.to} onChange={(v) => setF({ ...f, to: v })} max={t} />
        <label className="fld"><span>Category</span><select className="inp" value={f.cat} onChange={(e) => setF({ ...f, cat: e.target.value })}><option value="">All categories</option>{EXP_CATS.map((c) => <option key={c}>{c}</option>)}</select></label>
      </div>
      <div className="dgrid">
        <div className="tw" style={{ alignSelf: 'start' }}><table className="t">
          <thead><tr><th>Date</th><th>Category</th><th>Note</th><th>Paid by</th><th>Entered by</th><th className="r">Amount</th><th style={{ width: 44 }} /></tr></thead>
          <tbody>{!rows ? <Loading cols={7} /> : rows.length ? rows.map((e) => (
            <tr key={e.id}><td>{fmtDY(e.d)}</td><td>{e.cat}</td><td className="muted">{e.note}</td><td>{e.mode === 'upi' ? 'UPI or bank' : 'Cash'}</td><td>{e.byName}</td><td className="r"><b>{fmt(e.amt)}</b></td>
              <td><button className="x" type="button" onClick={() => setDel(e)} aria-label="Delete expense"><Icon name="trash" size={16} /></button></td></tr>
          )) : <tr><td colSpan={7}><Empty>No expenses in these dates. Add rent, salaries, transport and other running costs here so profit stays accurate.</Empty></td></tr>}</tbody>
          {rows && rows.length > 0 && <tfoot><tr><td colSpan={5}>{plural(rows.length, 'entry', 'entries')}</td><td className="r">{fmt(tot)}</td><td /></tr></tfoot>}
        </table></div>
        <section className="panel" style={{ alignSelf: 'start' }}><header><h2>Where it went</h2></header><div className="pad">
          <HBars items={Object.entries(cat).map(([n, v]) => ({ n, v })).sort((a, b) => b.v - a.v)} fmtv={(i) => fmt0(i.v)} emptyText="Nothing spent in these dates." /></div></section>
      </div>
    </div>
    {adding && <AddExpense onClose={() => setAdding(false)} />}
    {del && <Confirm title="Delete this expense?" text={`${del.cat}, ${fmt(del.amt)} on ${fmtDY(del.d)}. Profit figures will change.`} yes="Delete expense"
      onYes={async () => { await api('DELETE', `/api/expenses/${del.id}`); invalidate(['expenses']); toast('Expense deleted'); }} onClose={() => setDel(null)} />}
  </>;
}

function AddExpense({ onClose }: { onClose: () => void }) {
  const [f, setF] = useState({ d: today(), cat: EXP_CATS[0], amt: '', mode: 'cash', note: '' });
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const amt = toP(f.amt);
    if (amt <= 0) return setErr('Enter the amount in rupees.');
    setBusy(true);
    try { await api('POST', '/api/expenses', { ...f, amt }); invalidate(['expenses']); toast('Expense added'); onClose(); } catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label="Add expense">
      <form className="dlg" onSubmit={submit}>
        <DlgHead title="Add expense" onClose={onClose} />
        <div className="body">
          <div className="row">
            <label className="fld"><span>Date</span><input type="date" className="inp" required value={f.d} max={today()} onChange={(e) => setF({ ...f, d: e.target.value })} /></label>
            <label className="fld"><span>Category</span><select className="inp" value={f.cat} onChange={(e) => setF({ ...f, cat: e.target.value })}>{EXP_CATS.map((c) => <option key={c}>{c}</option>)}</select></label>
          </div>
          <div className="row">
            <label className="fld"><span>Amount (₹)</span><input className="inp r" required inputMode="decimal" value={f.amt} onChange={(e) => setF({ ...f, amt: e.target.value })} /></label>
            <label className="fld"><span>Paid by</span><select className="inp" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}><option value="cash">Cash from the drawer</option><option value="upi">UPI or bank</option></select></label>
          </div>
          <label className="fld"><span>Note</span><input className="inp" maxLength={80} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="What was it for?" /></label>
          {err && <div className="form-err" role="alert">{err}</div>}
        </div>
        <footer><button className="btn" type="button" onClick={onClose}>Cancel</button><button className="btn pri" type="submit" disabled={busy}>{busy ? <span className="spin sm" /> : 'Add expense'}</button></footer>
      </form>
    </Modal>
  );
}
