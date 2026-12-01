import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../app.ts';
import { type DB, all, one, run, tx, uid, toM, fromM, nextNo, dayKey } from '../db.ts';
import { needOwner, HttpError, type Ctx } from '../auth.ts';
import { sum } from '../../shared/calc.ts';
import type { StockIn, Move } from '../../shared/types.ts';

const date = z.string().regex(/^\d{4}-\d\d-\d\d$/);
const opt = date.optional().or(z.literal(''));

export interface ReceiveInput { supplier: string; inv: string; date: string; src: 'manual' | 'invoice'; updCost: boolean; lines: { pid: string; q: number; cost: number }[] }

/** Adds received goods to stock in one transaction. Same product on two lines is merged. */
export function receiveStock(db: DB, c: Ctx, tz: string, today: string, o: ReceiveInput) {
  if (o.date > today) throw new HttpError(400, 'The received date cannot be in the future.');
  return tx(db, () => {
    const merged = new Map<string, { pid: string; q: number; cost: number }>();
    for (const l of o.lines) {
      const m = merged.get(l.pid);
      if (m) { m.q += toM(l.q); if (l.cost) m.cost = l.cost; } else merged.set(l.pid, { pid: l.pid, q: toM(l.q), cost: l.cost });
    }
    const id = uid('g'), ts = Date.now(), no = nextNo(db, 'stockin', 'GRN');
    const lines = [...merged.values()].map((l) => {
      const p = one(db, 'SELECT id, name, unit, cost FROM products WHERE id = ?', l.pid);
      if (!p) throw new HttpError(409, 'A product on this list no longer exists. Remove it and try again.');
      return { ...l, name: p.name as string, unit: p.unit as string, cost: l.cost > 0 ? l.cost : (p.cost as number), oldCost: p.cost as number };
    });
    const total = sum(lines.map((l) => Math.round((l.q / 1000) * l.cost)));
    // backdated entries keep their day; the time is when it was entered
    run(db, `INSERT INTO stock_in (id, no, day, ts, supplier, inv, total, src, staff_id, staff_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, no, o.date, ts, o.supplier.trim(), o.inv.trim(), total, o.src, c.me.id, c.me.name);
    lines.forEach((l, i) => {
      run(db, `INSERT INTO stock_in_lines (stock_in_id, i, product_id, name, unit, q_m, cost) VALUES (?, ?, ?, ?, ?, ?, ?)`, id, i, l.pid, l.name, l.unit, l.q, l.cost);
      run(db, `UPDATE products SET stock_m = stock_m + ?, cost = CASE WHEN ? THEN ? ELSE cost END, updated_at = ? WHERE id = ?`, l.q, o.updCost && l.cost > 0 ? 1 : 0, l.cost, ts, l.pid);
      run(db, `INSERT INTO moves (ts, day, product_id, name, unit, type, q_m, ref, staff_name) VALUES (?, ?, ?, ?, ?, 'Received', ?, ?, ?)`,
        ts, dayKey(ts, tz), l.pid, l.name, l.unit, l.q, no + (o.supplier.trim() ? ' · ' + o.supplier.trim() : ''), c.me.name);
    });
    return { id, no, count: lines.length };
  });
}

export const receiveBody = z.object({
  supplier: z.string().trim().max(60).default(''),
  inv: z.string().trim().max(30).default(''),
  date,
  src: z.enum(['manual', 'invoice']).default('manual'),
  updCost: z.boolean().default(true),
  lines: z.array(z.object({ pid: z.string().min(1), q: z.number().positive('Enter the quantity received for every line.').max(1e9), cost: z.number().int().min(0).max(1e11) })).min(1, 'Add at least one product.').max(500),
});

export async function stockRoutes(app: FastifyInstance, { db, bus, tz, today }: Deps) {
  app.post('/api/stock-in', async (req) => {
    const c = needOwner(req);
    const b = receiveBody.parse(req.body);
    const r = receiveStock(db, c, tz(), today(), b);
    bus.emit(['stock', 'products']);
    return r;
  });

  app.get('/api/stock-in', async (req) => {
    needOwner(req);
    const f = z.object({ from: opt, to: opt, supplier: z.string().max(60).default(''), q: z.string().max(60).default('') }).parse(req.query);
    const w: string[] = [], p: any[] = [];
    if (f.from) { w.push('g.day >= ?'); p.push(f.from); }
    if (f.to) { w.push('g.day <= ?'); p.push(f.to); }
    if (f.supplier) { w.push('g.supplier = ?'); p.push(f.supplier); }
    if (f.q.trim()) {
      const q = '%' + f.q.trim() + '%';
      w.push('(g.no LIKE ? OR g.inv LIKE ? OR EXISTS (SELECT 1 FROM stock_in_lines l WHERE l.stock_in_id = g.id AND l.name LIKE ?))'); p.push(q, q, q);
    }
    const rows = all(db, `SELECT * FROM stock_in g ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY g.day DESC, g.ts DESC LIMIT 500`, ...p);
    const lines = rows.length ? all(db, `SELECT * FROM stock_in_lines WHERE stock_in_id IN (${rows.map(() => '?').join(',')}) ORDER BY i`, ...rows.map((r) => r.id)) : [];
    return rows.map((g): StockIn => ({
      id: g.id, no: g.no, d: g.day, ts: g.ts, supplier: g.supplier, inv: g.inv, total: g.total, src: g.src, byName: g.staff_name,
      lines: lines.filter((l) => l.stock_in_id === g.id).map((l) => ({ p: l.product_id, n: l.name, u: l.unit, q: fromM(l.q_m), c: l.cost })),
    }));
  });

  app.get('/api/suppliers', async (req) => {
    needOwner(req);
    return all(db, `SELECT DISTINCT supplier FROM stock_in WHERE supplier <> '' ORDER BY supplier COLLATE NOCASE`).map((r) => r.supplier as string);
  });

  /** When and from whom each product was last received (for the low-stock list). */
  app.get('/api/stock/last-received', async (req) => {
    needOwner(req);
    const rows = all(db, `SELECT l.product_id AS p, g.day AS d, g.supplier AS s FROM stock_in_lines l JOIN stock_in g ON g.id = l.stock_in_id
      WHERE g.ts = (SELECT MAX(g2.ts) FROM stock_in_lines l2 JOIN stock_in g2 ON g2.id = l2.stock_in_id WHERE l2.product_id = l.product_id)`);
    const m: Record<string, { d: string; supplier: string }> = {};
    rows.forEach((r) => { m[r.p] = { d: r.d, supplier: r.s }; });
    return m;
  });

  app.get('/api/moves', async (req) => {
    needOwner(req);
    const f = z.object({ from: opt, to: opt, type: z.string().max(20).default(''), q: z.string().max(60).default(''), pid: z.string().max(40).default(''), limit: z.coerce.number().int().min(1).max(1000).default(300) }).parse(req.query);
    const w: string[] = [], p: any[] = [];
    if (f.from) { w.push('day >= ?'); p.push(f.from); }
    if (f.to) { w.push('day <= ?'); p.push(f.to); }
    if (f.type) { w.push('type = ?'); p.push(f.type); }
    if (f.pid) { w.push('product_id = ?'); p.push(f.pid); }
    if (f.q.trim()) { const q = '%' + f.q.trim() + '%'; w.push('(name LIKE ? OR ref LIKE ?)'); p.push(q, q); }
    const where = w.length ? 'WHERE ' + w.join(' AND ') : '';
    const agg = one(db, `SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN q_m > 0 THEN q_m END), 0) AS inn, COALESCE(SUM(CASE WHEN q_m < 0 THEN -q_m END), 0) AS outt FROM moves ${where}`, ...p)!;
    const rows = all(db, `SELECT * FROM moves ${where} ORDER BY ts DESC, id DESC LIMIT ?`, ...p, f.limit);
    return {
      count: agg.n, unitsIn: fromM(agg.inn), unitsOut: fromM(agg.outt),
      rows: rows.map((m): Move => ({ ts: m.ts, p: m.product_id, n: m.name, u: m.unit, type: m.type, q: fromM(m.q_m), ref: m.ref, by: m.staff_name })),
    };
  });
}
