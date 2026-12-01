import { useCallback, useEffect, useMemo, useState } from 'react';
import { useBoot, useProducts, useQuick, api, invalidate } from '../api.ts';
import { Modal, DlgHead, Confirm, Seg, toast, toastErr, modalOpen, useLatest } from '../ui.tsx';
import { fmt, fmtT, rs, qf } from '../format.ts';
import { useWork, setCart, setWork, blankCart, getWork, type Cart } from '../store.ts';
import { calcBill, parseNum, toP } from '../../../shared/calc.ts';
import { Picker } from './Picker.tsx';
import { BillModal } from './Invoice.tsx';
import type { Product, Sale } from '../../../shared/types.ts';

const MODES: ['cash' | 'upi' | 'card' | 'split', string][] = [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['split', 'Split']];

export function addToCart(p: Product) {
  if (p.stock <= 0) return toast(p.name + ' is out of stock.', true);
  setCart((c) => {
    const l = c.lines.find((x) => x.pid === p.id);
    if (l) return { lines: c.lines.map((x) => (x === l ? { ...x, qs: qf(parseNum(x.qs) + 1) } : x)) };
    return { lines: [...c.lines, { pid: p.id, qs: '1', rs: rs(p.price) }] };
  });
}

function cartCalc(c: Cart, byId: Map<string, Product>) {
  return calcBill(c.lines.map((l) => ({ q: parseNum(l.qs), r: toP(l.rs), g: byId.get(l.pid)?.gst ?? 0 })), c.discType, parseNum(c.discS), c.credit?.amt ?? 0);
}

export function Billing() {
  const boot = useBoot();
  const owner = boot.data?.me?.role === 'owner';
  const prods = useProducts();
  const quick = useQuick();
  const { cart: c, held } = useWork();
  const byId = useMemo(() => new Map((prods.data || []).map((p) => [p.id, p])), [prods.data]);
  const k = cartCalc(c, byId);
  const n = c.lines.length;
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ sale: Sale; change: number } | null>(null);
  const [dlg, setDlg] = useState<'' | 'held' | 'browse' | 'clear'>('');
  const [moreCust, setMoreCust] = useState(!!c.custGstin);

  const focusSearch = () => setTimeout(() => (document.getElementById('pk-bill') as HTMLInputElement | null)?.focus(), 0);
  useEffect(() => { focusSearch(); }, []);
  useEffect(() => { const el = document.getElementById('cart'); if (el) el.scrollTop = el.scrollHeight; }, [n]);

  const setLine = (i: number, f: Partial<Cart['lines'][0]>) => setCart((x) => ({ lines: x.lines.map((l, j) => (j === i ? { ...l, ...f } : l)) }));
  const pay = k.payable, cashRecv = toP(c.cashS), splitSum = toP(c.cashS) + toP(c.upiS) + toP(c.cardS);

  const complete = useCallback(async () => {
    const c = getWork().cart;
    if (!c.lines.length || busy || modalOpen()) return;
    const k = cartCalc(c, byId);
    for (let i = 0; i < c.lines.length; i++) {
      const l = c.lines[i], p = byId.get(l.pid), q = parseNum(l.qs);
      if (!p) return toast(`Line ${i + 1} is a product that no longer exists. Remove it.`, true);
      if (q <= 0 || toP(l.rs) <= 0) return toast(`Enter quantity and rate for ${p.name}.`, true);
      if (q > p.stock && !c.credit) return toast(`Only ${qf(p.stock)} ${p.unit} of ${p.name} in stock.`, true);
    }
    let change = 0;
    const due = k.payable;
    if (due > 0) {
      if (c.mode === 'split' && toP(c.cashS) + toP(c.upiS) + toP(c.cardS) !== due) return toast(`The split amounts must add up to ${fmt(due)}.`, true);
      if (c.mode === 'cash' && toP(c.cashS)) { if (toP(c.cashS) < due) return toast('Cash received is less than the bill.', true); change = toP(c.cashS) - due; }
    }
    setBusy(true);
    try {
      const r = await api<{ sale: Sale; low: { name: string; out: boolean }[] }>('POST', '/api/sales', {
        lines: c.lines.map((l) => ({ pid: l.pid, q: parseNum(l.qs), rate: toP(l.rs) })),
        discType: c.discType, discVal: parseNum(c.discS),
        cust: { name: c.custName, phone: c.custPhone, gstin: c.custGstin },
        pay: { mode: c.mode, cash: c.mode === 'split' ? toP(c.cashS) : 0, upi: c.mode === 'split' ? toP(c.upiS) : 0, card: c.mode === 'split' ? toP(c.cardS) : 0 },
        exchange: c.credit ? { saleId: c.credit.saleId, lines: c.credit.lines, reason: c.credit.reason } : undefined,
      });
      setWork(() => ({ cart: blankCart() }));
      setMoreCust(false);
      setDone({ sale: r.sale, change });
      invalidate(['sales', 'products', 'stock']);
      if (r.low.length) toast(r.low[0].name + (r.low.length > 1 ? ` and ${r.low.length - 1} more are` : ' is') + ' now ' + (r.low.length === 1 && r.low[0].out ? 'out of stock.' : 'low on stock.'));
    } catch (e) { toastErr(e); invalidate(['products']); } finally { setBusy(false); }
  }, [busy, byId]);

  const completeRef = useLatest(complete);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (modalOpen()) return;
      if (e.key === 'F2') { e.preventDefault(); const i = document.getElementById('pk-bill') as HTMLInputElement | null; i?.focus(); i?.select(); }
      if (e.key === 'F9') { e.preventDefault(); completeRef.current(); }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [completeRef]);

  const hold = () => { if (!n) return; setWork((w) => ({ held: [...w.held, { cart: w.cart, ts: Date.now() }], cart: blankCart() })); toast('Bill held. Find it under Held bills.'); focusSearch(); };
  const clear = () => { if (n > 2) return setDlg('clear'); setWork(() => ({ cart: blankCart() })); };

  const rows = c.lines.map((l, i) => {
    const p = byId.get(l.pid), q = parseNum(l.qs), r = toP(l.rs);
    if (!p) return (
      <tr key={l.pid + i}><td className="r muted">{i + 1}</td><td colSpan={4}><b style={{ fontWeight: 500 }}>Removed product</b><span className="sub" style={{ color: 'var(--bad)', fontWeight: 600 }}>{prods.isPending ? 'Loading…' : 'This product no longer exists. Remove it.'}</span></td>
        <td><button className="x" type="button" onClick={() => setCart((x) => ({ lines: x.lines.filter((_, j) => j !== i) }))} aria-label="Remove line">×</button></td></tr>
    );
    const over = q > p.stock, bad = q <= 0 || r <= 0;
    const warn = over ? <span className="sub" style={{ color: 'var(--bad)', fontWeight: 600 }}>Only {qf(p.stock)} {p.unit} in stock</span>
      : bad ? <span className="sub" style={{ color: 'var(--bad)', fontWeight: 600 }}>Enter quantity and rate</span>
      : owner && p.cost != null && r < p.cost ? <span className="sub" style={{ color: 'var(--warn)', fontWeight: 600 }}>Rate is below purchase cost</span>
      : <span className="sub">{p.sku}, GST {p.gst}%</span>;
    return (
      <tr key={l.pid}>
        <td className="r muted">{i + 1}</td>
        <td><b style={{ fontWeight: 500 }}>{p.name}</b>{warn}</td>
        <td><span className="qty">
          <button type="button" onClick={() => setLine(i, { qs: qf(Math.max(1, q - 1)) })} aria-label="One less">−</button>
          <input className="inp" inputMode="decimal" value={l.qs} onChange={(e) => setLine(i, { qs: e.target.value })} aria-label={`Quantity of ${p.name}`} onFocus={(e) => e.target.select()} />
          <button type="button" onClick={() => setLine(i, { qs: qf(q + 1) })} aria-label="One more">+</button>
          <span className="small muted">{p.unit}</span></span></td>
        <td><input className="inp r" style={{ width: 96 }} inputMode="decimal" value={l.rs} onChange={(e) => setLine(i, { rs: e.target.value })} aria-label={`Rate of ${p.name}`} onFocus={(e) => e.target.select()} /></td>
        <td className="r"><b>{fmt(k.lines[i]?.gross ?? 0)}</b></td>
        <td><button className="x" type="button" onClick={() => setCart((x) => ({ lines: x.lines.filter((_, j) => j !== i) }))} aria-label={`Remove ${p.name}`}>×</button></td>
      </tr>
    );
  });

  return (
    <div className="bill">
      <div className="bill-l">
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
          <div style={{ flex: 1, minWidth: 0 }}><Picker id="pk-bill" products={prods.data || []} placeholder="Scan or type product name or code" onPick={addToCart} forBill /></div>
          <button className="btn" style={{ height: 46 }} type="button" onClick={() => setDlg('browse')}>Browse all</button>
        </div>
        {c.credit && <div className="banner info"><span>Exchange for bill {c.credit.saleNo}. {fmt(c.credit.amt)} from the returned items is taken off this bill.</span><button className="btn sm" type="button" onClick={() => setCart(() => ({ credit: null }))}>Cancel exchange</button></div>}
        <div className="cart" id="cart">
          {n ? (
            <table className="t"><thead><tr><th className="r" style={{ width: 36 }}>No.</th><th>Item</th><th style={{ width: 210 }}>Quantity</th><th style={{ width: 116 }}>Rate (₹)</th><th className="r" style={{ width: 120 }}>Amount</th><th style={{ width: 44 }} /></tr></thead><tbody>{rows}</tbody></table>
          ) : <>
            <div style={{ padding: '18px 14px 4px' }}><h3>Start a bill</h3><p className="muted" style={{ margin: '4px 0 0' }}>Type a product name or code above and press Enter, or scan a barcode. Fast-moving items are below.</p></div>
            <div className="quick">
              {(quick.data || []).map((p) => <button key={p.id} type="button" onClick={() => addToCart(p)}><b>{p.name}</b><span className="small muted num">{fmt(p.price)} per {p.unit}</span></button>)}
              {quick.isSuccess && !quick.data.length && <div className="muted">{owner ? 'Add products with stock to start billing.' : 'No products in stock yet.'}</div>}
            </div>
          </>}
        </div>
        <div className="cartfoot">
          <span>{n ? `${n} ${n === 1 ? 'item' : 'items'} on this bill` : 'No items yet'}</span>
          <span style={{ display: 'flex', gap: 8 }}>
            {held.length > 0 && <button className="btn sm" type="button" onClick={() => setDlg('held')}>Held bills ({held.length})</button>}
            <button className="btn sm" type="button" onClick={hold} disabled={!n}>Hold bill</button>
            <button className="btn sm danger" type="button" onClick={clear} disabled={!n}>Clear</button>
          </span>
        </div>
      </div>

      <aside className="bill-r">
        <div className="row">
          <label className="fld"><span>Customer name</span><input className="inp" value={c.custName} onChange={(e) => setCart(() => ({ custName: e.target.value }))} maxLength={40} autoComplete="off" /></label>
          <label className="fld"><span>Mobile number</span><input className="inp" value={c.custPhone} onChange={(e) => setCart(() => ({ custPhone: e.target.value.replace(/[^\d+ ]/g, '') }))} inputMode="tel" maxLength={14} autoComplete="off" /></label>
        </div>
        {moreCust
          ? <label className="fld" style={{ marginTop: -4 }}><span>Customer GSTIN (for a business bill)</span><input className="inp" value={c.custGstin} onChange={(e) => setCart(() => ({ custGstin: e.target.value.toUpperCase() }))} maxLength={15} autoComplete="off" /></label>
          : <div className="note" style={{ marginTop: -6 }}>Optional. Saved with the bill. <button type="button" className="linkbtn cust-more" onClick={() => setMoreCust(true)}>Add GSTIN</button></div>}
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <label className="fld"><span>Discount on bill</span><input className="inp r" inputMode="decimal" value={c.discS} onChange={(e) => setCart(() => ({ discS: e.target.value }))} placeholder="0" /></label>
          <Seg label="Discount type" value={c.discType} options={[['amt', '₹'], ['pct', '%']]} onChange={(v) => setCart(() => ({ discType: v }))} />
        </div>
        <div className="tot num">
          <div><span>Items total</span><span>{fmt(k.sub)}</span></div>
          {k.disc > 0 && <div><span>Discount</span><span>− {fmt(k.disc)}</span></div>}
          <div className="muted small"><span>Taxable value {fmt(k.taxable)}, GST {fmt(k.tax)} included</span><span /></div>
          {k.round !== 0 && <div><span>Round off</span><span>{k.round > 0 ? '+ ' : '− '}{fmt(Math.abs(k.round))}</span></div>}
          {k.credit > 0 && <><div><span>Bill total</span><span>{fmt(k.total)}</span></div><div><span>Less returned items</span><span>− {fmt(k.credit)}</span></div></>}
          <div className="grand"><span>{pay < 0 ? 'Refund to customer' : 'To collect'}</span><span>{fmt(Math.abs(pay))}</span></div>
        </div>
        {n > 0 && pay > 0 && <>
          <div><div className="small muted" style={{ fontWeight: 500, marginBottom: 4 }}>Paid by</div>
            <div className="paymodes">{MODES.map(([m, l]) => <button key={m} type="button" aria-pressed={c.mode === m} onClick={() => setCart(() => ({ mode: m, cashS: '', upiS: '', cardS: '' }))}>{l}</button>)}</div></div>
          {c.mode === 'cash' && <div className="row">
            <label className="fld"><span>Cash received (₹)</span><input className="inp r" id="pay-cash" inputMode="decimal" value={c.cashS} onChange={(e) => setCart(() => ({ cashS: e.target.value }))} placeholder={rs(pay)} /></label>
            <div className="fld"><span>Change to return</span><div className="num" style={{ height: 38, display: 'flex', alignItems: 'center', font: '600 22px var(--disp)', color: cashRecv && cashRecv < pay ? 'var(--bad)' : 'var(--ink)' }}>{cashRecv ? (cashRecv < pay ? 'Short by ' + fmt(pay - cashRecv) : fmt(cashRecv - pay)) : '—'}</div></div>
          </div>}
          {c.mode === 'split' && <>
            <div className="row">{([['cashS', 'Cash'], ['upiS', 'UPI'], ['cardS', 'Card']] as const).map(([f, l]) => (
              <label key={f} className="fld" style={{ flex: '1 1 80px' }}><span>{l} (₹)</span><input className="inp r" inputMode="decimal" value={c[f]} onChange={(e) => setCart(() => ({ [f]: e.target.value }))} /></label>
            ))}</div>
            <div className="note" style={{ color: splitSum === pay ? 'var(--ok)' : 'var(--bad)', fontWeight: 600 }}>{splitSum === pay ? 'Split adds up to the bill.' : splitSum < pay ? fmt(pay - splitSum) + ' still to be entered.' : fmt(splitSum - pay) + ' more than the bill.'}</div>
          </>}
        </>}
        <div style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <button className="btn pri big" type="button" onClick={complete} disabled={!n || busy}>{busy ? <span className="spin sm" /> : c.credit ? 'Complete exchange' : 'Complete bill'}</button>
          <div className="note" style={{ textAlign: 'center' }}><span className="kbd">F2</span> jumps to search. <span className="kbd">F9</span> completes the bill.</div>
        </div>
      </aside>

      {done && <BillModal id={done.sale.id} sale={done.sale} fresh change={done.change} onClose={() => { setDone(null); focusSearch(); }} />}
      {dlg === 'clear' && <Confirm title="Clear this bill?" text={`All ${n} items will be removed from the bill.`} yes="Clear bill" onYes={() => { setWork(() => ({ cart: blankCart() })); }} onClose={() => { setDlg(''); focusSearch(); }} />}
      {dlg === 'held' && <HeldBills onClose={() => { setDlg(''); focusSearch(); }} />}
      {dlg === 'browse' && <Browse products={prods.data || []} onClose={() => { setDlg(''); focusSearch(); }} />}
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

function Browse({ products, onClose }: { products: Product[]; onClose: () => void }) {
  const by = useMemo(() => {
    const m: Record<string, Product[]> = {};
    products.filter((p) => p.active).forEach((p) => (m[p.cat] ||= []).push(p));
    return Object.entries(m).sort(([a], [b]) => a.localeCompare(b));
  }, [products]);
  return (
    <Modal onClose={onClose} label="All products">
      <div className="dlg wide">
        <header><h2>All products</h2><button className="btn pri" type="button" onClick={onClose}>Done</button></header>
        <div className="body" style={{ maxHeight: '72vh', overflow: 'auto' }}>
          {by.length ? by.map(([cat, list]) => (
            <div key={cat}><h3>{cat}</h3><div className="quick" style={{ padding: '8px 0 0' }}>
              {list.map((p) => (
                <button key={p.id} type="button" disabled={p.stock <= 0} style={p.stock <= 0 ? { opacity: 0.5 } : undefined} onClick={() => { addToCart(p); toast('Added ' + p.name); }}>
                  <b>{p.name}</b><span className="small muted num">{fmt(p.price)}, {p.stock <= 0 ? 'out of stock' : `${qf(p.stock)} ${p.unit} left`}</span>
                </button>
              ))}
            </div></div>
          )) : <div className="empty">No products yet.</div>}
        </div>
      </div>
    </Modal>
  );
}
