import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../app.ts';
import { type DB, type Row, all, one, run, tx, uid, toM, fromM, nextNo, dayKey, addDays } from '../db.ts';
import { need, HttpError } from '../auth.ts';
import { calcBill, r3, normPhone } from '../../shared/calc.ts';
import type { Quote, QuoteSummary, QuoteStatus } from '../../shared/types.ts';

/* Pro: quotations. Priced with the same calcBill as a bill, so a quotation and the bill made from it agree.
   They never touch stock. A quotation becomes a bill through POST /api/sales with quoteId (see sales.ts). */

const idParam = z.object({ id: z.string().min(1).max(40) });
const date = z.string().regex(/^\d{4}-\d\d-\d\d$/);

const quoteBody = z.object({
  lines: z.array(z.object({ pid: z.string().min(1).max(40), q: z.number().positive('Enter the quantity.').max(1e9), rate: z.number().int().positive('Enter the rate.').max(1e11) })).min(1, 'Add at least one item.').max(500),
  discType: z.enum(['amt', 'pct']),
  discVal: z.number().min(0).max(1e9),
  cust: z.object({
    name: z.string().trim().min(1, 'Enter the customer’s name.').max(40, 'Keep the customer’s name under 40 letters.'),
    phone: z.string().trim().max(20).default('').transform((p, ctx) => (p === '' ? '' : normPhone(p) ?? (ctx.addIssue({ code: 'custom', message: 'Enter a 10-digit mobile number, or leave it empty.' }), z.NEVER))),
    gstin: z.string().trim().toUpperCase().max(15).default(''),
  }),
  customerId: z.string().min(1).max(40).optional(),
  validDays: z.number().int().min(1).max(365).default(15),
  note: z.string().trim().max(200).default(''),
});

const statusOf = (q: Row, today: string): QuoteStatus => (q.status === 'open' && q.valid_until < today ? 'expired' : q.status);

function summaries(db: DB, today: string, where: string, ...p: any[]): QuoteSummary[] {
  return all(db, `SELECT q.*, (SELECT COUNT(*) FROM quote_lines x WHERE x.quote_id = q.id) AS items,
      (SELECT name FROM quote_lines x WHERE x.quote_id = q.id AND x.i = 0) AS first,
      (SELECT no FROM sales s WHERE s.id = q.sale_id) AS sale_no
    FROM quotes q ${where}`, ...p).map((q) => ({
    id: q.id, no: q.no, d: q.day, ts: q.ts, validUntil: q.valid_until, byName: q.staff_name, total: q.total, items: q.items, first: q.first,
    cust: { name: q.cust_name, phone: q.cust_phone, gstin: q.cust_gstin }, customerId: q.customer_id, status: statusOf(q, today), saleId: q.sale_id ?? null, saleNo: q.sale_no ?? null,
  }));
}

function loadQuote(db: DB, id: string, today: string): Quote | null {
  const s = summaries(db, today, 'WHERE q.id = ?', id)[0];
  if (!s) return null;
  const q = one(db, 'SELECT * FROM quotes WHERE id = ?', id)!;
  const lines = all(db, 'SELECT * FROM quote_lines WHERE quote_id = ? ORDER BY i', id);
  const now: Quote['now'] = {};
  for (const l of lines) {
    const p = one(db, 'SELECT price, stock_m, active, gst FROM products WHERE id = ?', l.product_id);
    now[l.product_id] = p ? { price: p.price, stock: fromM(p.stock_m), active: !!p.active, gst: p.gst } : null;
  }
  return {
    ...s, sub: q.sub, disc: q.disc, round: q.round, taxable: q.taxable, tax: q.tax, discType: q.disc_type, discVal: q.disc_val, note: q.note, now,
    lines: lines.map((l) => ({ i: l.i, p: l.product_id, n: l.name, u: l.unit, hsn: l.hsn, q: fromM(l.q_m), r: l.rate, g: l.gst, net: l.net, tx: l.tx })),
  };
}

export async function quoteRoutes(app: FastifyInstance, { db, bus, tz, today, requireFeature, has }: Deps) {
  const gate = (req: FastifyRequest) => { const c = need(req); requireFeature('quotations'); return c; };

  app.post('/api/quotes', async (req) => {
    const c = gate(req);
    const b = quoteBody.parse(req.body);
    if (b.customerId && !has('khata')) throw new HttpError(403, 'Customer accounts are part of the Pro plan.');
    const zone = tz();
    const id = tx(db, () => {
      const prods = b.lines.map((l, i) => {
        const p = one(db, 'SELECT * FROM products WHERE id = ?', l.pid);
        if (!p) throw new HttpError(409, `Line ${i + 1} is a product that no longer exists. Remove it.`);
        if (!p.active) throw new HttpError(409, `${p.name} is hidden from billing.`);
        return p;
      });
      if (b.customerId && !one(db, 'SELECT id FROM customers WHERE id = ? AND active = 1', b.customerId)) throw new HttpError(404, 'That customer account was not found.');
      const k = calcBill(b.lines.map((l, i) => ({ q: r3(l.q), r: l.rate, g: prods[i].gst })), b.discType, b.discVal);
      const id = uid('q'), ts = Date.now(), day = dayKey(ts, zone), no = nextNo(db, 'quotes', 'QT');
      run(db, `INSERT INTO quotes (id, no, day, ts, valid_until, staff_id, staff_name, cust_name, cust_phone, cust_gstin, customer_id, disc_type, disc_val, sub, disc, round, total, taxable, tax, note, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')`,
        id, no, day, ts, addDays(day, b.validDays), c.me.id, c.me.name, b.cust.name, b.cust.phone, b.cust.gstin, b.customerId ?? '',
        b.discType, b.discVal, k.sub, k.disc, k.round, k.total, k.taxable, k.tax, b.note);
      b.lines.forEach((l, i) => {
        const p = prods[i];
        run(db, `INSERT INTO quote_lines (quote_id, i, product_id, name, unit, hsn, q_m, rate, gst, net, tx) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id, i, p.id, p.name, p.unit, p.hsn, toM(l.q), l.rate, p.gst, k.lines[i].net, k.lines[i].tx);
      });
      return id;
    });
    bus.emit(['quotes']);
    return loadQuote(db, id, today());
  });

  app.get('/api/quotes', async (req) => {
    gate(req);
    const f = z.object({
      q: z.string().max(60).default(''), status: z.enum(['', 'open', 'billed', 'expired', 'cancelled']).default(''),
      from: date.optional().or(z.literal('')), to: date.optional().or(z.literal('')),
      limit: z.coerce.number().int().min(1).max(1000).default(300),
    }).parse(req.query);
    const t = today(), w: string[] = [], p: any[] = [];
    if (f.from) { w.push('q.day >= ?'); p.push(f.from); }
    if (f.to) { w.push('q.day <= ?'); p.push(f.to); }
    if (f.status === 'open') { w.push(`q.status = 'open' AND q.valid_until >= ?`); p.push(t); }
    else if (f.status === 'expired') { w.push(`((q.status = 'open' AND q.valid_until < ?) OR q.status = 'expired')`); p.push(t); }
    else if (f.status) { w.push('q.status = ?'); p.push(f.status); }
    const s = f.q.trim().replace(/[%_]/g, '');
    if (s) { const like = '%' + s + '%'; w.push('(q.no LIKE ? OR q.cust_name LIKE ? OR q.cust_phone LIKE ?)'); p.push(like, like, like); }
    return summaries(db, t, `${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY q.ts DESC LIMIT ?`, ...p, f.limit);
  });

  app.get('/api/quotes/:id', async (req) => {
    gate(req);
    const q = loadQuote(db, idParam.parse(req.params).id, today());
    if (!q) throw new HttpError(404, 'That quotation was not found.');
    return q;
  });

  app.post('/api/quotes/:id/cancel', async (req) => {
    gate(req);
    const { id } = idParam.parse(req.params);
    const r = run(db, `UPDATE quotes SET status = 'cancelled' WHERE id = ? AND status = 'open'`, id);
    if (!r.changes) throw new HttpError(409, 'Only an open quotation can be cancelled.');
    bus.emit(['quotes']);
    return { ok: true };
  });
}
