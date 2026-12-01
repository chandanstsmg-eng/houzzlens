import { Fragment, useState } from 'react';
import { useProducts, useStockIn, useSuppliers, useLastReceived, useMoves, useBoot, api, invalidate, fileToB64 } from '../api.ts';
import { PageHead, DateIn, navigate, toast, toastErr, StockPill, stockState, download, Empty, Loading, useRoute } from '../ui.tsx';
import { fmt, fmtDY, fmtT, fmtDT, qf, rs, today, plural } from '../format.ts';
import { parseNum, toP, r3, sum } from '../../../shared/calc.ts';
import { useWork, setRecv, blankRecv, getWork } from '../store.ts';
import { Picker } from './Picker.tsx';
import type { Product, InvoiceRead } from '../../../shared/types.ts';

type Tab = 'received' | 'receive' | 'invoice' | 'low' | 'ledger';

/** Puts a product on the receive list with a suggested quantity and opens it. */
export function restock(p: Product) {
  if (!getWork().recv.lines.find((l) => l.pid === p.id)) setRecv((r) => ({ lines: [...r.lines, { pid: p.id, qs: qf(Math.max(p.min, r3(p.min * 2 - p.stock))), cs: rs(p.cost || 0) }] }));
  navigate('/stock?tab=receive');
  toast('Added to the receive list with a suggested quantity. Change it to what actually arrived.');
}

export function Stock() {
  useRoute();
  const tab = (new URLSearchParams(location.search).get('tab') as Tab) || 'received';
  const prods = useProducts();
  const low = (prods.data || []).filter((p) => p.active && stockState(p) !== 'ok');
  const setTab = (t: Tab) => navigate('/stock' + (t === 'received' ? '' : '?tab=' + t), true);
  const tabs: [Tab, string][] = [['received', 'Stock received'], ['receive', 'Receive stock'], ['invoice', 'Read supplier invoice'], ['low', `Low stock${low.length ? ` (${low.length})` : ''}`], ['ledger', 'Movement log']];
  return <>
    <PageHead title="Stock" sub="Every unit that comes in or goes out is logged with date, time and who did it." />
    <div className="pbody">
      <div className="tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}</button>)}</div>
      {tab === 'received' && <Received />}
      {tab === 'receive' && <Receive products={prods.data || []} />}
      {tab === 'invoice' && <ReadInvoice products={prods.data || []} />}
      {tab === 'low' && <Low list={low.sort((a, b) => a.stock / (a.min || 1) - b.stock / (b.min || 1))} />}
      {tab === 'ledger' && <Ledger />}
    </div>
  </>;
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
      <label className="fld"><span>Supplier</span><select className="inp" value={f.supplier} onChange={(e) => set('supplier')(e.target.value)}><option value="">All suppliers</option>{(sups.data || []).map((s) => <option key={s}>{s}</option>)}</select></label>
      <label className="fld grow"><span>Search</span><input className="inp" value={f.q} onChange={(e) => set('q')(e.target.value)} placeholder="Product, invoice number or entry number" /></label>
      <button className="btn" type="button" onClick={() => setF({ ...f, from: today(), to: today() })}>Today</button>
      {(f.from || f.to || f.supplier || f.q) && <button className="btn ghost" type="button" onClick={() => setF({ from: '', to: '', supplier: '', q: '' })}>Clear filters</button>}
    </div>
    <div className="tw"><table className="t">
      <thead><tr><th>Entry</th><th>Date</th><th>Supplier</th><th>Supplier invoice</th><th>Products</th><th>Entered by</th><th className="r">Value at cost</th></tr></thead>
      <tbody>{!rows ? <Loading cols={7} /> : rows.length ? rows.map((g) => (
        <Fragment key={g.id}>
          <tr className="click" tabIndex={0} onClick={() => setOpen(open === g.id ? null : g.id)} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(open === g.id ? null : g.id); }} aria-expanded={open === g.id}>
            <td><b style={{ fontWeight: 600 }}>{g.no}</b>{g.src === 'invoice' && <> <span className="pill info">From invoice</span></>}</td>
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

function Receive({ products }: { products: Product[] }) {
  const { recv: R } = useWork();
  const sups = useSuppliers();
  const [busy, setBusy] = useState(false);
  const byId = new Map(products.map((p) => [p.id, p]));
  const tot = sum(R.lines.map((l) => Math.round(parseNum(l.qs) * toP(l.cs))));
  const setLine = (i: number, f: Partial<(typeof R.lines)[0]>) => setRecv((r) => ({ lines: r.lines.map((l, j) => (j === i ? { ...l, ...f } : l)) }));
  const save = async () => {
    const bad = R.lines.find((l) => parseNum(l.qs) <= 0 || !byId.get(l.pid));
    if (bad) return toast(`Enter the quantity received for ${byId.get(bad.pid)?.name || 'every line'}.`, true);
    const date = R.date || today();
    if (date > today()) return toast('The received date cannot be in the future.', true);
    setBusy(true);
    try {
      const r = await api<{ id: string; count: number }>('POST', '/api/stock-in', { supplier: R.supplier, inv: R.inv, date, src: 'manual', updCost: true, lines: R.lines.map((l) => ({ pid: l.pid, q: parseNum(l.qs), cost: toP(l.cs) })) });
      setRecv(() => blankRecv());
      invalidate(['stock', 'products']);
      toast(plural(r.count, 'product') + ' added to stock');
      navigate('/stock?open=' + r.id, true);
    } catch (e) { toastErr(e); } finally { setBusy(false); }
  };
  return (
    <div className="panel"><div className="pad stack">
      <div className="row">
        <label className="fld" style={{ flex: '2 1 220px' }}><span>Supplier</span><input className="inp" value={R.supplier} onChange={(e) => setRecv(() => ({ supplier: e.target.value }))} maxLength={60} list="suplist" /><datalist id="suplist">{(sups.data || []).map((s) => <option key={s} value={s} />)}</datalist></label>
        <label className="fld"><span>Supplier invoice number</span><input className="inp" value={R.inv} onChange={(e) => setRecv(() => ({ inv: e.target.value }))} maxLength={30} /></label>
        <label className="fld"><span>Date received</span><input type="date" className="inp" value={R.date || today()} max={today()} onChange={(e) => setRecv(() => ({ date: e.target.value }))} /></label>
      </div>
      <Picker id="pk-recv" products={products} placeholder="Add a product: type name or code" onPick={(p) => {
        if (!R.lines.find((x) => x.pid === p.id)) setRecv((r) => ({ lines: [...r.lines, { pid: p.id, qs: '', cs: rs(p.cost || 0) }] }));
        setTimeout(() => (document.getElementById('rq-' + p.id) as HTMLInputElement | null)?.focus(), 0);
      }} />
      {R.lines.length ? <>
        <div className="tw"><table className="t">
          <thead><tr><th>Product</th><th className="r">In stock now</th><th style={{ width: 150 }}>Quantity received</th><th style={{ width: 150 }}>Cost each (₹)</th><th className="r">Value</th><th style={{ width: 44 }} /></tr></thead>
          <tbody>{R.lines.map((l, i) => { const p = byId.get(l.pid); return (
            <tr key={l.pid}>
              <td><b style={{ fontWeight: 500 }}>{p?.name ?? 'Removed product'}</b><span className="sub">{p?.sku}</span></td>
              <td className="r">{qf(p?.stock ?? 0)} {p?.unit}</td>
              <td><input className="inp r" id={'rq-' + l.pid} inputMode="decimal" value={l.qs} onChange={(e) => setLine(i, { qs: e.target.value })} aria-label="Quantity received" /></td>
              <td><input className="inp r" inputMode="decimal" value={l.cs} onChange={(e) => setLine(i, { cs: e.target.value })} aria-label="Cost each" /></td>
              <td className="r">{fmt(Math.round(parseNum(l.qs) * toP(l.cs)))}</td>
              <td><button className="x" type="button" onClick={() => setRecv((r) => ({ lines: r.lines.filter((_, j) => j !== i) }))} aria-label="Remove line">×</button></td>
            </tr>); })}</tbody>
          <tfoot><tr><td colSpan={4}>{plural(R.lines.length, 'product')}</td><td className="r">{fmt(tot)}</td><td /></tr></tfoot>
        </table></div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="btn" type="button" onClick={() => setRecv(() => blankRecv())}>Clear</button>
          <button className="btn pri" type="button" onClick={save} disabled={busy}>{busy ? <span className="spin sm" /> : 'Add to stock'}</button>
        </div>
      </> : <Empty>Search for the first product that arrived. Have the supplier bill as a photo, PDF or sheet? Use <button className="linkbtn" type="button" onClick={() => navigate('/stock?tab=invoice', true)}>Read supplier invoice</button> and the quantities fill themselves.</Empty>}
    </div></div>
  );
}

type ImpRow = { text: string; pid: string; qs: string; cs: string };
function ReadInvoice({ products }: { products: Product[] }) {
  const boot = useBoot();
  const ai = !!boot.data?.aiReader;
  const [step, setStep] = useState<'pick' | 'reading' | 'review'>('pick');
  const [text, setText] = useState(''), [err, setErr] = useState('');
  const [rows, setRows] = useState<ImpRow[]>([]);
  const [meta, setMeta] = useState({ supplier: '', inv: '', date: '' });
  const [updCost, setUpdCost] = useState(true), [busy, setBusy] = useState(false);
  const byId = new Map(products.map((p) => [p.id, p]));
  const active = products.filter((p) => p.active).sort((a, b) => a.name.localeCompare(b.name));

  const read = async (body: object) => {
    setStep('reading'); setErr('');
    try {
      const r = await api<InvoiceRead>('POST', '/api/invoice/read', body);
      setRows(r.lines.map((l) => ({ text: l.text, pid: l.pid || '', qs: qf(l.qty), cs: l.rate ? String(l.rate) : '' })));
      setMeta({ supplier: r.supplier || meta.supplier, inv: r.invoiceNo || meta.inv, date: r.date || today() });
      setStep('review');
    } catch (e) { setErr((e as Error).message); setStep('pick'); }
  };
  const onFile = async (file: File) => {
    if (file.size > 12 * 1024 * 1024) return setErr('That file is too large. Keep it under 12 MB.');
    const type = file.type || (/\.csv$/i.test(file.name) ? 'text/csv' : /\.pdf$/i.test(file.name) ? 'application/pdf' : 'text/plain');
    read({ file: { name: file.name, type, data: await fileToB64(file) } });
  };
  const ok = rows.filter((r) => r.pid && parseNum(r.qs) > 0).length, miss = rows.filter((r) => !r.pid).length;
  const apply = async () => {
    setBusy(true);
    try {
      const r = await api<{ id: string; count: number }>('POST', '/api/stock-in', {
        supplier: meta.supplier, inv: meta.inv, date: meta.date && meta.date <= today() ? meta.date : today(), src: 'invoice', updCost,
        lines: rows.filter((r) => r.pid && parseNum(r.qs) > 0).map((r) => ({ pid: r.pid, q: parseNum(r.qs), cost: toP(r.cs) })),
      });
      invalidate(['stock', 'products']);
      toast(plural(r.count, 'product') + ' added to stock');
      navigate('/stock?open=' + r.id, true);
    } catch (e) { toastErr(e); setBusy(false); }
  };

  if (step === 'reading') return <div className="panel"><div className="pad empty"><span className="spin" /><h3 style={{ marginTop: 10 }}>Reading the invoice…</h3><p>This usually takes under a minute.</p></div></div>;
  if (step === 'review') return (
    <div className="panel"><div className="pad stack">
      <div className={'banner ' + (miss ? 'warn' : 'info')}><span>{rows.length} lines read. {miss ? `${miss} could not be matched to a product. Pick the product or leave the line skipped.` : 'All matched. Check the quantities, then add them to stock.'}</span></div>
      <div className="row">
        <label className="fld" style={{ flex: '2 1 220px' }}><span>Supplier</span><input className="inp" value={meta.supplier} onChange={(e) => setMeta({ ...meta, supplier: e.target.value })} maxLength={60} /></label>
        <label className="fld"><span>Supplier invoice number</span><input className="inp" value={meta.inv} onChange={(e) => setMeta({ ...meta, inv: e.target.value })} maxLength={30} /></label>
        <label className="fld"><span>Date received</span><input type="date" className="inp" value={meta.date || today()} max={today()} onChange={(e) => setMeta({ ...meta, date: e.target.value })} /></label>
      </div>
      <div className="tw"><table className="t">
        <thead><tr><th>As written on the invoice</th><th>Product in your shop</th><th className="r">In stock now</th><th style={{ width: 120 }}>Quantity</th><th style={{ width: 130 }}>Cost each (₹)</th><th style={{ width: 44 }} /></tr></thead>
        <tbody>{rows.map((r, i) => { const p = byId.get(r.pid); const upd = (f: Partial<ImpRow>) => setRows(rows.map((x, j) => (j === i ? { ...x, ...f } : x))); return (
          <tr key={i}>
            <td>{r.text}</td>
            <td><select className="inp" value={r.pid} onChange={(e) => upd({ pid: e.target.value })} style={r.pid ? undefined : { borderColor: 'var(--warn)' }} aria-label="Product in your shop"><option value="">Skip this line</option>{active.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></td>
            <td className="r">{p ? `${qf(p.stock)} ${p.unit}` : ''}</td>
            <td><input className="inp r" inputMode="decimal" value={r.qs} onChange={(e) => upd({ qs: e.target.value })} aria-label="Quantity" /></td>
            <td><input className="inp r" inputMode="decimal" value={r.cs} onChange={(e) => upd({ cs: e.target.value })} placeholder={p ? rs(p.cost || 0) : ''} aria-label="Cost each" /></td>
            <td><button className="x" type="button" onClick={() => { const n = rows.filter((_, j) => j !== i); setRows(n); if (!n.length) setStep('pick'); }} aria-label="Remove line">×</button></td>
          </tr>); })}</tbody>
      </table></div>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" checked={updCost} onChange={(e) => setUpdCost(e.target.checked)} /><span>Also update each product’s purchase cost from this invoice</span></label>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button className="btn" type="button" onClick={() => { setStep('pick'); setRows([]); }}>Start over</button>
        <button className="btn pri" type="button" disabled={!ok || busy} onClick={apply}>{busy ? <span className="spin sm" /> : `Add ${plural(ok, 'product')} to stock`}</button>
      </div>
    </div></div>
  );
  return (
    <div className="panel"><div className="pad stack" style={{ gap: 14, maxWidth: 760 }}>
      <div><h2>Upload the supplier’s bill</h2><p className="muted" style={{ margin: '4px 0 0' }}>Galla reads each product and its quantity, matches it to your product list and shows you the result to confirm. Nothing changes in stock until you press Add to stock.</p></div>
      {err && <div className="banner bad"><span>{err}</span></div>}
      <label className="fld"><span>{ai ? 'Photo, scan, PDF, or a CSV sheet of the invoice' : 'A CSV or text sheet of the invoice (photo reading is not switched on)'}</span>
        <input className="inp" style={{ padding: '7px 10px', height: 'auto' }} type="file" accept={ai ? 'image/png,image/jpeg,image/webp,.pdf,.csv,.txt,.tsv' : '.csv,.txt,.tsv'} capture={undefined}
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} /></label>
      <label className="fld"><span>Or paste the invoice lines here (one product per line, with quantity)</span>
        <textarea className="inp" rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder={'Anchor Roma Switch 6 A, 100, 31.00\nFinolex FR Wire 1.5 sq mm 90 m, 6, 1385.00'} /></label>
      <div><button className="btn dark" type="button" onClick={() => (text.trim() ? read({ text }) : setErr('Paste the invoice lines first, or choose a file.'))}>Read pasted lines</button></div>
    </div></div>
  );
}

function Low({ list }: { list: Product[] }) {
  const last = useLastReceived();
  if (!list.length) return <div className="panel"><Empty>Every product is above its minimum quantity.</Empty></div>;
  return <>
    <div className="tw"><table className="t">
      <thead><tr><th>Product</th><th>Rack</th><th className="r">In stock</th><th className="r">Minimum</th><th className="r">Short by</th><th>Status</th><th>Last received</th><th /></tr></thead>
      <tbody>{list.map((p) => { const l = last.data?.[p.id]; return (
        <tr key={p.id}>
          <td><b style={{ fontWeight: 500 }}>{p.name}</b><span className="sub">{p.sku}</span></td><td>{p.rack}</td>
          <td className="r"><b>{qf(p.stock)}</b> {p.unit}</td><td className="r">{qf(p.min)}</td><td className="r">{qf(r3(Math.max(0, p.min - p.stock)))}</td>
          <td><StockPill p={p} /></td>
          <td>{l ? <>{fmtDY(l.d)}<span className="sub">{l.supplier}</span></> : <span className="muted">Never</span>}</td>
          <td className="r"><button className="btn sm" type="button" onClick={() => restock(p)}>Restock</button></td>
        </tr>); })}</tbody>
    </table></div>
    <div style={{ marginTop: 10 }}><button className="btn" type="button" onClick={() => download('/api/export/order-list.csv')}>Download as order list</button></div>
  </>;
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
