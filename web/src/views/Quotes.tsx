import { useEffect, useState } from 'react';
import { useQuotes, useQuote, useShop, api, get, invalidate } from '../api.ts';
import { PageHead, Modal, DlgHead, SearchBox, Loading, Empty, navigate, toast, toastErr, useUrl } from '../ui.tsx';
import { fmt, fmtD, fmtDY, fmtT, plural, qf, rs } from '../format.ts';
import { setWork, blankCart, getWork, type CartCustomer } from '../store.ts';
import { useFeature } from '../plan.tsx';
import { InvoiceView, PrintBill, Fit } from './Invoice.tsx';
import type { Customer, Quote, QuoteStatus, Sale, Shop } from '../../../shared/types.ts';

/* Pro: quotations. Made from the billing screen ("Save as quotation"); turned into a bill here at today's prices. */

const STATUS: Record<QuoteStatus, [string, string]> = { open: ['Open', 'info'], billed: ['Billed', 'ok'], expired: ['Expired', 'warn'], cancelled: ['Cancelled', 'plain'] };

/** A quotation in the shape the bill layout draws. */
const asSale = (q: Quote): Sale => ({
  id: q.id, no: q.no, d: q.d, ts: q.ts, by: '', byName: q.byName, lines: q.lines,
  sub: q.sub, disc: q.disc, round: q.round, total: q.total, taxable: q.taxable, tax: q.tax,
  pay: { mode: 'cash', cash: 0, upi: 0, card: 0 }, refund: 0, credit: null, cust: q.cust, returns: [], returned: {}, customer: null,
});

export function Quotes() {
  useUrl();
  const openId = new URLSearchParams(location.search).get('open');
  const [q, setQ] = useState(''), [status, setStatus] = useState('');
  const list = useQuotes({ q: q.trim(), status });
  const [open, setOpen] = useState<string | null>(openId);
  useEffect(() => { if (openId) setOpen(openId); }, [openId]);
  const close = () => { setOpen(null); if (openId) navigate('/quotes', true); };
  return <>
    <PageHead title="Quotations" sub="Price quotes for customers. Stock is not reserved; turn one into a bill when the customer is ready.">
      <button className="btn pri" type="button" onClick={() => navigate('/billing')}>New quotation</button>
    </PageHead>
    <div className="pbody">
      <div className="bar">
        <SearchBox value={q} onChange={setQ} placeholder="Search quotation number, customer or phone…" />
        <label className="fld"><span>Status</span><select className="inp" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Any</option><option value="open">Open</option><option value="billed">Billed</option><option value="expired">Expired</option><option value="cancelled">Cancelled</option></select></label>
      </div>
      <div className="tw"><table className="t">
        <thead><tr><th>Quotation</th><th>Date</th><th>Customer</th><th>Items</th><th>Valid until</th><th>Status</th><th className="r">Total</th></tr></thead>
        <tbody>{!list.data ? <Loading cols={7} /> : list.data.length ? list.data.map((x) => (
          <tr key={x.id} className="click" tabIndex={0} onClick={() => setOpen(x.id)} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(x.id); }}>
            <td><b style={{ fontWeight: 600 }}>{x.no}</b><span className="sub">by {x.byName}</span></td>
            <td>{fmtD(x.d)}, {fmtT(x.ts)}</td>
            <td>{x.cust.name}<span className="sub">{x.cust.phone}</span></td>
            <td>{plural(x.items, 'item')}<span className="sub">{x.first}{x.items > 1 ? ` and ${x.items - 1} more` : ''}</span></td>
            <td>{fmtDY(x.validUntil)}</td>
            <td><span className={'pill ' + STATUS[x.status][1]}>{STATUS[x.status][0]}</span>{x.saleNo && <span className="sub">Bill {x.saleNo}</span>}</td>
            <td className="r"><b>{fmt(x.total)}</b></td>
          </tr>
        )) : <tr><td colSpan={7}><Empty>{q || status ? 'No quotation matches.' : 'No quotations yet. Make one from the billing screen with “Save as quotation”.'}</Empty></td></tr>}</tbody>
      </table></div>
    </div>
    {open && <QuoteModal id={open} onClose={close} />}
  </>;
}

function QuoteModal({ id, onClose }: { id: string; onClose: () => void }) {
  const qq = useQuote(id), shop = useShop();
  const khata = useFeature('khata');
  const [printing, setPrinting] = useState(false), [busy, setBusy] = useState(false);
  const q = qq.data, paper: Shop['paper'] = shop.data?.paper === '80mm' ? '80mm' : 'a4';
  const canBill = q && (q.status === 'open' || q.status === 'expired');

  const cancel = async () => {
    if (!q || !confirm(`Cancel quotation ${q.no}?`)) return;
    try { await api('POST', `/api/quotes/${q.id}/cancel`); invalidate(['quotes']); toast('Quotation cancelled.'); } catch (e) { toastErr(e); }
  };

  /** Loads the quotation into the bill at today's prices and says what changed. */
  const toBill = async () => {
    if (!q) return;
    setBusy(true);
    try {
      const notes: string[] = [];
      const lines = q.lines.flatMap((l) => {
        const now = q.now[l.p];
        if (!now || !now.active) { notes.push(`${l.n} is no longer sold and was left out`); return []; }
        if (now.price !== l.r) notes.push(`${l.n} is now ${fmt(now.price)} (quoted ${fmt(l.r)})`);
        if (now.stock < l.q) notes.push(`only ${qf(now.stock)} ${l.u} of ${l.n} in stock`);
        return [{ pid: l.p, qs: qf(l.q), rs: rs(now.price) }];
      });
      if (!lines.length) return toast('None of the quoted items can be sold now.', true);
      let customer: CartCustomer | null = null;
      if (khata && q.customerId) {
        try { const c = await get<Customer>(`/api/customers/${q.customerId}`); if (c.active) customer = { id: c.id, name: c.name, phone: c.phone, limit: c.limit, balance: c.balance }; } catch { /* account removed: bill without it */ }
      }
      const w = getWork();
      setWork(() => ({
        held: w.cart.lines.length ? [...w.held, { cart: w.cart, ts: Date.now() }] : w.held,
        cart: {
          ...blankCart(), lines, discType: q.discType, discS: q.discVal ? String(q.discVal) : '',
          custName: q.cust.name, custPhone: q.cust.phone, custGstin: q.cust.gstin, customer, quote: { id: q.id, no: q.no },
        },
      }));
      if (w.cart.lines.length) toast('The open bill was held.');
      onClose();
      navigate('/billing');
      toast(notes.length ? 'Check before billing: ' + notes.join('; ') + '.' : `Quotation ${q.no} is in the bill at today’s prices.`, notes.length > 0);
    } finally { setBusy(false); }
  };

  const share = () => {
    if (!q || !shop.data) return;
    const text = `Quotation ${q.no} from ${shop.data.name}\n` + q.lines.map((l, i) => `${i + 1}. ${l.n} - ${qf(l.q)} ${l.u} x ${fmt(l.r)}`).join('\n') +
      `\nTotal ${fmt(q.total)} (GST included). Valid until ${fmtDY(q.validUntil)}.`;
    const p = q.cust.phone.replace(/\D/g, '');
    window.open(`https://wa.me/${p.length === 10 ? '91' + p : p}?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  };

  return (
    <Modal onClose={onClose} label="Quotation">
      <div className="dlg wide bill-dlg">
        <DlgHead title={q ? `Quotation ${q.no}` : 'Quotation'} onClose={onClose}>{q && <span className={'pill ' + STATUS[q.status][1]} style={{ marginLeft: 8 }}>{STATUS[q.status][0]}</span>}</DlgHead>
        <div className="body">
          {!q || !shop.data ? (qq.isError ? <div className="err-box">{qq.error.message}</div> : <div className="empty"><span className="spin" /></div>) : <>
            {q.saleNo && <div className="banner info"><span>Billed as {q.saleNo}.</span></div>}
            {q.note && <div className="banner info"><span>{q.note}</span></div>}
            <div className={'inv-preview paper-' + paper}><Fit width={paper === 'a4' ? 794 : 302}><InvoiceView s={asSale(q)} shop={shop.data} paper={paper} quote={{ validUntil: q.validUntil }} /></Fit></div>
            {printing && <PrintBill s={asSale(q)} shop={shop.data} paper={paper} quote={{ validUntil: q.validUntil }} onDone={() => setPrinting(false)} />}
          </>}
        </div>
        <footer>
          {q && (q.status === 'open' || q.status === 'expired') && <button className="btn danger" type="button" style={{ marginRight: 'auto' }} onClick={cancel}>Cancel quotation</button>}
          {q?.cust.phone && <button className="btn" type="button" onClick={share}>Send on WhatsApp</button>}
          <button className="btn dark" type="button" disabled={!q || !shop.data} onClick={() => setPrinting(true)}>Print</button>
          {canBill && <button className="btn pri" type="button" disabled={busy} onClick={toBill}>Make bill</button>}
          {!canBill && <button className="btn pri" type="button" onClick={onClose}>Close</button>}
        </footer>
      </div>
    </Modal>
  );
}
