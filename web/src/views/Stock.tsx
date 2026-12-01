import { Fragment, useEffect, useMemo, useState } from 'react';
import { useProducts, useStockIn, useSuppliers, useMoves, useBoot, useShop, api, invalidate, fileToB64 } from '../api.ts';
import { PageHead, DateIn, Modal, DlgHead, navigate, toast, toastErr, Empty, Loading, useRoute } from '../ui.tsx';
import { fmt, fmtDY, fmtT, fmtDT, qf, rs, today, plural } from '../format.ts';
import { parseNum, toP, r3, sum, priceFor, marginOf, tidyPrice, UNITS, GST_RATES } from '../../../shared/calc.ts';
import { useWork, setRecv, blankRecv, getWork } from '../store.ts';
import { Picker } from './Picker.tsx';
import { SupplierForm } from './Suppliers.tsx';
import { fileToText, kindOf } from '../readers.ts';
import { BRAND } from '../brand.tsx';
import type { Product, InvoiceRead } from '../../../shared/types.ts';

type Tab = 'received' | 'receive' | 'invoice' | 'ledger';
type CostChange = { pid: string; name: string; old: number; now: number };

/** Puts a product on the receive list with a suggested quantity and opens it. */
export function restock(p: { id: string; min: number; stock: number; cost?: number; suggest?: number }) {
  if (!getWork().recv.lines.find((l) => l.pid === p.id)) {
    const q = p.suggest || Math.max(p.min, r3(p.min * 2 - p.stock));
    setRecv((r) => ({ lines: [...r.lines, { pid: p.id, qs: qf(q), cs: rs(p.cost || 0) }] }));
  }
  navigate('/stock?tab=receive');
  toast('Added to the receive list with a suggested quantity. Change it to what actually arrived.');
}

export function Stock() {
  useRoute();
  const raw = new URLSearchParams(location.search).get('tab');
  useEffect(() => { if (raw === 'low') navigate('/inventory?f=reorder', true); }, [raw]);
  const tab = (raw as Tab) || 'received';
  const prods = useProducts();
  const [costs, setCosts] = useState<CostChange[] | null>(null);
  const setTab = (t: Tab) => navigate('/stock' + (t === 'received' ? '' : '?tab=' + t), true);
  const tabs: [Tab, string][] = [['received', 'Stock received'], ['receive', 'Receive stock'], ['invoice', 'Import supplier bill'], ['ledger', 'Movement log']];
  const done = (r: { id: string; count: number; created: number; costChanged: CostChange[] }) => {
    invalidate(['stock', 'products', 'suppliers']);
    toast(plural(r.count, 'product') + ' added to stock' + (r.created ? `, ${plural(r.created, 'new product')} created` : ''));
    navigate('/stock?open=' + r.id, true);
    if (r.costChanged.length) setCosts(r.costChanged);
  };
  return <>
    <PageHead title="Stock in" sub="Goods arriving from suppliers. Every unit in or out is logged with date, time and who did it." />
    <div className="pbody">
      <div className="tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}</button>)}</div>
      {tab === 'received' && <Received />}
      {tab === 'receive' && <Receive products={prods.data || []} onDone={done} />}
      {tab === 'invoice' && <ReadInvoice products={prods.data || []} onDone={done} />}
      {tab === 'ledger' && <Ledger />}
    </div>
    {costs && <CostPrompt changes={costs} products={prods.data || []} onClose={() => setCosts(null)} />}
  </>;
}

/** After a delivery with higher costs: offer new selling prices that keep the margin. */
function CostPrompt({ changes, products, onClose }: { changes: CostChange[]; products: Product[]; onClose: () => void }) {
  const shop = useShop();
  const markup = shop.data?.markup ?? 25;
  const byId = new Map(products.map((p) => [p.id, p]));
  const rows = changes.filter((c) => c.now > c.old && byId.get(c.pid));
  const [price, setPrice] = useState<Record<string, string>>(() => Object.fromEntries(rows.map((c) => { const p = byId.get(c.pid)!; return [c.pid, rs(Math.max(p.price, c.old > 0 ? tidyPrice(Math.round((p.price * c.now) / c.old)) : priceFor(c.now, p.gst, markup)))]; })));
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!rows.length) onClose(); }, [rows.length, onClose]);
  if (!rows.length) return null;
  const save = async () => {
    setBusy(true);
    try {
      const ch = rows.map((c) => ({ id: c.pid, price: toP(price[c.pid]) })).filter((c) => c.price > 0 && c.price !== byId.get(c.id)!.price);
      if (ch.length) { await api('POST', '/api/prices', { reason: 'Cost went up on delivery', changes: ch }); invalidate(['products']); toast(`${plural(ch.length, 'price')} updated`); }
      onClose();
    } catch (e) { toastErr(e); setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label="Purchase cost went up">
      <div className="dlg wide">
        <DlgHead title={`Cost went up on ${plural(rows.length, 'item')}`} onClose={onClose} />
        <div className="body">
          <p style={{ margin: 0 }} className="muted">The supplier charged more than last time. The new prices below keep the same margin as before. Change them if you like, or keep the old prices.</p>
          <div className="tw"><table className="t">
            <thead><tr><th>Product</th><th className="r">Old cost</th><th className="r">New cost</th><th className="r">Price now</th><th className="r">Margin now</th><th style={{ width: 130 }}>New price (₹)</th><th className="r">New margin</th></tr></thead>
            <tbody>{rows.map((c) => { const p = byId.get(c.pid)!; const np = toP(price[c.pid]); return (
              <tr key={c.pid}><td>{c.name}</td><td className="r">{fmt(c.old)}</td><td className="r" style={{ color: 'var(--bad)', fontWeight: 600 }}>{fmt(c.now)}</td><td className="r">{fmt(p.price)}</td>
                <td className="r">{marginOf(p.price, c.now, p.gst).toFixed(1)}%</td>
                <td><input className="inp r" inputMode="decimal" value={price[c.pid]} onChange={(e) => setPrice({ ...price, [c.pid]: e.target.value })} aria-label={`New price for ${c.name}`} /></td>
                <td className="r">{np > 0 ? marginOf(np, c.now, p.gst).toFixed(1) + '%' : ''}</td></tr>); })}</tbody>
          </table></div>
        </div>
        <footer><button className="btn" type="button" onClick={onClose}>Keep old prices</button><button className="btn pri" type="button" disabled={busy} onClick={save}>{busy ? <span className="spin sm" /> : 'Update prices'}</button></footer>
      </div>
    </Modal>
  );
}

function SupplierPick({ value, name, onChange }: { value: string; name: string; onChange: (id: string, name: string) => void }) {
  const sups = useSuppliers();
  const [adding, setAdding] = useState(false);
  const list = (sups.data || []).filter((s) => s.active || s.id === value);
  return (
    <label className="fld" style={{ flex: '2 1 240px' }}><span>Supplier</span>
      <span style={{ display: 'flex', gap: 6 }}>
        <select className="inp" value={value || (name ? '__name' : '')} onChange={(e) => { if (e.target.value === '__new') return setAdding(true); const s = list.find((x) => x.id === e.target.value); onChange(s?.id ?? '', s?.name ?? ''); }}>
          <option value="">No supplier</option>
          {!value && name && <option value="__name">{name} (new)</option>}
          {list.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          <option value="__new">+ Add a new supplier…</option>
        </select>
      </span>
      {adding && <SupplierForm s={null} onClose={() => setAdding(false)} onSaved={(id, n) => onChange(id, n)} />}
    </label>
  );
}

function Received() {
  const [f, setF] = useState({ from: '', to: '', supplier: '', q: '' });
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const [open, setOpen] = useState<string | null>(new URLSearchParams(location.search).get('open'));
  const list = useStockIn({ ...f, q: f.q.trim() });
  const sups = useSuppliers();
  const rows = list.data;
  return <>
    <div className="bar">
      <DateIn label="Received from" value={f.from} onChange={set('from')} max={today()} />
      <DateIn label="Received up to" value={f.to} onChange={set('to')} max={today()} />
      <label className="fld"><span>Supplier</span><select className="inp" value={f.supplier} onChange={(e) => set('supplier')(e.target.value)}><option value="">All suppliers</option>{(sups.data || []).map((s) => <option key={s.id}>{s.name}</option>)}</select></label>
      <label className="fld grow"><span>Search</span><input className="inp" value={f.q} onChange={(e) => set('q')(e.target.value)} placeholder="Product, invoice number or entry number" /></label>
      <button className="btn" type="button" onClick={() => setF({ ...f, from: today(), to: today() })}>Today</button>
      {(f.from || f.to || f.supplier || f.q) && <button className="btn ghost" type="button" onClick={() => setF({ from: '', to: '', supplier: '', q: '' })}>Clear filters</button>}
    </div>
    <div className="tw"><table className="t">
      <thead><tr><th>Entry</th><th>Date</th><th>Supplier</th><th>Supplier invoice</th><th>Products</th><th>Entered by</th><th className="r">Value at cost</th></tr></thead>
      <tbody>{!rows ? <Loading cols={7} /> : rows.length ? rows.map((g) => (
        <Fragment key={g.id}>
          <tr className="click" tabIndex={0} onClick={() => setOpen(open === g.id ? null : g.id)} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(open === g.id ? null : g.id); }} aria-expanded={open === g.id}>
            <td><b style={{ fontWeight: 600 }}>{g.no}</b>{g.src === 'invoice' && <> <span className="pill info">From bill</span></>}</td>
            <td>{fmtDY(g.d)}<span className="sub">{fmtT(g.ts)}</span></td><td>{g.supplier}</td><td>{g.inv}</td><td>{plural(g.lines.length, 'product')}</td><td>{g.byName}</td><td className="r"><b>{fmt(g.total)}</b></td>
          </tr>
          {open === g.id && <tr><td colSpan={7} style={{ background: 'var(--sunk)' }}>
            <table className="t" style={{ background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 6 }}>
              <thead><tr><th>Product</th><th className="r">Quantity added</th><th className="r">Cost each</th><th className="r">Value</th></tr></thead>
              <tbody>{g.lines.map((l, i) => <tr key={i}><td>{l.n}</td><td className="r"><b>+{qf(l.q)}</b> {l.u}</td><td className="r">{fmt(l.c)}</td><td className="r">{fmt(Math.round(l.q * l.c))}</td></tr>)}</tbody>
            </table>
          </td></tr>}
        </Fragment>
      )) : <tr><td colSpan={7}><Empty>No stock was received in these dates.</Empty></td></tr>}</tbody>
      {rows && rows.length > 0 && <tfoot><tr><td colSpan={4}>{plural(rows.length, 'entry', 'entries')}</td><td>{sum(rows.map((g) => g.lines.length))} lines</td><td /><td className="r">{fmt(sum(rows.map((g) => g.total)))}</td></tr></tfoot>}
    </table></div>
  </>;
}

type Done = (r: { id: string; count: number; created: number; costChanged: CostChange[] }) => void;

function Receive({ products, onDone }: { products: Product[]; onDone: Done }) {
  const { recv: R } = useWork();
  const [busy, setBusy] = useState(false);
  const byId = new Map(products.map((p) => [p.id, p]));
  const tot = sum(R.lines.map((l) => Math.round(parseNum(l.qs) * toP(l.cs))));
  const setLine = (i: number, f: Partial<(typeof R.lines)[0]>) => setRecv((r) => ({ lines: r.lines.map((l, j) => (j === i ? { ...l, ...f } : l)) }));
  // the chosen supplier's own products come first in the search
  const ordered = useMemo(() => !R.supplierId ? products : [...products].sort((a, b) => Number((b.suppliers || []).some((s) => s.id === R.supplierId)) - Number((a.suppliers || []).some((s) => s.id === R.supplierId))), [products, R.supplierId]);
  const lowOfSupplier = R.supplierId ? products.filter((p) => p.active && p.stock <= p.min && (p.suppliers || []).some((s) => s.id === R.supplierId) && !R.lines.some((l) => l.pid === p.id)) : [];
  const save = async () => {
    const bad = R.lines.find((l) => parseNum(l.qs) <= 0 || !byId.get(l.pid));
    if (bad) return toast(`Enter the quantity received for ${byId.get(bad.pid)?.name || 'every line'}.`, true);
    const date = R.date || today();
    if (date > today()) return toast('The received date cannot be in the future.', true);
    setBusy(true);
    try {
      const r = await api<Parameters<Done>[0]>('POST', '/api/stock-in', { supplierId: R.supplierId || '', supplier: R.supplier, inv: R.inv, date, src: 'manual', updCost: true, lines: R.lines.map((l) => ({ pid: l.pid, q: parseNum(l.qs), cost: toP(l.cs) })) });
      setRecv(() => blankRecv());
      onDone(r);
    } catch (e) { toastErr(e); } finally { setBusy(false); }
  };
  return (
    <div className="panel"><div className="pad stack">
      <div className="row">
        <SupplierPick value={R.supplierId || ''} name={R.supplier} onChange={(id, name) => setRecv(() => ({ supplierId: id, supplier: name }))} />
        <label className="fld"><span>Supplier invoice number</span><input className="inp" value={R.inv} onChange={(e) => setRecv(() => ({ inv: e.target.value }))} maxLength={30} /></label>
        <label className="fld"><span>Date received</span><input type="date" className="inp" value={R.date || today()} max={today()} onChange={(e) => setRecv(() => ({ date: e.target.value }))} /></label>
      </div>
      {lowOfSupplier.length > 0 && <div className="banner warn"><span>{plural(lowOfSupplier.length, 'item')} from this supplier {lowOfSupplier.length === 1 ? 'is' : 'are'} low on stock.</span>
        <button className="btn sm" type="button" onClick={() => setRecv((r) => ({ lines: [...r.lines, ...lowOfSupplier.map((p) => ({ pid: p.id, qs: qf(Math.max(p.min, r3(p.min * 2 - p.stock))), cs: rs(p.cost || 0) }))] }))}>Add them</button></div>}
      <Picker id="pk-recv" products={ordered} placeholder="Add a product: type name or code" onPick={(p) => {
        if (!R.lines.find((x) => x.pid === p.id)) setRecv((r) => ({ lines: [...r.lines, { pid: p.id, qs: '', cs: rs(p.cost || 0) }] }));
        setTimeout(() => (document.getElementById('rq-' + p.id) as HTMLInputElement | null)?.focus(), 0);
      }} />
      {R.lines.length ? <>
        <div className="tw"><table className="t">
          <thead><tr><th>Product</th><th className="r">In stock now</th><th style={{ width: 150 }}>Quantity received</th><th style={{ width: 150 }}>Cost each (₹, before GST)</th><th className="r">Value</th><th style={{ width: 44 }} /></tr></thead>
          <tbody>{R.lines.map((l, i) => { const p = byId.get(l.pid); return (
            <tr key={l.pid}>
              <td><b style={{ fontWeight: 500 }}>{p?.name ?? 'Removed product'}</b><span className="sub">{p?.sku}</span></td>
              <td className="r">{qf(p?.stock ?? 0)} {p?.unit}</td>
              <td><input className="inp r" id={'rq-' + l.pid} inputMode="decimal" value={l.qs} onChange={(e) => setLine(i, { qs: e.target.value })} aria-label="Quantity received" /></td>
              <td><input className="inp r" inputMode="decimal" value={l.cs} onChange={(e) => setLine(i, { cs: e.target.value })} aria-label="Cost each" />
                {p && toP(l.cs) > (p.cost || 0) && <span className="sub" style={{ color: 'var(--warn)', fontWeight: 600 }}>Up from {fmt(p.cost || 0)}</span>}</td>
              <td className="r">{fmt(Math.round(parseNum(l.qs) * toP(l.cs)))}</td>
              <td><button className="x" type="button" onClick={() => setRecv((r) => ({ lines: r.lines.filter((_, j) => j !== i) }))} aria-label="Remove line">×</button></td>
            </tr>); })}</tbody>
          <tfoot><tr><td colSpan={4}>{plural(R.lines.length, 'product')}</td><td className="r">{fmt(tot)}</td><td /></tr></tfoot>
        </table></div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="btn" type="button" onClick={() => setRecv(() => blankRecv())}>Clear</button>
          <button className="btn pri" type="button" onClick={save} disabled={busy}>{busy ? <span className="spin sm" /> : 'Add to stock'}</button>
        </div>
      </> : <Empty>Search for the first product that arrived. Have the supplier’s bill as a photo, PDF or sheet? Use <button className="linkbtn" type="button" onClick={() => navigate('/stock?tab=invoice', true)}>Import supplier bill</button> and it fills itself.</Empty>}
    </div></div>
  );
}

type NewP = { name: string; cat: string; unit: string; gst: string; price: string; hsn: string };
type ImpRow = { text: string; pid: string; qs: string; cs: string; np?: NewP };

function ReadInvoice({ products, onDone }: { products: Product[]; onDone: Done }) {
  const boot = useBoot();
  const shop = useShop();
  const ai = !!boot.data?.aiReader;
  const [step, setStep] = useState<'pick' | 'reading' | 'review'>('pick');
  const [msg, setMsg] = useState(''), [text, setText] = useState(''), [err, setErr] = useState('');
  const [rows, setRows] = useState<ImpRow[]>([]);
  const [meta, setMeta] = useState({ supplierId: '', supplier: '', inv: '', date: '' });
  const [updCost, setUpdCost] = useState(true), [busy, setBusy] = useState(false);
  const byId = new Map(products.map((p) => [p.id, p]));
  const active = products.filter((p) => p.active).sort((a, b) => a.name.localeCompare(b.name));
  const cats = [...new Set(products.map((p) => p.cat))].sort();
  const markup = shop.data?.markup ?? 25, defGst = shop.data?.default_gst ?? 18;

  const read = async (body: object) => {
    setStep('reading'); setErr('');
    try {
      const r = await api<InvoiceRead>('POST', '/api/invoice/read', { ...body, supplierId: meta.supplierId || undefined });
      setRows(r.lines.map((l) => ({ text: l.text, pid: l.pid || '', qs: qf(l.qty), cs: l.rate ? String(l.rate) : '' })));
      setMeta({ supplierId: r.supplierId || meta.supplierId, supplier: r.supplier || meta.supplier, inv: r.invoiceNo || meta.inv, date: r.date || today() });
      setStep('review');
    } catch (e) { setErr((e as Error).message); setStep('pick'); }
  };
  const onFile = async (file: File) => {
    if (file.size > 12 * 1024 * 1024) return setErr('That file is too large. Keep it under 12 MB.');
    const k = kindOf(file);
    try {
      if (ai && (k === 'image' || k === 'pdf')) {
        setStep('reading'); setMsg('Reading the bill. This usually takes under a minute.');
        const type = k === 'pdf' ? 'application/pdf' : file.type === 'image/jpg' ? 'image/jpeg' : file.type || 'image/jpeg';
        return read({ file: { name: file.name, type, data: await fileToB64(file) } });
      }
      setStep('reading');
      const t = await fileToText(file, setMsg);
      if (!t.trim()) throw new Error('No text could be found in this file. Try a clearer photo taken straight on, in good light.');
      setText(t);
      setMsg('Matching the lines to your products…');
      return read({ text: t });
    } catch (e) { setErr((e as Error).message || 'This file could not be read.'); setStep('pick'); }
  };
  const newFrom = (r: ImpRow): NewP => {
    const cost = toP(r.cs);
    return { name: r.text.replace(/\s+/g, ' ').trim().slice(0, 80), cat: '', unit: 'pcs', gst: String(defGst), price: cost ? rs(priceFor(cost, defGst, markup)) : '', hsn: '' };
  };
  const ok = rows.filter((r) => r.pid && parseNum(r.qs) > 0).length;
  const miss = rows.filter((r) => !r.pid).length;
  const apply = async () => {
    const use = rows.filter((r) => r.pid && parseNum(r.qs) > 0);
    for (const r of use) if (r.pid === '__new' && (!r.np?.name.trim() || !r.np.cat.trim() || toP(r.np.price) <= 0)) return toast(`Fill in the name, category and selling price for the new product “${r.text}”.`, true);
    setBusy(true);
    try {
      const res = await api<Parameters<Done>[0]>('POST', '/api/stock-in', {
        supplierId: meta.supplierId, supplier: meta.supplier, inv: meta.inv, date: meta.date && meta.date <= today() ? meta.date : today(), src: 'invoice', updCost,
        lines: use.map((r) => r.pid === '__new'
          ? { create: { name: r.np!.name.trim(), cat: r.np!.cat.trim(), unit: r.np!.unit, gst: Number(r.np!.gst), price: toP(r.np!.price), hsn: r.np!.hsn }, q: parseNum(r.qs), cost: toP(r.cs), text: r.text }
          : { pid: r.pid, q: parseNum(r.qs), cost: toP(r.cs), text: r.text }),
      });
      onDone(res);
    } catch (e) { toastErr(e); setBusy(false); }
  };

  if (step === 'reading') return <div className="panel"><div className="pad empty"><span className="spin" /><h3 style={{ marginTop: 10 }}>Reading the bill…</h3><p>{msg || 'This usually takes under a minute.'}</p></div></div>;
  if (step === 'review') return (
    <div className="panel"><div className="pad stack">
      <div className={'banner ' + (miss ? 'warn' : 'info')}><span>{rows.length} lines read. {miss ? `${miss} could not be matched. Pick the product, choose “Create new product”, or leave the line skipped.` : 'All matched. Check the quantities and costs, then add them to stock.'}</span></div>
      <div className="row">
        <SupplierPick value={meta.supplierId} name={meta.supplier} onChange={(id, name) => setMeta({ ...meta, supplierId: id, supplier: name })} />
        <label className="fld"><span>Supplier invoice number</span><input className="inp" value={meta.inv} onChange={(e) => setMeta({ ...meta, inv: e.target.value })} maxLength={30} /></label>
        <label className="fld"><span>Date received</span><input type="date" className="inp" value={meta.date || today()} max={today()} onChange={(e) => setMeta({ ...meta, date: e.target.value })} /></label>
      </div>
      <div className="tw"><table className="t">
        <thead><tr><th>As written on the bill</th><th>Product in your shop</th><th className="r">In stock now</th><th style={{ width: 110 }}>Quantity</th><th style={{ width: 120 }}>Cost each (₹)</th><th style={{ width: 44 }} /></tr></thead>
        <tbody>{rows.map((r, i) => {
          const p = byId.get(r.pid); const upd = (f: Partial<ImpRow>) => setRows(rows.map((x, j) => (j === i ? { ...x, ...f } : x)));
          const updNp = (f: Partial<NewP>) => upd({ np: { ...r.np!, ...f } });
          return (<Fragment key={i}>
            <tr className={r.pid === '__new' ? 'newp' : undefined}>
              <td>{r.text}</td>
              <td><select className="inp" value={r.pid} onChange={(e) => upd(e.target.value === '__new' ? { pid: '__new', np: r.np || newFrom(r) } : { pid: e.target.value })} style={r.pid ? undefined : { borderColor: 'var(--warn)' }} aria-label="Product in your shop">
                <option value="">Skip this line</option><option value="__new">+ Create new product</option>{active.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></td>
              <td className="r">{p ? `${qf(p.stock)} ${p.unit}` : r.pid === '__new' ? <span className="pill info">New</span> : ''}</td>
              <td><input className="inp r" inputMode="decimal" value={r.qs} onChange={(e) => upd({ qs: e.target.value })} aria-label="Quantity" /></td>
              <td><input className="inp r" inputMode="decimal" value={r.cs} onChange={(e) => upd({ cs: e.target.value, ...(r.np && !r.np.price ? { np: { ...r.np, price: rs(priceFor(toP(e.target.value), Number(r.np.gst), markup)) } } : {}) })} placeholder={p ? rs(p.cost || 0) : ''} aria-label="Cost each" />
                {p && toP(r.cs) > (p.cost || 0) && <span className="sub" style={{ color: 'var(--warn)', fontWeight: 600 }}>Up from {fmt(p.cost || 0)}</span>}</td>
              <td><button className="x" type="button" onClick={() => { const n = rows.filter((_, j) => j !== i); setRows(n); if (!n.length) setStep('pick'); }} aria-label="Remove line">×</button></td>
            </tr>
            {r.pid === '__new' && r.np && <tr className="newp"><td colSpan={6}>
              <div className="row">
                <label className="fld" style={{ flex: '3 1 240px' }}><span>New product name</span><input className="inp" value={r.np.name} maxLength={80} onChange={(e) => updNp({ name: e.target.value })} /></label>
                <label className="fld"><span>Category</span><input className="inp" value={r.np.cat} list="catlist2" maxLength={40} onChange={(e) => updNp({ cat: e.target.value })} /></label>
                <label className="fld" style={{ flex: '0 1 100px' }}><span>Unit</span><select className="inp" value={r.np.unit} onChange={(e) => updNp({ unit: e.target.value })}>{UNITS.map((u) => <option key={u}>{u}</option>)}</select></label>
                <label className="fld" style={{ flex: '0 1 100px' }}><span>GST</span><select className="inp" value={r.np.gst} onChange={(e) => updNp({ gst: e.target.value, price: toP(r.cs) ? rs(priceFor(toP(r.cs), Number(e.target.value), markup)) : r.np!.price })}>{GST_RATES.map((g) => <option key={g} value={g}>{g}%</option>)}</select></label>
                <label className="fld" style={{ flex: '0 1 140px' }}><span>Selling price (₹)</span><input className="inp r" inputMode="decimal" value={r.np.price} onChange={(e) => updNp({ price: e.target.value })} /></label>
              </div>
              <div className="note" style={{ marginTop: 4 }}>Suggested price = cost + {markup}% margin + GST. A product code is made from the name; change it later under Products.</div>
            </td></tr>}
          </Fragment>);
        })}</tbody>
      </table></div>
      <datalist id="catlist2">{cats.map((c) => <option key={c} value={c} />)}</datalist>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" checked={updCost} onChange={(e) => setUpdCost(e.target.checked)} /><span>Also update each product’s purchase cost from this bill</span></label>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button className="btn" type="button" onClick={() => { setStep('pick'); setRows([]); }}>Start over</button>
        <button className="btn pri" type="button" disabled={!ok || busy} onClick={apply}>{busy ? <span className="spin sm" /> : `Add ${plural(ok, 'product')} to stock`}</button>
      </div>
    </div></div>
  );
  return (
    <div className="panel"><div className="pad stack" style={{ gap: 14, maxWidth: 820 }}>
      <div><h2>Import the supplier’s bill</h2><p className="muted" style={{ margin: '4px 0 0' }}>Take a photo of the bill or upload its PDF or Excel sheet. {BRAND} reads each product and its quantity, matches it to your products and shows you the result. Nothing changes in stock until you press Add to stock.</p></div>
      {err && <div className="banner bad"><span>{err}</span></div>}
      <div className="row"><SupplierPick value={meta.supplierId} name={meta.supplier} onChange={(id, name) => setMeta({ ...meta, supplierId: id, supplier: name })} /><div className="fld" /></div>
      <label className="fld"><span>Photo, scan, PDF, Excel or CSV of the bill</span>
        <input className="inp" style={{ padding: '7px 10px', height: 'auto' }} type="file" accept="image/*,.pdf,.xlsx,.xlsm,.csv,.txt,.tsv"
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} /></label>
      <p className="note" style={{ margin: '-6px 0 0' }}>{ai ? 'Photos and PDFs are read by the AI reader on the server.' : 'Photos are read on this computer. For best results take the photo straight on, in good light, with the whole table in view.'} Lines are matched to your products, and your corrections are remembered for this supplier’s next bill.</p>
      <label className="fld"><span>Or paste the bill’s lines here (one product per line, with quantity and cost)</span>
        <textarea className="inp" rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder={'Anchor Roma Switch 6 A, 100, 31.00\nFinolex FR Wire 1.5 sq mm 90 m, 6, 1385.00'} /></label>
      <div><button className="btn dark" type="button" onClick={() => (text.trim() ? read({ text }) : setErr('Paste the bill lines first, or choose a file.'))}>Read pasted lines</button></div>
    </div></div>
  );
}

function Ledger() {
  const [f, setF] = useState({ from: '', to: '', type: '', q: '' });
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const m = useMoves({ ...f, q: f.q.trim() });
  const d = m.data;
  return <>
    <div className="bar">
      <DateIn label="From" value={f.from} onChange={set('from')} max={today()} />
      <DateIn label="Up to" value={f.to} onChange={set('to')} max={today()} />
      <label className="fld"><span>Movement</span><select className="inp" value={f.type} onChange={(e) => set('type')(e.target.value)}><option value="">All movements</option>{['Received', 'Sold', 'Returned', 'Adjusted', 'Opening stock'].map((t) => <option key={t}>{t}</option>)}</select></label>
      <label className="fld grow"><span>Search</span><input className="inp" value={f.q} onChange={(e) => set('q')(e.target.value)} placeholder="Product or bill number" /></label>
    </div>
    <div className="tw"><table className="t">
      <thead><tr><th>When</th><th>Product</th><th>Movement</th><th>Reference</th><th>By</th><th className="r">Quantity</th></tr></thead>
      <tbody>{!d ? <Loading cols={6} /> : d.rows.length ? d.rows.map((x, i) => (
        <tr key={i}><td>{fmtDT(x.ts)}</td><td>{x.n}</td><td>{x.type}</td><td className="muted">{x.ref}</td><td>{x.by}</td><td className="r" style={{ color: x.q < 0 ? 'var(--bad)' : 'var(--ok)', fontWeight: 600 }}>{x.q > 0 ? '+' : '−'}{qf(Math.abs(x.q))} {x.u}</td></tr>
      )) : <tr><td colSpan={6}><Empty>No movements match.</Empty></td></tr>}</tbody>
      {d && d.count > 0 && <tfoot><tr><td colSpan={5}>{plural(d.count, 'movement')}{d.count > d.rows.length ? `, showing the latest ${d.rows.length}` : ''}. Units in {qf(d.unitsIn)}, units out {qf(d.unitsOut)}.</td><td /></tr></tfoot>}
    </table></div>
  </>;
}
