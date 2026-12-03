import { useState } from 'react';
import { useStats } from '../api.ts';
import { PageHead, Seg, download, Empty } from '../ui.tsx';
import { fmt, fmtDY, qf, rangeOf, addDays, today } from '../format.ts';

type Range = 'today' | '7d' | 'month' | '30d' | 'custom';

function Line({ l, v, b, indent, minus, neg }: { l: string; v: number; b?: boolean; indent?: boolean; minus?: boolean; neg?: boolean }) {
  return <tr><td style={{ fontWeight: b ? 600 : undefined, paddingLeft: indent ? 26 : undefined }}>{l}</td><td className="r" style={{ fontWeight: b ? 600 : undefined, color: neg && v < 0 ? 'var(--bad)' : undefined }}>{minus && v ? '− ' : ''}{fmt(v)}</td></tr>;
}

export function Reports() {
  const [range, setRange] = useState<Range>('month');
  const [cf, setCf] = useState({ from: addDays(today(), -29), to: today() });
  const [from, to] = rangeOf(range, cf.from, cf.to);
  const q = useStats(from, to);
  const st = q.data;
  return <>
    <PageHead title="Reports" sub={`${fmtDY(from)} to ${fmtDY(to)}`}>
      <Seg value={range} label="Period" options={[['today', 'Today'], ['7d', '7 days'], ['month', 'This month'], ['30d', '30 days'], ['custom', 'Custom']]} onChange={setRange} />
      {range === 'custom' && <>
        <input type="date" className="inp" style={{ width: 150 }} value={cf.from} max={today()} onChange={(e) => setCf({ ...cf, from: e.target.value })} aria-label="From" />
        <input type="date" className="inp" style={{ width: 150 }} value={cf.to} max={today()} onChange={(e) => setCf({ ...cf, to: e.target.value })} aria-label="To" />
      </>}
      <button className="btn" type="button" onClick={() => download(`/api/export/report.csv?from=${from}&to=${to}`)}>Download report</button>
    </PageHead>
    <div className="pbody">
      {q.isError ? <div className="err-box">{q.error.message}</div> : !st ? <div className="empty"><span className="spin" /></div> : <>
        <div className="dgrid" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)' }}>
          <section className="panel"><header><h2>Profit and loss</h2></header><div className="pad">
            <table className="t"><tbody>
              <Line l="Sales billed to customers" v={st.gross} />
              <Line l="Returns refunded" v={st.ret} minus />
              <Line l="Net sales, GST included" v={st.net} b />
              <Line l="GST collected, payable to government" v={st.tax} minus indent />
              <Line l="Round-off on bills" v={st.round} indent />
              <Line l="Sales before GST" v={st.taxable + st.round} b />
              <Line l="Cost of the goods sold" v={st.cogs} minus />
              <Line l="Gross profit" v={st.gp} b neg />
              {st.expCat.map((e) => <Line key={e.n} l={e.n} v={e.v} minus indent />)}
              <Line l="Total expenses" v={st.exp} minus />
              <tr><td style={{ font: '600 20px var(--disp)', borderTop: '2px solid var(--ink)' }}>Net profit</td><td className="r" style={{ font: '600 22px var(--disp)', borderTop: '2px solid var(--ink)', color: st.np < 0 ? 'var(--bad)' : 'var(--ok)' }}>{fmt(st.np)}</td></tr>
            </tbody></table>
            <p className="note" style={{ margin: '10px 0 0' }}>Stock bought in this period: {fmt(st.purchases)}. Purchases are not counted as an expense here. Their cost is charged only when the goods are sold, which is what Cost of the goods sold shows. Discounts given: {fmt(st.disc)}.</p>
          </div></section>
          <div className="stack">
            <section className="panel"><header><h2>GST collected by rate</h2></header><div className="pad">
              <table className="t">
                <thead><tr><th>Rate</th><th className="r">Taxable value</th><th className="r">CGST</th><th className="r">SGST</th><th className="r">Total GST</th></tr></thead>
                <tbody>{st.byRate.length ? st.byRate.map((r) => { const c = Math.floor(r.tax / 2); return <tr key={r.g}><td>{r.g}%</td><td className="r">{fmt(r.tx)}</td><td className="r">{fmt(c)}</td><td className="r">{fmt(r.tax - c)}</td><td className="r"><b>{fmt(r.tax)}</b></td></tr>; })
                  : <tr><td colSpan={5}><Empty>No sales in this period.</Empty></td></tr>}</tbody>
                {st.byRate.length > 0 && <tfoot><tr><td>All rates</td><td className="r">{fmt(st.taxable)}</td><td /><td /><td className="r">{fmt(st.tax)}</td></tr></tfoot>}
              </table>
            </div></section>
            <section className="panel"><header><h2>Money received</h2></header><div className="pad">
              <table className="t"><tbody>
                <Line l="Cash from bills" v={st.mode.cash} />
                {st.collected.cash > 0 && <Line l="Cash collected from customer accounts" v={st.collected.cash} />}
                <Line l="Cash refunds paid out" v={st.refundCash} minus />
                <Line l="Cash expenses paid" v={st.cashExp} minus />
                <Line l="Cash that should be in the drawer from this period" v={st.mode.cash + st.collected.cash - st.refundCash - st.cashExp} b neg />
                <Line l="UPI received" v={st.mode.upi + st.collected.upi} />
                <Line l="Card received" v={st.mode.card + st.collected.card} />
                {st.collected.bank > 0 && <Line l="Bank transfers from customer accounts" v={st.collected.bank} />}
                {st.credit > 0 && <Line l="Sold on credit (not yet received)" v={st.credit} />}
              </tbody></table>
            </div></section>
          </div>
        </div>
        <section className="panel" style={{ marginTop: 12 }}><header><h2>Product-wise sales</h2></header><div className="pad">
          <div className="tw" style={{ maxHeight: 420 }}><table className="t">
            <thead><tr><th>Product</th><th className="r">Quantity sold</th><th className="r">Sales</th><th className="r">Gross profit</th><th className="r">Margin</th></tr></thead>
            <tbody>{st.byProd.length ? st.byProd.map((p) => (
              <tr key={p.id}><td>{p.n}</td><td className="r">{qf(p.q)} {p.u}</td><td className="r">{fmt(p.val)}</td><td className="r" style={{ color: p.gp < 0 ? 'var(--bad)' : undefined }}>{fmt(p.gp)}</td><td className="r">{p.val > 0 ? ((p.gp / p.val) * 100).toFixed(0) + '%' : ''}</td></tr>
            )) : <tr><td colSpan={5}><Empty>No sales in this period.</Empty></td></tr>}</tbody>
          </table></div>
        </div></section>
      </>}
    </div>
  </>;
}
