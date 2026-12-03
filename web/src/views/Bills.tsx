import { useState } from 'react';
import { useBoot, useSales, useReturns } from '../api.ts';
import { PageHead, DateIn, Loading, download, Empty, SearchBox } from '../ui.tsx';
import { fmt, fmtD, fmtDT, fmtT, qf, addDays, today, plural } from '../format.ts';
import { BillModal, payLabel } from './Invoice.tsx';
import type { SaleSummary } from '../../../shared/types.ts';
import { useFeature } from '../plan.tsx';

/** Bill rows; clicking one opens the bill (or calls onOpen). */
export function SalesTable({ rows, onOpen, foot }: { rows?: SaleSummary[]; onOpen?: (s: SaleSummary) => void; foot?: React.ReactNode }) {
  const [open, setOpen] = useState<string | null>(null);
  return <>
    <table className="t">
      <thead><tr><th>Bill</th><th>When</th><th>Cashier</th><th>Items</th><th>Paid by</th><th className="r">Total</th></tr></thead>
      <tbody>
        {!rows ? <Loading cols={6} /> : rows.map((s) => (
          <tr key={s.id} className="click" tabIndex={0} onClick={() => (onOpen ? onOpen(s) : setOpen(s.id))} onKeyDown={(e) => { if (e.key === 'Enter') (onOpen ? onOpen(s) : setOpen(s.id)); }}>
            <td><b style={{ fontWeight: 600 }}>{s.no}</b>{s.hasReturn && <> <span className="pill warn">Return</span></>}{s.isExchange && <> <span className="pill info">Exchange</span></>}</td>
            <td>{fmtD(s.d)}, {fmtT(s.ts)}</td>
            <td>{s.byName}</td>
            <td>{plural(s.items, 'item')}<span className="sub">{s.first}{s.items > 1 ? ` and ${s.items - 1} more` : ''}</span></td>
            <td>{payLabel(s.pay).replace(/^./, (c) => c.toUpperCase())}</td>
            <td className="r"><b>{fmt(s.total)}</b></td>
          </tr>
        ))}
      </tbody>
      {foot}
    </table>
    {open && <BillModal id={open} onClose={() => setOpen(null)} />}
  </>;
}

export function Bills() {
  const boot = useBoot();
  const own = boot.data?.me?.role === 'owner';
  const [tab, setTab] = useState<'sales' | 'returns'>('sales');
  const [f, setF] = useState({ q: '', from: own ? '' : addDays(today(), -7), to: '', by: '', mode: '' });
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const sales = useSales({ ...f, q: f.q.trim() });
  const rets = useReturns({ q: f.q.trim(), from: f.from, to: f.to, by: f.by });
  const staff = boot.data?.staff || [];
  const khata = useFeature('khata');

  return <>
    <PageHead title="Bills" sub="Open a bill to see it again, print it or start a return.">
      {own && <button className="btn" type="button" onClick={() => download('/api/export/bills.csv' + (f.from || f.to ? `?${new URLSearchParams({ ...(f.from ? { from: f.from } : {}), ...(f.to ? { to: f.to } : {}) })}` : ''))}>Download bills</button>}
    </PageHead>
    <div className="pbody">
      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'sales'} onClick={() => setTab('sales')}>Bills</button>
        <button type="button" role="tab" aria-selected={tab === 'returns'} onClick={() => setTab('returns')}>Returns</button>
      </div>
      <div className="bar">
        <SearchBox value={f.q} onChange={set('q')} placeholder={tab === 'sales' ? 'Search bill number, product or customer…' : 'Search return or bill number…'} />
        <DateIn label="From" value={f.from} onChange={set('from')} max={today()} />
        <DateIn label="Up to" value={f.to} onChange={set('to')} max={today()} />
        <label className="fld"><span>Cashier</span><select className="inp" value={f.by} onChange={(e) => set('by')(e.target.value)}><option value="">Everyone</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        {tab === 'sales' && <label className="fld"><span>Paid by</span><select className="inp" value={f.mode} onChange={(e) => set('mode')(e.target.value)}>
          <option value="">Any</option><option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="split">Split</option><option value="exchange">Exchange</option>{khata && <option value="credit">Credit</option>}</select></label>}
      </div>
      {tab === 'sales' ? (
        sales.data && !sales.data.rows.length ? <div className="tw"><Empty>No bills match these filters.</Empty></div> :
        <div className="tw"><SalesTable rows={sales.data?.rows} foot={sales.data && <tfoot><tr><td colSpan={5}>{plural(sales.data.count, 'bill')}{sales.data.count > sales.data.rows.length ? `, showing the latest ${sales.data.rows.length}` : ''}</td><td className="r">{fmt(sales.data.total)}</td></tr></tfoot>} /></div>
      ) : (
        <div className="tw"><table className="t">
          <thead><tr><th>Return</th><th>When</th><th>Against bill</th><th>Items</th><th>Reason</th><th>Settled by</th><th>Cashier</th><th className="r">Amount</th></tr></thead>
          <tbody>{!rets.data ? <Loading cols={8} /> : rets.data.rows.length ? rets.data.rows.map((r) => (
            <tr key={r.id}><td><b style={{ fontWeight: 600 }}>{r.no}</b></td><td>{fmtDT(r.ts)}</td><td>{r.saleNo}</td>
              <td>{r.lines.map((l, i) => <div key={i}>{l.n} × {qf(l.q)}{l.restock ? '' : ' (damaged)'}</div>)}</td><td>{r.reason}</td>
              <td>{r.mode === 'exchange' ? 'Exchange' + (r.exNo ? ', bill ' + r.exNo : '') : r.mode === 'credit' ? 'Taken off customer account' : r.mode === 'upi' ? 'UPI refund' : 'Cash refund'}</td><td>{r.byName}</td><td className="r"><b>{fmt(r.total)}</b></td></tr>
          )) : <tr><td colSpan={8}><Empty>No returns in these dates.</Empty></td></tr>}</tbody>
          {rets.data && rets.data.count > 0 && <tfoot><tr><td colSpan={7}>{plural(rets.data.count, 'return')}</td><td className="r">{fmt(rets.data.total)}</td></tr></tfoot>}
        </table></div>
      )}
    </div>
  </>;
}
