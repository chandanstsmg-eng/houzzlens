import { useState } from 'react';
import { useGst } from '../api.ts';
import { PageHead, download, Empty } from '../ui.tsx';
import { fmt, fmtDY, qf, today, MON } from '../format.ts';
import type { GstTax } from '../../../shared/types.ts';

/** yyyy-mm of the month before the shop's today */
const lastMonth = () => { const [y, m] = today().split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; };
const monthRange = (ym: string): [string, string] => {
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return [`${ym}-01`, `${ym}-${String(last).padStart(2, '0')}`];
};

/** Tax columns: IGST only when there is any, so a shop selling within its state sees CGST and SGST. */
function TaxCells({ t, igst }: { t: GstTax; igst: boolean }) {
  return <>
    <td className="r">{fmt(t.taxable)}</td>
    {igst && <td className="r">{fmt(t.igst)}</td>}
    <td className="r">{fmt(t.cgst)}</td><td className="r">{fmt(t.sgst)}</td>
    <td className="r"><b>{fmt(t.tax)}</b></td>
  </>;
}
const TaxHead = ({ igst }: { igst: boolean }) => <><th className="r">Taxable value</th>{igst && <th className="r">IGST</th>}<th className="r">CGST</th><th className="r">SGST</th><th className="r">Total GST</th></>;

export function Gst() {
  const [ym, setYm] = useState(lastMonth);
  const [from, to] = monthRange(ym);
  const q = useGst(from, to);
  const g = q.data;
  const igst = !!g && (g.totals.b2b.igst !== 0 || g.totals.b2c.igst !== 0 || g.totals.cn.igst !== 0);
  const cols = igst ? 5 : 4;
  const [y, m] = ym.split('-').map(Number);
  const csv = (part: string) => download(`/api/gst.csv?from=${from}&to=${to}&part=${part}`);
  const Dl = ({ part }: { part: string }) => <button className="btn sm" type="button" onClick={() => csv(part)}>Download CSV</button>;

  return <>
    <PageHead title="GST returns" sub={`GSTR-1 figures for ${MON[m - 1]} ${y}, ${fmtDY(from)} to ${fmtDY(to)}`}>
      <label className="fld" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}><span className="small muted">Month</span>
        <input type="month" className="inp" style={{ width: 170 }} value={ym} max={today().slice(0, 7)} onChange={(e) => e.target.value && setYm(e.target.value)} aria-label="Month" /></label>
    </PageHead>
    <div className="pbody stack">
      {q.isError ? <div className="err-box">{q.error.message}</div> : !g ? <div className="empty"><span className="spin" /></div> : <>
        {g.warnings.map((w) => <div key={w} className="banner warn" role="status"><span>{w}</span></div>)}

        <section className="panel"><header><h2>Summary</h2></header><div className="pad">
          <table className="t">
            <thead><tr><th>Part</th><TaxHead igst={igst} /></tr></thead>
            <tbody>
              <tr><td>B2B invoices (customers with GSTIN)</td><TaxCells t={g.totals.b2b} igst={igst} /></tr>
              <tr><td>B2C sales, after B2C returns</td><TaxCells t={g.totals.b2c} igst={igst} /></tr>
              <tr><td>Less credit notes to registered customers</td><TaxCells t={g.totals.cdnr} igst={igst} /></tr>
            </tbody>
            <tfoot><tr><td>Net outward supplies</td><TaxCells t={g.totals.net} igst={igst} /></tr></tfoot>
          </table>
          <p className="note" style={{ margin: '10px 0 0' }}>Shop GSTIN {g.shopGstin || 'not set'}. These totals match the GST shown in Reports for the same dates. Give the CSV files to your accountant for filing GSTR-1.</p>
        </div></section>

        <section className="panel"><header><h2>B2B invoices</h2><Dl part="b2b" /></header><div className="pad">
          <div className="tw" style={{ maxHeight: 420 }}><table className="t">
            <thead><tr><th>Invoice</th><th>Customer</th><th>Place of supply</th><th className="r">Rate</th><TaxHead igst={igst} /></tr></thead>
            <tbody>{g.b2b.length ? g.b2b.map((r) => (
              <tr key={r.no + r.rate}><td><b style={{ fontWeight: 500 }}>{r.no}</b><span className="sub">{fmtDY(r.d)} · invoice {fmt(r.value)}</span></td>
                <td>{r.name}<span className="sub">{r.gstin}</span></td><td>{r.pos} {r.posName}{r.inter && <span className="sub">Inter-state</span>}</td><td className="r">{r.rate}%</td><TaxCells t={r} igst={igst} /></tr>
            )) : <tr><td colSpan={cols + 4}><Empty>No bills to customers with a GSTIN this month.</Empty></td></tr>}</tbody>
          </table></div>
        </div></section>

        <section className="panel"><header><h2>B2C sales by rate</h2><Dl part="b2c" /></header><div className="pad">
          <table className="t">
            <thead><tr><th>Rate</th><th>Place of supply</th><th className="r">Bills</th><TaxHead igst={igst} /></tr></thead>
            <tbody>{g.b2c.length ? g.b2c.map((r) => (
              <tr key={`${r.rate}-${r.pos}-${r.inter}`}><td>{r.rate}%</td><td>{r.pos} {r.posName}</td><td className="r">{r.docs}</td><TaxCells t={r} igst={igst} /></tr>
            )) : <tr><td colSpan={cols + 3}><Empty>No B2C sales this month.</Empty></td></tr>}</tbody>
          </table>
        </div></section>

        <section className="panel"><header><h2>HSN summary</h2><Dl part="hsn" /></header><div className="pad">
          <div className="tw" style={{ maxHeight: 420 }}><table className="t">
            <thead><tr><th>HSN</th><th>Description</th><th className="r">Quantity</th><th className="r">Rate</th><TaxHead igst={igst} /></tr></thead>
            <tbody>{g.hsn.length ? g.hsn.map((r) => (
              <tr key={`${r.hsn}-${r.uqc}-${r.rate}`}><td>{r.hsn || <span className="pill warn">No HSN</span>}</td><td>{r.desc}</td><td className="r">{qf(r.qty)} {r.uqc}</td><td className="r">{r.rate}%</td><TaxCells t={r} igst={igst} /></tr>
            )) : <tr><td colSpan={cols + 4}><Empty>No sales this month.</Empty></td></tr>}</tbody>
          </table></div>
        </div></section>

        <section className="panel"><header><h2>Credit notes (returns)</h2><Dl part="cn" /></header><div className="pad">
          <div className="tw" style={{ maxHeight: 420 }}><table className="t">
            <thead><tr><th>Note</th><th>Against bill</th><th>Customer</th><th className="r">Rate</th><TaxHead igst={igst} /></tr></thead>
            <tbody>{g.cn.length ? g.cn.map((r) => (
              <tr key={r.no + r.rate}><td><b style={{ fontWeight: 500 }}>{r.no}</b><span className="sub">{fmtDY(r.d)}</span></td><td>{r.saleNo}<span className="sub">{fmtDY(r.saleDay)}</span></td>
                <td>{r.name}<span className="sub">{r.type === 'B2B' ? r.gstin : 'Unregistered (B2C)'}</span></td><td className="r">{r.rate}%</td><TaxCells t={r} igst={igst} /></tr>
            )) : <tr><td colSpan={cols + 4}><Empty>No returns this month.</Empty></td></tr>}</tbody>
          </table></div>
          <p className="note" style={{ margin: '10px 0 0' }}>Returns from customers without a GSTIN are already taken off the B2C figures above. Returns from registered customers are reported as credit notes (CDNR).</p>
        </div></section>

        <section className="panel"><header><h2>Documents issued</h2></header><div className="pad">
          <table className="t">
            <thead><tr><th>Document</th><th>From</th><th>To</th><th className="r">Total</th><th className="r">Cancelled</th></tr></thead>
            <tbody>{g.docs.length ? g.docs.map((d) => <tr key={d.kind}><td>{d.kind}</td><td>{d.from}</td><td>{d.to}</td><td className="r">{d.count}</td><td className="r">{d.cancelled}</td></tr>)
              : <tr><td colSpan={5}><Empty>No bills this month.</Empty></td></tr>}</tbody>
          </table>
        </div></section>
      </>}
    </div>
  </>;
}
