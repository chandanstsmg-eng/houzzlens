import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../app.ts';
import { type DB, type Row, all, one, run, tx, uid, nextNo, dayKey } from '../db.ts';
import { need, needOwner, HttpError } from '../auth.ts';
import { normPhone } from '../../shared/calc.ts';
import { sendWhatsApp } from '../whatsapp.ts';
import { balanceOf } from './sales.ts';
import type { Customer, LedgerRow, Statement } from '../../shared/types.ts';

/* Pro: customer credit (khata). Every change to what a customer owes is a ledger row; the balance is their sum.
   Cashiers sell on credit (within the limit) and take payments; only the owner changes limits, adjusts or removes. */

const date = z.string().regex(/^\d{4}-\d\d-\d\d$/);
const idParam = z.object({ id: z.string().min(1).max(40) });
const paise = z.number().int().max(1e11);

const custBody = z.object({
  name: z.string().trim().min(1, 'Enter the customer’s name.').max(60),
  phone: z.string().trim().max(20).default('').transform((p, ctx) => (p === '' ? '' : normPhone(p) ?? (ctx.addIssue({ code: 'custom', message: 'Enter a 10-digit mobile number, or leave it empty.' }), z.NEVER))),
  gstin: z.string().trim().toUpperCase().refine((g) => !g || /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(g), 'The GSTIN should be 15 characters, like 29ABCDE1234F1Z5.').default(''),
  address: z.string().trim().max(200).default(''),
  notes: z.string().trim().max(300).default(''),
  limit: paise.min(0).optional(),
  active: z.boolean().optional(),
});

const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
export const rupees = (p: number) => '₹' + (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function listRows(db: DB, today: string, where = '', ...p: any[]): Customer[] {
  return all(db, `SELECT c.*,
      (SELECT COALESCE(SUM(amount), 0) FROM ledger l WHERE l.customer_id = c.id) AS bal,
      (SELECT MAX(day) FROM ledger l WHERE l.customer_id = c.id AND l.kind = 'payment') AS last_pay,
      (SELECT MIN(day) FROM ledger l WHERE l.customer_id = c.id AND l.kind = 'sale') AS first_sale
    FROM customers c ${where} ORDER BY c.active DESC, bal DESC, c.name COLLATE NOCASE`, ...p).map((c: Row) => {
    const since = c.last_pay || c.first_sale;
    return {
      id: c.id, name: c.name, phone: c.phone, gstin: c.gstin, address: c.address, notes: c.notes, limit: c.credit_limit, active: !!c.active,
      balance: c.bal, lastPay: c.last_pay ?? null, ageDays: c.bal > 0 && since ? Math.max(0, daysBetween(since, today)) : null,
    };
  });
}

export async function customerRoutes(app: FastifyInstance, deps: Deps) {
  const { db, bus, tz, today, requireFeature } = deps;
  /** every endpoint here: signed in, and the plan has khata */
  const gate = (req: FastifyRequest) => { const c = need(req); requireFeature('khata'); return c; };
  const find = (id: string) => {
    const c = listRows(db, today(), 'WHERE c.id = ?', id)[0];
    if (!c) throw new HttpError(404, 'That customer was not found.');
    return c;
  };
  const phoneClash = (phone: string, id: string) => {
    if (phone && one(db, 'SELECT id FROM customers WHERE phone = ? AND id <> ?', phone, id)) throw new HttpError(409, 'Another customer already has this mobile number.');
  };

  app.get('/api/customers', async (req) => {
    gate(req);
    const f = z.object({ q: z.string().max(60).default(''), all: z.enum(['0', '1']).default('0') }).parse(req.query);
    const w: string[] = [], p: any[] = [];
    if (f.all !== '1') w.push('c.active = 1');
    const q = f.q.trim().replace(/[%_]/g, '');
    const digits = q.replace(/\D/g, '');
    if (q && digits) { w.push('(c.name LIKE ? OR c.phone LIKE ?)'); p.push('%' + q + '%', '%' + digits + '%'); }
    else if (q) { w.push('c.name LIKE ?'); p.push('%' + q + '%'); }
    return listRows(db, today(), w.length ? 'WHERE ' + w.join(' AND ') : '', ...p);
  });

  app.get('/api/customers/:id', async (req) => { gate(req); return find(idParam.parse(req.params).id); });

  app.post('/api/customers', async (req) => {
    const c = gate(req);
    const b = custBody.parse(req.body);
    if (b.limit && c.me.role !== 'owner') throw new HttpError(403, 'Only the owner can set a credit limit.');
    const id = uid('c');
    tx(db, () => {
      phoneClash(b.phone, '');
      run(db, 'INSERT INTO customers (id, name, phone, gstin, address, notes, credit_limit, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)',
        id, b.name, b.phone, b.gstin, b.address, b.notes, b.limit ?? 0, Date.now());
    });
    bus.emit(['customers']);
    return find(id);
  });

  app.put('/api/customers/:id', async (req) => {
    const c = gate(req);
    const { id } = idParam.parse(req.params);
    const b = custBody.parse(req.body);
    tx(db, () => {
      const cur = one(db, 'SELECT * FROM customers WHERE id = ?', id);
      if (!cur) throw new HttpError(404, 'That customer was not found.');
      const limit = b.limit ?? cur.credit_limit, active = b.active === undefined ? !!cur.active : b.active;
      if (c.me.role !== 'owner' && (limit !== cur.credit_limit || active !== !!cur.active)) throw new HttpError(403, 'Only the owner can change the credit limit or remove a customer.');
      if (!active && cur.active && balanceOf(db, id) !== 0) throw new HttpError(409, 'Settle the balance before removing this customer.');
      phoneClash(b.phone, id);
      run(db, 'UPDATE customers SET name = ?, phone = ?, gstin = ?, address = ?, notes = ?, credit_limit = ?, active = ? WHERE id = ?',
        b.name, b.phone, b.gstin, b.address, b.notes, limit, active ? 1 : 0, id);
    });
    bus.emit(['customers']);
    return find(id);
  });

  // kept with its history (bills and the ledger point at it); it just stops being offered
  app.delete('/api/customers/:id', async (req) => {
    needOwner(req); requireFeature('khata');
    const { id } = idParam.parse(req.params);
    tx(db, () => {
      if (!one(db, 'SELECT id FROM customers WHERE id = ?', id)) throw new HttpError(404, 'That customer was not found.');
      if (balanceOf(db, id) !== 0) throw new HttpError(409, 'Settle the balance before removing this customer.');
      run(db, 'UPDATE customers SET active = 0 WHERE id = ?', id);
    });
    bus.emit(['customers']);
    return { ok: true };
  });

  app.get('/api/customers/:id/statement', async (req): Promise<Statement> => {
    gate(req);
    const { id } = idParam.parse(req.params);
    const f = z.object({ from: date.optional().or(z.literal('')), to: date.optional().or(z.literal('')) }).parse(req.query);
    const customer = find(id);
    const from = f.from || '0000-01-01', to = f.to || '9999-12-31';
    if (from > to) throw new HttpError(400, 'The start date is after the end date.');
    const opening = one(db, 'SELECT COALESCE(SUM(amount), 0) AS b FROM ledger WHERE customer_id = ? AND day < ?', id, from)!.b as number;
    let bal = opening;
    const rows = all(db, 'SELECT * FROM ledger WHERE customer_id = ? AND day BETWEEN ? AND ? ORDER BY day, id', id, from, to).map((l): LedgerRow => {
      bal += l.amount;
      return { id: l.id, ts: l.ts, d: l.day, kind: l.kind, amount: l.amount, balance: bal, saleId: l.sale_id, ref: l.ref, mode: l.mode, note: l.note, byName: l.staff_name };
    });
    return { customer, from: f.from || '', to: f.to || '', opening, closing: bal, rows };
  });

  app.post('/api/customers/:id/payments', async (req) => {
    const c = gate(req);
    const { id } = idParam.parse(req.params);
    const b = z.object({
      amount: paise.positive('Enter the amount received.'),
      mode: z.enum(['cash', 'upi', 'card', 'bank']),
      note: z.string().trim().max(80).default(''),
    }).parse(req.body);
    const zone = tz();
    const out = tx(db, () => {
      const cu = one(db, 'SELECT id FROM customers WHERE id = ?', id);
      if (!cu) throw new HttpError(404, 'That customer was not found.');
      const owes = balanceOf(db, id);
      if (owes <= 0) throw new HttpError(409, 'Nothing is due from this customer.');
      // guards against a mistyped extra zero; an advance is recorded by the owner as an adjustment
      if (b.amount > owes) throw new HttpError(409, `That is more than the ${rupees(owes)} due.`);
      const ts = Date.now(), ref = nextNo(db, 'payments', 'PAY');
      run(db, `INSERT INTO ledger (customer_id, ts, day, kind, amount, sale_id, ref, mode, note, staff_id, staff_name) VALUES (?, ?, ?, 'payment', ?, NULL, ?, ?, ?, ?, ?)`,
        id, ts, dayKey(ts, zone), -b.amount, ref, b.mode, b.note, c.me.id, c.me.name);
      return { ref, balance: owes - b.amount };
    });
    bus.emit(['customers', 'sales']);   // 'sales' refreshes the day's money figures on every counter
    return out;
  });

  app.post('/api/customers/:id/adjust', async (req) => {
    const c = needOwner(req); requireFeature('khata');
    const { id } = idParam.parse(req.params);
    const b = z.object({
      amount: paise.min(-1e11).refine((a) => a !== 0, 'Enter the amount to add (+) or take off (−).'),
      note: z.string().trim().min(1, 'Write why the balance is being changed.').max(80),
    }).parse(req.body);
    const zone = tz();
    const out = tx(db, () => {
      if (!one(db, 'SELECT id FROM customers WHERE id = ?', id)) throw new HttpError(404, 'That customer was not found.');
      const ts = Date.now();
      run(db, `INSERT INTO ledger (customer_id, ts, day, kind, amount, sale_id, ref, mode, note, staff_id, staff_name) VALUES (?, ?, ?, 'adjust', ?, NULL, '', '', ?, ?, ?)`,
        id, ts, dayKey(ts, zone), b.amount, b.note, c.me.id, c.me.name);
      return { balance: balanceOf(db, id) };
    });
    bus.emit(['customers']);
    return out;
  });

  app.post('/api/customers/:id/remind', async (req) => {
    gate(req);
    const { id } = idParam.parse(req.params);
    const cu = find(id);
    if (!cu.phone) throw new HttpError(400, 'Save the customer’s mobile number first.');
    if (cu.balance <= 0) throw new HttpError(409, 'Nothing is due from this customer.');
    const shop = (one(db, 'SELECT name, phone FROM settings WHERE id = 1')?.name as string) || 'our shop';
    const amt = rupees(cu.balance);
    const text = `Namaste ${cu.name}, this is a reminder from ${shop}: ${amt} is due on your account. Please pay at your earliest convenience. Thank you.`;
    const r = await sendWhatsApp(deps, { to: cu.phone, kind: 'reminder', params: [cu.name, shop, amt], text, ref: id });
    return { sent: r.sent, link: r.link, error: r.error };
  });
}
