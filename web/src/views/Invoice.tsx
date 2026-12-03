import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useSale, useShop, useBoot, api, invalidate, useWaStatus } from '../api.ts';
import { waLink } from '../wa.ts';
import { normPhone } from '../../../shared/calc.ts';
import { Modal, DlgHead, Seg, navigate, toast, toastErr, saveBlob } from '../ui.tsx';
import { fmt, fmtDY, fmtT, fmtD, qf } from '../format.ts';
import { inWords } from '../../../shared/calc.ts';
import type { Sale, Shop } from '../../../shared/types.ts';
import { payLabel, facts, money, phone, PAPERS, makeBillPDF, type QuoteDoc } from '../billpdf.ts';
export { payLabel, type QuoteDoc };

export function InvoiceView({ s, shop, paper = shop.paper, quote }: { s: Sale; shop: Shop; paper?: Shop['paper']; quote?: QuoteDoc }) {
  return paper === '80mm' ? <Receipt s={s} shop={shop} quote={quote} /> : <PageInvoice s={s} shop={shop} quote={quote} />;
}

function PageInvoice({ s, shop, quote }: { s: Sale; shop: Shop; quote?: QuoteDoc }) {
  const f = facts(s, shop, quote), c = s.cust;
  return (
    <article className="inv">
      <div className="inv-title"><b>{f.title}</b>{!quote && <span>Original for recipient</span>}</div>
      <header className="inv-shop">
        <h3>{shop.name}</h3>
        {shop.addr && <div>{shop.addr}</div>}
        <div className="inv-ids">
          {shop.phone && <span>Phone {shop.phone}</span>}
          {shop.gstin && <span>GSTIN <b>{shop.gstin}</b></span>}
          {f.shopState && <span>State {f.shopState.name} ({f.shopState.code})</span>}
        </div>
      </header>
      <section className="inv-parties">
        <div>
          <div className="inv-lab">{quote ? 'Quotation for' : 'Bill to'}</div>
          <b className="inv-cust">{c.name || 'Walk-in customer'}</b>
          {c.phone && <div>Mobile {phone(c.phone)}</div>}
          {c.gstin && <div>GSTIN <b>{c.gstin}</b></div>}
          {f.custState && <div>State {f.custState.name} ({f.custState.code})</div>}
        </div>
        <dl className="inv-facts">
          <dt>{f.noLabel}</dt><dd><b>{s.no}</b></dd>
          <dt>Date</dt><dd>{fmtDY(s.d)}, {fmtT(s.ts)}</dd>
          {f.gst && f.supply && <><dt>Place of supply</dt><dd>{f.supply}</dd></>}
          {quote ? <><dt>Valid until</dt><dd>{fmtDY(quote.validUntil)}</dd></> : <><dt>Payment</dt><dd>{f.paid}</dd></>}
          <dt>{quote ? 'Prepared by' : 'Billed by'}</dt><dd>{s.byName}</dd>
        </dl>
      </section>
      <table className="inv-items">
        <colgroup><col style={{ width: '6%' }} /><col /><col style={{ width: '13%' }} /><col style={{ width: '14%' }} />{f.gst && <col style={{ width: '9%' }} />}<col style={{ width: '16%' }} /></colgroup>
        <thead><tr><th>#</th><th>Item</th><th className="r">Qty</th><th className="r">Rate</th>{f.gst && <th className="r">GST</th>}<th className="r">Amount</th></tr></thead>
        <tbody>{s.lines.map((l, i) => (
          <tr key={i}>
            <td>{i + 1}</td>
            <td><span className="inv-item">{l.n}</span>{f.gst && l.hsn && <span className="inv-hsn">HSN {l.hsn}</span>}</td>
            <td className="r">{qf(l.q)} {l.u}</td>
            <td className="r">{money(l.r)}</td>
            {f.gst && <td className="r">{l.g}%</td>}
            <td className="r">{money(Math.round(l.q * l.r))}</td>
          </tr>
        ))}</tbody>
        <tfoot><tr><td /><td>{s.lines.length} {s.lines.length === 1 ? 'item' : 'items'}</td><td className="r">{qf(f.qty)}</td><td />{f.gst && <td />}<td className="r">{money(s.sub)}</td></tr></tfoot>
      </table>
      <section className="inv-sum">
        <div className="inv-left">
          {f.gst && <table className="inv-gst">
            <thead><tr><th>GST rate</th><th className="r">Taxable value</th>{f.igst ? <th className="r">IGST</th> : <><th className="r">CGST</th><th className="r">SGST</th></>}<th className="r">Total tax</th></tr></thead>
            <tbody>{f.split.map((r) => <tr key={r.g}><td>{r.g}%</td><td className="r">{money(r.tx)}</td>{f.igst ? <td className="r">{money(r.tax)}</td> : <><td className="r">{money(r.cgst)}</td><td className="r">{money(r.sgst)}</td></>}<td className="r">{money(r.tax)}</td></tr>)}</tbody>
            <tfoot><tr><td>Total</td><td className="r">{money(f.tax.tx)}</td>{f.igst ? <td className="r">{money(f.tax.tax)}</td> : <><td className="r">{money(f.tax.cgst)}</td><td className="r">{money(f.tax.sgst)}</td></>}<td className="r">{money(f.tax.tax)}</td></tr></tfoot>
          </table>}
          <div className="inv-words"><span className="inv-lab">Amount in words</span>{inWords(s.total)}</div>
        </div>
        <div className="inv-tot num">
          <div><span>Items total</span><span>{money(s.sub)}</span></div>
          {s.disc > 0 && <div><span>Discount</span><span>− {money(s.disc)}</span></div>}
          {f.gst && <div className="inv-incl"><span>Includes GST</span><span>{money(f.tax.tax)}</span></div>}
          {s.round !== 0 && <div><span>Round off</span><span>{s.round > 0 ? '+ ' : '− '}{money(Math.abs(s.round))}</span></div>}
          <div className="inv-grand"><span>Grand total</span><span>{fmt(s.total)}</span></div>
          {s.credit && <><div><span>Less return {s.credit.no}</span><span>− {money(s.credit.amt)}</span></div>
            {!f.khata && <div className="inv-net"><span>{s.refund ? 'Refunded' : 'Paid'}</span><span>{fmt(s.refund || s.total - s.credit.amt)}</span></div>}</>}
          {f.khata && <><div><span>Paid now</span><span>{money(f.khata.now)}</span></div>
            <div><span>On credit</span><span>{money(f.khata.credit)}</span></div>
            {f.khata.due !== null && <div className="inv-net"><span>Balance due</span><span>{fmt(f.khata.due)}</span></div>}</>}
        </div>
      </section>
      <footer className="inv-foot">
        <div className="inv-terms">{shop.footer && <><span className="inv-lab">Terms</span>{shop.footer}</>}</div>
        <div className="inv-sign"><span>For <b>{shop.name}</b></span><span className="inv-sign-line">Authorised signatory</span></div>
      </footer>
      <div className="inv-note">{quote ? `This is a quotation, not a bill. Prices are valid until ${fmtDY(quote.validUntil)} and depend on stock.` : `This is a computer-generated ${f.gst ? 'invoice' : 'bill'}. Thank you for shopping with us.`}</div>
    </article>
  );
}

/** Narrow layout for 80 mm thermal receipt printers. */
function Receipt({ s, shop, quote }: { s: Sale; shop: Shop; quote?: QuoteDoc }) {
  const f = facts(s, shop, quote), c = s.cust;
  return (
    <article className="rcpt">
      <header>
        <h3>{shop.name}</h3>
        {shop.addr && <div>{shop.addr}</div>}
        {shop.phone && <div>Phone {shop.phone}</div>}
        {shop.gstin && <div>GSTIN {shop.gstin}</div>}
        <div className="rcpt-title">{f.title}</div>
      </header>
      <div className="rcpt-rows">
        <div><span>{quote ? 'Quotation' : f.gst ? 'Invoice' : 'Bill'} {s.no}</span><span>{fmtD(s.d)} {fmtT(s.ts)}</span></div>
        {quote && <div><span>Valid until</span><span>{fmtD(quote.validUntil)}</span></div>}
        <div><span>{c.name || 'Walk-in customer'}</span><span>{c.phone && phone(c.phone)}</span></div>
        {c.gstin && <div><span>GSTIN {c.gstin}</span></div>}
      </div>
      <div className="rcpt-items">{s.lines.map((l, i) => (
        <div key={i}><div className="rcpt-nm">{l.n}</div>
          <div className="rcpt-calc"><span>{qf(l.q)} {l.u} × {money(l.r)}{f.gst ? ` · ${l.g}%` : ''}</span><span>{money(Math.round(l.q * l.r))}</span></div></div>
      ))}</div>
      <div className="rcpt-rows">
        <div><span>Items total ({s.lines.length})</span><span>{money(s.sub)}</span></div>
        {s.disc > 0 && <div><span>Discount</span><span>− {money(s.disc)}</span></div>}
        {s.round !== 0 && <div><span>Round off</span><span>{money(s.round)}</span></div>}
        <div className="rcpt-grand"><span>Total</span><span>{fmt(s.total)}</span></div>
        {s.credit && <div><span>Less return {s.credit.no}</span><span>− {money(s.credit.amt)}</span></div>}
        {!quote && <div><span>Paid by</span><span>{f.paid}</span></div>}
        {f.khata && <><div><span>Paid now</span><span>{money(f.khata.now)}</span></div><div><span>On credit</span><span>{money(f.khata.credit)}</span></div>
          {f.khata.due !== null && <div className="rcpt-grand"><span>Balance due</span><span>{fmt(f.khata.due)}</span></div>}</>}
      </div>
      {f.gst && <div className="rcpt-rows rcpt-gst">{f.split.map((r) => (
        <div key={r.g}><span>GST {r.g}% on {money(r.tx)}</span><span>{f.igst ? `IGST ${money(r.tax)}` : `C ${money(r.cgst)} S ${money(r.sgst)}`}</span></div>
      ))}</div>}
      <div className="rcpt-foot">{quote ? <div>Quotation, not a bill. Prepared by {s.byName}.</div> : <>{shop.footer && <div>{shop.footer}</div>}<div>Billed by {s.byName}. Thank you!</div></>}</div>
    </article>
  );
}

/** Puts the bill in the print area, sizes the page to the chosen paper and opens the print dialog. */
export function PrintBill({ s, shop, paper, onDone, quote }: { s: Sale; shop: Shop; paper: Shop['paper']; onDone: () => void; quote?: QuoteDoc }) {
  const root = document.getElementById('print-root')!;
  useEffect(() => {
    root.className = 'paper-' + paper;
    const css = document.createElement('style');
    css.textContent = paper === '80mm' ? '@page{size:80mm auto;margin:3mm}' : `@page{size:${paper === 'a4' ? 'A4' : 'A5'} portrait;margin:${paper === 'a4' ? 12 : 8}mm}`;
    document.head.appendChild(css);
    const t = setTimeout(() => { window.print(); onDone(); }, 60);
    return () => { clearTimeout(t); css.remove(); };
  }, []);
  return createPortal(<InvoiceView s={s} shop={shop} paper={paper} quote={quote} />, root);
}

/** PDF of the bill in the chosen paper size, drawn to match the printed invoice. */
export async function billPDF(s: Sale, sh: Shop, paper: Shop['paper'] = sh.paper) {
  const { jsPDF } = await import('jspdf');
  saveBlob(makeBillPDF(jsPDF, s, sh, paper).output('blob'), 'Bill-' + s.no + '.pdf');
}

/** Shows a page at its real width, scaled down to fit narrow screens like a print preview. */
export function Fit({ width, children }: { width: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(() => setZoom(Math.min(1, el.clientWidth / width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [width]);
  return <div className="fit" ref={ref}><div style={{ width, zoom }}>{children}</div></div>;
}

/** The bill dialog: after billing (fresh) or when a saved bill is reopened. */
export function BillModal({ id, fresh, change, onClose, sale: given }: { id: string; fresh?: boolean; change?: number; onClose: () => void; sale?: Sale }) {
  const q = useSale(given ? null : id);
  const shop = useShop();
  const boot = useBoot();
  const owner = boot.data?.me?.role === 'owner';
  const s = given || q.data;
  const [printing, setPrinting] = useState(false), [pdf, setPdf] = useState(false);
  const [paper, setPaper] = useState<Shop['paper'] | null>(null);
  const cur = paper || shop.data?.paper || 'a5';
  useEffect(() => {
    if (!fresh) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'F9' || (e.key === 'Enter' && (e.target as HTMLElement)?.tagName !== 'BUTTON')) { e.preventDefault(); onClose(); } };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [fresh, onClose]);
  /** The owner's choice becomes the shop's default paper for every counter. */
  const choosePaper = async (p: Shop['paper']) => {
    setPaper(p);
    if (!owner || !shop.data || p === shop.data.paper) return;
    try { await api('PUT', '/api/settings', { ...shop.data, paper: p }); invalidate(['settings']); toast(`Bills now print on ${PAPERS.find(([k]) => k === p)![1]}.`); }
    catch (e) { toastErr(e); }
  };
  return (
    <Modal onClose={onClose} label="Bill">
      <div className="dlg wide bill-dlg">
        <DlgHead title={s ? (fresh ? `Bill ${s.no} saved` : `Bill ${s.no}`) : 'Bill'} onClose={onClose} />
        <div className="body">
          {!s || !shop.data ? (q.isError ? <div className="err-box">{q.error.message}</div> : <div className="empty"><span className="spin" /></div>) : <>
            {fresh && s.pay.mode === 'cash' && !!change && <div className="banner info"><span>Return <b>{fmt(change)}</b> change to the customer.</span></div>}
            {fresh && s.refund > 0 && <div className="banner warn"><span>Pay the customer {fmt(s.refund)} in cash for the exchange difference.</span></div>}
            <div className="paper-bar">
              <span className="small muted">Paper</span>
              {owner ? <Seg small label="Paper size" value={cur} options={PAPERS} onChange={choosePaper} /> : <b className="small">{PAPERS.find(([k]) => k === cur)![1]}</b>}
              {!owner && <span className="small muted">The owner can change this in Shop details.</span>}
            </div>
            <div className={'inv-preview paper-' + cur}><Fit width={cur === 'a4' ? 794 : cur === 'a5' ? 600 : 302}><InvoiceView s={s} shop={shop.data} paper={cur} /></Fit></div>
            {fresh && <WaAutoNote s={s} shop={shop.data} />}
            {s.returns.length > 0 && <div className="banner warn"><span>{s.returns.map((r) => `Return ${r.no} on ${fmtD(r.d)} for ${fmt(r.total)}`).join('. ')}.</span></div>}
            {printing && <PrintBill s={s} shop={shop.data} paper={cur} onDone={() => setPrinting(false)} />}
          </>}
        </div>
        <footer>
          {!fresh && s && <button className="btn" type="button" style={{ marginRight: 'auto' }} onClick={() => { onClose(); navigate('/returns?bill=' + s.id); }}>Return or exchange items</button>}
          {s && shop.data && <WaShare s={s} shop={shop.data} />}
          <button className="btn" type="button" disabled={!s || !shop.data || pdf} onClick={async () => { setPdf(true); try { await billPDF(s!, shop.data!, cur); } catch (e) { toastErr(e); } finally { setPdf(false); } }}>{pdf ? <span className="spin sm" /> : 'Download PDF'}</button>
          <button className="btn dark" type="button" disabled={!s || !shop.data} onClick={() => setPrinting(true)}>Print</button>
          <button className="btn pri" type="button" onClick={onClose}>{fresh ? 'New bill' : 'Close'}</button>
        </footer>
      </div>
    </Modal>
  );
}

/** Tells the counter the bill is on its way to the customer when the shop sends bills automatically. */
function WaAutoNote({ s, shop }: { s: Sale; shop: Shop }) {
  const st = useWaStatus();
  if (!st.data?.canSend || !shop.wa_auto_bill || !normPhone(s.cust.phone || '')) return null;
  return <div className="banner info"><span>The bill is being sent to the customer on WhatsApp ({phone(s.cust.phone)}).</span></div>;
}

/** Share the bill on WhatsApp: sent from the HouzzLens WhatsApp number on Pro when the platform has one,
    otherwise WhatsApp opens on this computer with the bill typed in. */
function WaShare({ s, shop }: { s: Sale; shop: Shop }) {
  const st = useWaStatus();
  const [ask, setAsk] = useState(false), [num, setNum] = useState(''), [busy, setBusy] = useState(false);
  /** Without the platform's WhatsApp number: open this customer's chat with the thank-you message and a
      private link to the bill PDF, so the cashier only presses Send and the customer taps to open the bill. */
  const viaLink = async (to: string, win: Window | null) => {
    const who = s.cust.name ? s.cust.name.split(/\s+/)[0] : 'there';
    let link = '';
    try {
      const r = await api<{ path: string; url: string | null }>('POST', `/api/sales/${s.id}/link`);
      link = r.url || location.origin + r.path;
    } catch { /* still send the message, without the link */ }
    const text = `Hi ${who}, thank you for shopping at ${shop.name}! Your bill ${s.no} for Rs ${(s.total / 100).toFixed(2)}` +
      (link ? `:
${link}
(tap to open the bill PDF)` : '.') + (shop.footer ? `
${shop.footer}` : '');
    const url = waLink(to, text);
    if (win) win.location.href = url; else window.open(url, '_blank', 'noopener');
  };
  const send = async (to: string) => {
    if (!normPhone(to)) { setAsk(true); return toast('Enter the customer’s 10-digit mobile number.', true); }
    if (!st.data?.canSend) {
      // open the tab now, while the click still counts, so the browser does not block it; point it at the chat once the link is ready
      const win = window.open('', '_blank');
      if (win) win.opener = null;
      setAsk(false); setBusy(true);
      try { await viaLink(to, win); } finally { setBusy(false); }
      return;
    }
    setBusy(true);
    try {
      const r = await api<{ sent: boolean; link: string; error?: string }>('POST', `/api/sales/${s.id}/whatsapp`, { phone: to });
      invalidate(['walog']);
      if (r.sent) { toast(`Bill PDF sent on WhatsApp to ${phone(normPhone(to)!)}`); setAsk(false); }
      else { toast(r.error ? `WhatsApp could not send it (${r.error}). Opening WhatsApp instead.` : 'Opening WhatsApp.', !!r.error); await viaLink(to, null); }
    } catch (e) { toastErr(e); } finally { setBusy(false); }
  };
  if (ask) return (
    <form className="wa-ask" style={{ display: 'flex', gap: 6, alignItems: 'center' }} onSubmit={(e) => { e.preventDefault(); void send(num); }}>
      <input className="inp" style={{ width: 150 }} inputMode="tel" maxLength={20} placeholder="Mobile number" aria-label="Customer’s WhatsApp number" autoFocus
        value={num} onChange={(e) => setNum(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setAsk(false); }} />
      <button className="btn" type="submit" disabled={busy}>{busy ? <span className="spin sm" /> : 'Send'}</button>
    </form>
  );
  return (
    <button className="btn" type="button" disabled={busy}
      title={st.data?.canSend ? 'Send the bill PDF to the customer on WhatsApp' : 'Open this customer’s WhatsApp chat with the bill PDF link'}
      onClick={() => (s.cust.phone ? send(s.cust.phone) : (setNum(''), setAsk(true)))}>
      {busy ? <span className="spin sm" /> : 'WhatsApp'}
    </button>
  );
}
