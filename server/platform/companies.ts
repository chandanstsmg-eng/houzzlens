/* Platform console: customer companies, their subscription, owner access, backups and payments. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync, rmSync } from 'node:fs';
import { all, one, run, tx, uid, dayKey } from '../db.ts';
import { HttpError } from '../auth.ts';
import { CODE_RE, type Platform } from './registry.ts';
import { PLANS, type Plan } from '../../shared/plans.ts';
import { CYCLES, CYCLE_MONTHS, PAY_MODES, addMonths, type Cycle, type CompanyDetail, type Payment } from '../../shared/platform-api.ts';
import {
  day, optDay, gstin, email, limitOverride, money, who, companyOr404, companyRow, usageOf, paymentRow, auditRow,
  newPassword, newPin, csv, sendCsv, rupees, displayOf, monthlyOf,
} from './util.ts';

const TZ = 'Asia/Kolkata';
const today = () => dayKey(Date.now(), TZ);

const detailsBase = {
  name: z.string().trim().min(1, 'Enter the company name.').max(60),
  legalName: z.string().trim().max(100),
  contactName: z.string().trim().max(60),
  contactEmail: email,
  contactPhone: z.string().trim().max(20),
  city: z.string().trim().max(60),
  state: z.string().trim().max(60),
  gstin,
  notes: z.string().trim().max(1000),
};
const details = {
  ...detailsBase,
  legalName: detailsBase.legalName.default(''), contactName: detailsBase.contactName.default(''), contactEmail: detailsBase.contactEmail.default(''),
  contactPhone: detailsBase.contactPhone.default(''), city: detailsBase.city.default(''), state: detailsBase.state.default(''),
  gstin: detailsBase.gstin.default(''), notes: detailsBase.notes.default(''),
};
const plan = z.enum(PLANS as [Plan, ...Plan[]], { message: 'Pick a plan.' });
const cycle = z.enum(CYCLES as [Cycle, ...Cycle[]], { message: 'Pick a billing cycle.' });
const price = z.number().int().min(-1).max(1e11);

const createBody = z.object({
  code: z.string().trim().toLowerCase().regex(CODE_RE, 'The shop code must be 3 to 30 characters: small letters, numbers and hyphens, starting and ending with a letter or number.'),
  ...details,
  plan, status: z.enum(['trial', 'active'], { message: 'Pick trial or active.' }),
  renewsAt: optDay.default(''), cycle: cycle.default('monthly'), price: price.default(-1),
  maxCounters: limitOverride.default(-1), maxStaff: limitOverride.default(-1),
  ownerName: z.string().trim().min(1, 'Enter the owner’s name.').max(30),
  ownerPin: z.string().regex(/^\d{4}$/, 'The owner PIN must be 4 digits.'),
  ownerPassword: z.union([z.literal(''), z.string().min(8, 'The owner password must be at least 8 characters.').max(200)]).optional(),
});

const paymentBody = z.object({
  amount: money.refine((a) => a > 0, 'Enter the amount received.'),
  mode: z.enum(PAY_MODES as [string, ...string[]], { message: 'Pick how it was paid.' }),
  ref: z.string().trim().max(80).default(''),
  note: z.string().trim().max(300).default(''),
  day: day.optional(),
  /** none: just record it; cycle: renewal date moves one billing cycle on; date: renewal date becomes `renewTo` */
  extend: z.enum(['none', 'cycle', 'date']).default('none'),
  renewTo: day.optional(),
});

export async function companyRoutes(app: FastifyInstance, p: Platform) {
  const touch = (id: string) => run(p.db, 'UPDATE companies SET updated_at = ? WHERE id = ?', Date.now(), id);
  const idOf = (req: { params: unknown }) => String((req.params as { id: string }).id);

  app.get('/api/platform/companies', async (req) => {
    who(p, req);
    const q = z.object({
      q: z.string().trim().max(100).default(''),
      status: z.enum(['', 'trial', 'active', 'grace', 'readonly', 'suspended', 'cancelled', 'attention']).default(''),
      plan: z.enum(['', ...PLANS] as [string, ...string[]]).default(''),
    }).parse(req.query);
    let rows = all(p.db, 'SELECT * FROM companies ORDER BY name COLLATE NOCASE');
    if (q.q) {
      const t = q.q.toLowerCase();
      rows = rows.filter((c) => [c.name, c.code, c.legal_name, c.contact_name, c.contact_email, c.contact_phone, c.city, c.gstin].join(' ').toLowerCase().includes(t));
    }
    if (q.plan) rows = rows.filter((c) => c.plan === q.plan);
    if (q.status) {
      rows = rows.filter((c) => {
        const d = displayOf(p, c);
        if (q.status === 'attention') return d === 'grace' || d === 'readonly' || d === 'suspended' || ((d === 'active' || d === 'trial') && c.renews_at && (p.info(c).daysLeft ?? 99) <= 14);
        return d === q.status;
      });
    }
    return Promise.all(rows.map(async (c) => companyRow(p, c, c.status === 'cancelled' ? null : await usageOf(p, c))));
  });

  app.get('/api/platform/companies/:id', async (req): Promise<CompanyDetail> => {
    who(p, req);
    const c = companyOr404(p, idOf(req));
    const owner = await p.ownerOf(c).catch(() => undefined);
    return {
      ...companyRow(p, c, await usageOf(p, c)),
      owner: owner ? { id: owner.id, name: owner.name } : null,
      payments: all(p.db, 'SELECT * FROM payments WHERE company_id = ? ORDER BY day DESC, ts DESC LIMIT 200', c.id).map(paymentRow),
      audit: all(p.db, 'SELECT * FROM audit WHERE company_id = ? ORDER BY id DESC LIMIT 50', c.id).map(auditRow),
    };
  });

  app.post('/api/platform/companies', async (req) => {
    const w = who(p, req);
    const b = createBody.parse(req.body);
    if (p.byCode(b.code)) throw new HttpError(409, 'Another company already uses that shop code. Pick a different one.');
    const generated = !b.ownerPassword;
    const password = b.ownerPassword || newPassword();
    let c;
    try {
      c = p.createCompany({ ...b, ownerPassword: password });
    } catch (e) {
      if (/code taken|UNIQUE/.test((e as Error).message)) throw new HttpError(409, 'Another company already uses that shop code. Pick a different one.');
      throw e;
    }
    w.audit('company.created', c.id, { code: c.code, name: c.name, plan: b.plan, status: b.status, renewsAt: b.renewsAt, owner: b.ownerName, passwordGenerated: generated });
    return { company: companyRow(p, c, null), ownerName: b.ownerName, ownerPassword: password, passwordGenerated: generated };
  });

  /** Company details. The shop code never changes: it is how the shop signs in. */
  app.patch('/api/platform/companies/:id', async (req) => {
    const w = who(p, req);
    const c = companyOr404(p, idOf(req));
    const b = z.object(detailsBase).partial().parse(req.body);
    const cols: Record<string, string> = { name: 'name', legalName: 'legal_name', contactName: 'contact_name', contactEmail: 'contact_email', contactPhone: 'contact_phone', city: 'city', state: 'state', gstin: 'gstin', notes: 'notes' };
    const changed: Record<string, unknown> = {};
    for (const [k, col] of Object.entries(cols)) {
      const v = (b as Record<string, unknown>)[k];
      if (v !== undefined && v !== c[col]) { run(p.db, `UPDATE companies SET ${col} = ? WHERE id = ?`, v, c.id); changed[k] = v; }
    }
    if (Object.keys(changed).length) {
      touch(c.id);
      w.audit('company.updated', c.id, changed);
      if (changed.name) await p.nudge(c.id);
    }
    return companyRow(p, p.byId(c.id)!, null);
  });

  /** Plan, billing cycle, price, limits, renewal date, and trial/active. */
  app.put('/api/platform/companies/:id/subscription', async (req) => {
    const w = who(p, req);
    const c = companyOr404(p, idOf(req));
    const b = z.object({
      plan: plan.optional(), cycle: cycle.optional(), price: price.optional(),
      maxCounters: limitOverride.optional(), maxStaff: limitOverride.optional(),
      renewsAt: optDay.optional(), status: z.enum(['trial', 'active']).optional(),
    }).parse(req.body);
    if (b.status && c.status !== 'trial' && c.status !== 'active') throw new HttpError(409, 'Reactivate the company first.');
    const cols: Record<string, string> = { plan: 'plan', cycle: 'cycle', price: 'price', maxCounters: 'max_counters', maxStaff: 'max_staff', renewsAt: 'renews_at', status: 'status' };
    const changed: Record<string, { from: unknown; to: unknown }> = {};
    tx(p.db, () => {
      for (const [k, col] of Object.entries(cols)) {
        const v = (b as Record<string, unknown>)[k];
        if (v !== undefined && v !== c[col]) { run(p.db, `UPDATE companies SET ${col} = ? WHERE id = ?`, v, c.id); changed[k] = { from: c[col], to: v }; }
      }
    });
    if (Object.keys(changed).length) {
      touch(c.id);
      w.audit(changed.plan ? 'company.plan_changed' : 'company.subscription_changed', c.id, changed);
      await p.nudge(c.id);
    }
    return companyRow(p, p.byId(c.id)!, null);
  });

  app.post('/api/platform/companies/:id/suspend', async (req) => {
    const w = who(p, req);
    const c = companyOr404(p, idOf(req));
    const b = z.object({ reason: z.string().trim().min(1, 'Say why, so the shop is told.').max(200) }).parse(req.body);
    if (c.status === 'cancelled') throw new HttpError(409, 'This company is cancelled. Reactivate it instead.');
    run(p.db, `UPDATE companies SET status = 'suspended', suspended_reason = ?, updated_at = ? WHERE id = ?`, b.reason, Date.now(), c.id);
    w.audit('company.suspended', c.id, { reason: b.reason, was: c.status });
    await p.nudge(c.id);
    return companyRow(p, p.byId(c.id)!, null);
  });

  app.post('/api/platform/companies/:id/reactivate', async (req) => {
    const w = who(p, req);
    const c = companyOr404(p, idOf(req));
    const b = z.object({ status: z.enum(['trial', 'active']).default('active') }).parse(req.body ?? {});
    if (c.status === 'trial' || c.status === 'active') throw new HttpError(409, 'This company is already active.');
    run(p.db, `UPDATE companies SET status = ?, suspended_reason = '', updated_at = ? WHERE id = ?`, b.status, Date.now(), c.id);
    w.audit('company.reactivated', c.id, { was: c.status, status: b.status });
    await p.nudge(c.id);
    return companyRow(p, p.byId(c.id)!, null);
  });

  /** Soft cancel: the shop is closed, its data is kept and it can be reactivated. */
  app.post('/api/platform/companies/:id/cancel', async (req) => {
    const w = who(p, req);
    const c = companyOr404(p, idOf(req));
    const b = z.object({ reason: z.string().trim().max(200).default('') }).parse(req.body ?? {});
    if (c.status === 'cancelled') throw new HttpError(409, 'This company is already cancelled.');
    run(p.db, `UPDATE companies SET status = 'cancelled', suspended_reason = ?, updated_at = ? WHERE id = ?`, b.reason, Date.now(), c.id);
    w.audit('company.cancelled', c.id, { reason: b.reason, was: c.status });
    await p.nudge(c.id);
    return companyRow(p, p.byId(c.id)!, null);
  });

  /** New owner password, shown once. */
  app.post('/api/platform/companies/:id/owner-password', async (req) => {
    const w = who(p, req);
    const c = companyOr404(p, idOf(req));
    const b = z.object({
      password: z.union([z.literal(''), z.string().min(8, 'The password must be at least 8 characters.').max(200)]).optional(),
      signOutCounters: z.boolean().default(false),
    }).parse(req.body ?? {});
    const password = b.password || newPassword();
    await p.setOwnerPassword(c, password, b.signOutCounters);
    w.audit('company.owner_password_reset', c.id, { generated: !b.password, signOutCounters: b.signOutCounters });
    return { password, generated: !b.password };
  });

  /** New owner PIN, shown once. */
  app.post('/api/platform/companies/:id/owner-pin', async (req) => {
    const w = who(p, req);
    const c = companyOr404(p, idOf(req));
    const b = z.object({ pin: z.union([z.literal(''), z.string().regex(/^\d{4}$/, 'The PIN must be 4 digits.')]).optional() }).parse(req.body ?? {});
    const pin = b.pin || newPin();
    const o = await p.setOwnerPin(c, pin);
    if (!o) throw new HttpError(409, 'This shop has no owner to reset.');
    w.audit('company.owner_pin_reset', c.id, { owner: o.name, generated: !b.pin });
    return { pin, owner: o.name, generated: !b.pin };
  });

  /** A consistent copy of the company's database, taken while the shop keeps billing. */
  app.get('/api/platform/companies/:id/backup', async (req, reply) => {
    const w = who(p, req);
    const c = companyOr404(p, idOf(req));
    const t = await p.tenant(c);
    const file = join(tmpdir(), `rivetra-pbackup-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
    try {
      t.db.prepare('VACUUM INTO ?').run(file);
      const buf = readFileSync(file);
      w.audit('company.backup_downloaded', c.id, { bytes: buf.length });
      reply.header('Content-Type', 'application/vnd.sqlite3');
      reply.header('Content-Disposition', `attachment; filename="houzzlens-${c.code}-${today()}.db"`);
      reply.header('Cache-Control', 'no-store');
      return reply.send(buf);
    } finally {
      rmSync(file, { force: true });
    }
  });

  /* ----- payments ----- */
  app.post('/api/platform/companies/:id/payments', async (req) => {
    const w = who(p, req);
    const c = companyOr404(p, idOf(req));
    const b = paymentBody.parse(req.body);
    if (b.extend === 'date' && !b.renewTo) throw new HttpError(400, 'Pick the new renewal date.');
    let renewTo = '';
    if (b.extend === 'cycle') renewTo = addMonths(c.renews_at || today(), CYCLE_MONTHS[c.cycle as Cycle] ?? 1);
    if (b.extend === 'date') renewTo = b.renewTo!;
    const id = uid('p'), d = b.day || today();
    tx(p.db, () => {
      run(p.db, 'INSERT INTO payments (id, company_id, ts, day, amount, mode, ref, note, period_to, admin_email) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id, c.id, Date.now(), d, b.amount, b.mode, b.ref, b.note, renewTo, w.admin.email);
      if (renewTo) {
        run(p.db, 'UPDATE companies SET renews_at = ?, updated_at = ? WHERE id = ?', renewTo, Date.now(), c.id);
        // a paying trial becomes a customer
        if (c.status === 'trial') run(p.db, `UPDATE companies SET status = 'active' WHERE id = ?`, c.id);
      }
    });
    w.audit('payment.recorded', c.id, { amount: b.amount, mode: b.mode, ref: b.ref, day: d, renewsAt: renewTo ? { from: c.renews_at, to: renewTo } : undefined });
    if (renewTo) await p.nudge(c.id);
    const row = one(p.db, 'SELECT pm.*, c.code, c.name FROM payments pm JOIN companies c ON c.id = pm.company_id WHERE pm.id = ?', id)!;
    return { payment: paymentRow(row), company: companyRow(p, p.byId(c.id)!, null) };
  });

  const payFilter = z.object({
    companyId: z.string().max(60).default(''),
    mode: z.enum(['', ...PAY_MODES] as [string, ...string[]]).default(''),
    from: optDay.default(''), to: optDay.default(''),
  });
  function payments(f: z.infer<typeof payFilter>): Payment[] {
    const w: string[] = [], a: unknown[] = [];
    if (f.companyId) { w.push('pm.company_id = ?'); a.push(f.companyId); }
    if (f.mode) { w.push('pm.mode = ?'); a.push(f.mode); }
    if (f.from) { w.push('pm.day >= ?'); a.push(f.from); }
    if (f.to) { w.push('pm.day <= ?'); a.push(f.to); }
    return all(p.db, `SELECT pm.*, c.code, c.name FROM payments pm JOIN companies c ON c.id = pm.company_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''}
      ORDER BY pm.day DESC, pm.ts DESC LIMIT 5000`, ...a).map(paymentRow);
  }

  app.get('/api/platform/payments', async (req) => {
    who(p, req);
    const rows = payments(payFilter.parse(req.query));
    return { rows, count: rows.length, total: rows.reduce((s, r) => s + r.amount, 0) };
  });

  app.get('/api/platform/payments.csv', async (req, reply) => {
    const w = who(p, req);
    const rows = payments(payFilter.parse(req.query));
    w.audit('export.payments', undefined, { rows: rows.length });
    return sendCsv(reply, `houzzlens-payments-${today()}.csv`, csv([
      ['Date', 'Company', 'Shop code', 'Amount (Rs)', 'Mode', 'Reference', 'Note', 'Renewed to', 'Recorded by'],
      ...rows.map((r) => [r.day, r.companyName, r.companyCode, rupees(r.amount), r.mode, r.ref, r.note, r.periodTo, r.adminEmail]),
    ]));
  });

  app.get('/api/platform/companies.csv', async (req, reply) => {
    const w = who(p, req);
    const rows = all(p.db, 'SELECT * FROM companies ORDER BY name COLLATE NOCASE');
    w.audit('export.companies', undefined, { rows: rows.length });
    return sendCsv(reply, `houzzlens-companies-${today()}.csv`, csv([
      ['Name', 'Shop code', 'Legal name', 'Plan', 'Status', 'Renews on', 'Days left', 'Cycle', 'Monthly price (Rs)', 'Contact', 'E-mail', 'Phone', 'City', 'State', 'GSTIN', 'Created'],
      ...rows.map((c) => {
        const i = p.info(c);
        return [c.name, c.code, c.legal_name, c.plan, displayOf(p, c), c.renews_at, i.daysLeft ?? '', c.cycle, rupees(monthlyOf(p, c)), c.contact_name, c.contact_email, c.contact_phone, c.city, c.state, c.gstin, dayKey(c.created_at, TZ)];
      }),
    ]));
  });
}
