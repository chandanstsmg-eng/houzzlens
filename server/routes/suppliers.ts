import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../app.ts';
import { type DB, type Row, all, one, run, tx, uid, fromM } from '../db.ts';
import { needOwner, HttpError } from '../auth.ts';
import type { Supplier, SupplierDetail } from '../../shared/types.ts';

const body = z.object({
  name: z.string().trim().min(1, 'Enter the supplier name.').max(60),
  contact: z.string().trim().max(40).default(''),
  phone: z.string().trim().max(20).default(''),
  phone2: z.string().trim().max(20).default(''),
  email: z.string().trim().max(80).refine((e) => !e || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e), 'Check the email address.').default(''),
  address: z.string().trim().max(200).default(''),
  gstin: z.string().trim().toUpperCase().refine((g) => !g || /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(g), 'The GSTIN should be 15 characters, like 29ABCDE1234F1Z5.').default(''),
  notes: z.string().trim().max(300).default(''),
  active: z.boolean().default(true),
  productIds: z.array(z.string().max(40)).max(5000).optional(),
});

function listRows(db: DB, where = '', ...p: any[]): Supplier[] {
  return all(db, `SELECT s.*,
      (SELECT COUNT(*) FROM supplier_products sp WHERE sp.supplier_id = s.id) AS products,
      (SELECT MAX(day) FROM stock_in g WHERE g.supplier_id = s.id) AS last_day,
      (SELECT COALESCE(SUM(total), 0) FROM stock_in g WHERE g.supplier_id = s.id) AS purchased,
      (SELECT COUNT(*) FROM stock_in g WHERE g.supplier_id = s.id) AS entries,
      (SELECT COUNT(*) FROM supplier_products sp JOIN products pr ON pr.id = sp.product_id WHERE sp.supplier_id = s.id AND pr.active = 1 AND pr.stock_m <= pr.min_m) AS low_items
    FROM suppliers s ${where} ORDER BY s.active DESC, s.name COLLATE NOCASE`, ...p).map((s: Row) => ({
    id: s.id, name: s.name, contact: s.contact, phone: s.phone, phone2: s.phone2, email: s.email, address: s.address, gstin: s.gstin, notes: s.notes,
    active: !!s.active, products: s.products, lastDay: s.last_day, purchased: s.purchased, entries: s.entries, lowItems: s.low_items,
  }));
}

export async function supplierRoutes(app: FastifyInstance, { db, bus }: Deps) {
  app.get('/api/suppliers', async (req) => { needOwner(req); return listRows(db); });

  app.get('/api/suppliers/:id', async (req): Promise<SupplierDetail> => {
    needOwner(req);
    const id = (req.params as any).id as string;
    const s = listRows(db, 'WHERE s.id = ?', id)[0];
    if (!s) throw new HttpError(404, 'That supplier was not found.');
    const items = all(db, `SELECT p.*, sp.last_cost, sp.last_day FROM supplier_products sp JOIN products p ON p.id = sp.product_id WHERE sp.supplier_id = ? ORDER BY p.name COLLATE NOCASE`, id)
      .map((p) => ({ id: p.id, name: p.name, sku: p.sku, unit: p.unit, lastCost: p.last_cost || p.cost, lastDay: p.last_day, stock: fromM(p.stock_m), min: fromM(p.min_m), price: p.price, active: !!p.active }));
    const purchases = all(db, `SELECT g.*, (SELECT COUNT(*) FROM stock_in_lines l WHERE l.stock_in_id = g.id) AS n FROM stock_in g WHERE g.supplier_id = ? ORDER BY g.day DESC, g.ts DESC LIMIT 100`, id)
      .map((g) => ({ id: g.id, no: g.no, d: g.day, inv: g.inv, total: g.total, lines: g.n }));
    return { ...s, items, purchases };
  });

  const save = (id: string | null, b: z.infer<typeof body>) => tx(db, () => {
    const clash = one(db, 'SELECT id FROM suppliers WHERE name = ? AND id <> ?', b.name, id ?? '');
    if (clash) throw new HttpError(409, 'There is already a supplier with this name.');
    const sid = id ?? uid('v');
    if (id) {
      const r = run(db, 'UPDATE suppliers SET name = ?, contact = ?, phone = ?, phone2 = ?, email = ?, address = ?, gstin = ?, notes = ?, active = ? WHERE id = ?',
        b.name, b.contact, b.phone, b.phone2, b.email, b.address, b.gstin, b.notes, b.active ? 1 : 0, id);
      if (!r.changes) throw new HttpError(404, 'That supplier was not found.');
      run(db, 'UPDATE stock_in SET supplier = ? WHERE supplier_id = ?', b.name, id);
    } else {
      run(db, 'INSERT INTO suppliers (id, name, contact, phone, phone2, email, address, gstin, notes, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        sid, b.name, b.contact, b.phone, b.phone2, b.email, b.address, b.gstin, b.notes, b.active ? 1 : 0, Date.now());
    }
    if (b.productIds) {
      const keep = new Set(b.productIds);
      all(db, 'SELECT product_id FROM supplier_products WHERE supplier_id = ?', sid).forEach((r) => { if (!keep.has(r.product_id)) run(db, 'DELETE FROM supplier_products WHERE supplier_id = ? AND product_id = ?', sid, r.product_id); });
      for (const pid of keep) run(db, 'INSERT OR IGNORE INTO supplier_products (supplier_id, product_id, last_cost) SELECT ?, id, cost FROM products WHERE id = ?', sid, pid);
    }
    return sid;
  });

  app.post('/api/suppliers', async (req) => {
    needOwner(req);
    const id = save(null, body.parse(req.body));
    bus.emit(['suppliers', 'products']);
    return { id };
  });

  app.put('/api/suppliers/:id', async (req) => {
    needOwner(req);
    save((req.params as any).id, body.parse(req.body));
    bus.emit(['suppliers', 'products', 'stock']);
    return { ok: true };
  });
}
