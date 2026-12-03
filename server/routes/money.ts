import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../app.ts';
import { type DB, all, one, run, uid, fromM, hourOf } from '../db.ts';
import { needOwner, HttpError } from '../auth.ts';
import { EXP_CATS } from '../../shared/calc.ts';
import type { Stats, Expense } from '../../shared/types.ts';

const date = z.string().regex(/^\d{4}-\d\d-\d\d$/);

/** Every figure for a date range (inclusive). Mirrors how the shop thinks about money:
 *  net sales include GST; gross profit = sales before GST - cost of goods sold (+ round-off); net profit = gross profit - expenses. */
export function stats(db: DB, from: string, to: string, tz: string): Stats {
  const sales = all(db, 'SELECT * FROM sales WHERE day BETWEEN ? AND ?', from, to);
  const sLines = all(db, 'SELECT l.*, s.day, p.cat FROM sale_lines l JOIN sales s ON s.id = l.sale_id LEFT JOIN products p ON p.id = l.product_id WHERE s.day BETWEEN ? AND ?', from, to);
  const rets = all(db, 'SELECT * FROM returns WHERE day BETWEEN ? AND ?', from, to);
  const rLines = all(db, 'SELECT l.*, r.day FROM return_lines l JOIN returns r ON r.id = l.return_id WHERE r.day BETWEEN ? AND ?', from, to);
  const exps = all(db, 'SELECT * FROM expenses WHERE deleted_at IS NULL AND day BETWEEN ? AND ?', from, to);
  const purchases = one(db, 'SELECT COALESCE(SUM(total), 0) AS t FROM stock_in WHERE day BETWEEN ? AND ?', from, to)!.t as number;
  // Pro khata: dues paid by customers in this period. They are money received, but not sales (the sale was counted when billed).
  const pays = all(db, `SELECT mode, COALESCE(SUM(-amount), 0) AS t FROM ledger WHERE kind = 'payment' AND day BETWEEN ? AND ? GROUP BY mode`, from, to);

  const o = {
    gross: 0, ret: 0, taxable: 0, tax: 0, cogs: 0, round: 0, disc: 0, exp: 0, refundCash: 0, cashExp: 0,
    byDay: {} as Stats['byDay'], byHour: {} as Record<number, number>, mode: { cash: 0, upi: 0, card: 0 },
    credit: 0, collected: { cash: 0, upi: 0, card: 0, bank: 0 },
  };
  for (const p of pays) if (p.mode in o.collected) o.collected[p.mode as keyof typeof o.collected] += p.t;
  const staff: Record<string, { id: string; name: string; bills: number; total: number }> = {};
  const prod: Record<string, { id: string; n: string; u: string; q: number; val: number; gp: number }> = {};
  const cat: Record<string, number> = {}, rate: Record<number, { g: number; tx: number; tax: number }> = {}, ecat: Record<string, number> = {};
  const day = (d: string) => (o.byDay[d] ||= { sales: 0, gp: 0, bills: 0, exp: 0 });
  const P = (l: any) => (prod[l.product_id] ||= { id: l.product_id, n: l.name, u: l.unit, q: 0, val: 0, gp: 0 });
  const R = (g: number) => (rate[g] ||= { g, tx: 0, tax: 0 });

  for (const s of sales) {
    o.gross += s.total; o.round += s.round; o.disc += s.disc; o.taxable += s.taxable; o.tax += s.tax;
    o.mode.cash += s.pay_cash; o.mode.upi += s.pay_upi; o.mode.card += s.pay_card; o.refundCash += s.refund; o.credit += s.pay_credit || 0;
    const st = (staff[s.staff_id] ||= { id: s.staff_id, name: s.staff_name, bills: 0, total: 0 }); st.bills++; st.total += s.total;
    const dd = day(s.day); dd.sales += s.total; dd.bills++;
    const h = hourOf(s.ts, tz); o.byHour[h] = (o.byHour[h] || 0) + s.total;
  }
  for (const l of sLines) {
    const cost = Math.round(fromM(l.q_m) * l.cost);
    o.cogs += cost; day(l.day).gp += l.tx - cost;
    const p = P(l); p.q += l.q_m; p.val += l.net; p.gp += l.tx - cost;
    const c = l.cat || 'Other'; cat[c] = (cat[c] || 0) + l.net;
    const r = R(l.gst); r.tx += l.tx; r.tax += l.net - l.tx;
  }
  for (const r of rets) {
    o.ret += r.total; o.round -= r.round; day(r.day).sales -= r.total;
    if (r.mode === 'cash') o.refundCash += r.total;
  }
  for (const l of rLines) {
    const cost = l.restock ? Math.round(fromM(l.q_m) * l.cost) : 0;
    o.taxable -= l.tx; o.tax -= l.amt - l.tx; o.cogs -= cost; day(l.day).gp -= l.tx - cost;
    const p = P(l); p.q -= l.q_m; p.val -= l.amt; p.gp -= l.tx - cost;
    const r = R(l.gst); r.tx -= l.tx; r.tax -= l.amt - l.tx;
  }
  for (const e of exps) {
    o.exp += e.amt; day(e.day).exp += e.amt; ecat[e.cat] = (ecat[e.cat] || 0) + e.amt;
    if (e.mode === 'cash') o.cashExp += e.amt;
  }
  const gp = o.taxable - o.cogs + o.round;
  return {
    from, to, ...o, net: o.gross - o.ret, gp, np: gp - o.exp, bills: sales.length, returns: rets.length, purchases,
    byStaff: Object.values(staff).sort((a, b) => b.total - a.total),
    byProd: Object.values(prod).map((p) => ({ ...p, q: fromM(p.q) })).sort((a, b) => b.val - a.val),
    byCat: Object.entries(cat).map(([n, v]) => ({ n, v })).sort((a, b) => b.v - a.v),
    byRate: Object.values(rate).sort((a, b) => a.g - b.g),
    expCat: Object.entries(ecat).map(([n, v]) => ({ n, v })).sort((a, b) => b.v - a.v),
  };
}

const csvCell = (v: unknown) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s) && Number.isNaN(Number(s))) s = "'" + s;   // stop spreadsheet formula injection
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const n2 = (p: number) => (p / 100).toFixed(2);
function sendCsv(reply: FastifyReply, name: string, rows: unknown[][]) {
  reply.header('Content-Type', 'text/csv; charset=utf-8');
  reply.header('Content-Disposition', `attachment; filename="${name}"`);
  reply.header('Cache-Control', 'no-store');
  return '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
}

export async function moneyRoutes(app: FastifyInstance, { db, bus, tz, today }: Deps) {
  app.get('/api/stats', async (req) => {
    needOwner(req);
    const f = z.object({ from: date, to: date }).parse(req.query);
    if (f.from > f.to) throw new HttpError(400, 'The start date is after the end date.');
    return stats(db, f.from, f.to, tz());
  });

  app.get('/api/expenses', async (req) => {
    needOwner(req);
    const f = z.object({ from: date, to: date, cat: z.string().max(40).default('') }).parse(req.query);
    const rows = all(db, `SELECT * FROM expenses WHERE deleted_at IS NULL AND day BETWEEN ? AND ? ${f.cat ? 'AND cat = ?' : ''} ORDER BY day DESC, ts DESC`, f.from, f.to, ...(f.cat ? [f.cat] : []));
    return rows.map((e): Expense => ({ id: e.id, d: e.day, ts: e.ts, cat: e.cat, amt: e.amt, note: e.note, mode: e.mode, byName: e.staff_name }));
  });

  app.post('/api/expenses', async (req) => {
    const c = needOwner(req);
    const b = z.object({
      d: date, cat: z.enum(EXP_CATS as [string, ...string[]]), amt: z.number().int().positive('Enter the amount in rupees.').max(1e11),
      note: z.string().trim().max(80).default(''), mode: z.enum(['cash', 'upi']),
    }).parse(req.body);
    if (b.d > today()) throw new HttpError(400, 'The date cannot be in the future.');
    run(db, 'INSERT INTO expenses (id, day, ts, cat, amt, note, mode, staff_id, staff_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', uid('e'), b.d, Date.now(), b.cat, b.amt, b.note, b.mode, c.me.id, c.me.name);
    bus.emit(['expenses']);
    return { ok: true };
  });

  // kept in the database with who deleted it, so the books can always be traced
  app.delete('/api/expenses/:id', async (req) => {
    const c = needOwner(req);
    const r = run(db, 'UPDATE expenses SET deleted_at = ?, deleted_by = ? WHERE id = ? AND deleted_at IS NULL', Date.now(), c.me.name, (req.params as any).id);
    if (!r.changes) throw new HttpError(404, 'That expense was already deleted.');
    bus.emit(['expenses']);
    return { ok: true };
  });

  app.get('/api/export/:kind', async (req, reply) => {
    needOwner(req);
    const kind = (req.params as any).kind as string, t = today();
    const q = z.object({ from: date.optional(), to: date.optional() }).parse(req.query);
    if (kind === 'products.csv') {
      const rows = all(db, 'SELECT * FROM products ORDER BY name COLLATE NOCASE');
      return sendCsv(reply, `products-${t}.csv`, [['Code', 'Product', 'Category', 'Unit', 'Rack', 'HSN', 'Cost', 'Price', 'GST %', 'In stock', 'Minimum', 'Status', 'Added on']]
        .concat(rows.map((p) => [p.sku, p.name, p.cat, p.unit, p.rack, p.hsn, n2(p.cost), n2(p.price), p.gst, fromM(p.stock_m), fromM(p.min_m),
          !p.active ? 'Hidden' : p.stock_m <= 0 ? 'Out of stock' : p.stock_m <= p.min_m ? 'Low stock' : 'In stock', p.day])));
    }
    if (kind === 'order-list.csv') {
      const rows = all(db, 'SELECT * FROM products WHERE active = 1 AND stock_m <= min_m ORDER BY name COLLATE NOCASE');
      return sendCsv(reply, `order-list-${t}.csv`, [['Code', 'Product', 'In stock', 'Minimum', 'Suggested order', 'Unit']]
        .concat(rows.map((p) => [p.sku, p.name, fromM(p.stock_m), fromM(p.min_m), fromM(Math.max(p.min_m, p.min_m * 2 - p.stock_m)), p.unit])));
    }
    if (kind === 'bills.csv') {
      const rows = all(db, `SELECT * FROM sales WHERE (? IS NULL OR day >= ?) AND (? IS NULL OR day <= ?) ORDER BY ts`, q.from ?? null, q.from ?? null, q.to ?? null, q.to ?? null);
      return sendCsv(reply, `bills-${q.from ?? 'all'}-to-${q.to ?? t}.csv`, [['Bill', 'Date', 'Time', 'Cashier', 'Customer', 'Customer GSTIN', 'Discount', 'Taxable', 'GST', 'Total', 'Cash', 'UPI', 'Card', 'Paid by', 'On credit']]
        .concat(rows.map((s) => [s.no, s.day, new Date(s.ts).toLocaleTimeString('en-IN', { timeZone: tz(), hour: '2-digit', minute: '2-digit' }), s.staff_name, s.cust_name, s.cust_gstin,
          n2(s.disc), n2(s.taxable), n2(s.tax), n2(s.total), n2(s.pay_cash), n2(s.pay_upi), n2(s.pay_card), s.pay_mode, n2(s.pay_credit || 0)])));
    }
    if (kind === 'report.csv') {
      if (!q.from || !q.to) throw new HttpError(400, 'Choose the dates for the report.');
      const st = stats(db, q.from, q.to, tz());
      return sendCsv(reply, `report-${q.from}-to-${q.to}.csv`, [
        ['Report', `${q.from} to ${q.to}`], ['Sales billed', n2(st.gross)], ['Returns', n2(st.ret)], ['Net sales incl GST', n2(st.net)],
        ['GST collected', n2(st.tax)], ['Sales before GST', n2(st.taxable + st.round)], ['Cost of goods sold', n2(st.cogs)], ['Gross profit', n2(st.gp)],
        ['Expenses', n2(st.exp)], ['Net profit', n2(st.np)], [],
        ['GST rate', 'Taxable value', 'CGST', 'SGST', 'Total GST'], ...st.byRate.map((r) => { const c = Math.floor(r.tax / 2); return [r.g + '%', n2(r.tx), n2(c), n2(r.tax - c), n2(r.tax)]; }), [],
        ['Product', 'Quantity', 'Sales', 'Gross profit'], ...st.byProd.map((p) => [p.n, p.q, n2(p.val), n2(p.gp)]),
      ]);
    }
    throw new HttpError(404, 'Unknown download.');
  });
}
