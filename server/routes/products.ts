import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../app.ts';
import { type DB, type Row, all, one, run, tx, uid, toM, fromM, addDays } from '../db.ts';
import { need, needOwner, HttpError } from '../auth.ts';
import { UNITS, GST_RATES } from '../../shared/calc.ts';
import type { Product, PriceChange } from '../../shared/types.ts';

export const productOut = (p: Row, owner: boolean, sups?: { id: string; name: string }[]): Product => ({
  id: p.id, sku: p.sku, name: p.name, cat: p.cat, unit: p.unit, price: p.price, gst: p.gst, hsn: p.hsn,
  min: fromM(p.min_m), rack: p.rack, stock: fromM(p.stock_m), active: !!p.active,
  ...(owner ? { cost: p.cost, d: p.day, byName: p.created_by, suppliers: sups ?? [] } : {}),
});

const money = (label: string) => z.number({ error: `Enter the ${label}.` }).int().min(0).max(1e11);
const qty = z.number().min(0).max(1e9);
export const productBody = z.object({
  sku: z.string().trim().min(1, 'Enter a code or barcode.').max(24),
  name: z.string().trim().min(1, 'Enter the product name.').max(80),
  cat: z.string().trim().min(1, 'Enter a category.').max(40),
  unit: z.enum(UNITS as [string, ...string[]]),
  cost: money('purchase cost'),
  price: money('selling price').refine((v) => v > 0, 'Enter the selling price in rupees.'),
  gst: z.number().refine((g) => GST_RATES.includes(g), 'Pick a GST rate.'),
  hsn: z.string().trim().max(10).default(''),
  min: qty,
  rack: z.string().trim().max(20).default(''),
  active: z.boolean().default(true),
  supplierIds: z.array(z.string().max(40)).max(20).optional(),
});
export type ProductInput = z.infer<typeof productBody> & { stock?: number };

/** Creates a product (and its opening stock movement). Runs inside the caller's transaction. */
export function insertProduct(db: DB, b: ProductInput, by: string, day: string) {
  const id = uid('p'), now = Date.now(), open = toM(b.stock ?? 0);
  run(db, `INSERT INTO products (id, sku, name, cat, unit, cost, price, gst, hsn, min_m, rack, stock_m, open_m, active, day, created_at, created_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, b.sku, b.name, b.cat, b.unit, b.cost, b.price, b.gst, b.hsn, toM(b.min), b.rack, open, open, b.active ? 1 : 0, day, now, by, now);
  if (open) run(db, `INSERT INTO moves (ts, day, product_id, name, unit, type, q_m, ref, staff_name) VALUES (?, ?, ?, ?, ?, 'Opening stock', ?, '', ?)`, now, day, id, b.name, b.unit, open, by);
  for (const s of b.supplierIds ?? []) run(db, 'INSERT OR IGNORE INTO supplier_products (supplier_id, product_id, last_cost) VALUES (?, ?, ?)', s, id, b.cost);
  return id;
}

/** A code no other product uses, from the product name: "Finolex Wire 1.5" -> "FIN-WIR-15". */
export function makeSku(db: DB, name: string) {
  const base = name.toUpperCase().replace(/[^A-Z0-9 ]/g, '').split(/\s+/).filter(Boolean).slice(0, 3).map((w) => (/\d/.test(w) ? w.replace(/\D/g, '').slice(0, 3) : w.slice(0, 3))).join('-').slice(0, 18) || 'ITEM';
  let sku = base, n = 1;
  while (one(db, 'SELECT 1 FROM products WHERE sku = ?', sku)) sku = `${base}-${++n}`;
  return sku;
}

export function logPrice(db: DB, pid: string, old: { price: number; cost: number }, now: { price: number; cost: number }, reason: string, by: string, day: string) {
  if (old.price === now.price && old.cost === now.cost) return;
  run(db, 'INSERT INTO price_history (product_id, ts, day, old_price, new_price, old_cost, new_cost, reason, staff_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    pid, Date.now(), day, old.price, now.price, old.cost, now.cost, reason, by);
}

export async function productRoutes(app: FastifyInstance, { db, bus, today }: Deps) {
  app.get('/api/products', async (req) => {
    const own = need(req).me.role === 'owner';
    const rows = all(db, `SELECT * FROM products ${own ? '' : 'WHERE active = 1'} ORDER BY name COLLATE NOCASE`);
    if (!own) return rows.map((p) => productOut(p, false));
    const links = new Map<string, { id: string; name: string }[]>();
    all(db, 'SELECT sp.product_id, s.id, s.name FROM supplier_products sp JOIN suppliers s ON s.id = sp.supplier_id ORDER BY sp.last_day DESC').forEach((r) => {
      (links.get(r.product_id) || links.set(r.product_id, []).get(r.product_id)!).push({ id: r.id, name: r.name });
    });
    return rows.map((p) => productOut(p, true, links.get(p.id)));
  });

  /** Fast-moving items for the empty bill screen: best sellers of the last 30 days, then the rest. */
  app.get('/api/products/quick', async (req) => {
    need(req);
    const from = addDays(today(), -29);
    return all(db, `SELECT l.product_id AS id FROM sale_lines l JOIN sales s ON s.id = l.sale_id WHERE s.day >= ? GROUP BY l.product_id ORDER BY COUNT(*) DESC LIMIT 60`, from).map((r) => r.id as string);
  });

  app.post('/api/products', async (req) => {
    const c = needOwner(req);
    const b = productBody.extend({ stock: qty.default(0) }).parse(req.body);
    const id = tx(db, () => insertProduct(db, b, c.me.name, today()));
    bus.emit(['products', 'stock']);
    return { id };
  });

  app.patch('/api/products/:id', async (req) => {
    const c = needOwner(req);
    const { id } = req.params as { id: string };
    const b = productBody.parse(req.body);
    tx(db, () => {
      const old = one(db, 'SELECT price, cost FROM products WHERE id = ?', id);
      if (!old) throw new HttpError(404, 'This product no longer exists.');
      run(db, `UPDATE products SET sku = ?, name = ?, cat = ?, unit = ?, cost = ?, price = ?, gst = ?, hsn = ?, min_m = ?, rack = ?, active = ?, updated_at = ? WHERE id = ?`,
        b.sku, b.name, b.cat, b.unit, b.cost, b.price, b.gst, b.hsn, toM(b.min), b.rack, b.active ? 1 : 0, Date.now(), id);
      logPrice(db, id, { price: old.price, cost: old.cost }, b, 'Edited product', c.me.name, today());
      if (b.supplierIds) {
        run(db, `DELETE FROM supplier_products WHERE product_id = ? AND supplier_id NOT IN (${b.supplierIds.map(() => '?').join(',') || "''"})`, id, ...b.supplierIds);
        for (const s of b.supplierIds) run(db, 'INSERT OR IGNORE INTO supplier_products (supplier_id, product_id, last_cost) VALUES (?, ?, ?)', s, id, b.cost);
      }
    });
    bus.emit(['products', 'suppliers']);
    return { ok: true };
  });

  /** Many price changes at once (the Prices page). Every change is kept in the price history. */
  app.post('/api/prices', async (req) => {
    const c = needOwner(req);
    const b = z.object({
      reason: z.string().trim().max(60).default('Price update'),
      changes: z.array(z.object({ id: z.string().min(1), price: z.number().int().positive('A price must be more than zero.').max(1e11), cost: z.number().int().min(0).max(1e11).optional() })).min(1, 'No price was changed.').max(5000),
    }).parse(req.body);
    const n = tx(db, () => {
      let n = 0;
      for (const ch of b.changes) {
        const p = one(db, 'SELECT price, cost FROM products WHERE id = ?', ch.id);
        if (!p) continue;
        const now = { price: ch.price, cost: ch.cost ?? p.cost };
        if (now.price === p.price && now.cost === p.cost) continue;
        run(db, 'UPDATE products SET price = ?, cost = ?, updated_at = ? WHERE id = ?', now.price, now.cost, Date.now(), ch.id);
        logPrice(db, ch.id, { price: p.price, cost: p.cost }, now, b.reason, c.me.name, today());
        n++;
      }
      return n;
    });
    if (n) bus.emit(['products']);
    return { changed: n };
  });

  app.get('/api/products/:id/prices', async (req) => {
    needOwner(req);
    return all(db, 'SELECT * FROM price_history WHERE product_id = ? ORDER BY ts DESC LIMIT 50', (req.params as any).id).map((r): PriceChange => ({
      ts: r.ts, d: r.day, oldPrice: r.old_price, newPrice: r.new_price, oldCost: r.old_cost, newCost: r.new_cost, reason: r.reason, by: r.staff_name,
    }));
  });

  /** Stock count correction: the owner says what is really on the shelf; the difference is logged. */
  app.post('/api/products/:id/adjust', async (req) => {
    const c = needOwner(req);
    const { id } = req.params as { id: string };
    const b = z.object({ q: qty, reason: z.enum(['Stock count correction', 'Damaged', 'Lost or stolen', 'Used in the shop']) }).parse(req.body);
    const diff = tx(db, () => {
      const p = one(db, 'SELECT name, unit, stock_m FROM products WHERE id = ?', id);
      if (!p) throw new HttpError(404, 'This product no longer exists.');
      const d = toM(b.q) - p.stock_m;
      if (!d) return 0;
      run(db, 'UPDATE products SET stock_m = ?, updated_at = ? WHERE id = ?', toM(b.q), Date.now(), id);
      run(db, `INSERT INTO moves (ts, day, product_id, name, unit, type, q_m, ref, staff_name) VALUES (?, ?, ?, ?, ?, 'Adjusted', ?, ?, ?)`, Date.now(), today(), id, p.name, p.unit, d, b.reason, c.me.name);
      return d;
    });
    if (diff) bus.emit(['products', 'stock']);
    return { diff: fromM(diff) };
  });
}
