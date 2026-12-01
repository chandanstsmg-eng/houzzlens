import { useMemo, useState, type FormEvent } from 'react';
import { useBoot, useProducts, useMoves, useShop, useSuppliers, usePriceHistory, api, invalidate } from '../api.ts';
import { PageHead, Modal, DlgHead, DateIn, StockPill, stockState, toast, download, Empty, Loading } from '../ui.tsx';
import { fmt, fmt0, fmtDY, fmtDT, qf, rs, today } from '../format.ts';
import { UNITS, GST_RATES, parseNum, toP, sum, priceFor } from '../../../shared/calc.ts';
import type { Product } from '../../../shared/types.ts';

export function Products() {
  const boot = useBoot();
  const own = boot.data?.me?.role === 'owner';
  const prods = useProducts();
  const [f, setF] = useState({ q: '', cat: '', status: '', from: '', to: '' });
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const [edit, setEdit] = useState<Product | 'new' | null>(null);
  const all = prods.data || [];
  const cats = useMemo(() => [...new Set(all.map((p) => p.cat))].sort(), [all]);
  const t = f.q.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = all.filter((p) => (!f.cat || p.cat === f.cat)
    && (!f.status || (f.status === 'off' ? !p.active : p.active && stockState(p) === f.status))
    && (!f.from || (p.d || '') >= f.from) && (!f.to || (p.d || '') <= f.to)
    && t.every((w) => (p.name + ' ' + p.sku + ' ' + p.cat).toLowerCase().includes(w)));
  const val = sum(rows.map((p) => Math.round(Math.max(0, p.stock) * (p.cost || 0))));
  const filtered = f.q || f.cat || f.status || f.from || f.to;
  const cols = own ? 11 : 6;

  return <>
    <PageHead title={own ? 'Products' : 'Price & stock check'} sub={`${rows.length} of ${all.length} products${own ? ', stock worth ' + fmt0(val) + ' at cost' : ''}`}>
      {own && <><button className="btn" type="button" onClick={() => download('/api/export/products.csv')}>Download list</button><button className="btn pri" type="button" onClick={() => setEdit('new')}>Add product</button></>}
    </PageHead>
    <div className="pbody">
      <div className="bar">
        <label className="fld grow"><span>Search</span><input className="inp" autoFocus value={f.q} onChange={(e) => set('q')(e.target.value)} placeholder="Name, code or category" /></label>
        <label className="fld"><span>Category</span><select className="inp" value={f.cat} onChange={(e) => set('cat')(e.target.value)}><option value="">All categories</option>{cats.map((c) => <option key={c}>{c}</option>)}</select></label>
        <label className="fld"><span>Stock</span><select className="inp" value={f.status} onChange={(e) => set('status')(e.target.value)}>
          <option value="">Any</option><option value="low">Low stock</option><option value="out">Out of stock</option><option value="ok">In stock</option>{own && <option value="off">Hidden from billing</option>}</select></label>
        {own && <><DateIn label="Added from" value={f.from} onChange={set('from')} max={today()} /><DateIn label="Added up to" value={f.to} onChange={set('to')} max={today()} /></>}
        {filtered && <button className="btn ghost" type="button" onClick={() => setF({ q: '', cat: '', status: '', from: '', to: '' })}>Clear filters</button>}
      </div>
      <div className="tw"><table className="t">
        <thead><tr><th>Code</th><th>Product</th><th>Rack</th>{own && <th className="r">Cost</th>}<th className="r">Price</th>{own && <><th className="r">Margin</th><th className="r">GST</th></>}<th className="r">In stock</th>{own && <th className="r">Minimum</th>}<th>Status</th>{own && <th>Added</th>}</tr></thead>
        <tbody>
          {prods.isPending ? <Loading cols={cols} /> : rows.length ? rows.map((p) => {
            const ex = p.price * 100 / (100 + p.gst);
            return (
              <tr key={p.id} className={own ? 'click' : undefined} tabIndex={own ? 0 : undefined} onClick={own ? () => setEdit(p) : undefined} onKeyDown={own ? (e) => { if (e.key === 'Enter') setEdit(p); } : undefined}>
                <td className="num">{p.sku}</td><td><b style={{ fontWeight: 500 }}>{p.name}</b><span className="sub">{p.cat}{own && p.suppliers?.length ? ' · ' + p.suppliers.map((s) => s.name).join(', ') : ''}</span></td><td>{p.rack}</td>
                {own && <td className="r">{fmt(p.cost || 0)}</td>}<td className="r"><b>{fmt(p.price)}</b></td>
                {own && <><td className="r" style={{ color: ex < (p.cost || 0) ? 'var(--bad)' : undefined }}>{p.price ? (((ex - (p.cost || 0)) / ex) * 100).toFixed(0) : 0}%</td><td className="r">{p.gst}%</td></>}
                <td className="r"><b>{qf(p.stock)}</b> {p.unit}</td>{own && <td className="r">{qf(p.min)}</td>}
                <td><StockPill p={p} /></td>{own && <td>{fmtDY(p.d)}<span className="sub">{p.byName}</span></td>}
              </tr>
            );
          }) : <tr><td colSpan={cols}><Empty>{all.length ? 'No products match these filters.' : own ? 'No products yet. Add your first product, or ask for the product list to be imported.' : 'No products yet.'}</Empty></td></tr>}
        </tbody>
      </table></div>
    </div>
    {edit && <ProductForm p={edit === 'new' ? null : edit} cats={cats} onClose={() => setEdit(null)} />}
  </>;
}

function ProductForm({ p, cats, onClose }: { p: Product | null; cats: string[]; onClose: () => void }) {
  const shop = useShop();
  const sups = useSuppliers();
  const hist = usePriceHistory(p?.id ?? null);
  const [supIds, setSupIds] = useState<string[]>((p?.suppliers || []).map((s) => s.id));
  const [f, setF] = useState({
    name: p?.name ?? '', sku: p?.sku ?? '', cat: p?.cat ?? '', unit: p?.unit ?? 'pcs', rack: p?.rack ?? '', hsn: p?.hsn ?? '',
    cost: p?.cost ? rs(p.cost) : '', price: p?.price ? rs(p.price) : '', gst: String(p?.gst ?? shop.data?.default_gst ?? 18), stock: p ? qf(p.stock) : '', min: p ? qf(p.min) : '5', active: p?.active ?? true,
  });
  const suggested = toP(f.cost) > 0 ? priceFor(toP(f.cost), Number(f.gst), shop.data?.markup ?? 25) : 0;
  const set = (k: keyof typeof f) => (v: string | boolean) => setF({ ...f, [k]: v });
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const [adjust, setAdjust] = useState(false);
  const moves = useMoves({ pid: p?.id, limit: 8 }, !!p);
  const price = toP(f.price), cost = toP(f.cost), ex = price * 100 / (100 + Number(f.gst));

  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr('');
    if (price <= 0) return setErr('Enter the selling price in rupees.');
    if (f.cost.trim() === '' || cost < 0) return setErr('Enter the purchase cost in rupees.');
    setBusy(true);
    try {
      const body = { name: f.name, sku: f.sku, cat: f.cat, unit: f.unit, rack: f.rack, hsn: f.hsn, cost, price, gst: Number(f.gst), min: Math.max(0, parseNum(f.min)), active: f.active, supplierIds: supIds };
      if (p) await api('PATCH', `/api/products/${p.id}`, body);
      else await api('POST', '/api/products', { ...body, stock: Math.max(0, parseNum(f.stock)) });
      invalidate(['products', 'stock']);
      toast(p ? 'Product saved' : 'Product added');
      onClose();
    } catch (x) { setErr((x as Error).message); setBusy(false); }
  };

  if (adjust && p) return <AdjustForm p={p} onClose={() => setAdjust(false)} onDone={onClose} />;
  return (
    <Modal onClose={onClose} label={p ? 'Edit product' : 'Add product'}>
      <form className="dlg wide" onSubmit={submit}>
        <DlgHead title={p ? 'Edit product' : 'Add product'} onClose={onClose} />
        <div className="body">
          <div className="row">
            <label className="fld" style={{ flex: '3 1 260px' }}><span>Product name</span><input className="inp" value={f.name} onChange={(e) => set('name')(e.target.value)} required maxLength={80} /></label>
            <label className="fld"><span>Code or barcode</span><input className="inp" value={f.sku} onChange={(e) => set('sku')(e.target.value)} required maxLength={24} /></label>
          </div>
          <div className="row">
            <label className="fld" style={{ flex: '2 1 200px' }}><span>Category</span><input className="inp" value={f.cat} onChange={(e) => set('cat')(e.target.value)} required maxLength={40} list="catlist" /><datalist id="catlist">{cats.map((c) => <option key={c} value={c} />)}</datalist></label>
            <label className="fld"><span>Sold in</span><select className="inp" value={f.unit} onChange={(e) => set('unit')(e.target.value)}>{UNITS.map((u) => <option key={u}>{u}</option>)}</select></label>
            <label className="fld"><span>Rack or location</span><input className="inp" value={f.rack} onChange={(e) => set('rack')(e.target.value)} maxLength={20} /></label>
            <label className="fld"><span>HSN code</span><input className="inp" value={f.hsn} onChange={(e) => set('hsn')(e.target.value.replace(/\D/g, ''))} maxLength={10} inputMode="numeric" /></label>
          </div>
          <div className="row">
            <label className="fld"><span>Purchase cost (₹, before GST)</span><input className="inp r" value={f.cost} onChange={(e) => set('cost')(e.target.value)} required inputMode="decimal" /></label>
            <label className="fld"><span>Selling price (₹, GST included)</span><input className="inp r" value={f.price} onChange={(e) => set('price')(e.target.value)} required inputMode="decimal" /></label>
            <label className="fld"><span>GST rate</span><select className="inp" value={f.gst} onChange={(e) => set('gst')(e.target.value)}>{GST_RATES.map((g) => <option key={g} value={g}>{g}%</option>)}</select></label>
          </div>
          {(price > 0 && f.cost !== '' || suggested > 0) && <div className="note" style={{ marginTop: -4, color: price > 0 && ex < cost ? 'var(--bad)' : undefined }}>
            {price > 0 && f.cost !== '' && <>Price before GST {fmt(Math.round(ex))}. {ex < cost ? 'This price is below the purchase cost. ' : `Margin ${(((ex - cost) / ex) * 100).toFixed(1)}%, ${fmt(Math.round(ex - cost))} per ${f.unit}. `}</>}
            {suggested > 0 && suggested !== price && <>Suggested price {fmt(suggested)} <button type="button" className="linkbtn" onClick={() => set('price')(rs(suggested))}>Use it</button></>}</div>}
          <div className="fld"><span>Supplied by</span>
            <div className="chips" style={{ flexWrap: 'wrap' }}>
              {(sups.data || []).filter((s) => s.active || supIds.includes(s.id)).map((s) => (
                <button key={s.id} type="button" aria-pressed={supIds.includes(s.id)} onClick={() => setSupIds(supIds.includes(s.id) ? supIds.filter((x) => x !== s.id) : [...supIds, s.id])}>{s.name}</button>
              ))}
              {sups.data && !sups.data.length && <span className="small muted">No suppliers yet. Add them under Suppliers.</span>}
            </div></div>
          <div className="row">
            <label className="fld"><span>{p ? 'In stock now' : 'Opening stock'}</span><input className="inp r" value={f.stock} onChange={(e) => set('stock')(e.target.value)} inputMode="decimal" disabled={!!p} placeholder="0" /></label>
            <label className="fld"><span>Minimum quantity (low-stock alert)</span><input className="inp r" value={f.min} onChange={(e) => set('min')(e.target.value)} required inputMode="decimal" /></label>
            <label className="fld" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 38 }}><input type="checkbox" checked={f.active} onChange={(e) => set('active')(e.target.checked)} /><span style={{ color: 'var(--ink)' }}>Show in billing</span></label>
          </div>
          {p && <>
            <div className="note">Stock changes only through sales, returns, received stock and adjustments, so every unit stays accounted for. Added on {fmtDY(p.d)} by {p.byName}.</div>
            <div><h3>Latest movements</h3>
              {moves.data?.rows.length ? <table className="t" style={{ marginTop: 6 }}><tbody>{moves.data.rows.map((m, i) => (
                <tr key={i}><td>{fmtDT(m.ts)}</td><td>{m.type}</td><td className="muted">{m.ref}</td><td className="r" style={{ color: m.q < 0 ? 'var(--bad)' : 'var(--ok)', fontWeight: 600 }}>{m.q > 0 ? '+' : '−'}{qf(Math.abs(m.q))}</td></tr>
              ))}</tbody></table> : <div className="muted small">{moves.isPending ? 'Loading…' : 'No movements yet.'}</div>}
            </div>
            {hist.data && hist.data.length > 0 && <div><h3>Price history</h3>
              <table className="t" style={{ marginTop: 6 }}><tbody>{hist.data.slice(0, 8).map((h, i) => (
                <tr key={i}><td>{fmtDT(h.ts)}</td>
                  <td>{h.oldPrice !== h.newPrice ? <>Price {fmt(h.oldPrice)} → <b>{fmt(h.newPrice)}</b></> : null}{h.oldPrice !== h.newPrice && h.oldCost !== h.newCost ? ', ' : ''}{h.oldCost !== h.newCost ? <>cost {fmt(h.oldCost)} → {fmt(h.newCost)}</> : null}</td>
                  <td className="muted">{h.reason}</td><td>{h.by}</td></tr>
              ))}</tbody></table></div>}
          </>}
          {err && <div className="form-err" role="alert">{err}</div>}
        </div>
        <footer>
          {p && <button className="btn" type="button" style={{ marginRight: 'auto' }} onClick={() => setAdjust(true)}>Adjust stock</button>}
          <button className="btn" type="button" onClick={onClose}>Cancel</button>
          <button className="btn pri" type="submit" disabled={busy}>{busy ? <span className="spin sm" /> : p ? 'Save changes' : 'Add product'}</button>
        </footer>
      </form>
    </Modal>
  );
}

function AdjustForm({ p, onClose, onDone }: { p: Product; onClose: () => void; onDone: () => void }) {
  const [q, setQ] = useState(''), [reason, setReason] = useState('Stock count correction'), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (q.trim() === '' || parseNum(q) < 0) return setErr('Enter the quantity on the shelf.');
    setBusy(true);
    try {
      const r = await api<{ diff: number }>('POST', `/api/products/${p.id}/adjust`, { q: parseNum(q), reason });
      invalidate(['products', 'stock']);
      toast(r.diff ? `Stock adjusted by ${r.diff > 0 ? '+' : '−'}${qf(Math.abs(r.diff))} ${p.unit}` : 'Stock already matches. Nothing changed.');
      onDone();
    } catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label="Adjust stock">
      <form className="dlg" onSubmit={submit}>
        <DlgHead title="Adjust stock" onClose={onClose} />
        <div className="body">
          <p style={{ margin: 0 }}><b>{p.name}</b><br /><span className="muted">Galla shows {qf(p.stock)} {p.unit} in stock.</span></p>
          <div className="row">
            <label className="fld"><span>Quantity actually on the shelf</span><input className="inp r" value={q} onChange={(e) => setQ(e.target.value)} required inputMode="decimal" /></label>
            <label className="fld"><span>Reason</span><select className="inp" value={reason} onChange={(e) => setReason(e.target.value)}>{['Stock count correction', 'Damaged', 'Lost or stolen', 'Used in the shop'].map((r) => <option key={r}>{r}</option>)}</select></label>
          </div>
          <div className="note">The difference is written to the movement log with your name.</div>
          {err && <div className="form-err" role="alert">{err}</div>}
        </div>
        <footer><button className="btn" type="button" onClick={onClose}>Back</button><button className="btn pri" type="submit" disabled={busy}>{busy ? <span className="spin sm" /> : 'Save adjustment'}</button></footer>
      </form>
    </Modal>
  );
}
