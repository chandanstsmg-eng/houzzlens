import { useState } from 'react';
import { useStats, useProducts, useSales } from '../api.ts';
import { PageHead, Seg, navigate, stockState, Empty } from '../ui.tsx';
import { fmt, fmt0, fmtK, fmtD, fmtDY, addDays, dayDiff, dparse, DOW, qf, rangeOf, today } from '../format.ts';
import { sum } from '../../../shared/calc.ts';
import { SalesTable } from './Bills.tsx';
import { restock } from './Stock.tsx';
import type { Stats } from '../../../shared/types.ts';

type Range = 'today' | '7d' | '30d' | 'month' | 'custom';

function niceMax(p: number) { const r = Math.max(p / 100, 1), pw = Math.pow(10, Math.floor(Math.log10(r))); return [1, 2, 2.5, 5, 10].map((m) => m * pw).find((v) => v >= r)! * 100; }

function Chart({ st, from, to, hourly, day, onDay }: { st: Stats; from: string; to: string; hourly: boolean; day: string | null; onDay: (d: string) => void }) {
  const W = 760, H = 310, L = 50, R = 8, T = 12, B = 32;
  const pts: { k: string; lab: string; dow?: string; v: number; gp: number; tip: string }[] = [];
  if (hourly) {
    const hs = Object.keys(st.byHour).map(Number);
    const h0 = Math.min(8, ...hs), h1 = Math.max(21, ...hs);
    for (let h = h0; h <= h1; h++) { const lab = (h % 12 || 12) + (h < 12 ? 'am' : 'pm'); pts.push({ k: String(h), lab, v: st.byHour[h] || 0, gp: 0, tip: `${(h % 12 || 12)} ${h < 12 ? 'am' : 'pm'}\nSales ${fmt(st.byHour[h] || 0)}` }); }
  } else for (let d = from; d <= to; d = addDays(d, 1)) {
    const x = st.byDay[d] || { sales: 0, gp: 0, bills: 0, exp: 0 }, wd = DOW[dparse(d).getDay()];
    pts.push({ k: d, lab: String(dparse(d).getDate()), dow: wd, v: Math.max(0, x.sales), gp: Math.max(0, x.gp), tip: `${wd} ${fmtD(d)}\nSales ${fmt(x.sales)}\nGross profit ${fmt(x.gp)}\nExpenses ${fmt(x.exp)}\n${x.bills} bills` });
  }
  const mx = niceMax(Math.max(...pts.map((p) => p.v), 10000)), pw = (W - L - R) / pts.length, bw = Math.min(40, pw * 0.62), y = (v: number) => T + (H - T - B) * (1 - v / mx);
  const every = Math.ceil(pts.length / 16);
  return (
    <div className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Sales by ${hourly ? 'hour' : 'day'}`} fontFamily="Barlow, Arial, sans-serif">
        {[0, 1, 2, 3, 4].map((i) => { const v = (mx * i) / 4; return <g key={i}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke={i ? '#E6E9E4' : '#B9C0B9'} /><text x={L - 8} y={y(v) + 4} textAnchor="end" fontSize="12" fill="#5C6872">{fmtK(v)}</text></g>; })}
        {pts.map((p, i) => {
          const cx = L + pw * i + pw / 2, sel = day === p.k;
          return (
            <g key={p.k} className="bar-g" data-tip={p.tip} onClick={hourly ? undefined : () => onDay(p.k)}>
              <rect x={L + pw * i} y={T} width={pw} height={H - T - B} fill={sel ? '#E7EFF8' : 'transparent'} />
              <rect className="b1" x={cx - bw / 2} y={y(p.v)} width={bw} height={Math.max(0, y(0) - y(p.v))} rx="2" fill={sel ? '#18222C' : '#1B5EA6'} />
              {p.gp > 0 && <rect x={cx - bw / 2} y={y(p.gp)} width={bw} height={y(0) - y(p.gp)} rx="2" fill="#F6C50E" />}
              {i % every === 0 && <><text x={cx} y={H - 14} textAnchor="middle" fontSize="12" fill="#18222C" fontWeight={sel ? 600 : 400}>{p.lab}</text>
                {p.dow && pts.length <= 16 && <text x={cx} y={H - 1} textAnchor="middle" fontSize="11" fill="#5C6872">{p.dow}</text>}</>}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function HBars({ items, fmtv, emptyText = 'No sales in this period.' }: { items: { n: string; v: number; key?: string }[]; fmtv: (i: any) => string; emptyText?: string }) {
  const mx = Math.max(...items.map((i) => i.v), 1);
  if (!items.length) return <Empty>{emptyText}</Empty>;
  return <>{items.map((i) => (
    <div className="hb" key={i.key || i.n}><span className="nm" title={i.n}>{i.n}</span><b className="num">{fmtv(i)}</b><span className="trk"><i style={{ width: Math.max(2, (i.v / mx) * 100) + '%' }} /></span></div>
  ))}</>;
}

export function Dashboard() {
  const [range, setRange] = useState<Range>('7d');
  const [cf, setCf] = useState({ from: addDays(today(), -13), to: today() });
  const [day, setDay] = useState<string | null>(null);
  const [topBy, setTopBy] = useState<'value' | 'qty'>('value');
  const [from, to] = rangeOf(range, cf.from, cf.to);
  const len = dayDiff(from, to) + 1;
  const cur = useStats(from, to);
  const prev = useStats(addDays(from, -len), addDays(from, -1));
  const prods = useProducts();
  const bills = useSales({ from: day || from, to: day || to, limit: 60 });
  const st = cur.data, pv = prev.data;

  const all = prods.data || [];
  const low = all.filter((p) => p.active && stockState(p) !== 'ok').sort((a, b) => a.stock / (a.min || 1) - b.stock / (b.min || 1));
  const out = low.filter((p) => p.stock <= 0).length;
  const stockVal = sum(all.filter((p) => p.active).map((p) => Math.round(Math.max(0, p.stock) * (p.cost || 0))));

  const delta = (a: number, b: number | undefined, invert?: boolean) => {
    if (!b) return <span>No earlier figures to compare</span>;
    const pc = ((a - b) / Math.abs(b)) * 100, up = pc >= 0;
    return <><span className={up !== !!invert ? 'up' : 'dn'}>{up ? '▲' : '▼'} {Math.abs(pc).toFixed(0)}%</span> against the {len === 1 ? 'day' : len + ' days'} before</>;
  };

  return <>
    <PageHead title="Dashboard" sub={fmtDY(from) + (from !== to ? ' to ' + fmtDY(to) : '')}>
      <Seg label="Period" value={range} options={[['today', 'Today'], ['7d', '7 days'], ['30d', '30 days'], ['month', 'This month'], ['custom', 'Custom']]} onChange={(r) => { setRange(r); setDay(null); }} />
      {range === 'custom' && <>
        <input type="date" className="inp" style={{ width: 150 }} value={cf.from} max={today()} onChange={(e) => { setCf({ ...cf, from: e.target.value }); setDay(null); }} aria-label="From" />
        <input type="date" className="inp" style={{ width: 150 }} value={cf.to} max={today()} onChange={(e) => { setCf({ ...cf, to: e.target.value }); setDay(null); }} aria-label="To" />
      </>}
    </PageHead>
    <div className="pbody">
      {cur.isError ? <div className="err-box">{cur.error.message}</div> : !st ? <div className="empty"><span className="spin" /></div> : <>
        <div className="kpis">
          <div className="kpi lead"><div className="lab">Net sales</div><div className="val">{fmt0(st.net)}</div><div className="dl">{delta(st.net, pv?.net)}</div></div>
          <div className="kpi"><div className="lab">Gross profit</div><div className="val">{fmt0(st.gp)}</div><div className="dl">{st.taxable > 0 ? ((st.gp / st.taxable) * 100).toFixed(1) + '% margin before expenses' : 'No sales yet'}</div></div>
          <div className="kpi"><div className="lab">Expenses</div><div className="val">{fmt0(st.exp)}</div><div className="dl">{delta(st.exp, pv?.exp, true)}</div></div>
          <div className="kpi"><div className="lab">Net profit</div><div className="val" style={{ color: st.np < 0 ? 'var(--bad)' : 'inherit' }}>{fmt0(st.np)}</div><div className="dl">Gross profit less expenses</div></div>
          <div className="kpi"><div className="lab">Bills</div><div className="val">{st.bills}</div><div className="dl">Average bill {st.bills ? fmt0(st.gross / st.bills) : '₹0'}{st.returns ? `, ${st.returns} returned` : ''}</div></div>
        </div>
        <div className="dgrid">
          <section className="panel">
            <header><h2>{range === 'today' ? 'Sales by hour' : 'Sales by day'}</h2><div className="lg"><span><i style={{ background: '#1B5EA6' }} />Sales</span>{range !== 'today' && <><span><i style={{ background: '#F6C50E' }} />Gross profit</span><span>Click a day to see its bills</span></>}</div></header>
            <div className="pad"><Chart st={st} from={from} to={to} hourly={range === 'today'} day={day} onDay={(d) => setDay(day === d ? null : d)} /></div>
          </section>
          <section className="panel">
            <header><h2>Needs restocking</h2>{low.length ? <span className={'pill ' + (out ? 'bad' : 'warn')}>{low.length} {low.length === 1 ? 'product' : 'products'}</span> : <span className="pill ok">All stocked</span>}</header>
            <div className="pad">
              {low.length ? <>{low.slice(0, 6).map((p) => (
                <div className="att" key={p.id}>
                  <span className="nm"><span title={p.name}>{p.name}</span><span className="sub small muted" style={{ display: 'block' }}>{p.stock <= 0 ? 'None left' : `${qf(p.stock)} ${p.unit} left`}, minimum {qf(p.min)}</span></span>
                  <button className="btn sm" type="button" onClick={() => restock(p)}>Restock</button>
                </div>
              ))}{low.length > 6 && <button className="btn ghost sm" style={{ marginTop: 6 }} type="button" onClick={() => navigate('/stock?tab=low')}>See all {low.length}</button>}</>
                : <Empty>Every product is above its minimum quantity.</Empty>}
              <div className="small muted" style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--line2)' }}>Stock on hand is worth <b className="num" style={{ color: 'var(--ink)' }}>{fmt0(stockVal)}</b> at purchase cost.</div>
            </div>
          </section>
        </div>
        <div className="dgrid3" style={{ marginBottom: 12 }}>
          <section className="panel">
            <header><h2>Top products</h2><Seg small value={topBy} options={[['value', 'By value'], ['qty', 'By quantity']]} onChange={setTopBy} /></header>
            <div className="pad"><HBars items={st.byProd.map((p) => ({ ...p, key: p.id, v: topBy === 'value' ? p.val : p.q })).filter((p) => p.v > 0).sort((a, b) => b.v - a.v).slice(0, 7)} fmtv={(i) => (topBy === 'value' ? fmt0(i.val) : qf(i.q) + ' ' + i.u)} /></div>
          </section>
          <section className="panel">
            <header><h2>How customers paid</h2></header>
            <div className="pad">
              {(() => { const mt = st.mode.cash + st.mode.upi + st.mode.card || 1; return <div className="split">
                <i style={{ width: (st.mode.cash / mt) * 100 + '%', background: '#1D7A4C' }} data-tip={'Cash ' + fmt(st.mode.cash)} />
                <i style={{ width: (st.mode.upi / mt) * 100 + '%', background: '#1B5EA6' }} data-tip={'UPI ' + fmt(st.mode.upi)} />
                <i style={{ width: (st.mode.card / mt) * 100 + '%', background: '#8A94A0' }} data-tip={'Card ' + fmt(st.mode.card)} />
              </div>; })()}
              <div className="lg">
                <span><i style={{ background: '#1D7A4C' }} />Cash <b className="num" style={{ color: 'var(--ink)' }}>{fmt0(st.mode.cash)}</b></span>
                <span><i style={{ background: '#1B5EA6' }} />UPI <b className="num" style={{ color: 'var(--ink)' }}>{fmt0(st.mode.upi)}</b></span>
                <span><i style={{ background: '#8A94A0' }} />Card <b className="num" style={{ color: 'var(--ink)' }}>{fmt0(st.mode.card)}</b></span>
              </div>
              <h3 style={{ marginTop: 16 }}>By cashier</h3>
              {st.byStaff.length ? st.byStaff.map((s) => <div className="att" key={s.id}><span>{s.name}<span className="small muted"> {s.bills} bills</span></span><b className="num">{fmt0(s.total)}</b></div>) : <Empty>No bills in this period.</Empty>}
            </div>
          </section>
          <section className="panel"><header><h2>Sales by category</h2></header><div className="pad"><HBars items={st.byCat.slice(0, 7)} fmtv={(i) => fmt0(i.v)} /></div></section>
        </div>
        <section className="panel">
          <header><h2>{day ? 'Bills on ' + fmtDY(day) : 'Bills in this period'}</h2>{day && <button className="btn sm" type="button" onClick={() => setDay(null)}>Show all days</button>}</header>
          <div className="pad">{bills.data && !bills.data.rows.length ? <Empty>No bills here yet.</Empty> : <div className="tw" style={{ maxHeight: 340 }}><SalesTable rows={bills.data?.rows} /></div>}</div>
        </section>
      </>}
    </div>
  </>;
}
