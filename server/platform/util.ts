/* Small pieces the platform console routes share. */
import { randomInt } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Row } from '../db.ts';
import { HttpError } from '../auth.ts';
import { needAdmin } from './auth.ts';
import type { Platform } from './registry.ts';
import type { Plan } from '../../shared/plans.ts';
import type { CompanyRow, Cycle, DisplayStatus, Usage, Payment, AuditRow, PayMode } from '../../shared/platform-api.ts';

export const day = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date.')
  .refine((d) => { const t = Date.parse(d + 'T00:00:00Z'); return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d; }, 'Pick a valid date.');
export const optDay = z.union([z.literal(''), day]);
export const gstin = z.string().trim().toUpperCase().max(15)
  .refine((g) => !g || /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(g), 'The GSTIN should be 15 characters, like 29ABCDE1234F1Z5.');
export const email = z.string().trim().max(200).refine((e) => !e || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e), 'Enter a valid e-mail address.');
export const limitOverride = z.number().int().min(-1).max(10000);
export const money = z.number().int('Amounts are in paise, whole numbers only.').min(0).max(1e11);

/** The admin making this request, plus an audit writer that fills in who and from where. */
export function who(p: Platform, req: FastifyRequest) {
  const a = needAdmin(req);
  return {
    admin: a,
    audit: (action: string, companyId?: string, detail?: unknown) => p.audit({ action, adminId: a.id, adminEmail: a.email, companyId, detail, ip: req.ip }),
  };
}

export function companyOr404(p: Platform, id: string) {
  const c = p.byId(id);
  if (!c) throw new HttpError(404, 'That company was not found.');
  return c;
}

export function displayOf(p: Platform, c: Row): DisplayStatus {
  if (c.status === 'suspended' || c.status === 'cancelled') return c.status;
  const i = p.info(c);
  if (i.readOnly) return 'readonly';
  if (i.daysLeft !== null && i.daysLeft < 0) return 'grace';
  return c.status;
}

export const monthlyOf = (p: Platform, c: Row) => (c.price >= 0 ? c.price : p.settings().prices[c.plan as Plan] ?? 0);

export async function usageOf(p: Platform, c: Row): Promise<Usage | null> {
  try { return await p.usage(c); } catch { return null; }
}

export function companyRow(p: Platform, c: Row, usage: Usage | null): CompanyRow {
  return {
    id: c.id, code: c.code, name: c.name, legalName: c.legal_name, contactName: c.contact_name, contactEmail: c.contact_email, contactPhone: c.contact_phone,
    city: c.city, state: c.state, gstin: c.gstin, notes: c.notes,
    plan: c.plan, status: c.status, renewsAt: c.renews_at, cycle: c.cycle as Cycle,
    price: c.price, monthly: monthlyOf(p, c), maxCounters: c.max_counters, maxStaff: c.max_staff,
    suspendedReason: c.suspended_reason, legacy: !!c.legacy, createdAt: c.created_at, updatedAt: c.updated_at,
    info: p.info(c), display: displayOf(p, c), usage,
  };
}

export const paymentRow = (r: Row): Payment => ({
  id: r.id, companyId: r.company_id, companyCode: r.code ?? '', companyName: r.name ?? '', ts: r.ts, day: r.day,
  amount: r.amount, mode: r.mode as PayMode, ref: r.ref, note: r.note, periodTo: r.period_to, adminEmail: r.admin_email,
});
export const auditRow = (r: Row): AuditRow => ({
  id: r.id, ts: r.ts, adminEmail: r.admin_email, action: r.action, companyId: r.company_id, companyCode: r.code ?? '', companyName: r.name ?? '', detail: r.detail, ip: r.ip,
});

/** A password that is easy to read out over the phone: 3 groups of 4, no look-alike characters (~60 bits). */
export function newPassword() {
  const A = 'abcdefghjkmnpqrstuvwxyz23456789';
  const g = () => Array.from({ length: 4 }, () => A[randomInt(A.length)]).join('');
  return `${g()}-${g()}-${g()}`;
}
export function newPin() {
  for (;;) {
    const p = String(randomInt(10000)).padStart(4, '0');
    if (!/^(\d)\1{3}$/.test(p) && !'0123456789'.includes(p) && !'9876543210'.includes(p)) return p;
  }
}

/** CSV with every cell quoted, and cells that a spreadsheet would run as a formula made inert. */
export function csv(rows: unknown[][]) {
  const cell = (v: unknown) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  };
  return '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
export function sendCsv(reply: FastifyReply, name: string, body: string) {
  reply.header('Content-Type', 'text/csv; charset=utf-8');
  reply.header('Content-Disposition', `attachment; filename="${name}"`);
  reply.header('Cache-Control', 'no-store');
  return reply.send(body);
}
export const rupees = (paise: number) => (paise / 100).toFixed(2);
