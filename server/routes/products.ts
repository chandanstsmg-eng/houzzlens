import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../app.ts';
import { type Row, all, one, run, tx, uid, toM, fromM, addDays } from '../db.ts';
import { need, needOwner, HttpError } from '../auth.ts';
import { UNITS, GST_RATES } from '../../shared/calc.ts';
import type { Product } from '../../shared/types.ts';

export const productOut = (p: Row, owner: boolean): Product => ({
  id: p.id, sku: p.sku, name: p.name, cat: p.cat, unit: p.unit, price: p.price, gst: p.gst, hsn: p.hsn,
  min: fromM(p.min_m), rack: p.rack, stock: fromM(p.stock_m), active: !!p.active,
  ...(owner ? { cost: p.cost, d: p.day, byName: p.created_by } : {}),
});

const money = (label: string) => z.number({ error: `Enter the ${label}.` }).int().min(0).max(1e11);
const qty = z.number().min(0).max(1e9);
const productBody = z.object({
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
});

export async function productRoutes(app: FastifyInstance, { db, bus, today }: Deps) {
  app.get('/api/products', async (req) => {
    const own = need(req).me.role === 'owner';
    return all(db, `SELECT * FROM products ${own ? '' : 'WHERE active = 1'} ORDER BY name COLLATE NOCASE`).map((p) => productOut(p, own));
  });

  /** Fast-moving items for the empty bill screen: best sellers of the last 30 days, then the rest. */
  app.get('/api/products/quick', async (req) => {
    need(req);
    const from = addDays(today(), -29);
    const top = all(db, `SELECT l.product_id AS id, SUM(l.q_m) AS q FROM sale_lines l JOIN sales s ON s.id = l.sale_id
      WHERE s.day >= ? GROUP BY l.product_id ORDER BY q DESC LIMIT 40`, from).map((r) => r.id as string);
    const prods = all(db, 'SELECT * FROM products WHERE active = 1 AND stock_m > 0 ORDER BY name COLLATE NOCASE');
    const byId = new Map(prods.map((p) => [p.id, p]));
    const ids = top.filter((id) => byId.has(id)).concat(prods.map((p) => p.id).filter((id) => !top.includes(id)));
    return ids.slice(0, 12).map((id) => productOut(byId.get(id)!, false));
  });

  app.post('/api/products', async (req) => {
    const c = needOwner(req);
    const b = productBody.extend({ stock: qty.default(0) }).parse(req.body);
    const id = uid('p'), now = Date.now(), d = today(), open = toM(b.stock);
    tx(db, () => {
      run(db, `INSERT INTO products (id, sku, name, cat, unit, cost, price, gst, hsn, min_m, rack, stock_m, open_m, active, day, created_at, created_by, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, b.sku, b.name, b.cat, b.unit, b.cost, b.price, b.gst, b.hsn, toM(b.min), b.rack, open, open, b.active ? 1 : 0, d, now, c.me.name, now);
      if (open) run(db, `INSERT INTO moves (ts, day, product_id, name, unit, type, q_m, ref, staff_name) VALUES (?, ?, ?, ?, ?, 'Opening stock', ?, '', ?)`, now, d, id, b.name, b.unit, open, c.me.name);
    });
    bus.emit(['products', 'stock']);
    return { id };
  });

  app.patch('/api/products/:id', async (req) => {
    needOwner(req);
    const { id } = req.params as { id: string };
    const b = productBody.parse(req.body);
    const r = run(db, `UPDATE products SET sku = ?, name = ?, cat = ?, unit = ?, cost = ?, price = ?, gst = ?, hsn = ?, min_m = ?, rack = ?, active = ?, updated_at = ? WHERE id = ?`,
      b.sku, b.name, b.cat, b.unit, b.cost, b.price, b.gst, b.hsn, toM(b.min), b.rack, b.active ? 1 : 0, Date.now(), id);
    if (!r.changes) throw new HttpError(404, 'This product no longer exists.');
    bus.emit(['products']);
    return { ok: true };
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
