import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBoot, useProducts, useQuickIds, api, invalidate } from '../api.ts';
import { Modal, DlgHead, Confirm, Seg, toast, toastErr, modalOpen, useLatest } from '../ui.tsx';
import { fmt, fmtT, rs, qf } from '../format.ts';
import { useWork, setCart, setWork, blankCart, getWork, type Cart } from '../store.ts';
import { calcBill, parseNum, toP } from '../../../shared/calc.ts';
import { BillModal } from './Invoice.tsx';
import type { Product, Sale } from '../../../shared/types.ts';

const MODES: ['cash' | 'upi' | 'card' | 'split', string][] = [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['split', 'Split']];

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

  const hold = () => { if (!n) return; setWork((w) => ({ held: [...w.held, { cart: w.cart, ts: Date.now() }], cart: blankCart() })); toast('Bill held. Find it under Held bills.'); focusSearch(); };
  const clear = () => { if (n > 2) return setDlg('clear'); setWork(() => ({ cart: blankCart() })); };

  return (
    <div className="bill">
      <div className="bill-l">
        <div style={{ display: 'flex', gap: 8 }}>
          <div className="search-big" style={{ flex: 1 }}>
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M10 2a8 8 0 0 1 6.32 12.9l5.39 5.4-1.41 1.4-5.4-5.39A8 8 0 1 1 10 2Zm0 2a6 6 0 1 0 0 12 6 6 0 0 0 0-12Z" /></svg>
            <input ref={search} className="inp" id="pk-bill" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onSearchKey}
              placeholder="Scan a barcode, or type a name or code (3*code adds 3)" autoComplete="off" aria-label="Search products" />
          </div>
          {q && <button className="btn" style={{ height: 46 }} type="button" onClick={() => { setQ(''); focusSearch(); }}>Clear</button>}
        </div>
        <div className="chips" role="group" aria-label="Category">
          <button type="button" aria-pressed={!cat} onClick={() => { setCat(''); focusSearch(); }}>All<span className="n">{all.filter((p) => p.active).length}</span></button>
          {cats.map(([name, cnt]) => <button key={name} type="button" aria-pressed={cat === name} onClick={() => { setCat(cat === name ? '' : name); focusSearch(); }}>{name}<span className="n">{cnt}</span></button>)}
        </div>
        {c.credit && <div className="banner info"><span>Exchange for bill {c.credit.saleNo}. {fmt(c.credit.amt)} from the returned items is taken off this bill.</span><button className="btn sm" type="button" onClick={() => setCart(() => ({ credit: null }))}>Cancel exchange</button></div>}
        <div className="catalog">
          {prods.isPending ? <div className="empty"><span className="spin" /></div>
            : results.length ? (
              <div className="pgrid" ref={grid} role="listbox" aria-label="Products">
                {results.slice(0, 240).map((p, i) => {
                  const st = p.stock <= 0 ? 'out' : p.stock <= p.min ? 'low' : '';
                  return (
                    <button key={p.id} type="button" role="option" aria-selected={i === hi} className={'pcard' + (i === hi && q ? ' hi' : '')} disabled={p.stock <= 0}
                      onClick={() => { addToCart(p); focusSearch(); }} title={`${p.name}\n${p.sku}${p.rack ? ', rack ' + p.rack : ''}`}>
                      {inBill.has(p.id) && <span className="inbill">{qf(inBill.get(p.id)!)} in bill</span>}
                      <b>{p.name}</b>
                      <span className="pr">{fmt(p.price)}<span className="small muted" style={{ fontFamily: 'var(--body)', fontWeight: 400 }}> / {p.unit}</span></span>
                      <span className="st"><span>{p.sku}</span><span className={st}>{st === 'out' ? 'Out of stock' : `${qf(p.stock)} left`}</span></span>
                    </button>
                  );
                })}
              </div>
            ) : <div className="empty">{all.length ? <>No product matches “{qOnly}”. Check the spelling or the code.</> : owner ? 'No products yet. Add them under Products.' : 'No products yet.'}</div>}
        </div>
        <div className="cartfoot">
          <span className="small">{results.length} {results.length === 1 ? 'product' : 'products'}{q || cat ? ' match' : ''}. <span className="kbd">Enter</span> adds the highlighted one, <span className="kbd">↑</span><span className="kbd">↓</span> move.</span>
          <span style={{ display: 'flex', gap: 8 }}>
            {held.length > 0 && <button className="btn sm" type="button" onClick={() => setDlg('held')}>Held bills ({held.length})</button>}
            <button className="btn sm" type="button" onClick={hold} disabled={!n}>Hold bill</button>
            <button className="btn sm danger" type="button" onClick={clear} disabled={!n}>Clear bill</button>
          </span>
        </div>
      </div>

      <aside className="bill-r">
        <div className="cart-list" id="cart">
          {n ? c.lines.map((l, i) => {
            const p = byId.get(l.pid), qn = parseNum(l.qs), r = toP(l.rs);
            const remove = () => setCart((x) => ({ lines: x.lines.filter((_, j) => j !== i) }));
            if (!p) return <div className="cline" key={l.pid + i}><span className="nm">Removed product</span><button className="x" type="button" onClick={remove} aria-label="Remove line">×</button>
              <span className="warnl" style={{ color: 'var(--bad)' }}>{prods.isPending ? 'Loading…' : 'This product no longer exists. Remove it.'}</span></div>;
            const warn = qn > p.stock ? <span className="warnl" style={{ color: 'var(--bad)' }}>Only {qf(p.stock)} {p.unit} in stock</span>
              : qn <= 0 || r <= 0 ? <span className="warnl" style={{ color: 'var(--bad)' }}>Enter quantity and rate</span>
              : owner && p.cost != null && r * 100 / (100 + p.gst) < p.cost ? <span className="warnl" style={{ color: 'var(--warn)' }}>Rate is below purchase cost</span> : null;
            return (
              <div className="cline" key={l.pid}>
                <span><span className="nm">{p.name}</span><span className="sub" style={{ display: 'block' }}>{p.sku}{p.gst ? `, GST ${p.gst}%` : ''}</span></span>
                <span className="amt">{fmt(k.lines[i]?.gross ?? 0)}</span>
                <span className="ctl">
                  <span className="qty">
                    <button type="button" onClick={() => (qn <= 1 ? remove() : setLine(i, { qs: qf(qn - 1) }))} aria-label="One less">−</button>
                    <input className="inp" inputMode="decimal" value={l.qs} onChange={(e) => setLine(i, { qs: e.target.value })} aria-label={`Quantity of ${p.name}`} onFocus={(e) => e.target.select()} />
                    <button type="button" onClick={() => setLine(i, { qs: qf(qn + 1) })} aria-label="One more">+</button>
                  </span>
                  <span className="small muted">{p.unit} ×</span>
                  <input className="inp r rate" inputMode="decimal" value={l.rs} onChange={(e) => setLine(i, { rs: e.target.value })} aria-label={`Rate of ${p.name}`} onFocus={(e) => e.target.select()} />
                  <button className="x" type="button" style={{ marginLeft: 'auto' }} onClick={remove} aria-label={`Remove ${p.name}`}>×</button>
                </span>
                {warn}
              </div>
            );
          }) : <div className="cart-empty"><b style={{ color: 'var(--ink)' }}>No items yet</b><br />Tap a product on the left or scan its barcode.</div>}
        </div>

        <div className="row">
          <label className="fld"><span>Customer name</span><input className="inp" value={c.custName} onChange={(e) => setCart(() => ({ custName: e.target.value }))} maxLength={40} autoComplete="off" /></label>
          <label className="fld"><span>Mobile</span><input className="inp" value={c.custPhone} onChange={(e) => setCart(() => ({ custPhone: e.target.value.replace(/[^\d+ ]/g, '') }))} inputMode="tel" maxLength={14} autoComplete="off" /></label>
        </div>
        {moreCust
          ? <label className="fld" style={{ marginTop: -4 }}><span>Customer GSTIN (business bill)</span><input className="inp" value={c.custGstin} onChange={(e) => setCart(() => ({ custGstin: e.target.value.toUpperCase() }))} maxLength={15} autoComplete="off" /></label>
          : <div className="note" style={{ marginTop: -6 }}>Optional, saved with the bill. <button type="button" className="linkbtn cust-more" onClick={() => setMoreCust(true)}>Add GSTIN</button></div>}
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <label className="fld"><span>Discount on bill</span><input className="inp r" inputMode="decimal" value={c.discS} onChange={(e) => setCart(() => ({ discS: e.target.value }))} placeholder="0" /></label>
          <Seg label="Discount type" value={c.discType} options={[['amt', '₹'], ['pct', '%']]} onChange={(v) => setCart(() => ({ discType: v }))} />
        </div>
        <div className="tot num">
          <div><span>Items total ({n})</span><span>{fmt(k.sub)}</span></div>
          {k.disc > 0 && <div><span>Discount</span><span>− {fmt(k.disc)}</span></div>}
          {k.tax > 0 && <div className="muted small"><span>Taxable value {fmt(k.taxable)}, GST {fmt(k.tax)} included</span><span /></div>}
          {k.round !== 0 && <div><span>Round off</span><span>{k.round > 0 ? '+ ' : '− '}{fmt(Math.abs(k.round))}</span></div>}
          {k.credit > 0 && <><div><span>Bill total</span><span>{fmt(k.total)}</span></div><div><span>Less returned items</span><span>− {fmt(k.credit)}</span></div></>}
          <div className="grand"><span>{pay < 0 ? 'Refund to customer' : 'To collect'}</span><span>{fmt(Math.abs(pay))}</span></div>
        </div>
        {n > 0 && pay > 0 && <>
          <div className="paymodes" role="group" aria-label="Paid by">{MODES.map(([m, l]) => <button key={m} type="button" aria-pressed={c.mode === m} onClick={() => setCart(() => ({ mode: m, cashS: '', upiS: '', cardS: '' }))}>{l}</button>)}</div>
          {c.mode === 'cash' && <div className="row">
            <label className="fld"><span>Cash received (₹)</span><input className="inp r" id="pay-cash" inputMode="decimal" value={c.cashS} onChange={(e) => setCart(() => ({ cashS: e.target.value }))} placeholder={rs(pay)} /></label>
            <div className="fld"><span>Change to return</span><div className="num" style={{ height: 38, display: 'flex', alignItems: 'center', font: '600 22px var(--disp)', color: cashRecv && cashRecv < pay ? 'var(--bad)' : 'var(--ink)' }}>{cashRecv ? (cashRecv < pay ? 'Short ' + fmt(pay - cashRecv) : fmt(cashRecv - pay)) : '—'}</div></div>
          </div>}
          {c.mode === 'split' && <>
            <div className="row">{([['cashS', 'Cash'], ['upiS', 'UPI'], ['cardS', 'Card']] as const).map(([f, l]) => (
              <label key={f} className="fld" style={{ flex: '1 1 80px' }}><span>{l} (₹)</span><input className="inp r" inputMode="decimal" value={c[f]} onChange={(e) => setCart(() => ({ [f]: e.target.value }))} /></label>
            ))}</div>
            <div className="note" style={{ color: splitSum === pay ? 'var(--ok)' : 'var(--bad)', fontWeight: 600 }}>{splitSum === pay ? 'Split adds up to the bill.' : splitSum < pay ? fmt(pay - splitSum) + ' still to be entered.' : fmt(splitSum - pay) + ' more than the bill.'}</div>
          </>}
        </>}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <button className="btn pri big" type="button" onClick={complete} disabled={!n || busy}>{busy ? <span className="spin sm" /> : c.credit ? 'Complete exchange' : 'Complete bill'}</button>
          <div className="note" style={{ textAlign: 'center' }}><span className="kbd">F2</span> search, <span className="kbd">F9</span> complete the bill</div>
        </div>
      </aside>

      {done && <BillModal id={done.sale.id} sale={done.sale} fresh change={done.change} onClose={() => { setDone(null); focusSearch(); }} />}
      {dlg === 'clear' && <Confirm title="Clear this bill?" text={`All ${n} items will be removed from the bill.`} yes="Clear bill" onYes={() => { setWork(() => ({ cart: blankCart() })); }} onClose={() => { setDlg(''); focusSearch(); }} />}
      {dlg === 'held' && <HeldBills onClose={() => { setDlg(''); focusSearch(); }} />}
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
