import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../app.ts';
import { type DB, type Row, all, one, run, tx, uid, toM, fromM, nextNo, dayKey } from '../db.ts';
import { need, HttpError, type Ctx } from '../auth.ts';
import { calcBill, refundFor, sum, r3 } from '../../shared/calc.ts';
import type { Sale, SaleSummary, ReturnRec, ReturnLine } from '../../shared/types.ts';

const retSel = z.array(z.object({ i: z.number().int().min(0), q: z.number().positive().max(1e9), damaged: z.boolean().default(false) })).min(1).max(500);

const saleBody = z.object({
  lines: z.array(z.object({ pid: z.string().min(1).max(40), q: z.number().positive('Enter the quantity.').max(1e9), rate: z.number().int().positive('Enter the rate.').max(1e11) })).min(1, 'Add at least one item.').max(500),
  discType: z.enum(['amt', 'pct']),
  discVal: z.number().min(0).max(1e9),
  cust: z.object({ name: z.string().trim().max(40), phone: z.string().trim().max(14), gstin: z.string().trim().toUpperCase().max(15) }),
  pay: z.object({ mode: z.enum(['cash', 'upi', 'card', 'split']), cash: z.number().int().min(0), upi: z.number().int().min(0), card: z.number().int().min(0) }),
  exchange: z.object({ saleId: z.string().min(1), lines: retSel, reason: z.string().trim().max(60).default('') }).optional(),
});

/** What a return against a bill is worth, line by line. Throws if more is returned than was bought. */
function computeReturn(db: DB, saleId: string, sel: z.infer<typeof retSel>) {
  const sale = one(db, 'SELECT id, no FROM sales WHERE id = ?', saleId);
  if (!sale) throw new HttpError(404, 'That bill was not found.');
  const lines = all(db, 'SELECT * FROM sale_lines WHERE sale_id = ? ORDER BY i', saleId);
  const done = returnedFor(db, saleId);
  const out: (ReturnLine & { gst: number; cost: number })[] = [];
  for (const s of sel) {
    const l = lines.find((x) => x.i === s.i);
    if (!l) throw new HttpError(400, 'A returned item is not on that bill.');
    if (out.some((o) => o.i === s.i)) throw new HttpError(400, 'An item is listed twice in the return.');
    const d = done[s.i] || { q: 0, amt: 0 }, lq = fromM(l.q_m), avail = r3(lq - d.q), q = r3(s.q);
    if (q > avail) throw new HttpError(409, `Only ${avail} ${l.unit} of ${l.name} can still be returned.`);
    const amt = refundFor(l.net, lq, d.q, d.amt, q);
    out.push({ i: s.i, p: l.product_id, n: l.name, u: l.unit, q, amt, tx: Math.round((amt * 100) / (100 + l.gst)), restock: !s.damaged, gst: l.gst, cost: l.cost });
  }
  const sm = sum(out.map((l) => l.amt)), total = Math.round(sm / 100) * 100;
  return { sale, lines: out, total, round: total - sm };
}

export function returnedFor(db: DB, saleId: string) {
  const m: Record<number, { q: number; amt: number }> = {};
  all(db, `SELECT rl.i, SUM(rl.q_m) AS q, SUM(rl.amt) AS amt FROM return_lines rl JOIN returns r ON r.id = rl.return_id WHERE r.sale_id = ? GROUP BY rl.i`, saleId)
    .forEach((r) => { m[r.i] = { q: fromM(r.q), amt: r.amt }; });
  return m;
}

/** Writes a return and puts undamaged items back on the shelf. Runs inside the caller's transaction. */
function writeReturn(db: DB, c: Ctx, tz: string, r: ReturnType<typeof computeReturn>, mode: 'cash' | 'upi' | 'exchange', reason: string, ex?: { id: string; no: string }) {
  const id = uid('r'), no = nextNo(db, 'returns', 'RN'), ts = Date.now(), day = dayKey(ts, tz);
  run(db, `INSERT INTO returns (id, no, day, ts, staff_id, staff_name, sale_id, sale_no, round, total, mode, reason, ex_sale_id, ex_no) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, no, day, ts, c.me.id, c.me.name, r.sale.id, r.sale.no, r.round, r.total, mode, reason, ex?.id ?? null, ex?.no ?? null);
  for (const l of r.lines) {
    run(db, `INSERT INTO return_lines (return_id, i, product_id, name, unit, q_m, amt, tx, gst, cost, restock) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, l.i, l.p, l.n, l.u, toM(l.q), l.amt, l.tx, l.gst, l.cost, l.restock ? 1 : 0);
    if (l.restock) {
      run(db, 'UPDATE products SET stock_m = stock_m + ?, updated_at = ? WHERE id = ?', toM(l.q), ts, l.p);
      run(db, `INSERT INTO moves (ts, day, product_id, name, unit, type, q_m, ref, staff_name) VALUES (?, ?, ?, ?, ?, 'Returned', ?, ?, ?)`, ts, day, l.p, l.n, l.u, toM(l.q), `${no} for ${r.sale.no}`, c.me.name);
    }
  }
  return { id, no };
}

const payOf = (s: Row) => ({ mode: s.pay_mode, cash: s.pay_cash, upi: s.pay_upi, card: s.pay_card });

function returnRows(db: DB, where: string, ...p: any[]): ReturnRec[] {
  const rs = all(db, `SELECT * FROM returns ${where}`, ...p);
  if (!rs.length) return [];
  const lines = all(db, `SELECT * FROM return_lines WHERE return_id IN (${rs.map(() => '?').join(',')}) ORDER BY i`, ...rs.map((r) => r.id));
  return rs.map((r) => ({
    id: r.id, no: r.no, d: r.day, ts: r.ts, byName: r.staff_name, saleId: r.sale_id, saleNo: r.sale_no, round: r.round, total: r.total,
    mode: r.mode, reason: r.reason, exNo: r.ex_no,
    lines: lines.filter((l) => l.return_id === r.id).map((l) => ({ i: l.i, p: l.product_id, n: l.name, u: l.unit, q: fromM(l.q_m), amt: l.amt, tx: l.tx, restock: !!l.restock })),
  }));
}

export function loadSale(db: DB, id: string, owner: boolean): Sale | null {
  const s = one(db, 'SELECT * FROM sales WHERE id = ?', id);
  if (!s) return null;
  const lines = all(db, 'SELECT * FROM sale_lines WHERE sale_id = ? ORDER BY i', id);
  return {
    id: s.id, no: s.no, d: s.day, ts: s.ts, by: s.staff_id, byName: s.staff_name,
    lines: lines.map((l) => ({ i: l.i, p: l.product_id, n: l.name, u: l.unit, hsn: l.hsn, q: fromM(l.q_m), r: l.rate, g: l.gst, net: l.net, tx: l.tx, ...(owner ? { c: l.cost } : {}) })),
    sub: s.sub, disc: s.disc, round: s.round, total: s.total, taxable: s.taxable, tax: s.tax, pay: payOf(s), refund: s.refund,
    credit: s.credit_no ? { no: s.credit_no, amt: s.credit_amt } : null,
    cust: { name: s.cust_name, phone: s.cust_phone, gstin: s.cust_gstin },
    returns: returnRows(db, 'WHERE sale_id = ? ORDER BY ts', id),
    returned: returnedFor(db, id),
  };
}

const listQuery = z.object({
  from: z.string().regex(/^\d{4}-\d\d-\d\d$/).optional().or(z.literal('')),
  to: z.string().regex(/^\d{4}-\d\d-\d\d$/).optional().or(z.literal('')),
  q: z.string().max(60).optional().default(''),
  by: z.string().max(40).optional().default(''),
  mode: z.enum(['', 'cash', 'upi', 'card', 'split', 'exchange']).optional().default(''),
  limit: z.coerce.number().int().min(1).max(1000).optional().default(300),
});

export async function saleRoutes(app: FastifyInstance, { db, bus, tz }: Deps) {
  app.post('/api/sales', async (req) => {
    const c = need(req);
    const b = saleBody.parse(req.body);
    const zone = tz();
    const result = tx(db, () => {
      const prods = b.lines.map((l, i) => {
        const p = one(db, 'SELECT * FROM products WHERE id = ?', l.pid);
        if (!p) throw new HttpError(409, `Line ${i + 1} is a product that no longer exists. Remove it.`);
        return p;
      });
      // the same product on two lines must still fit in stock
      const want: Record<string, number> = {};
      b.lines.forEach((l, i) => { want[l.pid] = (want[l.pid] || 0) + toM(l.q); if (!prods[i].active) throw new HttpError(409, `${prods[i].name} is hidden from billing.`); });
      let ret: ReturnType<typeof computeReturn> | null = null;
      if (b.exchange) ret = computeReturn(db, b.exchange.saleId, b.exchange.lines);
      // items coming back in the exchange are on the shelf again before the new items leave it
      const back: Record<string, number> = {};
      ret?.lines.forEach((l) => { if (l.restock) back[l.p] = (back[l.p] || 0) + toM(l.q); });
      for (const p of prods) {
        const have = p.stock_m + (back[p.id] || 0);
        if (want[p.id] > have) throw new HttpError(409, `Only ${fromM(have)} ${p.unit} of ${p.name} in stock.`);
      }
      const k = calcBill(b.lines.map((l, i) => ({ q: r3(l.q), r: l.rate, g: prods[i].gst })), b.discType, b.discVal, ret?.total ?? 0);
      const due = k.payable;
      const pay = { mode: b.pay.mode as string, cash: 0, upi: 0, card: 0 };
      let refund = 0;
      if (due > 0) {
        if (b.pay.mode === 'split') {
          pay.cash = b.pay.cash; pay.upi = b.pay.upi; pay.card = b.pay.card;
          if (pay.cash + pay.upi + pay.card !== due) throw new HttpError(400, `The split amounts must add up to ₹${(due / 100).toFixed(2)}.`);
        } else (pay as any)[b.pay.mode] = due;
      } else { pay.mode = 'exchange'; refund = -due; }

      const id = uid('b'), ts = Date.now(), day = dayKey(ts, zone);
      const prefix = (one(db, 'SELECT prefix FROM settings WHERE id = 1')?.prefix as string) || 'INV';
      // returns get their number first so the bill can mention it
      let credit: { id: string; no: string } | null = null;
      const no = nextNo(db, 'sales', prefix);
      if (ret) credit = writeReturn(db, c, zone, ret, 'exchange', b.exchange!.reason, { id, no });
      run(db, `INSERT INTO sales (id, no, day, ts, staff_id, staff_name, sub, disc, round, total, taxable, tax, pay_mode, pay_cash, pay_upi, pay_card, refund, credit_no, credit_amt, cust_name, cust_phone, cust_gstin)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, no, day, ts, c.me.id, c.me.name, k.sub, k.disc, k.round, k.total, k.taxable, k.tax, pay.mode, pay.cash, pay.upi, pay.card, refund,
        credit?.no ?? null, ret?.total ?? 0, b.cust.name, b.cust.phone, b.cust.gstin);
      b.lines.forEach((l, i) => {
        const p = prods[i], q = toM(l.q);
        run(db, `INSERT INTO sale_lines (sale_id, i, product_id, name, unit, hsn, q_m, rate, gst, net, tx, cost) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id, i, p.id, p.name, p.unit, p.hsn, q, l.rate, p.gst, k.lines[i].net, k.lines[i].tx, p.cost);
        run(db, 'UPDATE products SET stock_m = stock_m - ?, updated_at = ? WHERE id = ?', q, ts, p.id);
        run(db, `INSERT INTO moves (ts, day, product_id, name, unit, type, q_m, ref, staff_name) VALUES (?, ?, ?, ?, ?, 'Sold', ?, ?, ?)`, ts, day, p.id, p.name, p.unit, -q, no, c.me.name);
      });
      // only items this bill pushed under their minimum (or to zero) are reported
      const before = new Map(prods.map((p) => [p.id, p.stock_m as number]));
      const low = all(db, `SELECT id, name, stock_m, min_m FROM products WHERE id IN (${prods.map(() => '?').join(',')}) AND stock_m <= min_m`, ...prods.map((p) => p.id))
        .filter((p) => before.get(p.id)! > p.min_m || (p.stock_m <= 0 && before.get(p.id)! > 0));
      return { id, low: low.map((p) => ({ name: p.name as string, out: p.stock_m <= 0 })) };
    });
    bus.emit(b.exchange ? ['sales', 'returns', 'products', 'stock'] : ['sales', 'products', 'stock']);
    if (result.low.length) {
      const out = result.low.filter((p) => p.out);
      bus.alertOwners({
        title: out.length ? `${out[0].name}${out.length > 1 ? ` and ${out.length - 1} more` : ''} sold out` : `${result.low[0].name}${result.low.length > 1 ? ` and ${result.low.length - 1} more` : ''} running low`,
        body: `After bill by ${c.me.name}. Open Inventory to reorder.`,
      });
    }
    return { sale: loadSale(db, result.id, c.me.role === 'owner'), low: result.low };
  });

  app.get('/api/sales', async (req) => {
    need(req);
    const f = listQuery.parse(req.query);
    const w: string[] = [], p: any[] = [];
    if (f.from) { w.push('s.day >= ?'); p.push(f.from); }
    if (f.to) { w.push('s.day <= ?'); p.push(f.to); }
    if (f.by) { w.push('s.staff_id = ?'); p.push(f.by); }
    if (f.mode) { w.push('s.pay_mode = ?'); p.push(f.mode); }
    if (f.q.trim()) {
      const q = '%' + f.q.trim().replace(/[%_]/g, '') + '%';
      w.push('(s.no LIKE ? OR s.cust_name LIKE ? OR s.cust_phone LIKE ? OR EXISTS (SELECT 1 FROM sale_lines x WHERE x.sale_id = s.id AND x.name LIKE ?))'); p.push(q, q, q, q);
    }
    const where = w.length ? 'WHERE ' + w.join(' AND ') : '';
    const agg = one(db, `SELECT COUNT(*) AS n, COALESCE(SUM(total), 0) AS t FROM sales s ${where}`, ...p)!;
    const rows = all(db, `SELECT s.*, (SELECT COUNT(*) FROM sale_lines x WHERE x.sale_id = s.id) AS items,
        (SELECT name FROM sale_lines x WHERE x.sale_id = s.id AND x.i = 0) AS first,
        EXISTS (SELECT 1 FROM returns r WHERE r.sale_id = s.id) AS has_ret
      FROM sales s ${where} ORDER BY s.ts DESC LIMIT ?`, ...p, f.limit);
    return {
      count: agg.n, total: agg.t,
      rows: rows.map((s): SaleSummary => ({ id: s.id, no: s.no, d: s.day, ts: s.ts, by: s.staff_id, byName: s.staff_name, total: s.total, pay: payOf(s), items: s.items, first: s.first, hasReturn: !!s.has_ret, isExchange: !!s.credit_no })),
    };
  });

  app.get('/api/sales/:id', async (req) => {
    const c = need(req);
    const s = loadSale(db, (req.params as any).id, c.me.role === 'owner');
    if (!s) throw new HttpError(404, 'That bill was not found.');
    return s;
  });

  app.get('/api/returns', async (req) => {
    need(req);
    const f = listQuery.parse(req.query);
    const w: string[] = [], p: any[] = [];
    if (f.from) { w.push('day >= ?'); p.push(f.from); }
    if (f.to) { w.push('day <= ?'); p.push(f.to); }
    if (f.by) { w.push('staff_id = ?'); p.push(f.by); }
    if (f.q.trim()) { const q = '%' + f.q.trim() + '%'; w.push('(no LIKE ? OR sale_no LIKE ?)'); p.push(q, q); }
    const where = w.length ? 'WHERE ' + w.join(' AND ') : '';
    const agg = one(db, `SELECT COUNT(*) AS n, COALESCE(SUM(total), 0) AS t FROM returns ${where}`, ...p)!;
    return { count: agg.n, total: agg.t, rows: returnRows(db, `${where} ORDER BY ts DESC LIMIT ?`, ...p, f.limit) };
  });

  app.post('/api/returns', async (req) => {
    const c = need(req);
    const b = z.object({ saleId: z.string().min(1), lines: retSel, reason: z.string().trim().max(60).default(''), mode: z.enum(['cash', 'upi']) }).parse(req.body);
    const zone = tz();
    const out = tx(db, () => {
      const r = computeReturn(db, b.saleId, b.lines);
      if (r.total <= 0) throw new HttpError(400, 'Choose what is being returned.');
      const w = writeReturn(db, c, zone, r, b.mode, b.reason);
      return { ...w, total: r.total, lines: r.lines.map(({ gst: _g, cost: _c, ...l }) => l) };
    });
    bus.emit(['returns', 'sales', 'products', 'stock']);
    return out;
  });
}
