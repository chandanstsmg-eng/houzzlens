import { useMemo, useState, type FormEvent } from 'react';
import { useSuppliers, useSupplier, useProducts, useShop, api, invalidate } from '../api.ts';
import { PageHead, Modal, DlgHead, toast, Loading, Empty, navigate } from '../ui.tsx';
import { fmt, fmt0, fmtDY, qf, today } from '../format.ts';
import { setRecv } from '../store.ts';
import type { Supplier } from '../../../shared/types.ts';

const waLink = (phone: string, text = '') => { const p = phone.replace(/\D/g, ''); return `https://wa.me/${p.length === 10 ? '91' + p : p}${text ? '?text=' + encodeURIComponent(text) : ''}`; };

export function Suppliers() {
  const q = useSuppliers();
  const [find, setFind] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [edit, setEdit] = useState<Supplier | 'new' | null>(null);
  const t = find.toLowerCase().trim();
  const rows = (q.data || []).filter((s) => !t || (s.name + ' ' + s.contact + ' ' + s.phone + ' ' + s.address).toLowerCase().includes(t));
  return <>
    <PageHead title="Suppliers" sub="Who you buy from, what they supply and how much you have bought.">
      <button className="btn pri" type="button" onClick={() => setEdit('new')}>Add supplier</button>
    </PageHead>
    <div className="pbody">
      <div className="bar"><label className="fld grow" style={{ maxWidth: 420 }}><span>Search</span><input className="inp" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Name, contact, phone or area" /></label></div>
      <div className="tw"><table className="t">
        <thead><tr><th>Supplier</th><th>Contact</th><th>Address</th><th className="r">Products</th><th>Last delivery</th><th className="r">Bought so far</th><th>Needs ordering</th></tr></thead>
        <tbody>{!q.data ? <Loading cols={7} /> : rows.length ? rows.map((s) => (
          <tr key={s.id} className="click" tabIndex={0} onClick={() => setOpen(s.id)} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(s.id); }}>
            <td><b style={{ fontWeight: 600 }}>{s.name}</b>{!s.active && <> <span className="pill plain">Not in use</span></>}{s.gstin && <span className="sub">GSTIN {s.gstin}</span>}</td>
            <td>{s.contact}<span className="sub">{[s.phone, s.phone2].filter(Boolean).join(', ') || 'No phone saved'}</span></td>
            <td className="small" style={{ maxWidth: 260 }}>{s.address}</td>
            <td className="r">{s.products}</td>
            <td>{s.lastDay ? fmtDY(s.lastDay) : <span className="muted">Never</span>}<span className="sub">{s.entries} {s.entries === 1 ? 'delivery' : 'deliveries'}</span></td>
            <td className="r"><b>{fmt0(s.purchased)}</b></td>
            <td>{s.lowItems ? <span className="pill warn">{s.lowItems} low</span> : <span className="pill ok">All stocked</span>}</td>
          </tr>
        )) : <tr><td colSpan={7}><Empty>{q.data.length ? 'No supplier matches.' : 'No suppliers yet. Add the people you buy from, or they are added when you receive stock.'}</Empty></td></tr>}</tbody>
      </table></div>
    </div>
    {open && <SupplierView id={open} onClose={() => setOpen(null)} onEdit={(s) => { setOpen(null); setEdit(s); }} />}
    {edit && <SupplierForm s={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
  </>;
}

function SupplierView({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (s: Supplier) => void }) {
  const d = useSupplier(id);
  const shop = useShop();
  const s = d.data;
  const low = (s?.items || []).filter((p) => p.active && p.stock <= p.min);
  const order = () => {
    if (!s) return;
    const msg = `Order from ${shop.data?.name ?? 'our shop'} (${fmtDY(today())}):\n` + low.map((p, i) => `${i + 1}. ${p.name} - ${qf(Math.max(p.min * 2 - p.stock, p.min))} ${p.unit}`).join('\n') + '\nPlease confirm availability and rate. Thank you.';
    window.open(waLink(s.phone, msg), '_blank', 'noopener');
  };
  const receive = () => {
    if (!s) return;
    setRecv(() => ({ supplier: s.name, supplierId: s.id, lines: low.map((p) => ({ pid: p.id, qs: qf(Math.max(p.min * 2 - p.stock, p.min)), cs: (p.lastCost / 100).toFixed(2).replace(/\.00$/, '') })) }));
    onClose(); navigate('/stock?tab=receive');
  };
  return (
    <Modal onClose={onClose} label="Supplier">
      <div className="dlg wide">
        <DlgHead title={s?.name ?? 'Supplier'} onClose={onClose}>{s && <button className="btn sm" type="button" style={{ marginLeft: 'auto' }} onClick={() => onEdit(s)}>Edit</button>}</DlgHead>
        <div className="body" style={{ maxHeight: '74vh', overflow: 'auto' }}>
          {!s ? (d.isError ? <div className="err-box">{d.error.message}</div> : <div className="empty"><span className="spin" /></div>) : <>
            <div className="row" style={{ alignItems: 'flex-start' }}>
              <div className="fld"><span>Contact</span><div>{s.contact || '—'}<div className="small">{[s.phone, s.phone2].filter(Boolean).join(', ')}</div>{s.email && <div className="small">{s.email}</div>}</div></div>
              <div className="fld" style={{ flex: '2 1 240px' }}><span>Address</span><div>{s.address || '—'}{s.gstin && <div className="small muted">GSTIN {s.gstin}</div>}</div></div>
              <div className="fld"><span>Bought so far</span><div className="num" style={{ font: '600 24px var(--disp)' }}>{fmt0(s.purchased)}</div><div className="small muted">{s.entries} deliveries{s.lastDay ? `, last ${fmtDY(s.lastDay)}` : ''}</div></div>
            </div>
            {s.notes && <div className="banner info"><span>{s.notes}</span></div>}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {s.phone && <a className="btn sm" href={`tel:${s.phone.replace(/\s/g, '')}`}>Call</a>}
              {s.phone && <a className="btn sm" href={waLink(s.phone)} target="_blank" rel="noopener">WhatsApp</a>}
              {low.length > 0 && s.phone && <button className="btn sm" type="button" onClick={order}>Send order for {low.length} low {low.length === 1 ? 'item' : 'items'}</button>}
              <button className="btn sm pri" type="button" onClick={receive}>Receive stock</button>
            </div>
            <div><h3>Products they supply ({s.items.length})</h3>
              {s.items.length ? <div className="tw" style={{ marginTop: 6, maxHeight: 300 }}><table className="t">
                <thead><tr><th>Product</th><th className="r">Last cost</th><th>Last bought</th><th className="r">Selling price</th><th className="r">In stock</th></tr></thead>
                <tbody>{s.items.map((p) => (
                  <tr key={p.id}><td>{p.name}<span className="sub">{p.sku}</span></td><td className="r">{fmt(p.lastCost)}</td><td>{p.lastDay ? fmtDY(p.lastDay) : '—'}</td><td className="r">{fmt(p.price)}</td>
                    <td className="r" style={{ color: p.stock <= p.min ? (p.stock <= 0 ? 'var(--bad)' : 'var(--warn)') : undefined, fontWeight: p.stock <= p.min ? 600 : undefined }}>{qf(p.stock)} {p.unit}</td></tr>
                ))}</tbody></table></div> : <p className="muted small">No products linked yet. They are linked automatically when you receive stock from this supplier, or choose them under Edit.</p>}
            </div>
            <div><h3>Deliveries</h3>
              {s.purchases.length ? <div className="tw" style={{ marginTop: 6, maxHeight: 260 }}><table className="t">
                <thead><tr><th>Entry</th><th>Date</th><th>Their invoice</th><th className="r">Lines</th><th className="r">Value</th></tr></thead>
                <tbody>{s.purchases.map((g) => <tr key={g.id} className="click" onClick={() => { onClose(); navigate('/stock?open=' + g.id); }}><td><b style={{ fontWeight: 600 }}>{g.no}</b></td><td>{fmtDY(g.d)}</td><td>{g.inv}</td><td className="r">{g.lines}</td><td className="r">{fmt(g.total)}</td></tr>)}</tbody>
              </table></div> : <p className="muted small">No stock received from them yet.</p>}
            </div>
          </>}
        </div>
      </div>
    </Modal>
  );
}

export function SupplierForm({ s, onClose, onSaved }: { s: Supplier | null; onClose: () => void; onSaved?: (id: string, name: string) => void }) {
  const detail = useSupplier(s?.id ?? null);
  const prods = useProducts();
  const [f, setF] = useState({ name: s?.name ?? '', contact: s?.contact ?? '', phone: s?.phone ?? '', phone2: s?.phone2 ?? '', email: s?.email ?? '', address: s?.address ?? '', gstin: s?.gstin ?? '', notes: s?.notes ?? '', active: s?.active ?? true });
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [pq, setPq] = useState('');
  const linked = picked ?? new Set((detail.data?.items || []).map((p) => p.id));
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const set = (k: keyof typeof f) => (v: string | boolean) => setF({ ...f, [k]: v });
  const list = useMemo(() => {
    const t = pq.toLowerCase().trim();
    return (prods.data || []).filter((p) => !t || (p.name + ' ' + p.sku + ' ' + p.cat).toLowerCase().includes(t)).sort((a, b) => Number(linked.has(b.id)) - Number(linked.has(a.id)) || a.name.localeCompare(b.name)).slice(0, 200);
  }, [prods.data, pq, linked]);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try {
      const body = { ...f, productIds: picked ? [...picked] : undefined };
      const r = s ? await api('PUT', `/api/suppliers/${s.id}`, body) : await api<{ id: string }>('POST', '/api/suppliers', body);
      invalidate(['suppliers', 'products']);
      toast(s ? 'Supplier saved' : 'Supplier added');
      onSaved?.((r as any).id ?? s!.id, f.name.trim());
      onClose();
    } catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  const toggle = (id: string) => { const n = new Set(linked); if (n.has(id)) n.delete(id); else n.add(id); setPicked(n); };
  return (
    <Modal onClose={onClose} label={s ? 'Edit supplier' : 'Add supplier'}>
      <form className="dlg wide" onSubmit={submit}>
        <DlgHead title={s ? 'Edit supplier' : 'Add supplier'} onClose={onClose} />
        <div className="body" style={{ maxHeight: '74vh', overflow: 'auto' }}>
          <div className="row">
            <label className="fld" style={{ flex: '2 1 240px' }}><span>Supplier or company name</span><input className="inp" required maxLength={60} value={f.name} onChange={(e) => set('name')(e.target.value)} /></label>
            <label className="fld"><span>Contact person</span><input className="inp" maxLength={40} value={f.contact} onChange={(e) => set('contact')(e.target.value)} /></label>
          </div>
          <div className="row">
            <label className="fld"><span>Phone (WhatsApp)</span><input className="inp" maxLength={20} inputMode="tel" value={f.phone} onChange={(e) => set('phone')(e.target.value)} /></label>
            <label className="fld"><span>Other phone</span><input className="inp" maxLength={20} inputMode="tel" value={f.phone2} onChange={(e) => set('phone2')(e.target.value)} /></label>
            <label className="fld"><span>Email</span><input className="inp" maxLength={80} type="email" value={f.email} onChange={(e) => set('email')(e.target.value)} /></label>
          </div>
          <div className="row">
            <label className="fld" style={{ flex: '3 1 300px' }}><span>Address</span><input className="inp" maxLength={200} value={f.address} onChange={(e) => set('address')(e.target.value)} /></label>
            <label className="fld"><span>GSTIN</span><input className="inp" maxLength={15} value={f.gstin} onChange={(e) => set('gstin')(e.target.value.toUpperCase())} /></label>
          </div>
          <label className="fld"><span>Notes (credit days, delivery days, discounts…)</span><input className="inp" maxLength={300} value={f.notes} onChange={(e) => set('notes')(e.target.value)} /></label>
          {s && <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" checked={f.active} onChange={(e) => set('active')(e.target.checked)} /><span>Still buying from this supplier</span></label>}
          <div>
            <h3>Products they supply <span className="small muted">({linked.size} chosen)</span></h3>
            <input className="inp" style={{ margin: '6px 0' }} value={pq} onChange={(e) => setPq(e.target.value)} placeholder="Find a product to tick" />
            <div className="tw" style={{ maxHeight: 220 }}><table className="t"><tbody>
              {list.map((p) => <tr key={p.id} className="click" onClick={() => toggle(p.id)}><td style={{ width: 34 }}><input type="checkbox" checked={linked.has(p.id)} onChange={() => toggle(p.id)} onClick={(e) => e.stopPropagation()} aria-label={p.name} /></td><td>{p.name}<span className="sub">{p.sku} · {p.cat}</span></td><td className="r small">{fmt(p.cost ?? 0)}</td></tr>)}
            </tbody></table></div>
          </div>
          {err && <div className="form-err" role="alert">{err}</div>}
        </div>
        <footer><button className="btn" type="button" onClick={onClose}>Cancel</button><button className="btn pri" type="submit" disabled={busy}>{busy ? <span className="spin sm" /> : s ? 'Save supplier' : 'Add supplier'}</button></footer>
      </form>
    </Modal>
  );
}
