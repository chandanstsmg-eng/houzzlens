import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSale, useShop } from '../api.ts';
import { Modal, DlgHead, navigate, toastErr, saveBlob } from '../ui.tsx';
import { fmt, fmtDY, fmtT, fmtD, qf } from '../format.ts';
import { rateSplit, inWords } from '../../../shared/calc.ts';
import type { Sale, Shop, Pay } from '../../../shared/types.ts';

export const payLabel = (p: Pay) => p.mode === 'split'
  ? ([['cash', 'cash'], ['upi', 'UPI'], ['card', 'card']] as const).filter(([k]) => p[k]).map(([k, l]) => l + ' ' + fmt(p[k])).join(', ')
  : ({ cash: 'cash', upi: 'UPI', card: 'card' } as Record<string, string>)[p.mode] || 'exchange';

export function InvoiceView({ s, shop }: { s: Sale; shop: Shop }) {
  const split = rateSplit(s.lines);
  const c = s.cust;
  const gst = !!shop.gstin;   // without a GSTIN the shop issues a plain bill, not a tax invoice
  return (
    <div className="inv">
      <div className="top">
        <div><h3>{shop.name}</h3><div className="small">{shop.addr}</div><div className="small">{[shop.phone && 'Phone ' + shop.phone, shop.gstin && 'GSTIN ' + shop.gstin].filter(Boolean).join('  ')}</div></div>
        <div style={{ textAlign: 'right' }}><b>{gst ? 'Tax invoice' : 'Bill'} {s.no}</b><div className="small">{fmtDY(s.d)}, {fmtT(s.ts)}</div><div className="small">Billed by {s.byName}</div></div>
      </div>
      {(c.name || c.phone || c.gstin) && <div className="small"><b>Customer</b> {[c.name, c.phone, c.gstin && 'GSTIN ' + c.gstin].filter(Boolean).join(', ')}</div>}
      <table>
        <thead><tr><th>No.</th><th>Item</th>{gst && <th className="hsn">HSN</th>}<th className="r">Qty</th><th className="r">Rate</th>{gst && <th className="r gstc">GST</th>}<th className="r">Amount</th></tr></thead>
        <tbody>{s.lines.map((l, i) => (
          <tr key={i}><td>{i + 1}</td><td>{l.n}</td>{gst && <td className="hsn">{l.hsn}</td>}<td className="r">{qf(l.q)} {l.u}</td><td className="r">{fmt(l.r)}</td>{gst && <td className="r gstc">{l.g}%</td>}<td className="r">{fmt(Math.round(l.q * l.r))}</td></tr>
        ))}</tbody>
      </table>
      <div className="sumr">
        <div className="small" style={{ flex: 1, minWidth: 220 }}>
          {gst && <table><thead><tr><th>GST rate</th><th className="r">Taxable</th><th className="r">CGST</th><th className="r">SGST</th></tr></thead>
            <tbody>{split.map((r) => <tr key={r.g}><td>{r.g}%</td><td className="r">{fmt(r.tx)}</td><td className="r">{fmt(r.cgst)}</td><td className="r">{fmt(r.sgst)}</td></tr>)}</tbody></table>}
          <div style={{ marginTop: 6 }}>{inWords(s.total)}</div>
        </div>
        <div className="tot num">
          <div><span>Items total</span><span>{fmt(s.sub)}</span></div>
          {s.disc > 0 && <div><span>Discount</span><span>− {fmt(s.disc)}</span></div>}
          {s.round !== 0 && <div><span>Round off</span><span>{fmt(s.round)}</span></div>}
          <div style={{ fontWeight: 600, fontSize: 18, borderTop: '2px solid var(--ink)', paddingTop: 5 }}><span>Total</span><span>{fmt(s.total)}</span></div>
          {s.credit && <div><span>Less return {s.credit.no}</span><span>− {fmt(s.credit.amt)}</span></div>}
          <div className="small muted"><span>{s.refund ? 'Refunded in cash ' + fmt(s.refund) : 'Paid by ' + payLabel(s.pay)}</span><span /></div>
        </div>
      </div>
      {shop.footer && <div className="small muted" style={{ marginTop: 10, borderTop: '1px solid var(--line2)', paddingTop: 8 }}>{shop.footer}</div>}
    </div>
  );
}

/** Renders the bill into the print area and opens the browser's print dialog. */
function PrintBill({ s, shop, onDone }: { s: Sale; shop: Shop; onDone: () => void }) {
  const root = document.getElementById('print-root')!;
  useEffect(() => {
    root.className = shop.paper === '80mm' ? 'p80' : '';
    const t = setTimeout(() => { window.print(); onDone(); }, 50);
    return () => clearTimeout(t);
  }, []);
  return createPortal(<InvoiceView s={s} shop={shop} />, root);
}

export async function billPDF(s: Sale, sh: Shop) {
  const { jsPDF } = await import('jspdf');
  const fmtPaper = sh.paper === 'a4' ? 'a4' : 'a5';
  const doc = new jsPDF({ unit: 'mm', format: fmtPaper });
  const W = fmtPaper === 'a4' ? 210 : 148, H = fmtPaper === 'a4' ? 297 : 210, M = 10, R = W - M, k = W / 148;
  const m = (p: number) => (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const X = (x: number) => M + (x - M) * k;
  let y = 14;
  const T = (t: string | string[] | number, x: number, yy: number, o?: any) => doc.text(typeof t === 'number' ? String(t) : t, x, yy, o || {});
  doc.setFont('helvetica', 'bold'); doc.setFontSize(14); T(sh.name, M, y); doc.setFontSize(10); T(sh.gstin ? 'TAX INVOICE' : 'BILL', R, y, { align: 'right' });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8); y += 5;
  doc.splitTextToSize(sh.addr || '', 80 * k).forEach((l: string) => { T(l, M, y); y += 3.6; });
  T([sh.phone ? 'Phone ' + sh.phone : '', sh.gstin ? 'GSTIN ' + sh.gstin : ''].filter(Boolean).join('   '), M, y);
  T('Bill ' + s.no, R, 19, { align: 'right' }); T(fmtDY(s.d) + ', ' + fmtT(s.ts), R, 22.6, { align: 'right' }); T('Billed by ' + s.byName, R, 26.2, { align: 'right' });
  y = Math.max(y, 27) + 3; doc.setLineWidth(0.4); doc.line(M, y, R, y); y += 5;
  const c = s.cust;
  if (c.name || c.phone || c.gstin) { T('Customer: ' + [c.name, c.phone, c.gstin && 'GSTIN ' + c.gstin].filter(Boolean).join(', '), M, y); y += 5; }
  const head = () => {
    doc.setFont('helvetica', 'bold'); T('No.', M, y); T('Item', M + 8, y); T('HSN', X(78), y); T('Qty', X(100), y, { align: 'right' }); T('Rate', X(116), y, { align: 'right' }); T('GST', X(124), y, { align: 'right' }); T('Amount', R, y, { align: 'right' });
    y += 1.8; doc.setLineWidth(0.2); doc.line(M, y, R, y); y += 4; doc.setFont('helvetica', 'normal');
  };
  head();
  s.lines.forEach((l, i) => {
    const nm = doc.splitTextToSize(l.n, 58 * k);
    if (y + nm.length * 3.6 > H - 14) { doc.addPage(); y = 14; head(); }
    T(i + 1, M, y); T(nm, M + 8, y); T(l.hsn || '', X(78), y); T(qf(l.q) + ' ' + l.u, X(100), y, { align: 'right' }); T(m(l.r), X(116), y, { align: 'right' }); T(l.g + '%', X(124), y, { align: 'right' }); T(m(Math.round(l.q * l.r)), R, y, { align: 'right' });
    y += nm.length * 3.6 + 1.4;
  });
  if (y > H - 50) { doc.addPage(); y = 14; }
  doc.line(M, y, R, y); y += 5; const y0 = y;
  const tr = (a: string, b: string, bold?: boolean) => { doc.setFont('helvetica', bold ? 'bold' : 'normal'); T(a, X(96), y); T(b, R, y, { align: 'right' }); y += 4.2; };
  tr('Items total', m(s.sub)); if (s.disc) tr('Discount', '- ' + m(s.disc)); if (s.round) tr('Round off', m(s.round));
  doc.setFontSize(10); tr('Total  Rs.', m(s.total), true); doc.setFontSize(8);
  if (s.credit) tr('Less return ' + s.credit.no, '- ' + m(s.credit.amt));
  tr(s.refund ? 'Refunded in cash' : 'Paid by ' + payLabel(s.pay).replace(/₹/g, 'Rs.'), s.refund ? m(s.refund) : '');
  let yl = y0;
  if (sh.gstin) {
    doc.setFont('helvetica', 'bold'); T('GST', M, yl); T('Taxable', X(40), yl, { align: 'right' }); T('CGST', X(58), yl, { align: 'right' }); T('SGST', X(76), yl, { align: 'right' }); yl += 4; doc.setFont('helvetica', 'normal');
    rateSplit(s.lines).forEach((r) => { T(r.g + '%', M, yl); T(m(r.tx), X(40), yl, { align: 'right' }); T(m(r.cgst), X(58), yl, { align: 'right' }); T(m(r.sgst), X(76), yl, { align: 'right' }); yl += 4; });
  }
  y = Math.max(y, yl) + 3; doc.splitTextToSize(inWords(s.total), W - 2 * M).forEach((l: string) => { T(l, M, y); y += 3.8; });
  if (sh.footer) { y += 3; doc.setTextColor(90); doc.splitTextToSize(sh.footer, W - 2 * M).forEach((l: string) => { T(l, M, y); y += 3.6; }); }
  saveBlob(doc.output('blob'), 'Bill-' + s.no + '.pdf');
}

/** The bill dialog: after billing (fresh) or when a saved bill is reopened. */
export function BillModal({ id, fresh, change, onClose, sale: given }: { id: string; fresh?: boolean; change?: number; onClose: () => void; sale?: Sale }) {
  const q = useSale(given ? null : id);
  const shop = useShop();
  const s = given || q.data;
  const [printing, setPrinting] = useState(false), [pdf, setPdf] = useState(false);
  useEffect(() => {
    if (!fresh) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'F9' || (e.key === 'Enter' && (e.target as HTMLElement)?.tagName !== 'BUTTON')) { e.preventDefault(); onClose(); } };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [fresh, onClose]);
  return (
    <Modal onClose={onClose} label="Bill">
      <div className="dlg wide">
        <DlgHead title={s ? (fresh ? `Bill ${s.no} saved` : `Bill ${s.no}`) : 'Bill'} onClose={onClose} />
        <div className="body">
          {!s || !shop.data ? (q.isError ? <div className="err-box">{q.error.message}</div> : <div className="empty"><span className="spin" /></div>) : <>
            {fresh && s.pay.mode === 'cash' && !!change && <div className="banner info"><span>Return <b>{fmt(change)}</b> change to the customer.</span></div>}
            {fresh && s.refund > 0 && <div className="banner warn"><span>Pay the customer {fmt(s.refund)} in cash for the exchange difference.</span></div>}
            <InvoiceView s={s} shop={shop.data} />
            {s.returns.length > 0 && <div className="banner warn"><span>{s.returns.map((r) => `Return ${r.no} on ${fmtD(r.d)} for ${fmt(r.total)}`).join('. ')}.</span></div>}
            {printing && <PrintBill s={s} shop={shop.data} onDone={() => setPrinting(false)} />}
          </>}
        </div>
        <footer>
          {!fresh && s && <button className="btn" type="button" style={{ marginRight: 'auto' }} onClick={() => { onClose(); navigate('/returns?bill=' + s.id); }}>Return or exchange items</button>}
          <button className="btn" type="button" disabled={!s || !shop.data || pdf} onClick={async () => { setPdf(true); try { await billPDF(s!, shop.data!); } catch (e) { toastErr(e); } finally { setPdf(false); } }}>{pdf ? <span className="spin sm" /> : 'Download PDF'}</button>
          <button className="btn dark" type="button" disabled={!s || !shop.data} onClick={() => setPrinting(true)}>Print</button>
          <button className="btn pri" type="button" onClick={onClose}>{fresh ? 'New bill' : 'Close'}</button>
        </footer>
      </div>
    </Modal>
  );
}
