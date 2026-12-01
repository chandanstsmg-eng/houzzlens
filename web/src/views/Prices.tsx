import { useMemo, useState } from 'react';
import { useProducts, useShop, useAnalytics, api, invalidate } from '../api.ts';
import { PageHead, navigate, useRoute, toast, toastErr, Empty, Loading } from '../ui.tsx';
import { fmt, rs } from '../format.ts';
import { marginOf, tidyPrice, toP } from '../../../shared/calc.ts';

type Tool = 'up' | 'down' | 'margin' | 'suggest';

/** Change selling prices one by one or many at once. Nothing is saved until Save is pressed; every change is kept in each product's price history. */
export function Prices() {
  useRoute();
  const prods = useProducts();
  const shop = useShop();
  const an = useAnalytics();
  const tipsOnly = new URLSearchParams(location.search).get('f') === 'tips';
  const [q, setQ] = useState(''), [cat, setCat] = useState(''), [sup, setSup] = useState('');
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [tool, setTool] = useState<Tool>('up'), [amt, setAmt] = useState('5'), [tidy, setTidy] = useState(true);
  const [reason, setReason] = useState(''), [busy, setBusy] = useState(false);
  const markup = shop.data?.markup ?? 25;
  const tips = useMemo(() => new Map((an.data?.priceTips || []).map((t) => [t.id, t])), [an.data]);
  const all = (prods.data || []).filter((p) => p.active);
  const cats = [...new Set(all.map((p) => p.cat))].sort();
  const sups = [...new Set(all.flatMap((p) => (p.suppliers || []).map((s) => s.name)))].sort();
  const t = q.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = all.filter((p) => (!tipsOnly || tips.has(p.id)) && (!cat || p.cat === cat) && (!sup || (p.suppliers || []).some((s) => s.name === sup))
    && t.every((w) => (p.name + ' ' + p.sku).toLowerCase().includes(w)))
    .sort((a, b) => a.name.localeCompare(b.name));
  const target = rows.filter((p) => !sel.size || sel.has(p.id));
  const changed = Object.entries(draft).filter(([id, v]) => { const p = all.find((x) => x.id === id); return p && toP(v) > 0 && toP(v) !== p.price; });

  const apply = () => {
    const n = Number(amt);
    if (tool !== 'suggest' && (!Number.isFinite(n) || n < 0)) return toast('Enter a number for the change.', true);
    const next = { ...draft };
    for (const p of target) {
      const cost = p.cost || 0;
      if (tool === 'suggest' && !tips.has(p.id)) continue;
      let v = tool === 'up' ? p.price * (1 + n / 100) : tool === 'down' ? p.price * (1 - n / 100) : tool === 'margin' ? cost * (1 + n / 100) * (1 + p.gst / 100) : tips.get(p.id)!.suggested;
      v = tidy && tool !== 'suggest' ? tidyPrice(Math.round(v)) : Math.round(v);
      if (v > 0) next[p.id] = rs(v);
    }
    setDraft(next);
    toast(`New prices filled in. Check them, then press Save.`);
  };
  const save = async () => {
    setBusy(true);
    try {
      const r = await api<{ changed: number }>('POST', '/api/prices', { reason: reason.trim() || 'Price update', changes: changed.map(([id, v]) => ({ id, price: toP(v) })) });
      invalidate(['products']);
      setDraft({}); setSel(new Set()); setReason('');
      toast(`${r.changed} ${r.changed === 1 ? 'price' : 'prices'} updated on every counter`);
    } catch (e) { toastErr(e); } finally { setBusy(false); }
  };

  return <>
    <PageHead title="Prices" sub={`Change selling prices. New prices reach every counter at once. Target margin on cost: ${markup}% (Shop details).`}>
      {changed.length > 0 && <>
        <input className="inp" style={{ width: 220 }} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional)" maxLength={60} aria-label="Reason" />
        <button className="btn" type="button" onClick={() => setDraft({})}>Discard</button>
        <button className="btn pri" type="button" disabled={busy} onClick={save}>{busy ? <span className="spin sm" /> : `Save ${changed.length} ${changed.length === 1 ? 'change' : 'changes'}`}</button>
      </>}
    </PageHead>
    <div className="pbody">
      {tips.size > 0 && <div className={'banner ' + (tipsOnly ? 'info' : 'warn')} style={{ marginBottom: 12 }}>
        <span>{tips.size} {tips.size === 1 ? 'product has' : 'products have'} a thin margin or a cost that went up without a price change.</span>
        <button className="btn sm" type="button" onClick={() => navigate(tipsOnly ? '/prices' : '/prices?f=tips', true)}>{tipsOnly ? 'Show all products' : 'Show only these'}</button>
      </div>}
      <div className="panel" style={{ marginBottom: 12 }}><div className="pad" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label className="fld" style={{ flex: '0 1 230px' }}><span>Change {sel.size ? `${sel.size} selected` : `all ${rows.length} shown`}</span>
          <select className="inp" value={tool} onChange={(e) => setTool(e.target.value as Tool)}>
            <option value="up">Increase price by %</option><option value="down">Decrease price by %</option><option value="margin">Set margin on cost to %</option><option value="suggest">Use the suggested price (flagged items)</option>
          </select></label>
        {tool !== 'suggest' && <label className="fld" style={{ flex: '0 1 100px' }}><span>%</span><input className="inp r" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} /></label>}
        {tool !== 'suggest' && <label style={{ display: 'flex', gap: 6, alignItems: 'center', height: 38 }}><input type="checkbox" checked={tidy} onChange={(e) => setTidy(e.target.checked)} /><span className="small">Round to a tidy price</span></label>}
        <button className="btn dark" type="button" onClick={apply} disabled={!target.length}>Fill in new prices</button>
        <span className="note" style={{ marginLeft: 'auto', maxWidth: 380 }}>Prices include GST. Suggested prices keep each item’s own margin when its cost went up, or lift a very thin margin to 12%.</span>
      </div></div>
      <div className="bar">
        <label className="fld grow"><span>Search</span><input className="inp" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or code" /></label>
        <label className="fld"><span>Category</span><select className="inp" value={cat} onChange={(e) => setCat(e.target.value)}><option value="">All categories</option>{cats.map((c) => <option key={c}>{c}</option>)}</select></label>
        <label className="fld"><span>Supplier</span><select className="inp" value={sup} onChange={(e) => setSup(e.target.value)}><option value="">All suppliers</option>{sups.map((s) => <option key={s}>{s}</option>)}</select></label>
      </div>
      <div className="tw"><table className="t">
        <thead><tr><th style={{ width: 34 }}><input type="checkbox" aria-label="Select all" checked={rows.length > 0 && rows.every((p) => sel.has(p.id))} onChange={(e) => setSel(e.target.checked ? new Set(rows.map((p) => p.id)) : new Set())} /></th>
          <th>Product</th><th className="r">Cost</th><th className="r">GST</th><th className="r">Price now</th><th className="r">Margin now</th><th style={{ width: 130 }}>New price (₹)</th><th className="r">New margin</th><th className="r">Suggested</th></tr></thead>
        <tbody>{prods.isPending ? <Loading cols={9} /> : rows.length ? rows.map((p) => {
          const cost = p.cost || 0, m = marginOf(p.price, cost, p.gst), dv = draft[p.id], np = dv !== undefined ? toP(dv) : null, nm = np ? marginOf(np, cost, p.gst) : null;
          const tip = tips.get(p.id), sug = tip?.suggested ?? p.price;
          return (
            <tr key={p.id} className={np && np !== p.price ? 'newp' : undefined}>
              <td><input type="checkbox" checked={sel.has(p.id)} onChange={() => { const s = new Set(sel); if (s.has(p.id)) s.delete(p.id); else s.add(p.id); setSel(s); }} aria-label={`Select ${p.name}`} /></td>
              <td><b style={{ fontWeight: 500 }}>{p.name}</b><span className="sub">{p.sku} · {p.cat}{tip ? ' · ' : ''}{tip && <span style={{ color: 'var(--warn)', fontWeight: 600 }}>{tip.why}</span>}</span></td>
              <td className="r">{fmt(cost)}</td><td className="r">{p.gst}%</td><td className="r"><b>{fmt(p.price)}</b></td>
              <td className="r" style={{ color: m < 10 ? 'var(--bad)' : undefined }}>{m.toFixed(1)}%</td>
              <td><input className="inp r" inputMode="decimal" value={dv ?? ''} placeholder={rs(p.price)} onChange={(e) => setDraft({ ...draft, [p.id]: e.target.value })} aria-label={`New price for ${p.name}`} /></td>
              <td className="r" style={{ color: nm !== null && nm < 10 ? 'var(--bad)' : undefined }}>{nm === null ? '' : nm.toFixed(1) + '%'}{np && np !== p.price ? <span className="sub">{np > p.price ? '+' : '−'}{Math.abs((np - p.price) / p.price * 100).toFixed(1)}%</span> : null}</td>
              <td className="r">{sug !== p.price ? <button className="linkbtn" type="button" title="Use this price" onClick={() => setDraft({ ...draft, [p.id]: rs(sug) })}>{fmt(sug)}</button> : <span className="muted">same</span>}</td>
            </tr>
          );
        }) : <tr><td colSpan={9}><Empty>{tipsOnly ? 'No price needs attention right now.' : 'No products match.'}</Empty></td></tr>}</tbody>
      </table></div>
    </div>
  </>;
}
