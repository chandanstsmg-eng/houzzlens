import type { FastifyInstance } from 'fastify';
import type { Deps } from '../app.ts';
import { type DB, all, one, fromM, addDays, hourOf } from '../db.ts';
import { needOwner } from '../auth.ts';
import { marginOf, tidyPrice } from '../../shared/calc.ts';
import { stats } from './money.ts';
import type { Analytics, ProductInsight, Insight, Alert } from '../../shared/types.ts';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const fmtDay = (k: string) => { const [y, m, d] = k.split('-').map(Number); return d + ' ' + MONTHS[m - 1].slice(0, 3) + ' ' + y; };
const rupees = (p: number) => '₹' + Math.round(p / 100).toLocaleString('en-IN');
const pct = (a: number, b: number) => (b ? ((a - b) / Math.abs(b)) * 100 : 0);
const dayDiff = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const roundQty = (q: number, unit: string) => (['kg', 'm', 'ft', 'ltr'].includes(unit) ? Math.ceil(q / 5) * 5 : Math.ceil(q));

/** How fast every product sells and how long its stock lasts. */
export function productInsights(db: DB, T: string, cover: number): ProductInsight[] {
  const d30 = addDays(T, -29), d90 = addDays(T, -89);
  const sold = new Map<string, { s30: number; s90: number; last: string | null }>();
  all(db, `SELECT l.product_id AS p, SUM(CASE WHEN s.day >= ? THEN l.q_m ELSE 0 END) AS s30, SUM(l.q_m) AS s90, MAX(s.day) AS last
    FROM sale_lines l JOIN sales s ON s.id = l.sale_id WHERE s.day >= ? GROUP BY l.product_id`, d30, d90)
    .forEach((r) => sold.set(r.p, { s30: r.s30, s90: r.s90, last: r.last }));
  all(db, `SELECT l.product_id AS p, SUM(CASE WHEN r.day >= ? THEN l.q_m ELSE 0 END) AS s30, SUM(l.q_m) AS s90
    FROM return_lines l JOIN returns r ON r.id = l.return_id WHERE r.day >= ? GROUP BY l.product_id`, d30, d90)
    .forEach((r) => { const x = sold.get(r.p); if (x) { x.s30 -= r.s30; x.s90 -= r.s90; } });
  const lastEver = new Map(all(db, 'SELECT l.product_id AS p, MAX(s.day) AS d FROM sale_lines l JOIN sales s ON s.id = l.sale_id GROUP BY l.product_id').map((r) => [r.p, r.d as string]));
  const sup = new Map(all(db, `SELECT sp.product_id AS p, s.name FROM supplier_products sp JOIN suppliers s ON s.id = sp.supplier_id ORDER BY sp.last_day`).map((r) => [r.p, r.name as string]));

  return all(db, 'SELECT * FROM products WHERE active = 1').map((p) => {
    const x = sold.get(p.id) || { s30: 0, s90: 0, last: null };
    const age = Math.max(7, dayDiff(p.day, T) + 1);
    const s30 = fromM(Math.max(0, x.s30)), s90 = fromM(Math.max(0, x.s90));
    // recent month weighs more, the 90-day pace smooths out one-off big orders
    const perDay = 0.6 * (s30 / Math.min(30, age)) + 0.4 * (s90 / Math.min(90, age));
    const stock = fromM(p.stock_m), min = fromM(p.min_m);
    const daysLeft = perDay > 0 ? stock / perDay : null;
    const target = perDay * cover + min;
    let suggestQty = perDay > 0 ? Math.max(0, target - stock) : stock <= min ? Math.max(0, min * 2 - stock) : 0;
    suggestQty = suggestQty > 0 ? roundQty(suggestQty, p.unit) : 0;
    const last = lastEver.get(p.id) ?? null;
    const idle = dayDiff(last ?? p.day, T);
    const status: ProductInsight['status'] = stock <= 0 ? 'out' : stock <= min ? 'low' : daysLeft !== null && daysLeft <= 7 ? 'soon'
      : idle >= 60 && age >= 60 ? 'dead' : daysLeft !== null && daysLeft > 120 || (perDay === 0 && age >= 30) ? 'slow' : 'ok';
    return {
      id: p.id, name: p.name, sku: p.sku, cat: p.cat, unit: p.unit, stock, min, cost: p.cost, price: p.price, gst: p.gst,
      perDay: Math.round(perDay * 100) / 100, sold30: s30, sold90: s90, lastSold: last, daysLeft: daysLeft === null ? null : Math.round(daysLeft),
      suggestQty, status, value: Math.round(Math.max(0, stock) * p.cost), supplier: sup.get(p.id) ?? '',
    };
  });
}

export function alertsFor(items: ProductInsight[]): Alert[] {
  const order = { out: 0, low: 1, soon: 2 } as Record<string, number>;
  return items.filter((p) => p.status === 'out' || p.status === 'low' || p.status === 'soon')
    .sort((a, b) => order[a.status] - order[b.status] || b.perDay * b.price - a.perDay * a.price)
    .map((p) => ({
      id: p.status + ':' + p.id, kind: p.status as Alert['kind'], name: p.name, pid: p.id,
      text: p.status === 'out' ? `Sold out${p.perDay > 0 ? `. Usually sells ${+p.perDay.toFixed(1)} ${p.unit} a day` : ''}.`
        : p.status === 'low' ? `${p.stock} ${p.unit} left, below the minimum of ${p.min}.`
        : `${p.stock} ${p.unit} left, about ${p.daysLeft} ${p.daysLeft === 1 ? 'day' : 'days'} at the current pace.`,
    }));
}

export async function analyticsRoutes(app: FastifyInstance, { db, today, tz }: Deps) {
  app.get('/api/alerts', async (req) => {
    needOwner(req);
    const s = one(db, 'SELECT cover_days FROM settings WHERE id = 1');
    return alertsFor(productInsights(db, today(), s?.cover_days ?? 30));
  });

  app.get('/api/analytics', async (req): Promise<Analytics> => {
    needOwner(req);
    const T = today(), zone = tz();
    const set = one(db, 'SELECT cover_days FROM settings WHERE id = 1')!;
    const items = productInsights(db, T, set.cover_days);

    /* stock summary */
    const valueCost = items.reduce((a, p) => a + p.value, 0);
    const valueRetail = items.reduce((a, p) => a + Math.round(Math.max(0, p.stock) * p.price), 0);
    const dead = items.filter((p) => p.status === 'dead');
    const stock = {
      items: items.length, valueCost, valueRetail,
      low: items.filter((p) => p.status === 'low').length, out: items.filter((p) => p.status === 'out').length, soon: items.filter((p) => p.status === 'soon').length,
      deadValue: dead.reduce((a, p) => a + p.value, 0), deadItems: dead.length, slowItems: items.filter((p) => p.status === 'slow').length,
    };

    /* 12 months */
    const m0 = T.slice(0, 7);
    const monthKeys: string[] = [];
    { const [y, m] = m0.split('-').map(Number); for (let i = 11; i >= 0; i--) { const d = new Date(Date.UTC(y, m - 1 - i, 1)); monthKeys.push(d.toISOString().slice(0, 7)); } }
    const from12 = monthKeys[0] + '-01';
    const ms = new Map(monthKeys.map((k) => [k, { m: k, sales: 0, gp: 0, bills: 0 }]));
    all(db, `SELECT substr(day, 1, 7) AS m, SUM(total) AS t, SUM(taxable) AS tx, SUM(round) AS rd, COUNT(*) AS n FROM sales WHERE day >= ? GROUP BY m`, from12)
      .forEach((r) => { const x = ms.get(r.m); if (x) { x.sales += r.t; x.gp += r.tx + r.rd; x.bills = r.n; } });
    all(db, `SELECT substr(s.day, 1, 7) AS m, SUM(l.q_m * l.cost / 1000.0) AS c FROM sale_lines l JOIN sales s ON s.id = l.sale_id WHERE s.day >= ? GROUP BY m`, from12)
      .forEach((r) => { const x = ms.get(r.m); if (x) x.gp -= Math.round(r.c); });
    all(db, `SELECT substr(r.day, 1, 7) AS m, SUM(l.amt) AS amt, SUM(l.tx) AS tx, SUM(CASE WHEN l.restock THEN l.q_m * l.cost / 1000.0 ELSE 0 END) AS c FROM return_lines l JOIN returns r ON r.id = l.return_id WHERE r.day >= ? GROUP BY m`, from12)
      .forEach((r) => { const x = ms.get(r.m); if (x) { x.sales -= r.amt; x.gp -= r.tx - Math.round(r.c); } });
    const months = [...ms.values()];

    /* weekday and hour pattern, last 12 weeks */
    const d84 = addDays(T, -83);
    const daily = new Map<string, number>();
    const hours = new Array(24).fill(0);
    all(db, 'SELECT day, ts, total FROM sales WHERE day >= ? AND day < ?', d84, T).forEach((s) => {
      daily.set(s.day, (daily.get(s.day) || 0) + s.total);
      hours[hourOf(s.ts, zone)] += s.total;
    });
    const dowSum = new Array(7).fill(0), dowN = new Array(7).fill(0);
    for (let d = d84; d < T; d = addDays(d, 1)) { const w = new Date(d + 'T12:00:00Z').getUTCDay(); dowN[w]++; dowSum[w] += daily.get(d) || 0; }
    const dow = dowSum.map((s, d) => ({ d, avg: dowN[d] ? Math.round(s / dowN[d]) : 0 }));
    const openDays = Math.max(1, [...daily.keys()].length);
    const hoursOut = hours.map((s, h) => ({ h, avg: Math.round(s / openDays) })).filter((x, h) => x.avg > 0 || (h >= 8 && h <= 21));

    /* categories and movers: last 30 days against the 30 before */
    const d30 = addDays(T, -29), d60 = addDays(T, -59);
    const catNow = new Map<string, number>(), catBefore = new Map<string, number>();
    const prodNow = new Map<string, { n: string; now: number; before: number }>();
    all(db, `SELECT l.product_id AS p, l.name, COALESCE(pr.cat, 'Other') AS cat, s.day >= ? AS recent, SUM(l.net) AS v
      FROM sale_lines l JOIN sales s ON s.id = l.sale_id LEFT JOIN products pr ON pr.id = l.product_id WHERE s.day >= ? GROUP BY l.product_id, recent`, d30, d60)
      .forEach((r) => {
        (r.recent ? catNow : catBefore).set(r.cat, ((r.recent ? catNow : catBefore).get(r.cat) || 0) + r.v);
        const x = prodNow.get(r.p) || prodNow.set(r.p, { n: r.name, now: 0, before: 0 }).get(r.p)!;
        if (r.recent) x.now += r.v; else x.before += r.v;
      });
    const catValue = new Map<string, number>();
    items.forEach((p) => catValue.set(p.cat, (catValue.get(p.cat) || 0) + p.value));
    const cats = [...new Set([...catNow.keys(), ...catBefore.keys(), ...catValue.keys()])]
      .map((n) => ({ n, now: catNow.get(n) || 0, before: catBefore.get(n) || 0, value: catValue.get(n) || 0 }))
      .sort((a, b) => b.now - a.now);
    const movers = [...prodNow.entries()].map(([id, x]) => ({ id, ...x })).filter((x) => x.now + x.before >= 200000)
      .sort((a, b) => Math.abs(b.now - b.before) - Math.abs(a.now - a.before)).slice(0, 8);

    /* periods */
    const sumSales = (f: string, t: string) => {
      const s = one(db, 'SELECT COALESCE(SUM(total), 0) AS t, COUNT(*) AS n FROM sales WHERE day BETWEEN ? AND ?', f, t)!;
      const r = one(db, 'SELECT COALESCE(SUM(total), 0) AS t FROM returns WHERE day BETWEEN ? AND ?', f, t)!;
      return { net: s.t - r.t, bills: s.n as number };
    };
    const mStart = m0 + '-01';
    const dom = Number(T.slice(8));
    const lmStart = monthKeys[10] + '-01';
    const lmEnd = (() => { const [y, m] = monthKeys[10].split('-').map(Number); const last = new Date(Date.UTC(y, m, 0)).getUTCDate(); return monthKeys[10] + '-' + String(Math.min(dom, last)).padStart(2, '0'); })();
    const mst = stats(db, mStart, T, zone);
    const tdy = sumSales(T, T);
    const periods = {
      today: tdy.net, todayBills: tdy.bills, yesterday: sumSales(addDays(T, -1), addDays(T, -1)).net,
      week: sumSales(addDays(T, -6), T).net, lastWeek: sumSales(addDays(T, -13), addDays(T, -7)).net,
      month: mst.net, lastMonthSameDays: sumSales(lmStart, lmEnd).net, monthGp: mst.gp, monthExp: mst.exp,
    };

    /* price tips: thin margins, and costs that went up without a price change */
    const raised = new Map(all(db, `SELECT h.product_id AS p, h.old_cost, h.new_cost, h.day FROM price_history h
      WHERE h.new_cost > h.old_cost AND h.old_price = h.new_price AND h.ts = (SELECT MAX(ts) FROM price_history x WHERE x.product_id = h.product_id)`).map((r) => [r.p, r]));
    // suggestions keep each item's own margin: a cost rise moves the price by the same share;
    // a very thin margin is lifted to 12%. (The shop's target margin is only used for new products.)
    const priceTips = items.map((p) => {
      const margin = marginOf(p.price, p.cost, p.gst), r = raised.get(p.id);
      const suggested = r && r.old_cost > 0 ? tidyPrice(Math.round((p.price * p.cost) / r.old_cost))
        : margin < 10 ? tidyPrice(Math.round((p.cost / 0.88) * (1 + p.gst / 100))) : p.price;
      const why = r ? `Purchase cost went up from ${rupees(r.old_cost)} to ${rupees(r.new_cost)} on ${fmtDay(r.day)}, the price did not.` : margin < 10 ? `Margin is only ${margin.toFixed(1)}%.` : '';
      return { id: p.id, name: p.name, cost: p.cost, price: p.price, gst: p.gst, margin: Math.round(margin * 10) / 10, suggested, why, w: p.perDay * p.price };
    }).filter((t) => t.why && t.suggested > t.price).sort((a, b) => b.w - a.w).slice(0, 40).map(({ w: _w, ...t }) => t);

    /* plain-language suggestions */
    const ins: Insight[] = [];
    const wk = pct(periods.week, periods.lastWeek);
    if (periods.lastWeek) ins.push({ kind: wk >= 0 ? 'good' : 'warn', title: `Sales ${wk >= 0 ? 'up' : 'down'} ${Math.abs(wk).toFixed(0)}% this week`, text: `${rupees(periods.week)} in the last 7 days against ${rupees(periods.lastWeek)} the week before.` });
    if (periods.lastMonthSameDays && dom >= 5) {
      const mp = pct(periods.month, periods.lastMonthSameDays);
      ins.push({ kind: mp >= 0 ? 'good' : 'warn', title: `This month is ${mp >= 0 ? 'ahead of' : 'behind'} last month by ${Math.abs(mp).toFixed(0)}%`, text: `${rupees(periods.month)} so far against ${rupees(periods.lastMonthSameDays)} in the same days of last month.` });
    }
    const outSelling = items.filter((p) => p.status === 'out' && p.perDay > 0);
    if (outSelling.length) {
      const lost = outSelling.reduce((a, p) => a + p.perDay * p.price, 0);
      ins.push({ kind: 'bad', title: `${outSelling.length} selling ${outSelling.length === 1 ? 'item is' : 'items are'} out of stock`, text: `${outSelling.slice(0, 3).map((p) => p.name).join(', ')}${outSelling.length > 3 ? ' and more' : ''}. That is about ${rupees(lost)} of sales missed every day.`, link: '/inventory?f=out', action: 'See items' });
    }
    const soon = items.filter((p) => p.status === 'soon' || p.status === 'low');
    if (soon.length) ins.push({ kind: 'warn', title: `Order ${soon.length} ${soon.length === 1 ? 'item' : 'items'} this week`, text: `${soon.slice(0, 3).map((p) => p.name).join(', ')}${soon.length > 3 ? ' and more' : ''} will run short within 7 days at the current pace.`, link: '/inventory?f=reorder', action: 'Reorder list' });
    const busiest = [...dow].sort((a, b) => b.avg - a.avg)[0], avgDay = dow.reduce((a, d) => a + d.avg, 0) / 7;
    if (busiest && busiest.avg > avgDay * 1.15) ins.push({ kind: 'info', title: `${DAYS[busiest.d]} is your busiest day`, text: `Sales are about ${pct(busiest.avg, avgDay).toFixed(0)}% above an average day. Keep fast items stocked and an extra hand at the counter.` });
    const peak = [...hoursOut].sort((a, b) => b.avg - a.avg)[0];
    if (peak && peak.avg > 0) { const h = (x: number) => (x % 12 || 12) + (x < 12 ? ' am' : ' pm'); ins.push({ kind: 'info', title: `Rush hour: ${h(peak.h)} to ${h(peak.h + 1)}`, text: 'The most money comes in during this hour on an average day.' }); }
    const rising = cats.filter((c) => c.before >= 500000 && pct(c.now, c.before) >= 20).sort((a, b) => pct(b.now, b.before) - pct(a.now, a.before))[0];
    if (rising) ins.push({ kind: 'good', title: `${rising.n} is growing: up ${pct(rising.now, rising.before).toFixed(0)}%`, text: `Last 30 days against the 30 before. Keep more ${rising.n.toLowerCase()} stock so you do not run out.` });
    const falling = cats.filter((c) => c.before >= 500000 && pct(c.now, c.before) <= -20).sort((a, b) => pct(a.now, a.before) - pct(b.now, b.before))[0];
    if (falling) ins.push({ kind: 'warn', title: `${falling.n} sales fell ${Math.abs(pct(falling.now, falling.before)).toFixed(0)}%`, text: `Order less ${falling.n.toLowerCase()} until it picks up, or check prices against nearby shops.` });
    if (stock.deadValue > 0) ins.push({ kind: 'warn', title: `${rupees(stock.deadValue)} stuck in stock that is not selling`, text: `${stock.deadItems} ${stock.deadItems === 1 ? 'item has' : 'items have'} not sold in 60 days. A discount or a return to the supplier frees that money.`, link: '/inventory?f=dead', action: 'See items' });
    if (priceTips.length) ins.push({ kind: 'warn', title: `${priceTips.length} ${priceTips.length === 1 ? 'price needs' : 'prices need'} a look`, text: 'Costs went up or the margin is very thin. Suggested prices are ready.', link: '/prices?f=tips', action: 'Review prices' });
    if (dom >= 10 && periods.monthGp > 0 && periods.monthExp > periods.monthGp * 0.6) ins.push({ kind: 'bad', title: `Expenses are ${Math.round((periods.monthExp / periods.monthGp) * 100)}% of profit this month`, text: `${rupees(periods.monthExp)} spent against ${rupees(periods.monthGp)} gross profit. Check where it is going.`, link: '/expenses', action: 'Expenses' });
    // seasonality: what happened next month a year ago
    const [ty, tm] = m0.split('-').map(Number);
    const nextKey = new Date(Date.UTC(ty - 1, tm, 1)).toISOString().slice(0, 7), thisKeyLy = new Date(Date.UTC(ty - 1, tm - 1, 1)).toISOString().slice(0, 7);
    const lySales = (k: string) => one(db, `SELECT COALESCE(SUM(total), 0) AS t FROM sales WHERE substr(day, 1, 7) = ?`, k)!.t as number;
    const lyNext = lySales(nextKey), lyThis = lySales(thisKeyLy);
    if (lyNext > 0 && lyThis > 0 && Math.abs(pct(lyNext, lyThis)) >= 10) {
      const top = all(db, `SELECT COALESCE(pr.cat, 'Other') AS cat, SUM(l.net) AS v FROM sale_lines l JOIN sales s ON s.id = l.sale_id LEFT JOIN products pr ON pr.id = l.product_id WHERE substr(s.day, 1, 7) = ? GROUP BY cat ORDER BY v DESC LIMIT 2`, nextKey).map((r) => r.cat as string);
      const up = lyNext > lyThis, nm = MONTHS[(tm) % 12];
      ins.push({ kind: 'info', title: `Last year ${nm} was ${Math.abs(pct(lyNext, lyThis)).toFixed(0)}% ${up ? 'busier' : 'quieter'}`, text: up ? `Plan stock ahead: ${top.join(' and ')} sold the most in ${nm} last year.` : `Order a little less for ${nm}; demand dipped last year.` });
    }
    return { today: T, stock, products: items, months, dow, hours: hoursOut, cats, movers, insights: ins, priceTips, periods };
  });
}
