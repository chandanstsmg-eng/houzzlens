import { useMemo, useState } from 'react';
import { useAnalytics, useSuppliers, useShop } from '../api.ts';
import { PageHead, navigate, useRoute, Empty, toast, saveBlob } from '../ui.tsx';
import { fmt0, fmtDY, qf, today, plural } from '../format.ts';
import { setRecv, getWork } from '../store.ts';
import { HBars } from './Dashboard.tsx';
import type { ProductInsight } from '../../../shared/types.ts';

type F = 'all' | 'reorder' | 'out' | 'slow' | 'dead';
const STATUS: Record<ProductInsight['status'], [string, string]> = {
  out: ['bad', 'Out of stock'], low: ['warn', 'Below minimum'], soon: ['warn', 'Runs out this week'], ok: ['ok', 'Healthy'], slow: ['plain', 'Slow moving'], dead: ['bad', 'Not selling'],
};
const isReorder = (p: ProductInsight) => p.status === 'out' || p.status === 'low' || p.status === 'soon';

/** Opens Stock in with these items and their suggested quantities. */
export function receiveList(items: { id: string; qty: number; cost: number }[]) {
  const have = new Set(getWork().recv.lines.map((l) => l.pid));
  setRecv((r) => ({ lines: [...r.lines, ...items.filter((i) => !have.has(i.id)).map((i) => ({ pid: i.id, qs: qf(i.qty), cs: (i.cost / 100).toFixed(2).replace(/\.00$/, '') }))] }));
  navigate('/stock?tab=receive');
  toast('Added to Receive stock with suggested quantities. Change them to what actually arrives.');
}

export function Inventory() {
  useRoute();
  const a = useAnalytics();
  const sups = useSuppliers();
  const shop = useShop();
  const f = ((new URLSearchParams(location.search).get('f') as F) || 'all');
  const setF = (v: F) => navigate('/inventory' + (v === 'all' ? '' : '?f=' + v), true);
  const [q, setQ] = useState(''), [cat, setCat] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const an = a.data;
  const items = an?.products || [];
  const cats = useMemo(() => [...new Set(items.map((p) => p.cat))].sort(), [items]);
  const t = q.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = items.filter((p) => (f === 'all' || (f === 'reorder' ? isReorder(p) : f === 'out' ? p.status === 'out' : f === 'slow' ? p.status === 'slow' : p.status === 'dead'))
    && (!cat || p.cat === cat) && t.every((w) => (p.name + ' ' + p.sku + ' ' + p.supplier).toLowerCase().includes(w)))
    .sort((x, y) => f === 'reorder' || f === 'out' ? (x.daysLeft ?? (x.stock <= 0 ? -1 : 9999)) - (y.daysLeft ?? (y.stock <= 0 ? -1 : 9999)) : f === 'dead' || f === 'slow' ? y.value - x.value : x.name.localeCompare(y.name));
  const chosen = rows.filter((p) => sel.has(p.id));
  const toggle = (id: string) => { const s = new Set(sel); if (s.has(id)) s.delete(id); else s.add(id); setSel(s); };
  const orderRows = (chosen.length ? chosen : rows.filter(isReorder)).filter((p) => p.suggestQty > 0);

  const csv = () => {
    const lines = [['Supplier', 'Code', 'Product', 'In stock', 'Sells per day', 'Days left', 'Order', 'Unit', 'Last cost']]
      .concat(orderRows.map((p) => [p.supplier, p.sku, p.name, String(p.stock), String(p.perDay), p.daysLeft === null ? '' : String(p.daysLeft), String(p.suggestQty), p.unit, (p.cost / 100).toFixed(2)]));
    saveBlob(new Blob(['﻿' + lines.map((r) => r.map((c) => (/[",\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c)).join(',')).join('\r\n')], { type: 'text/csv' }), `order-list-${today()}.csv`);
  };
  const whatsapp = () => {
    const by = new Map<string, ProductInsight[]>();
    orderRows.forEach((p) => (by.get(p.supplier || 'No supplier') || by.set(p.supplier || 'No supplier', []).get(p.supplier || 'No supplier')!).push(p));
    if (!by.size) return toast('Nothing to order in this list.', true);
    const [supName, list] = [...by.entries()][0];
    const s = (sups.data || []).find((x) => x.name === supName);
    const msg = `Order from ${shop.data?.name ?? 'our shop'} (${fmtDY(today())}):\n` + list.map((p, i) => `${i + 1}. ${p.name} - ${qf(p.suggestQty)} ${p.unit}`).join('\n') + '\nPlease confirm availability and rate. Thank you.';
    const phone = (s?.phone || '').replace(/\D/g, '');
    window.open(`https://wa.me/${phone.length === 10 ? '91' + phone : phone}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
    if (by.size > 1) toast(`Opened the order for ${supName}. Select items of one supplier at a time for the others.`);
  };

  const tiles: [F, string, React.ReactNode, string][] = an ? [
    ['all', 'Stock value', fmt0(an.stock.valueCost), `${an.stock.items} items · sells for ${fmt0(an.stock.valueRetail)}`],
    ['reorder', 'To reorder', String(an.stock.out + an.stock.low + an.stock.soon), `${an.stock.low} below minimum, ${an.stock.soon} run out within a week`],
    ['out', 'Out of stock', String(an.stock.out), 'Customers are being turned away'],
    ['slow', 'Slow moving', String(an.stock.slowItems), 'Stock lasts more than 4 months'],
    ['dead', 'Not selling', fmt0(an.stock.deadValue), `${plural(an.stock.deadItems, 'item')} with no sale in 60 days`],
  ] : [];

  return <>
    <PageHead title="Inventory" sub="What is on the shelf, how fast it sells and what to order next.">
      <button className="btn" type="button" onClick={csv} disabled={!orderRows.length}>Download order list</button>
      <button className="btn" type="button" onClick={whatsapp} disabled={!orderRows.length}>Send order on WhatsApp</button>
      <button className="btn pri" type="button" disabled={!orderRows.length} onClick={() => receiveList(orderRows.map((p) => ({ id: p.id, qty: p.suggestQty, cost: p.cost })))}>Receive {chosen.length ? 'selected' : 'all to reorder'}</button>
    </PageHead>
    <div className="pbody">
      {a.isError ? <div className="err-box">{a.error.message}</div> : !an ? <div className="empty"><span className="spin" /></div> : <>
        <div className="stat-grid s5">
          {tiles.map(([k, lab, val, dl]) => (
            <button key={k} type="button" className={'tile click' + (f === k ? ' on' : '')} onClick={() => { setF(k); setSel(new Set()); }}>
              <div className="lab">{lab}</div><div className="val" style={{ color: k === 'out' && an.stock.out ? 'var(--bad)' : k === 'reorder' && an.stock.out + an.stock.low + an.stock.soon ? 'var(--warn)' : undefined }}>{val}</div><div className="dl">{dl}</div>
            </button>
          ))}
        </div>
        <div className="dgrid" style={{ gridTemplateColumns: 'minmax(0,3fr) minmax(0,1fr)' }}>
          <div>
            <div className="bar">
              <label className="fld grow"><span>Search</span><input className="inp" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Product, code or supplier" /></label>
              <label className="fld"><span>Category</span><select className="inp" value={cat} onChange={(e) => setCat(e.target.value)}><option value="">All categories</option>{cats.map((c) => <option key={c}>{c}</option>)}</select></label>
            </div>
            <div className="tw"><table className="t">
              <thead><tr><th style={{ width: 34 }}><input type="checkbox" aria-label="Select all" checked={rows.length > 0 && chosen.length === rows.length} onChange={(e) => setSel(e.target.checked ? new Set(rows.map((p) => p.id)) : new Set())} /></th>
                <th>Product</th><th>Supplier</th><th className="r">In stock</th><th className="r">Sells a day</th><th className="r">Days left</th><th>Last sold</th><th className="r">Value at cost</th><th>Status</th><th className="r">Suggested order</th></tr></thead>
              <tbody>{rows.length ? rows.map((p) => {
                const [cls, label] = STATUS[p.status];
                return (
                  <tr key={p.id} className="click" onClick={() => toggle(p.id)}>
                    <td onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={sel.has(p.id)} onChange={() => toggle(p.id)} aria-label={`Select ${p.name}`} /></td>
                    <td><b style={{ fontWeight: 500 }}>{p.name}</b><span className="sub">{p.sku} · {p.cat}</span></td>
                    <td className="small">{p.supplier || <span className="muted">Not set</span>}</td>
                    <td className="r"><b>{qf(p.stock)}</b> {p.unit}<span className="sub">min {qf(p.min)}</span></td>
                    <td className="r">{p.perDay ? qf(p.perDay) : '—'}</td>
                    <td className="r">{p.daysLeft === null ? <span className="muted">—</span> : <span className={'days' + (p.daysLeft <= 3 ? ' d-bad' : p.daysLeft <= 7 ? ' d-warn' : '')}>{p.daysLeft > 365 ? '1 yr+' : p.daysLeft}</span>}</td>
                    <td className="small">{p.lastSold ? fmtDY(p.lastSold) : <span className="muted">Never</span>}</td>
                    <td className="r">{fmt0(p.value)}</td>
                    <td><span className={'pill ' + cls}>{label}</span></td>
                    <td className="r">{p.suggestQty ? <b>{qf(p.suggestQty)} {p.unit}</b> : <span className="muted">—</span>}</td>
                  </tr>
                );
              }) : <tr><td colSpan={10}><Empty>{f === 'reorder' ? 'Nothing needs ordering right now.' : f === 'dead' ? 'Every item has sold in the last 60 days.' : 'No products match.'}</Empty></td></tr>}</tbody>
            </table></div>
            <p className="note">“Sells a day” averages the last 30 and 90 days. The suggested order covers {shop.data?.cover_days ?? 30} days of sales plus the minimum quantity (change it in Shop details). Tick items to order only those.</p>
          </div>
          <div className="stack" style={{ alignSelf: 'start' }}>
            <section className="panel"><header><h2>Stock value by category</h2></header><div className="pad">
              <HBars items={an.cats.filter((c) => c.value > 0).sort((x, y) => y.value - x.value).map((c) => ({ n: c.n, v: c.value }))} fmtv={(i) => fmt0(i.v)} emptyText="No stock yet." />
            </div></section>
            <section className="panel"><header><h2>Fastest movers</h2></header><div className="pad">
              <HBars items={[...items].filter((p) => p.perDay > 0).sort((x, y) => y.perDay * y.price - x.perDay * x.price).slice(0, 6).map((p) => ({ n: p.name, v: p.perDay * p.price, key: p.id, u: p.unit, d: p.perDay }))}
                fmtv={(i) => `${qf(i.d)} ${i.u}/day`} emptyText="No sales yet." />
            </div></section>
          </div>
        </div>
      </>}
    </div>
  </>;
}
