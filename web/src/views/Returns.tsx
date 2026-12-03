import { useEffect, useState } from 'react';
import { useSales, useSale, api, invalidate } from '../api.ts';
import { PageHead, Modal, DlgHead, navigate, toast, toastErr, Empty, useUrl, SearchBox } from '../ui.tsx';
import { fmt, fmtDY, fmtT, qf } from '../format.ts';
import { parseNum, r3, refundFor, sum } from '../../../shared/calc.ts';
import { setWork, blankCart, getWork } from '../store.ts';
import { SalesTable } from './Bills.tsx';
import { payLabel } from './Invoice.tsx';
import type { Sale } from '../../../shared/types.ts';
import { useFeature } from '../plan.tsx';

function calc(s: Sale, sel: Record<number, string>, dmg: Record<number, boolean>) {
  const lines = s.lines.flatMap((l) => {
    const d = s.returned[l.i] || { q: 0, amt: 0 }, avail = r3(l.q - d.q), q = Math.min(r3(parseNum(sel[l.i])), avail);
    return q > 0 ? [{ i: l.i, n: l.n, u: l.u, q, amt: refundFor(l.net, l.q, d.q, d.amt, q), damaged: !!dmg[l.i] }] : [];
  });
  const sm = sum(lines.map((l) => l.amt));
  return { lines, total: Math.round(sm / 100) * 100 };
}

export function Returns() {
  useUrl();
  const initial = new URLSearchParams(location.search).get('bill');
  const [saleId, setSaleId] = useState<string | null>(initial);
  const [q, setQ] = useState('');
  useEffect(() => { if (initial) setSaleId(initial); }, [initial]);
  const pick = (id: string | null) => { setSaleId(id); navigate(id ? '/returns?bill=' + id : '/returns', true); };
  return saleId ? <ReturnForm saleId={saleId} onBack={() => pick(null)} /> : <FindBill q={q} setQ={setQ} onPick={pick} />;
}

function FindBill({ q, setQ, onPick }: { q: string; setQ: (v: string) => void; onPick: (id: string) => void }) {
  const list = useSales({ q: q.trim(), limit: 12 });
  return <>
    <PageHead title="Returns & exchange" sub="Find the customer’s bill first. Refunds are worked out from what was actually paid for each item." />
    <div className="pbody">
      <div className="bar"><div style={{ flex: '1 1 auto', maxWidth: 520 }}><SearchBox big autoFocus value={q} onChange={setQ} label="Bill number, customer or phone" placeholder="Bill number, customer name or phone…"
          onKeyDown={(e) => { if (e.key === 'Enter' && list.data?.rows.length === 1) onPick(list.data.rows[0].id); }} /></div></div>
      {list.data && !list.data.rows.length
        ? <div className="tw"><Empty>No bill matches that. Check the bill and type it again.</Empty></div>
        : <div className="tw"><SalesTable rows={list.data?.rows} onOpen={(s) => onPick(s.id)} /></div>}
    </div>
  </>;
}

function ReturnForm({ saleId, onBack }: { saleId: string; onBack: () => void }) {
  const sale = useSale(saleId);
  const [sel, setSel] = useState<Record<number, string>>({});
  const [dmg, setDmg] = useState<Record<number, boolean>>({});
  const [reason, setReason] = useState(''), [mode, setMode] = useState<'cash' | 'upi' | 'credit'>('cash');
  const khata = useFeature('khata');
  // a bill sold on credit is refunded by taking it off the customer's account
  useEffect(() => { if (khata && sale.data?.pay.credit && sale.data.customer) setMode('credit'); }, [khata, sale.data?.id]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ no: string; total: number; mode: string; lines: { n: string; q: number; u: string; amt: number; restock: boolean }[] } | null>(null);

  if (sale.isError) return <><PageHead title="Returns & exchange"><button className="btn" type="button" onClick={onBack}>Choose another bill</button></PageHead><div className="pbody"><div className="err-box">{sale.error.message}</div></div></>;
  const s = sale.data;
  if (!s) return <div className="pbody" style={{ paddingTop: 30 }}><div className="empty"><span className="spin" /></div></div>;
  const k = calc(s, sel, dmg);
  const anyLeft = s.lines.some((l) => r3(l.q - (s.returned[l.i]?.q || 0)) > 0);
  const payload = () => k.lines.map((l) => ({ i: l.i, q: l.q, damaged: l.damaged }));

  const refund = async () => {
    setBusy(true);
    try {
      const r = await api<{ no: string; total: number; lines: any[] }>('POST', '/api/returns', { saleId, lines: payload(), reason: reason.trim(), mode });
      invalidate(['returns', 'products', 'stock', ...(mode === 'credit' ? ['customers'] : [])]);
      setSel({}); setDmg({}); setReason('');
      setDone({ ...r, mode });
    } catch (e) { toastErr(e); } finally { setBusy(false); }
  };
  const exchange = () => {
    const w = getWork();
    setWork(() => ({
      held: w.cart.lines.length ? [...w.held, { cart: w.cart, ts: Date.now() }] : w.held,
      // same customer as the original bill, so the cashier does not type it again
      cart: { ...blankCart(), custName: s.cust.name || '', custPhone: s.cust.phone || '', custGstin: s.cust.gstin || '', credit: { amt: k.total, saleId, saleNo: s.no, lines: payload(), reason: reason.trim() } },
    }));
    if (w.cart.lines.length) toast('The open bill was held so the exchange can start.');
    navigate('/billing');
    toast('Now add the items the customer is taking instead.');
  };
  const step = (i: number, d: number, avail: number) => setSel({ ...sel, [i]: (() => { const v = Math.min(avail, Math.max(0, parseNum(sel[i]) + d)); return v ? qf(v) : ''; })() });

  return <>
    <PageHead title={`Return against ${s.no}`} sub={`Billed ${fmtDY(s.d)} at ${fmtT(s.ts)} by ${s.byName}, total ${fmt(s.total)}, paid by ${payLabel(s.pay)}`}>
      <button className="btn" type="button" onClick={onBack}>Choose another bill</button>
    </PageHead>
    <div className="pbody">
      <div className="tw"><table className="t">
        <thead><tr><th>Item</th><th className="r">Bought</th><th className="r">Already returned</th><th style={{ width: 190 }}>Returning now</th><th>Condition</th><th className="r">Refund</th></tr></thead>
        <tbody>{s.lines.map((l) => {
          const d = s.returned[l.i] || { q: 0 }, avail = r3(l.q - d.q), line = k.lines.find((x) => x.i === l.i);
          return (
            <tr key={l.i}>
              <td><b style={{ fontWeight: 500 }}>{l.n}</b><span className="sub">Paid {fmt(Math.round(l.net / l.q))} per {l.u} after discount</span></td>
              <td className="r">{qf(l.q)} {l.u}</td><td className="r">{d.q ? qf(d.q) : '0'}</td>
              <td>{avail > 0 ? <span className="qty">
                <button type="button" onClick={() => step(l.i, -1, avail)} aria-label="One less">−</button>
                <input className="inp" inputMode="decimal" value={sel[l.i] || ''} placeholder="0" onChange={(e) => setSel({ ...sel, [l.i]: e.target.value })} aria-label={`Quantity of ${l.n} returning`} />
                <button type="button" onClick={() => step(l.i, 1, avail)} aria-label="One more">+</button>
                <span className="small muted">of {qf(avail)}</span></span> : <span className="pill plain">Fully returned</span>}
                {parseNum(sel[l.i]) > avail && <span className="sub" style={{ color: 'var(--bad)', fontWeight: 600 }}>Only {qf(avail)} can be returned</span>}</td>
              <td>{avail > 0 && <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={!!dmg[l.i]} onChange={(e) => setDmg({ ...dmg, [l.i]: e.target.checked })} /><span className="small">Damaged, keep out of stock</span></label>}</td>
              <td className="r"><b>{line ? fmt(line.amt) : ''}</b></td>
            </tr>
          );
        })}</tbody>
      </table></div>
      {anyLeft ? (
        <div className="panel" style={{ marginTop: 12 }}><div className="pad" style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label className="fld" style={{ flex: '2 1 240px' }}><span>Reason</span><input className="inp" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={60} list="reasons" placeholder="Wrong size, damaged, not needed" />
            <datalist id="reasons"><option value="Wrong size" /><option value="Damaged or defective" /><option value="Not needed" /><option value="Wrong item given" /></datalist></label>
          <label className="fld" style={{ flex: '0 1 150px' }}><span>Refund by</span><select className="inp" value={mode} onChange={(e) => setMode(e.target.value as 'cash' | 'upi' | 'credit')}><option value="cash">Cash</option><option value="upi">UPI</option>{khata && !!s.pay.credit && s.customer && <option value="credit">Off {s.customer.name}’s account</option>}</select></label>
          <div className="fld" style={{ flex: '0 0 auto' }}><span>Refund amount</span><div className="num" style={{ font: '600 30px/38px var(--disp)' }}>{fmt(k.total)}</div></div>
          <div style={{ display: 'flex', gap: 8, marginLeft: 'auto' }}>
            <button className="btn" type="button" disabled={!k.total} onClick={exchange}>Exchange for other items</button>
            <button className="btn pri" type="button" disabled={!k.total || busy} onClick={refund}>{busy ? <span className="spin sm" /> : 'Refund ' + fmt(k.total)}</button>
          </div>
        </div></div>
      ) : <div className="banner info" style={{ marginTop: 12 }}><span>Everything on this bill has already been returned.</span></div>}
    </div>
    {done && (
      <Modal onClose={() => setDone(null)} label="Return saved">
        <div className="dlg">
          <DlgHead title={`Return ${done.no} saved`} />
          <div className="body">
            <div className="banner info"><span>{done.mode === 'credit' ? <><b>{fmt(done.total)}</b> was taken off the customer’s account. Pay nothing in cash.</> : <>Pay the customer <b>{fmt(done.total)}</b> by {done.mode === 'upi' ? 'UPI' : 'cash'}.</>}</span></div>
            <table className="t"><tbody>{done.lines.map((l, i) => <tr key={i}><td>{l.n}</td><td className="r">{qf(l.q)} {l.u}</td><td>{l.restock ? 'Back in stock' : 'Damaged, kept out of stock'}</td><td className="r">{fmt(l.amt)}</td></tr>)}</tbody></table>
          </div>
          <footer><button className="btn" type="button" onClick={() => { setDone(null); onBack(); }}>Another return</button><button className="btn pri" type="button" onClick={() => setDone(null)}>Done</button></footer>
        </div>
      </Modal>
    )}
  </>;
}
