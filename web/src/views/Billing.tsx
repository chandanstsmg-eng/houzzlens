import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBoot, useProducts, useQuickIds, useCustomers, useCustomer, api, invalidate } from '../api.ts';
import { useFeature } from '../plan.tsx';
import { Modal, DlgHead, Confirm, Seg, SearchBox, toast, toastErr, modalOpen, useLatest, navigate } from '../ui.tsx';
import { Icon } from '../icons.tsx';
import { fmt, fmtT, rs, qf } from '../format.ts';
import { useWork, setCart, setWork, blankCart, getWork, type Cart, type CartCustomer } from '../store.ts';
import { calcBill, parseNum, toP, normPhone } from '../../../shared/calc.ts';
import { BillModal } from './Invoice.tsx';
import type { Product, Sale, Customer, Quote } from '../../../shared/types.ts';

const MODES: [Cart['mode'], string][] = [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['split', 'Split']];
const CREDIT_MODE: [Cart['mode'], string] = ['credit', 'Credit'];

export function addToCart(p: Product, qty = 1) {
  if (p.stock <= 0) return toast(p.name + ' is out of stock.', true);
  setCart((c) => {
    const l = c.lines.find((x) => x.pid === p.id);
    if (l) return { lines: c.lines.map((x) => (x === l ? { ...x, qs: qf(parseNum(x.qs) + qty) } : x)) };
    return { lines: [...c.lines, { pid: p.id, qs: qf(qty), rs: rs(p.price) }] };
  });
}

function cartCalc(c: Cart, byId: Map<string, Product>) {
  return calcBill(c.lines.map((l) => ({ q: parseNum(l.qs), r: toP(l.rs), g: byId.get(l.pid)?.gst ?? 0 })), c.discType, parseNum(c.discS), c.credit?.amt ?? 0);
}

/** Search across name, code and category; an exact code (barcode) always comes first. */
function filterProducts(list: Product[], q: string, cat: string, rank: Map<string, number>) {
  const t = q.toLowerCase().split(/\s+/).filter(Boolean), ql = q.trim().toLowerCase();
  return list
    .filter((p) => p.active && (!cat || p.cat === cat) && t.every((w) => (p.name + ' ' + p.sku + ' ' + p.cat).toLowerCase().includes(w)))
    .sort((a, b) => Number(b.sku.toLowerCase() === ql) - Number(a.sku.toLowerCase() === ql)
      || Number(b.stock > 0) - Number(a.stock > 0)
      || (rank.get(a.id) ?? 9999) - (rank.get(b.id) ?? 9999)
      || a.name.localeCompare(b.name));
}

export function Billing() {
  const boot = useBoot();
  const owner = boot.data?.me?.role === 'owner';
  const prods = useProducts();
  const quick = useQuickIds();
  const { cart: c, held } = useWork();
  const all = prods.data || [];
  const byId = useMemo(() => new Map(all.map((p) => [p.id, p])), [all]);
  const rank = useMemo(() => new Map((quick.data || []).map((id, i) => [id, i])), [quick.data]);
  const [q, setQ] = useState(''), [cat, setCat] = useState(''), [hi, setHi] = useState(0);
  const shown = useMemo(() => filterProducts(all, q, cat, rank), [all, q, cat, rank]);
  const cats = useMemo(() => { const m = new Map<string, number>(); all.filter((p) => p.active).forEach((p) => m.set(p.cat, (m.get(p.cat) || 0) + 1)); return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])); }, [all]);
  const inBill = useMemo(() => new Map(c.lines.map((l) => [l.pid, parseNum(l.qs)])), [c.lines]);
  const k = cartCalc(c, byId);
  const n = c.lines.length;
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ sale: Sale; change: number } | null>(null);
  const [dlg, setDlg] = useState<'' | 'held' | 'clear'>('');
  const [moreCust, setMoreCust] = useState(!!c.custGstin);
  const khata = useFeature('khata'), quotes = useFeature('quotations');
  const [overLimit, setOverLimit] = useState<string | null>(null);
  const modes = khata ? [...MODES, CREDIT_MODE] : MODES;
  const creditPart = !khata ? 0 : c.mode === 'credit' ? k.payable : c.mode === 'split' ? toP(c.creditS) : 0;
  const search = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);

  const focusSearch = () => setTimeout(() => search.current?.focus(), 0);
  useEffect(() => { focusSearch(); }, []);
  useEffect(() => { setHi(0); }, [q, cat]);
  useEffect(() => { grid.current?.querySelector('.pcard.hi')?.scrollIntoView({ block: 'nearest' }); }, [hi]);
  useEffect(() => { const el = document.getElementById('cart'); if (el) el.scrollTop = el.scrollHeight; }, [n]);

  const add = (p: Product | undefined) => {
    if (!p) return;
    // "3*TT-12" or "3 x teflon" adds three at once
    addToCart(p, multi(q) || 1);
    setQ(''); focusSearch();
  };
  const multi = (s: string) => { const m = /^(\d+(?:\.\d+)?)\s*[*x×]\s*/i.exec(s.trim()); return m ? Number(m[1]) : 0; };
  const qOnly = q.replace(/^(\d+(?:\.\d+)?)\s*[*x×]\s*/i, '');
  const results = qOnly !== q ? filterProducts(all, qOnly, cat, rank) : shown;

  const setLine = (i: number, f: Partial<Cart['lines'][0]>) => setCart((x) => ({ lines: x.lines.map((l, j) => (j === i ? { ...l, ...f } : l)) }));
  const pay = k.payable, cashRecv = toP(c.cashS), splitSum = toP(c.cashS) + toP(c.upiS) + toP(c.cardS) + (khata && c.customer ? toP(c.creditS) : 0);
  // customer fields turn red only after someone tried to complete the bill without them
  const [tried, setTried] = useState(false);
  const nameBad = tried && !c.custName.trim(), phoneBad = tried && !normPhone(c.custPhone);

  const complete = useCallback(async (allowOver = false) => {
    const c = getWork().cart;
    if (!c.lines.length || busy || (modalOpen() && !allowOver)) return;
    const k = cartCalc(c, byId);
    for (let i = 0; i < c.lines.length; i++) {
      const l = c.lines[i], p = byId.get(l.pid), q = parseNum(l.qs);
      if (!p) return toast(`Line ${i + 1} is a product that no longer exists. Remove it.`, true);
      if (q <= 0 || toP(l.rs) <= 0) return toast(`Enter quantity and rate for ${p.name}.`, true);
      if (q > p.stock && !c.credit) return toast(`Only ${qf(p.stock)} ${p.unit} of ${p.name} in stock.`, true);
    }
    // every bill is saved against a customer, so it can be found again for returns and warranty
    if (!c.custName.trim() || !normPhone(c.custPhone)) {
      setTried(true);
      const nameMissing = !c.custName.trim();
      document.getElementById(nameMissing ? 'cust-name' : 'cust-phone')?.focus();
      return toast(nameMissing ? 'Enter the customer’s name to save the bill.' : 'Enter the customer’s 10-digit mobile number to save the bill.', true);
    }
    let change = 0;
    const due = k.payable;
    const cust = khata ? c.customer ?? null : null, onCredit = khata && (c.mode === 'credit' || (c.mode === 'split' && toP(c.creditS) > 0));
    if (c.mode === 'credit' && !khata) return toast('Choose how the customer paid.', true);
    if (due > 0 && onCredit && !cust) { document.getElementById('cust-acct')?.focus(); return toast('Choose the customer’s account to sell on credit.', true); }
    if (due > 0) {
      if (c.mode === 'split' && toP(c.cashS) + toP(c.upiS) + toP(c.cardS) + (cust ? toP(c.creditS) : 0) !== due) return toast(`The split amounts must add up to ${fmt(due)}.`, true);
      if (c.mode === 'cash' && toP(c.cashS)) { if (toP(c.cashS) < due) return toast('Cash received is less than the bill.', true); change = toP(c.cashS) - due; }
    }
    setBusy(true);
    try {
      const r = await api<{ sale: Sale; low: { name: string; out: boolean }[] }>('POST', '/api/sales', {
        lines: c.lines.map((l) => ({ pid: l.pid, q: parseNum(l.qs), rate: toP(l.rs) })),
        discType: c.discType, discVal: parseNum(c.discS),
        cust: { name: c.custName, phone: c.custPhone, gstin: c.custGstin },
        pay: { mode: c.mode, cash: c.mode === 'split' ? toP(c.cashS) : 0, upi: c.mode === 'split' ? toP(c.upiS) : 0, card: c.mode === 'split' ? toP(c.cardS) : 0, ...(c.mode === 'split' && cust ? { credit: toP(c.creditS) } : {}) },
        exchange: c.credit ? { saleId: c.credit.saleId, lines: c.credit.lines, reason: c.credit.reason } : undefined,
        ...(cust ? { customerId: cust.id } : {}),
        ...(quotes && c.quote ? { quoteId: c.quote.id } : {}),
        ...(allowOver ? { overLimit: true } : {}),
      });
      setWork(() => ({ cart: blankCart() }));
      setTried(false);
      setMoreCust(false);
      setDone({ sale: r.sale, change });
      invalidate(['sales', 'products', 'stock', ...(cust ? ['customers'] : []), ...(c.quote ? ['quotes'] : [])]);
      if (r.low.length) toast(r.low[0].name + (r.low.length > 1 ? ` and ${r.low.length - 1} more are` : ' is') + ' now ' + (r.low.length === 1 && r.low[0].out ? 'out of stock.' : 'low on stock.'));
    } catch (e) {
      // the owner may knowingly sell past a customer's credit limit
      if (owner && !allowOver && e instanceof Error && /credit limit/.test(e.message)) setOverLimit(e.message);
      else toastErr(e);
      invalidate(['products']);
    } finally { setBusy(false); }
  }, [busy, byId, khata, quotes, owner]);

  const saveQuote = async () => {
    const c = getWork().cart;
    if (!c.lines.length || busy) return;
    if (!c.custName.trim()) { setTried(true); document.getElementById('cust-name')?.focus(); return toast('Enter the customer’s name for the quotation.', true); }
    setBusy(true);
    try {
      const q = await api<Quote>('POST', '/api/quotes', {
        lines: c.lines.map((l) => ({ pid: l.pid, q: parseNum(l.qs), rate: toP(l.rs) })),
        discType: c.discType, discVal: parseNum(c.discS),
        cust: { name: c.custName, phone: normPhone(c.custPhone) ?? '', gstin: c.custGstin },
        ...(khata && c.customer ? { customerId: c.customer.id } : {}),
      });
      setWork(() => ({ cart: blankCart() }));
      setTried(false); setMoreCust(false);
      invalidate(['quotes']);
      toast(`Quotation ${q.no} saved.`);
      navigate('/quotes?open=' + q.id);
    } catch (e) { toastErr(e); } finally { setBusy(false); }
  };

  const completeRef = useLatest(complete);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (modalOpen()) return;
      if (e.key === 'F2') { e.preventDefault(); search.current?.focus(); search.current?.select(); }
      if (e.key === 'F9') { e.preventDefault(); completeRef.current(); }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [completeRef]);

  const cols = () => { const g = grid.current; if (!g) return 4; return getComputedStyle(g).gridTemplateColumns.split(' ').length || 4; };
  const onSearchKey = (e: React.KeyboardEvent) => {
    const max = results.length;
    if (e.key === 'Enter') { e.preventDefault(); if (!qOnly.trim()) return; const p = results[hi]; if (p && p.stock > 0) add(p); else if (p) toast(p.name + ' is out of stock.', true); }
    else if (e.key === 'ArrowRight' && q === '') return;
    else if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(max - 1, h + cols())); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(0, h - cols())); }
    else if (e.key === 'Escape') { setQ(''); setCat(''); }
  };

  const hold = () => { if (!n) return; setWork((w) => ({ held: [...w.held, { cart: w.cart, ts: Date.now() }], cart: blankCart() })); setTried(false); toast('Bill held. Find it under Held bills.'); focusSearch(); };
  const clear = () => { if (n > 2) return setDlg('clear'); setWork(() => ({ cart: blankCart() })); setTried(false); };

  return (
    <div className="bill">
      <div className="bill-l">
        <SearchBox big inputRef={search} id="pk-bill" value={q} onChange={setQ} onKeyDown={onSearchKey} onClear={focusSearch}
          label="Search products" placeholder="Scan a barcode or type a product name or code…" />
        <div className="chips" role="group" aria-label="Category">
          <button type="button" aria-pressed={!cat} onClick={() => { setCat(''); focusSearch(); }}>All<span className="n">{all.filter((p) => p.active).length}</span></button>
          {cats.map(([name, cnt]) => <button key={name} type="button" aria-pressed={cat === name} onClick={() => { setCat(cat === name ? '' : name); focusSearch(); }}>{name}<span className="n">{cnt}</span></button>)}
        </div>
        {quotes && c.quote && <div className="banner info"><span>Billing quotation {c.quote.no} at today’s prices. Saving the bill marks the quotation as billed.</span><button className="btn sm" type="button" onClick={() => setCart(() => ({ quote: null }))}>Not from a quotation</button></div>}
        {c.credit && <div className="banner info"><span>Exchange for bill {c.credit.saleNo}. {fmt(c.credit.amt)} from the returned items is taken off this bill.</span><button className="btn sm" type="button" onClick={() => setCart(() => ({ credit: null }))}>Cancel exchange</button></div>}
        <div className="catalog">
          {prods.isPending ? <div className="empty"><span className="spin" /></div>
            : results.length ? (
              <div className="pgrid" ref={grid} role="listbox" aria-label="Products">
                {results.slice(0, 240).map((p, i) => {
                  const st = p.stock <= 0 ? 'out' : p.stock <= p.min ? 'low' : '';
                  return (
                    <button key={p.id} type="button" role="option" aria-selected={i === hi} className={'pcard' + (i === hi && q ? ' hi' : '') + (inBill.has(p.id) ? ' added' : '')} disabled={p.stock <= 0}
                      onClick={() => { addToCart(p); focusSearch(); }} title={`${p.name}\n${p.sku}${p.rack ? ', rack ' + p.rack : ''}`}>
                      {inBill.has(p.id) && <span className="inbill" aria-label={`${qf(inBill.get(p.id)!)} in bill`}>{qf(inBill.get(p.id)!)}</span>}
                      <b>{p.name}</b>
                      <span className="pr">{fmt(p.price)}<small>/ {p.unit}</small></span>
                      <span className="st"><span className="code">{p.sku}</span><span className={st}>{st === 'out' ? 'Out of stock' : `${qf(p.stock)} in stock`}</span></span>
                    </button>
                  );
                })}
              </div>
            ) : <div className="empty">{all.length ? <>No product matches “{qOnly}”. Check the spelling or the code.</> : owner ? 'No products yet. Add them under Products.' : 'No products yet.'}</div>}
        </div>
        <div className="cartfoot">
          <span>{results.length} {results.length === 1 ? 'product' : 'products'}{q || cat ? ' match' : ''} · <span className="kbd">↑</span><span className="kbd">↓</span> to move, <span className="kbd">Enter</span> to add · type <span className="code">3*code</span> to add three</span>
          <span style={{ display: 'flex', gap: 8 }}>
            {held.length > 0 && <button className="btn sm" type="button" onClick={() => setDlg('held')}>Held bills ({held.length})</button>}
            <button className="btn sm" type="button" onClick={hold} disabled={!n}>Hold bill</button>
            <button className="btn sm danger" type="button" onClick={clear} disabled={!n}>Clear bill</button>
          </span>
        </div>
      </div>

      <aside className="bill-r" aria-label="Current bill">
        <div className="bill-scroll">
        <div className="bill-head"><h2>{c.credit ? 'Exchange bill' : 'Current bill'}</h2><span className="small muted">{n ? `${n} ${n === 1 ? 'item' : 'items'}` : ''}</span></div>
        <div className="cart-list" id="cart">
          {n ? c.lines.map((l, i) => {
            const p = byId.get(l.pid), qn = parseNum(l.qs), r = toP(l.rs);
            const remove = () => setCart((x) => ({ lines: x.lines.filter((_, j) => j !== i) }));
            if (!p) return <div className="cline" key={l.pid + i}><span className="nm">Removed product</span><button className="x" type="button" onClick={remove} aria-label="Remove line"><Icon name="trash" size={16} /></button>
              <span className="warnl" style={{ color: 'var(--bad)' }}>{prods.isPending ? 'Loading…' : 'This product no longer exists. Remove it.'}</span></div>;
            const warn = qn > p.stock ? <span className="warnl" style={{ color: 'var(--bad)' }}>Only {qf(p.stock)} {p.unit} in stock</span>
              : qn <= 0 || r <= 0 ? <span className="warnl" style={{ color: 'var(--bad)' }}>Enter quantity and rate</span>
              : owner && p.cost != null && r * 100 / (100 + p.gst) < p.cost ? <span className="warnl" style={{ color: 'var(--warn)' }}>Rate is below purchase cost</span> : null;
            return (
              <div className="cline" key={l.pid}>
                <span><span className="nm">{p.name}</span><span className="sub"><span className="code">{p.sku}</span>{p.gst ? ` · GST ${p.gst}%` : ''}</span></span>
                <span className="amt">{fmt(k.lines[i]?.gross ?? 0)}</span>
                <span className="ctl">
                  <span className="qty">
                    <button type="button" onClick={() => (qn <= 1 ? remove() : setLine(i, { qs: qf(qn - 1) }))} aria-label="One less"><Icon name="minus" size={14} /></button>
                    <input className="inp" inputMode="decimal" value={l.qs} onChange={(e) => setLine(i, { qs: e.target.value })} aria-label={`Quantity of ${p.name}`} onFocus={(e) => e.target.select()} />
                    <button type="button" onClick={() => setLine(i, { qs: qf(qn + 1) })} aria-label="One more"><Icon name="plus" size={14} /></button>
                  </span>
                  <span className="at">{p.unit} at ₹</span>
                  <input className="inp r rate" inputMode="decimal" value={l.rs} onChange={(e) => setLine(i, { rs: e.target.value })} aria-label={`Rate of ${p.name}`} onFocus={(e) => e.target.select()} />
                  <button className="x" type="button" style={{ marginLeft: 'auto' }} onClick={remove} aria-label={`Remove ${p.name}`} title="Remove"><Icon name="trash" size={16} /></button>
                </span>
                {warn}
              </div>
            );
          }) : <div className="cart-empty"><Icon name="billing" size={28} /><b>No items yet</b><span>Tap a product or scan its barcode to start the bill.</span></div>}
        </div>

        {khata && <CustomerPick cust={c.customer ?? null} creditPart={creditPart} />}
        <div className="row">
          <label className="fld"><span>Customer name <span className="req" aria-hidden="true">*</span></span>
            <input className="inp" id="cust-name" value={c.custName} onChange={(e) => setCart(() => ({ custName: e.target.value }))} maxLength={40} autoComplete="off" placeholder="Full name"
              required aria-required="true" aria-invalid={nameBad} aria-describedby={nameBad ? 'cust-name-err' : undefined} /></label>
          <label className="fld"><span>Mobile number <span className="req" aria-hidden="true">*</span></span>
            <input className="inp" id="cust-phone" value={c.custPhone} onChange={(e) => setCart(() => ({ custPhone: e.target.value.replace(/[^\d+ -]/g, '') }))} inputMode="tel" maxLength={16} autoComplete="off" placeholder="10-digit mobile"
              required aria-required="true" aria-invalid={phoneBad} aria-describedby={phoneBad ? 'cust-phone-err' : undefined} /></label>
        </div>
        {(nameBad || phoneBad) && <div className="field-err" role="alert">
          <span id="cust-name-err">{nameBad ? 'Enter the customer’s name.' : ''}</span>
          <span id="cust-phone-err">{phoneBad ? (c.custPhone.trim() ? 'Must be 10 digits.' : 'Enter the mobile number.') : ''}</span>
        </div>}
        {moreCust
          ? <div className="fld" style={{ marginTop: -4 }}>
              <span className="fld-head"><label htmlFor="cust-gstin">Customer GSTIN (business bill)</label>
                <button type="button" className="linkbtn danger-link" aria-label="Remove GSTIN" onClick={() => { setCart(() => ({ custGstin: '' })); setMoreCust(false); }}>Remove</button></span>
              <input className="inp code" id="cust-gstin" style={{ fontSize: 13 }} value={c.custGstin} onChange={(e) => setCart(() => ({ custGstin: e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, '') }))} maxLength={15} autoComplete="off" placeholder="29ABCDE1234F1Z5" autoFocus />
            </div>
          : <div className="note" style={{ marginTop: -6 }}><button type="button" className="linkbtn cust-more" onClick={() => setMoreCust(true)}>+ Add GSTIN for a business bill</button></div>}
        <div className="row" style={{ alignItems: 'flex-end', gap: 8 }}>
          <label className="fld"><span>Discount on bill</span><input className="inp r" inputMode="decimal" value={c.discS} onChange={(e) => setCart(() => ({ discS: e.target.value }))} placeholder="0" /></label>
          <Seg label="Discount type" value={c.discType} options={[['amt', '₹'], ['pct', '%']]} onChange={(v) => setCart(() => ({ discType: v }))} />
        </div>
        <div className="tot num">
          <div><span>Items total ({n})</span><span>{fmt(k.sub)}</span></div>
          {k.disc > 0 && <div><span>Discount</span><span>− {fmt(k.disc)}</span></div>}
          {k.tax > 0 && <div className="muted small"><span>Taxable value {fmt(k.taxable)}, GST {fmt(k.tax)} included</span><span /></div>}
          {k.round !== 0 && <div><span>Round off</span><span>{k.round > 0 ? '+ ' : '− '}{fmt(Math.abs(k.round))}</span></div>}
          {k.credit > 0 && <><div><span>Bill total</span><span>{fmt(k.total)}</span></div><div><span>Less returned items</span><span>− {fmt(k.credit)}</span></div></>}
        </div>
        {n > 0 && pay > 0 && <>
          <div className="paymodes" role="group" aria-label="Paid by">{modes.map(([m, l]) => <button key={m} type="button" aria-pressed={c.mode === m} onClick={() => setCart(() => ({ mode: m, cashS: '', upiS: '', cardS: '', creditS: '' }))}>{l}</button>)}</div>
          {c.mode === 'credit' && <div className="note" style={{ color: c.customer ? 'var(--ink)' : 'var(--bad)', fontWeight: 600 }}>{c.customer ? `${fmt(pay)} goes on ${c.customer.name}’s account.` : 'Choose the customer’s account above to sell on credit.'}</div>}
          {c.mode === 'cash' && <div className="row">
            <label className="fld"><span>Cash received (₹)</span><input className="inp r" id="pay-cash" inputMode="decimal" value={c.cashS} onChange={(e) => setCart(() => ({ cashS: e.target.value }))} placeholder={rs(pay)} /></label>
            <div className="fld"><span>Change to return</span><div className="num change-val" style={{ color: cashRecv && cashRecv < pay ? 'var(--bad)' : 'var(--ink)' }}>{cashRecv ? (cashRecv < pay ? 'Short ' + fmt(pay - cashRecv) : fmt(cashRecv - pay)) : '—'}</div></div>
          </div>}
          {c.mode === 'split' && <>
            <div className="row">{([['cashS', 'Cash'], ['upiS', 'UPI'], ['cardS', 'Card'], ...(khata && c.customer ? [['creditS', 'On credit']] as const : [])] as const).map(([f, l]) => (
              <label key={f} className="fld" style={{ flex: '1 1 80px' }}><span>{l} (₹)</span><input className="inp r" inputMode="decimal" value={c[f] ?? ''} onChange={(e) => setCart(() => ({ [f]: e.target.value }))} /></label>
            ))}</div>
            <div className="note" style={{ color: splitSum === pay ? 'var(--ok)' : 'var(--bad)', fontWeight: 600 }}>{splitSum === pay ? 'Split adds up to the bill.' : splitSum < pay ? fmt(pay - splitSum) + ' still to be entered.' : fmt(splitSum - pay) + ' more than the bill.'}</div>
          </>}
        </>}
        </div>
        <div className="bill-cta">
          <div className="grand num"><span>{pay < 0 ? 'Refund to customer' : 'To collect'}{n > 0 && <small>{n} {n === 1 ? 'item' : 'items'}</small>}</span><span>{fmt(Math.abs(pay))}</span></div>
          <button className="btn pri big" type="button" onClick={() => complete()} disabled={!n || busy}>{busy ? <span className="spin sm" /> : c.credit ? 'Complete exchange' : c.quote ? 'Complete bill for ' + c.quote.no : 'Complete bill'}</button>
          {quotes && !c.credit && !c.quote && <button className="btn" type="button" onClick={saveQuote} disabled={!n || busy}>Save as quotation</button>}
          <div className="note" style={{ textAlign: 'center' }}><span className="kbd">F2</span> search, <span className="kbd">F9</span> complete the bill</div>
        </div>
      </aside>

      {done && <BillModal id={done.sale.id} sale={done.sale} fresh change={done.change} onClose={() => { setDone(null); focusSearch(); }} />}
      {dlg === 'clear' && <Confirm title="Clear this bill?" text={`All ${n} items will be removed from the bill.`} yes="Clear bill" onYes={() => { setWork(() => ({ cart: blankCart() })); setTried(false); }} onClose={() => { setDlg(''); focusSearch(); }} />}
      {dlg === 'held' && <HeldBills onClose={() => { setDlg(''); focusSearch(); }} />}
      {overLimit && <Confirm title="Go over the credit limit?" text={overLimit} yes="Allow and complete bill" onYes={() => complete(true)} onClose={() => setOverLimit(null)} />}
    </div>
  );
}

function HeldBills({ onClose }: { onClose: () => void }) {
  const { held } = useWork();
  useEffect(() => { if (!held.length) onClose(); }, [held.length, onClose]);
  const resume = (i: number) => {
    setWork((w) => {
      const h = w.held[i]; const rest = w.held.filter((_, j) => j !== i);
      return { cart: h.cart, held: w.cart.lines.length ? [...rest, { cart: w.cart, ts: Date.now() }] : rest };
    });
    onClose();
  };
  return (
    <Modal onClose={onClose} label="Held bills">
      <div className="dlg">
        <DlgHead title="Held bills" onClose={onClose} />
        <div className="body">{held.map((h, i) => (
          <div className="att" key={h.ts}>
            <span>{h.cart.lines.length} items{h.cart.custName ? ' for ' + h.cart.custName : ''}<span className="small muted" style={{ display: 'block' }}>Held at {fmtT(h.ts)}</span></span>
            <span style={{ display: 'flex', gap: 6 }}>
              <button className="btn sm danger" type="button" onClick={() => setWork((w) => ({ held: w.held.filter((_, j) => j !== i) }))}>Discard</button>
              <button className="btn sm" type="button" onClick={() => resume(i)}>Continue this bill</button>
            </span>
          </div>
        ))}</div>
      </div>
    </Modal>
  );
}

/** Pro khata: attach the bill to a customer's account (needed to sell on credit). */
function CustomerPick({ cust, creditPart }: { cust: CartCustomer | null; creditPart: number }) {
  const [q, setQ] = useState(''), [adding, setAdding] = useState(false);
  const term = q.trim();
  const found = useCustomers({ q: term }, !cust && term.length >= 2);
  const now = useCustomer(cust?.id ?? null).data;
  const pick = (cu: Customer) => {
    setCart((c) => ({
      customer: { id: cu.id, name: cu.name, phone: cu.phone, limit: cu.limit, balance: cu.balance },
      custName: cu.name.slice(0, 40), custPhone: cu.phone || c.custPhone, custGstin: cu.gstin || c.custGstin,
    }));
    setQ('');
  };
  const drop = () => setCart((c) => ({ customer: null, creditS: '', mode: c.mode === 'credit' ? 'cash' : c.mode }));
  if (cust) {
    const bal = now?.balance ?? cust.balance, limit = now?.limit ?? cust.limit;
    const over = limit > 0 && bal + creditPart > limit;
    return (
      <div className="att" style={{ alignItems: 'flex-start' }}>
        <span><b>{cust.name}</b> <span className="pill plain">Account</span>
          <span className="small muted" style={{ display: 'block' }}>{bal > 0 ? `Owes ${fmt(bal)}` : bal < 0 ? `Advance ${fmt(-bal)}` : 'Nothing due'}{limit > 0 ? ` · limit ${fmt(limit)}` : ''}</span>
          {over && <span className="small" style={{ display: 'block', color: 'var(--bad)', fontWeight: 600 }}>This bill takes them over the credit limit.</span>}</span>
        <button className="btn sm" type="button" onClick={drop}>Change</button>
      </div>
    );
  }
  return (
    <div className="fld" style={{ position: 'relative' }}>
      <span className="fld-head"><label htmlFor="cust-acct">Customer account <span className="muted small">(for credit)</span></label>
        <button type="button" className="linkbtn" onClick={() => setAdding(true)}>+ New customer</button></span>
      <input className="inp" id="cust-acct" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" placeholder="Search name or mobile…" maxLength={60} />
      {term.length >= 2 && found.data && (
        <div className="panel" style={{ position: 'absolute', zIndex: 5, top: '100%', left: 0, right: 0, maxHeight: 220, overflow: 'auto' }} role="listbox" aria-label="Customers">
          {found.data.length ? found.data.slice(0, 8).map((cu) => (
            <button key={cu.id} type="button" role="option" aria-selected={false} className="bell-item" style={{ width: '100%' }} onClick={() => pick(cu)}>
              <span><b>{cu.name}</b><span className="small muted" style={{ display: 'block' }}>{cu.phone || 'No mobile'}{cu.balance ? ` · owes ${fmt(cu.balance)}` : ''}</span></span>
            </button>
          )) : <div className="empty small">No customer matches. Add them with + New customer.</div>}
        </div>
      )}
      {adding && <QuickCustomer initial={term} onClose={() => setAdding(false)} onSaved={pick} />}
    </div>
  );
}

function QuickCustomer({ initial, onClose, onSaved }: { initial: string; onClose: () => void; onSaved: (c: Customer) => void }) {
  const digits = /^\+?[\d\s-]+$/.test(initial);
  const [f, setF] = useState({ name: digits ? '' : initial, phone: digits ? initial : '', gstin: '' });
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      const c = await api<Customer>('POST', '/api/customers', f);
      invalidate(['customers']);
      onSaved(c); onClose();
    } catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label="New customer">
      <form className="dlg" onSubmit={submit}>
        <DlgHead title="New customer account" onClose={onClose} />
        <div className="body">
          <label className="fld"><span>Name</span><input className="inp" required autoFocus maxLength={60} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="fld"><span>Mobile (WhatsApp)</span><input className="inp" inputMode="tel" maxLength={16} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="10-digit mobile" /></label>
          <label className="fld"><span>GSTIN (optional)</span><input className="inp code" maxLength={15} value={f.gstin} onChange={(e) => setF({ ...f, gstin: e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, '') })} /></label>
          <p className="small muted">The owner can set a credit limit later under Customers.</p>
          {err && <div className="form-err" role="alert">{err}</div>}
        </div>
        <footer><button className="btn" type="button" onClick={onClose}>Cancel</button><button className="btn pri" type="submit" disabled={busy}>{busy ? <span className="spin sm" /> : 'Add customer'}</button></footer>
      </form>
    </Modal>
  );
}
