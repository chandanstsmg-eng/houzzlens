import { useEffect, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useBoot, useCustomers, useCustomer, useStatement, useShop, api, invalidate } from '../api.ts';
import { PageHead, Modal, DlgHead, Seg, DateIn, SearchBox, Loading, Empty, toast, toastErr } from '../ui.tsx';
import { fmt, fmtDY, fmtD, fmtT, today, plural } from '../format.ts';
import { toP } from '../../../shared/calc.ts';
import { BillModal } from './Invoice.tsx';
import type { Customer, LedgerRow, PayInMode, Statement } from '../../../shared/types.ts';

/* Pro: customer credit (khata). Cashiers take payments and add customers; the owner sets limits, adjusts and removes. */

const KIND: Record<LedgerRow['kind'], string> = { sale: 'Bill on credit', payment: 'Payment received', adjust: 'Adjustment', return: 'Return credited' };
const PAY_MODES: [PayInMode, string][] = [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['bank', 'Bank']];

export function Customers() {
  const own = useBoot().data?.me?.role === 'owner';
  const [q, setQ] = useState(''), [all, setAll] = useState(false);
  const list = useCustomers({ q: q.trim(), all: all ? 1 : '' });
  const [open, setOpen] = useState<string | null>(null);
  const [edit, setEdit] = useState<Customer | 'new' | null>(null);
  const rows = list.data;
  const due = (rows || []).filter((c) => c.balance > 0);
  return <>
    <PageHead title="Customers" sub="Who owes the shop, how long it has been, and their account statement.">
      <button className="btn pri" type="button" onClick={() => setEdit('new')}>Add customer</button>
    </PageHead>
    <div className="pbody">
      <div className="bar">
        <SearchBox value={q} onChange={setQ} placeholder="Search name or mobile…" />
        {own && <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /><span className="small">Show removed</span></label>}
        {rows && <span className="small muted" style={{ marginLeft: 'auto' }}>{plural(due.length, 'customer')} owe {fmt(due.reduce((a, c) => a + c.balance, 0))}</span>}
      </div>
      <div className="tw"><table className="t">
        <thead><tr><th>Customer</th><th className="r">Owes</th><th className="r">Credit limit</th><th>Last payment</th><th>Waiting</th></tr></thead>
        <tbody>{!rows ? <Loading cols={5} /> : rows.length ? rows.map((c) => (
          <tr key={c.id} className="click" tabIndex={0} onClick={() => setOpen(c.id)} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(c.id); }}>
            <td><b style={{ fontWeight: 600 }}>{c.name}</b>{!c.active && <> <span className="pill plain">Removed</span></>}<span className="sub">{c.phone || 'No mobile saved'}</span></td>
            <td className="r"><b style={{ color: c.balance > 0 ? 'var(--bad)' : undefined }}>{c.balance < 0 ? 'Advance ' + fmt(-c.balance) : fmt(c.balance)}</b></td>
            <td className="r">{c.limit ? fmt(c.limit) : <span className="muted">No limit</span>}</td>
            <td>{c.lastPay ? fmtDY(c.lastPay) : <span className="muted">Never</span>}</td>
            <td>{c.ageDays === null ? '' : <span className={'pill ' + (c.ageDays > 60 ? 'bad' : c.ageDays > 30 ? 'warn' : 'plain')}>{plural(c.ageDays, 'day')}</span>}</td>
          </tr>
        )) : <tr><td colSpan={5}><Empty>{q ? 'No customer matches.' : 'No customer accounts yet. Add one here or while billing on credit.'}</Empty></td></tr>}</tbody>
      </table></div>
    </div>
    {open && <CustomerView id={open} own={own} onClose={() => setOpen(null)} onEdit={(c) => setEdit(c)} />}
    {edit && <CustomerForm c={edit === 'new' ? null : edit} own={own} onClose={() => setEdit(null)} />}
  </>;
}

function CustomerView({ id, own, onClose, onEdit }: { id: string; own: boolean; onClose: () => void; onEdit: (c: Customer) => void }) {
  const cq = useCustomer(id);
  const [range, setRange] = useState({ from: '', to: '' });
  const st = useStatement(id, range);
  const [dlg, setDlg] = useState<'' | 'pay' | 'adjust'>('');
  const [bill, setBill] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false), [busy, setBusy] = useState(false);
  const c = cq.data;
  const remind = async () => {
    setBusy(true);
    try {
      const r = await api<{ sent: boolean; link: string; error?: string }>('POST', `/api/customers/${id}/remind`);
      if (r.sent) toast('Reminder sent on WhatsApp.');
      else window.open(r.link, '_blank', 'noopener');
    } catch (e) { toastErr(e); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!c || !confirm(`Remove ${c.name}? Their history stays, but they can no longer be billed on credit.`)) return;
    try { await api('DELETE', `/api/customers/${id}`); invalidate(['customers']); toast('Customer removed.'); onClose(); } catch (e) { toastErr(e); }
  };
  return (
    <Modal onClose={onClose} label="Customer">
      <div className="dlg wide">
        <DlgHead title={c?.name ?? 'Customer'} onClose={onClose}>{c && <button className="btn sm" type="button" style={{ marginLeft: 'auto' }} onClick={() => { onClose(); onEdit(c); }}>Edit</button>}</DlgHead>
        <div className="body" style={{ maxHeight: '74vh', overflow: 'auto' }}>
          {!c ? (cq.isError ? <div className="err-box">{cq.error.message}</div> : <div className="empty"><span className="spin" /></div>) : <>
            <div className="row" style={{ alignItems: 'flex-start' }}>
              <div className="fld"><span>Owes now</span><div className="num" style={{ font: '600 28px var(--disp)', color: c.balance > 0 ? 'var(--bad)' : undefined }}>{c.balance < 0 ? 'Advance ' + fmt(-c.balance) : fmt(c.balance)}</div>
                <div className="small muted">{c.limit ? `Credit limit ${fmt(c.limit)}` : 'No credit limit'}{c.ageDays !== null ? ` · waiting ${plural(c.ageDays, 'day')}` : ''}</div></div>
              <div className="fld"><span>Contact</span><div>{c.phone || '—'}{c.gstin && <div className="small muted">GSTIN {c.gstin}</div>}</div></div>
              <div className="fld" style={{ flex: '2 1 200px' }}><span>Address</span><div>{c.address || '—'}</div></div>
            </div>
            {c.notes && <div className="banner info"><span>{c.notes}</span></div>}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {c.active && c.balance > 0 && <button className="btn sm pri" type="button" onClick={() => setDlg('pay')}>Take payment</button>}
              {c.phone && c.balance > 0 && <button className="btn sm" type="button" disabled={busy} onClick={remind}>Send reminder on WhatsApp</button>}
              {c.phone && <a className="btn sm" href={`tel:${c.phone}`}>Call</a>}
              {own && <button className="btn sm" type="button" onClick={() => setDlg('adjust')}>Adjust balance</button>}
              <button className="btn sm" type="button" disabled={!st.data} onClick={() => setPrinting(true)}>Print statement</button>
              {own && c.active && <button className="btn sm danger" type="button" style={{ marginLeft: 'auto' }} onClick={remove}>Remove</button>}
            </div>
            <div className="bar" style={{ marginTop: 4 }}>
              <DateIn label="From" value={range.from} onChange={(v) => setRange({ ...range, from: v })} max={today()} />
              <DateIn label="Up to" value={range.to} onChange={(v) => setRange({ ...range, to: v })} max={today()} />
              {(range.from || range.to) && <button className="btn sm" type="button" onClick={() => setRange({ from: '', to: '' })}>Whole history</button>}
            </div>
            <StatementTable st={st.data} onBill={setBill} />
          </>}
        </div>
      </div>
      {dlg === 'pay' && c && <PaymentForm c={c} onClose={() => setDlg('')} />}
      {dlg === 'adjust' && c && <AdjustForm c={c} onClose={() => setDlg('')} />}
      {bill && <BillModal id={bill} onClose={() => setBill(null)} />}
      {printing && st.data && <PrintStatement st={st.data} onDone={() => setPrinting(false)} />}
    </Modal>
  );
}

function StatementTable({ st, onBill }: { st?: Statement; onBill?: (id: string) => void }) {
  return (
    <div className="tw" style={{ maxHeight: 340 }}><table className="t">
      <thead><tr><th>Date</th><th>What</th><th>Ref</th><th className="r">Debit (owes)</th><th className="r">Credit (paid)</th><th className="r">Balance</th></tr></thead>
      <tbody>
        {!st ? <Loading cols={6} /> : <>
          {st.from && <tr><td>{fmtD(st.from)}</td><td colSpan={4}>Opening balance</td><td className="r"><b>{fmt(st.opening)}</b></td></tr>}
          {st.rows.length ? st.rows.map((r) => (
            <tr key={r.id} className={r.saleId && onBill ? 'click' : undefined} onClick={() => r.saleId && onBill?.(r.saleId)}>
              <td>{fmtD(r.d)}<span className="sub">{fmtT(r.ts)}</span></td>
              <td>{KIND[r.kind]}{r.mode ? ` (${r.mode.toUpperCase()})` : ''}{r.note && <span className="sub">{r.note}</span>}<span className="sub">by {r.byName}</span></td>
              <td>{r.ref}</td>
              <td className="r">{r.amount > 0 ? fmt(r.amount) : ''}</td>
              <td className="r">{r.amount < 0 ? fmt(-r.amount) : ''}</td>
              <td className="r"><b>{fmt(r.balance)}</b></td>
            </tr>
          )) : <tr><td colSpan={6}><Empty>Nothing in these dates.</Empty></td></tr>}
        </>}
      </tbody>
      {st && st.rows.length > 0 && <tfoot><tr><td colSpan={5}>Closing balance</td><td className="r">{fmt(st.closing)}</td></tr></tfoot>}
    </table></div>
  );
}

/** A4 statement for the customer, printed through the same print area as bills. */
function PrintStatement({ st, onDone }: { st: Statement; onDone: () => void }) {
  const shop = useShop().data;
  const root = document.getElementById('print-root')!;
  useEffect(() => {
    root.className = 'paper-a4';
    const css = document.createElement('style');
    css.textContent = '@page{size:A4 portrait;margin:12mm}';
    document.head.appendChild(css);
    const t = setTimeout(() => { window.print(); onDone(); }, 60);
    return () => { clearTimeout(t); css.remove(); };
  }, []);
  const c = st.customer;
  return createPortal(
    <article className="inv">
      <div className="inv-title"><b>Account statement</b><span>{st.from || st.to ? `${st.from ? fmtDY(st.from) : 'Start'} to ${st.to ? fmtDY(st.to) : fmtDY(today())}` : `Up to ${fmtDY(today())}`}</span></div>
      <header className="inv-shop"><h3>{shop?.name}</h3>{shop?.addr && <div>{shop.addr}</div>}<div className="inv-ids">{shop?.phone && <span>Phone {shop.phone}</span>}{shop?.gstin && <span>GSTIN <b>{shop.gstin}</b></span>}</div></header>
      <section className="inv-parties"><div><div className="inv-lab">Customer</div><b className="inv-cust">{c.name}</b>{c.phone && <div>Mobile {c.phone}</div>}{c.gstin && <div>GSTIN {c.gstin}</div>}{c.address && <div>{c.address}</div>}</div>
        <dl className="inv-facts"><dt>Balance due</dt><dd><b>{fmt(st.closing)}</b></dd></dl></section>
      <table className="inv-items">
        <thead><tr><th>Date</th><th>Details</th><th>Ref</th><th className="r">Debit</th><th className="r">Credit</th><th className="r">Balance</th></tr></thead>
        <tbody>
          {st.from && <tr><td>{fmtDY(st.from)}</td><td>Opening balance</td><td /><td /><td /><td className="r">{fmt(st.opening)}</td></tr>}
          {st.rows.map((r) => <tr key={r.id}><td>{fmtDY(r.d)}</td><td>{KIND[r.kind]}{r.mode ? ` (${r.mode.toUpperCase()})` : ''}{r.note ? ` · ${r.note}` : ''}</td><td>{r.ref}</td>
            <td className="r">{r.amount > 0 ? fmt(r.amount) : ''}</td><td className="r">{r.amount < 0 ? fmt(-r.amount) : ''}</td><td className="r">{fmt(r.balance)}</td></tr>)}
        </tbody>
        <tfoot><tr><td /><td>Closing balance</td><td /><td /><td /><td className="r">{fmt(st.closing)}</td></tr></tfoot>
      </table>
      <div className="inv-note">Computer-generated statement. Please contact the shop if anything here does not match your records.</div>
    </article>, root);
}

function PaymentForm({ c, onClose }: { c: Customer; onClose: () => void }) {
  const [amt, setAmt] = useState(''), [mode, setMode] = useState<PayInMode>('cash'), [note, setNote] = useState('');
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try {
      const r = await api<{ ref: string; balance: number }>('POST', `/api/customers/${c.id}/payments`, { amount: toP(amt), mode, note: note.trim() });
      invalidate(['customers', 'stats']);
      toast(`Payment ${r.ref} saved. ${r.balance > 0 ? 'Still owes ' + fmt(r.balance) + '.' : 'Account settled.'}`);
      onClose();
    } catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label="Take payment">
      <form className="dlg" onSubmit={submit}>
        <DlgHead title={`Payment from ${c.name}`} onClose={onClose} />
        <div className="body">
          <p className="small muted">Owes {fmt(c.balance)}.</p>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <label className="fld"><span>Amount received (₹)</span><input className="inp r" autoFocus required inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} placeholder={(c.balance / 100).toFixed(2)} /></label>
            <button className="btn sm" type="button" onClick={() => setAmt((c.balance / 100).toFixed(2))}>Full amount</button>
          </div>
          <Seg label="Paid by" value={mode} options={PAY_MODES} onChange={setMode} />
          <label className="fld"><span>Note (optional)</span><input className="inp" maxLength={80} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Cheque no., UPI ref…" /></label>
          {err && <div className="form-err" role="alert">{err}</div>}
        </div>
        <footer><button className="btn" type="button" onClick={onClose}>Cancel</button><button className="btn pri" type="submit" disabled={busy || toP(amt) <= 0}>{busy ? <span className="spin sm" /> : 'Save payment ' + (toP(amt) > 0 ? fmt(toP(amt)) : '')}</button></footer>
      </form>
    </Modal>
  );
}

function AdjustForm({ c, onClose }: { c: Customer; onClose: () => void }) {
  const [dir, setDir] = useState<'less' | 'more'>('less'), [amt, setAmt] = useState(''), [note, setNote] = useState('');
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try {
      const r = await api<{ balance: number }>('POST', `/api/customers/${c.id}/adjust`, { amount: (dir === 'less' ? -1 : 1) * toP(amt), note: note.trim() });
      invalidate(['customers']);
      toast(`Balance is now ${fmt(r.balance)}.`);
      onClose();
    } catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label="Adjust balance">
      <form className="dlg" onSubmit={submit}>
        <DlgHead title={`Adjust ${c.name}’s balance`} onClose={onClose} />
        <div className="body">
          <p className="small muted">For opening balances, discounts on old dues, advances or corrections. Owes {fmt(c.balance)} now.</p>
          <Seg label="Direction" value={dir} options={[['less', 'Take off (they owe less)'], ['more', 'Add (they owe more)']]} onChange={setDir} />
          <label className="fld"><span>Amount (₹)</span><input className="inp r" autoFocus required inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} /></label>
          <label className="fld"><span>Reason</span><input className="inp" required maxLength={80} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Opening balance, settlement discount…" /></label>
          {err && <div className="form-err" role="alert">{err}</div>}
        </div>
        <footer><button className="btn" type="button" onClick={onClose}>Cancel</button><button className="btn pri" type="submit" disabled={busy || toP(amt) <= 0}>{busy ? <span className="spin sm" /> : 'Save adjustment'}</button></footer>
      </form>
    </Modal>
  );
}

function CustomerForm({ c, own, onClose }: { c: Customer | null; own: boolean; onClose: () => void }) {
  const [f, setF] = useState({ name: c?.name ?? '', phone: c?.phone ?? '', gstin: c?.gstin ?? '', address: c?.address ?? '', notes: c?.notes ?? '', limitS: c?.limit ? (c.limit / 100).toFixed(0) : '' });
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(''); setBusy(true);
    const body = { name: f.name, phone: f.phone, gstin: f.gstin, address: f.address, notes: f.notes, ...(own ? { limit: toP(f.limitS) } : {}) };
    try {
      if (c) await api('PUT', `/api/customers/${c.id}`, body); else await api('POST', '/api/customers', body);
      invalidate(['customers']);
      toast(c ? 'Customer saved' : 'Customer added');
      onClose();
    } catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label={c ? 'Edit customer' : 'Add customer'}>
      <form className="dlg" onSubmit={submit}>
        <DlgHead title={c ? 'Edit customer' : 'Add customer'} onClose={onClose} />
        <div className="body">
          <label className="fld"><span>Name</span><input className="inp" required autoFocus maxLength={60} value={f.name} onChange={(e) => set('name')(e.target.value)} /></label>
          <div className="row">
            <label className="fld"><span>Mobile (WhatsApp)</span><input className="inp" inputMode="tel" maxLength={16} value={f.phone} onChange={(e) => set('phone')(e.target.value)} /></label>
            <label className="fld"><span>GSTIN</span><input className="inp code" maxLength={15} value={f.gstin} onChange={(e) => set('gstin')(e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, ''))} /></label>
          </div>
          <label className="fld"><span>Address</span><input className="inp" maxLength={200} value={f.address} onChange={(e) => set('address')(e.target.value)} /></label>
          <label className="fld"><span>Notes</span><input className="inp" maxLength={300} value={f.notes} onChange={(e) => set('notes')(e.target.value)} placeholder="Contractor, site, pays monthly…" /></label>
          <label className="fld"><span>Credit limit (₹, empty = no limit)</span><input className="inp r" inputMode="decimal" disabled={!own} value={f.limitS} onChange={(e) => set('limitS')(e.target.value)} />
            {!own && <span className="small muted">Only the owner can change the credit limit.</span>}</label>
          {err && <div className="form-err" role="alert">{err}</div>}
        </div>
        <footer><button className="btn" type="button" onClick={onClose}>Cancel</button><button className="btn pri" type="submit" disabled={busy}>{busy ? <span className="spin sm" /> : c ? 'Save customer' : 'Add customer'}</button></footer>
      </form>
    </Modal>
  );
}
