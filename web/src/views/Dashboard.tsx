import { useState } from 'react';
import { useStats, useSales, useAnalytics, useShop } from '../api.ts';
import { Icon } from '../icons.tsx';
import { PageHead, Seg, navigate, Empty } from '../ui.tsx';
import { fmt, fmt0, fmtK, fmtD, fmtDY, addDays, dparse, DOW, MON, qf, rangeOf, today } from '../format.ts';
import { SalesTable } from './Bills.tsx';
import { restock } from './Stock.tsx';
import type { Stats, Analytics } from '../../../shared/types.ts';

type Range = 'today' | '7d' | '30d' | 'month' | 'custom';
const C = { sales: '#1F5640', gp: '#D4A43A', sel: '#1D1B18', selBg: '#F3F0E9', grid: '#EEEAE2', axis: '#D3CDC0', text: '#6F695F', ink: '#1D1B18', cash: '#1F5640', upi: '#D4A43A', card: '#A29C91' };
const TAG: Record<string, string> = { good: 'Going well', warn: 'Worth a look', bad: 'Act now', info: 'Pattern' };

function niceMax(p: number) { const r = Math.max(p / 100, 1), pw = Math.pow(10, Math.floor(Math.log10(r))); return [1, 2, 2.5, 5, 10].map((m) => m * pw).find((v) => v >= r)! * 100; }
const change = (a: number, b: number) => (b ? ((a - b) / Math.abs(b)) * 100 : null);
function Delta({ a, b, label, invert }: { a: number; b: number; label: string; invert?: boolean }) {
  const pc = change(a, b);
  if (pc === null) return <span>No earlier figures yet</span>;
  const up = pc >= 0;
  return <><span className={up !== !!invert ? 'up' : 'dn'}>{up ? '▲' : '▼'} {Math.abs(pc).toFixed(0)}%</span> {label}</>;
}

function Chart({ st, from, to, hourly, day, onDay }: { st: Stats; from: string; to: string; hourly: boolean; day: string | null; onDay: (d: string) => void }) {
  const W = 760, H = 290, L = 50, R = 8, T = 12, B = 32;
  const pts: { k: string; lab: string; dow?: string; v: number; gp: number; tip: string }[] = [];
  if (hourly) {
    const hs = Object.keys(st.byHour).map(Number);
    const h0 = Math.min(8, ...hs), h1 = Math.max(21, ...hs);
    for (let h = h0; h <= h1; h++) pts.push({ k: String(h), lab: (h % 12 || 12) + (h < 12 ? 'am' : 'pm'), v: st.byHour[h] || 0, gp: 0, tip: `${(h % 12 || 12)} ${h < 12 ? 'am' : 'pm'}\nSales ${fmt(st.byHour[h] || 0)}` });
  } else for (let d = from; d <= to; d = addDays(d, 1)) {
    const x = st.byDay[d] || { sales: 0, gp: 0, bills: 0, exp: 0 }, wd = DOW[dparse(d).getDay()];
    pts.push({ k: d, lab: String(dparse(d).getDate()), dow: wd, v: Math.max(0, x.sales), gp: Math.max(0, x.gp), tip: `${wd} ${fmtD(d)}\nSales ${fmt(x.sales)}\nGross profit ${fmt(x.gp)}\nExpenses ${fmt(x.exp)}\n${x.bills} bills` });
  }
  const mx = niceMax(Math.max(...pts.map((p) => p.v), 10000)), pw = (W - L - R) / pts.length, bw = Math.min(40, pw * 0.62), y = (v: number) => T + (H - T - B) * (1 - v / mx);
  const every = Math.ceil(pts.length / 16);
  return (
    <div className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Sales by ${hourly ? 'hour' : 'day'}`} fontFamily="'IBM Plex Sans', Arial, sans-serif">
        {[0, 1, 2, 3, 4].map((i) => { const v = (mx * i) / 4; return <g key={i}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke={i ? C.grid : C.axis} strokeDasharray={i ? '3 4' : undefined} /><text x={L - 10} y={y(v) + 4} textAnchor="end" fontSize="11" fill={C.text}>{fmtK(v)}</text></g>; })}
        {pts.map((p, i) => {
          const cx = L + pw * i + pw / 2, sel = day === p.k;
          return (
            <g key={p.k} className="bar-g" data-tip={p.tip} onClick={hourly ? undefined : () => onDay(p.k)}>
              <rect x={L + pw * i} y={T} width={pw} height={H - T - B} fill={sel ? C.selBg : 'transparent'} rx="4" />
              <rect className="b1" x={cx - bw / 2} y={y(p.v)} width={bw} height={Math.max(0, y(0) - y(p.v))} rx="2.5" fill={sel ? C.sel : C.sales} />
              {p.gp > 0 && <rect x={cx - bw / 2} y={y(p.gp)} width={bw} height={y(0) - y(p.gp)} rx="2.5" fill={C.gp} />}
              {i % every === 0 && <><text x={cx} y={H - 14} textAnchor="middle" fontSize="11" fill={sel ? C.ink : C.text} fontWeight={sel ? 600 : 400}>{p.lab}</text>
                {p.dow && pts.length <= 16 && <text x={cx} y={H - 1} textAnchor="middle" fontSize="11" fill={C.text}>{p.dow}</text>}</>}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function HBars({ items, fmtv, emptyText = 'No sales in this period.' }: { items: { n: string; v: number; key?: string }[]; fmtv: (i: any) => React.ReactNode; emptyText?: string }) {
  const mx = Math.max(...items.map((i) => i.v), 1);
  if (!items.length) return <Empty>{emptyText}</Empty>;
  return <>{items.map((i) => (
    <div className="hb" key={i.key || i.n}><span className="nm" title={i.n}>{i.n}</span><b className="num">{fmtv(i)}</b><span className="trk"><i style={{ width: Math.max(2, (i.v / mx) * 100) + '%' }} /></span></div>
  ))}</>;
}

function MiniBars({ items, highlightTop }: { items: { k: string; lab: string; v: number; tip: string }[]; highlightTop?: boolean }) {
  const mx = Math.max(...items.map((i) => i.v), 1), top = Math.max(...items.map((i) => i.v));
  return <div className="minibars">{items.map((i) => (
    <div key={i.k} className={'mb' + (highlightTop && i.v === top && top > 0 ? ' top' : '')} data-tip={i.tip}><i style={{ height: `${(i.v / mx) * 100}%` }} /><span>{i.lab}</span></div>
  ))}</div>;
}

export function Dashboard() {
  const shop = useShop();
  const a = useAnalytics();
  const [range, setRange] = useState<Range>('30d');
  const [cf, setCf] = useState({ from: addDays(today(), -13), to: today() });
  const [day, setDay] = useState<string | null>(null);
  const [topBy, setTopBy] = useState<'value' | 'qty'>('value');
  const [from, to] = rangeOf(range, cf.from, cf.to);
  const cur = useStats(from, to);
  const bills = useSales({ from: day || from, to: day || to, limit: 60 });
  const st = cur.data, an = a.data;
  const wd = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][dparse(today()).getDay()];

  return <>
    <PageHead title="Overview" sub={`${wd}, ${fmtDY(today())}${shop.data?.name ? ' · ' + shop.data.name : ''}`}>
      <button className="btn" type="button" onClick={() => navigate('/stock?tab=invoice')}>Import supplier bill</button>
      <button className="btn pri" type="button" onClick={() => navigate('/billing')}>New bill</button>
    </PageHead>
    <div className="pbody">
      {a.isError ? <div className="err-box">{a.error.message}</div> : !an ? <div className="empty"><span className="spin" /></div> : <>
        <div className="kpis k6">
          <div className="kpi"><div className="lab">Today’s sales</div><div className="val">{fmt0(an.periods.today)}</div><div className="dl">{an.periods.todayBills} bills · <Delta a={an.periods.today} b={an.periods.yesterday} label="vs yesterday" /></div></div>
          <div className="kpi"><div className="lab">Last 7 days</div><div className="val">{fmt0(an.periods.week)}</div><div className="dl"><Delta a={an.periods.week} b={an.periods.lastWeek} label="vs week before" /></div></div>
          <div className="kpi"><div className="lab">This month</div><div className="val">{fmt0(an.periods.month)}</div><div className="dl"><Delta a={an.periods.month} b={an.periods.lastMonthSameDays} label="vs same days last month" /></div></div>
          <div className="kpi"><div className="lab">Profit this month</div><div className="val" style={{ color: an.periods.monthGp - an.periods.monthExp < 0 ? 'var(--bad)' : undefined }}>{fmt0(an.periods.monthGp - an.periods.monthExp)}</div><div className="dl">Gross {fmt0(an.periods.monthGp)} less expenses {fmt0(an.periods.monthExp)}</div></div>
          <button className="kpi click" type="button" onClick={() => navigate('/inventory')}><div className="lab">Stock value</div><div className="val">{fmt0(an.stock.valueCost)}</div><div className="dl">At cost · sells for {fmt0(an.stock.valueRetail)}</div></button>
          <button className="kpi click" type="button" onClick={() => navigate('/inventory?f=reorder')}><div className="lab">Needs restocking</div>
            <div className="val" style={{ color: an.stock.out ? 'var(--bad)' : an.stock.low + an.stock.soon ? 'var(--warn)' : 'var(--ok)' }}>{an.stock.out + an.stock.low + an.stock.soon}</div>
            <div className="dl">{an.stock.out} out · {an.stock.low} low · {an.stock.soon} soon</div></button>
        </div>

        {an.insights.length > 0 && <>
          <div className="sec-title"><h2>Worth your attention</h2><span className="small muted">From your own sales and stock</span></div>
          <div className="insights">{an.insights.map((i, n) => (
            <div key={n} className={'ins ' + i.kind}><span className="tag">{TAG[i.kind]}</span><b>{i.title}</b><p>{i.text}</p>{i.link && <button className="btn sm" type="button" onClick={() => navigate(i.link!)}>{i.action}<Icon name="arrow" size={14} /></button>}</div>
          ))}</div>
        </>}

        <div className="sec-title"><h2>Sales</h2>
          <div className="acts" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Seg label="Period" value={range} options={[['today', 'Today'], ['7d', '7 days'], ['30d', '30 days'], ['month', 'This month'], ['custom', 'Custom']]} onChange={(r) => { setRange(r); setDay(null); }} />
            {range === 'custom' && <>
              <input type="date" className="inp" style={{ width: 150 }} value={cf.from} max={today()} onChange={(e) => { setCf({ ...cf, from: e.target.value }); setDay(null); }} aria-label="From" />
              <input type="date" className="inp" style={{ width: 150 }} value={cf.to} max={today()} onChange={(e) => { setCf({ ...cf, to: e.target.value }); setDay(null); }} aria-label="To" />
            </>}
          </div>
        </div>
        <div className="dgrid">
          <section className="panel">
            <header><h2>{range === 'today' ? 'Sales by hour' : 'Sales by day'}</h2>
              <div className="lg"><span><i style={{ background: C.sales }} />Sales</span>{range !== 'today' && <span><i style={{ background: C.gp }} />Gross profit</span>}</div></header>
            <div className="pad">
              {st && <div className="small muted" style={{ marginBottom: 10 }}>
                {fmtDY(from)}{from !== to ? ' – ' + fmtDY(to) : ''} · <b style={{ color: 'var(--ink)' }}>{fmt0(st.net)}</b> net sales · {fmt0(st.gp)} gross profit ({st.taxable > 0 ? ((st.gp / st.taxable) * 100).toFixed(1) : 0}%) · {st.bills} bills, {st.bills ? fmt0(st.gross / st.bills) : '₹0'} average{range !== 'today' ? ' · click a day to see its bills' : ''}
              </div>}
              {st ? <Chart st={st} from={from} to={to} hourly={range === 'today'} day={day} onDay={(d) => setDay(day === d ? null : d)} /> : <div className="empty"><span className="spin" /></div>}
            </div>
          </section>
          <Restock an={an} />
        </div>

        <div className="sec-title"><h2>Trends and seasons</h2><span className="small muted">Plan stock for the months and days that sell most</span></div>
        <div className="dgrid3" style={{ marginBottom: 12 }}>
          <section className="panel"><header><h2>Last 12 months</h2></header><div className="pad">
            <MiniBars highlightTop items={an.months.map((m) => { const [y, mo] = m.m.split('-').map(Number); return { k: m.m, lab: MON[mo - 1].slice(0, 3), v: Math.max(0, m.sales), tip: `${MON[mo - 1]} ${y}\nSales ${fmt0(m.sales)}\nGross profit ${fmt0(m.gp)}\n${m.bills} bills` }; })} />
            <MonthNote an={an} />
          </div></section>
          <section className="panel"><header><h2>Busiest days</h2></header><div className="pad">
            <MiniBars highlightTop items={[1, 2, 3, 4, 5, 6, 0].map((d) => { const x = an.dow.find((w) => w.d === d)!; return { k: String(d), lab: DOW[d], v: x.avg, tip: `${DOW[d]}: ${fmt0(x.avg)} on an average day` }; })} />
            <p className="note" style={{ margin: '8px 0 0' }}>Average sales on each weekday over the last 12 weeks.</p>
          </div></section>
          <section className="panel"><header><h2>Busiest hours</h2></header><div className="pad">
            <MiniBars highlightTop items={an.hours.map((h) => ({ k: String(h.h), lab: String(h.h % 12 || 12), v: h.avg, tip: `${h.h % 12 || 12} ${h.h < 12 ? 'am' : 'pm'}: ${fmt0(h.avg)} on an average day` }))} />
            <p className="note" style={{ margin: '8px 0 0' }}>Hours of the day, average sales per hour.</p>
          </div></section>
        </div>

        <div className="dgrid3" style={{ marginBottom: 12 }}>
          <section className="panel">
            <header><h2>Top products</h2><Seg small value={topBy} options={[['value', 'By value'], ['qty', 'By quantity']]} onChange={setTopBy} /></header>
            <div className="pad">{st && <HBars items={st.byProd.map((p) => ({ ...p, key: p.id, v: topBy === 'value' ? p.val : p.q })).filter((p) => p.v > 0).sort((a, b) => b.v - a.v).slice(0, 7)} fmtv={(i) => (topBy === 'value' ? fmt0(i.val) : qf(i.q) + ' ' + i.u)} />}</div>
          </section>
          <section className="panel">
            <header><h2>Categories</h2><span className="small muted">Last 30 days vs the 30 before</span></header>
            <div className="pad"><HBars items={an.cats.filter((c) => c.now || c.before).slice(0, 8).map((c) => ({ n: c.n, v: c.now, before: c.before }))}
              fmtv={(i) => { const pc = change(i.v, i.before); return <>{fmt0(i.v)} {pc !== null && <span className={pc >= 0 ? 'trend-up' : 'trend-dn'} style={{ fontSize: 12 }}>{pc >= 0 ? '▲' : '▼'}{Math.abs(pc).toFixed(0)}%</span>}</>; }} /></div>
          </section>
          <section className="panel">
            <header><h2>How customers paid</h2></header>
            <div className="pad">{st && <>
              {(() => { const mt = st.mode.cash + st.mode.upi + st.mode.card || 1; return <div className="split">
                <i style={{ width: (st.mode.cash / mt) * 100 + '%', background: C.cash }} data-tip={'Cash ' + fmt(st.mode.cash)} />
                <i style={{ width: (st.mode.upi / mt) * 100 + '%', background: C.upi }} data-tip={'UPI ' + fmt(st.mode.upi)} />
                <i style={{ width: (st.mode.card / mt) * 100 + '%', background: C.card }} data-tip={'Card ' + fmt(st.mode.card)} />
              </div>; })()}
              <div className="lg">
                <span><i style={{ background: C.cash }} />Cash <b className="num" style={{ color: 'var(--ink)' }}>{fmt0(st.mode.cash)}</b></span>
                <span><i style={{ background: C.upi }} />UPI <b className="num" style={{ color: 'var(--ink)' }}>{fmt0(st.mode.upi)}</b></span>
                <span><i style={{ background: C.card }} />Card <b className="num" style={{ color: 'var(--ink)' }}>{fmt0(st.mode.card)}</b></span>
              </div>
              <h3 style={{ marginTop: 20, marginBottom: 2, fontSize: 12.5, color: 'var(--muted)', fontWeight: 500 }}>By cashier</h3>
              {st.byStaff.length ? st.byStaff.map((s) => <div className="att" key={s.id}><span>{s.name}<span className="small muted"> {s.bills} bills</span></span><b className="num">{fmt0(s.total)}</b></div>) : <Empty>No bills in this period.</Empty>}
            </>}</div>
          </section>
        </div>

        <section className="panel">
          <header><h2>{day ? 'Bills on ' + fmtDY(day) : 'Bills in this period'}</h2>{day && <button className="btn sm" type="button" onClick={() => setDay(null)}>Show all days</button>}</header>
          <div className="pad">{bills.data && !bills.data.rows.length ? <Empty>No bills here yet.</Empty> : <div className="tw" style={{ maxHeight: 340 }}><SalesTable rows={bills.data?.rows} /></div>}</div>
        </section>
      </>}
    </div>
  </>;
}

function MonthNote({ an }: { an: Analytics }) {
  const full = an.months.slice(0, -1).filter((m) => m.sales > 0);
  if (full.length < 3) return <p className="note" style={{ margin: '8px 0 0' }}>Trends appear once there are a few months of bills.</p>;
  const best = [...full].sort((a, b) => b.sales - a.sales)[0], worst = [...full].sort((a, b) => a.sales - b.sales)[0];
  const nm = (k: string) => MON[Number(k.slice(5)) - 1];
  return <p className="note" style={{ margin: '8px 0 0' }}>Best month: <b>{nm(best.m)}</b> ({fmt0(best.sales)}). Quietest: <b>{nm(worst.m)}</b> ({fmt0(worst.sales)}).</p>;
}

function Restock({ an }: { an: Analytics }) {
  const list = an.products.filter((p) => p.status === 'out' || p.status === 'low' || p.status === 'soon')
    .sort((a, b) => (a.daysLeft ?? (a.stock <= 0 ? -1 : 0)) - (b.daysLeft ?? (b.stock <= 0 ? -1 : 0)));
  return (
    <section className="panel">
      <header><h2>Restock now</h2>{list.length ? <span className={'pill ' + (an.stock.out ? 'bad' : 'warn')}>{list.length} {list.length === 1 ? 'item' : 'items'}</span> : <span className="pill ok">All stocked</span>}</header>
      <div className="pad">
        {list.length ? <>{list.slice(0, 7).map((p) => (
          <div className="att" key={p.id}>
            <span className="nm"><span title={p.name}>{p.name}</span>
              <span className="sub small muted" style={{ display: 'block' }}>{p.stock <= 0 ? 'None left' : `${qf(p.stock)} ${p.unit} left`}{p.daysLeft !== null && p.stock > 0 ? `, about ${p.daysLeft} days` : ''}{p.suggestQty ? ` · order ${qf(p.suggestQty)}` : ''}</span></span>
            <button className="btn sm" type="button" onClick={() => restock({ id: p.id, min: p.min, stock: p.stock, cost: p.cost, suggest: p.suggestQty })}>Receive</button>
          </div>
        ))}<button className="linkbtn" style={{ marginTop: 10, display: 'inline-flex', alignItems: 'center', gap: 4 }} type="button" onClick={() => navigate('/inventory?f=reorder')}>Full reorder list<Icon name="arrow" size={14} /></button></>
          : <Empty>Every product has enough stock for the coming days.</Empty>}
        <div className="small muted" style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--line2)' }}>
          {an.stock.items} products in stock, worth <b className="num" style={{ color: 'var(--ink)' }}>{fmt0(an.stock.valueCost)}</b> at cost.
          {an.stock.deadValue > 0 && <> <button className="linkbtn" type="button" onClick={() => navigate('/inventory?f=dead')}>{fmt0(an.stock.deadValue)} is not selling.</button></>}
        </div>
      </div>
    </section>
  );
}

