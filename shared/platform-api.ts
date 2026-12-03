/* What the platform console API sends and takes. Money is integer paise, days are 'YYYY-MM-DD'. */
import type { Plan, CompanyStatus, CompanyInfo, Limits } from './plans.ts';

export type Cycle = 'monthly' | 'quarterly' | 'half-yearly' | 'yearly';
export const CYCLES: Cycle[] = ['monthly', 'quarterly', 'half-yearly', 'yearly'];
export const CYCLE_MONTHS: Record<Cycle, number> = { monthly: 1, quarterly: 3, 'half-yearly': 6, yearly: 12 };
export const CYCLE_LABEL: Record<Cycle, string> = { monthly: 'Monthly', quarterly: 'Quarterly', 'half-yearly': 'Half-yearly', yearly: 'Yearly' };

export type PayMode = 'cash' | 'upi' | 'bank' | 'cheque' | 'card';
export const PAY_MODES: PayMode[] = ['upi', 'bank', 'cash', 'cheque', 'card'];
export const PAY_MODE_LABEL: Record<PayMode, string> = { cash: 'Cash', upi: 'UPI', bank: 'Bank transfer', cheque: 'Cheque', card: 'Card' };

/** Status as the console shows it: grace and read-only are worked out from the renewal date. */
export type DisplayStatus = 'trial' | 'active' | 'grace' | 'readonly' | 'suspended' | 'cancelled';
export const DISPLAY_LABEL: Record<DisplayStatus, string> = { trial: 'Trial', active: 'Active', grace: 'Grace', readonly: 'Read-only', suspended: 'Suspended', cancelled: 'Cancelled' };

/** Adds whole calendar months to a day, keeping the day of month where it exists (31 Jan + 1 = 28/29 Feb). */
export function addMonths(day: string, n: number) {
  const [y, m, d] = day.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}

export interface Usage {
  bills30: number; sales30: number; billsAll: number; products: number; staff: number; counters: number;
  lastBill: number; lastSeen: number; dbBytes: number;
}

export interface CompanyRow {
  id: string; code: string; name: string; legalName: string; contactName: string; contactEmail: string; contactPhone: string;
  city: string; state: string; gstin: string; notes: string;
  plan: Plan; status: CompanyStatus; renewsAt: string; cycle: Cycle;
  /** monthly price override in paise, -1 for the plan's price */
  price: number;
  /** the monthly price that applies (override or plan price) */
  monthly: number;
  /** -1 for the plan's limit */
  maxCounters: number; maxStaff: number;
  suspendedReason: string; legacy: boolean; createdAt: number; updatedAt: number;
  info: CompanyInfo; display: DisplayStatus;
  /** null when the shop's data could not be opened */
  usage: Usage | null;
}

export interface Payment {
  id: string; companyId: string; companyCode: string; companyName: string; ts: number; day: string;
  amount: number; mode: PayMode; ref: string; note: string; periodTo: string; adminEmail: string;
}

export interface AuditRow {
  id: number; ts: number; adminEmail: string; action: string; companyId: string; companyCode: string; companyName: string; detail: string; ip: string;
}

export interface CompanyDetail extends CompanyRow {
  owner: { id: string; name: string } | null;
  payments: Payment[];
  audit: AuditRow[];
}

export interface Overview {
  companies: number;
  byStatus: Record<DisplayStatus, number>;
  byPlan: Record<Plan, number>;
  /** monthly recurring revenue, paise: active companies that are not read-only */
  mrr: number;
  /** what trial companies would add once they pay */
  mrrTrial: number;
  bills30: number; sales30: number;
  paid30: number;
  attention: { id: string; code: string; name: string; display: DisplayStatus; renewsAt: string; daysLeft: number | null; reason: string }[];
  audit: AuditRow[];
}

export interface PlansSettings {
  prices: Record<Plan, number>;
  limits: Record<Plan, Limits>;
  graceDays: number;
  supportPhone: string; supportEmail: string;
}

export interface WhatsAppView {
  enabled: boolean; phoneNumberId: string; apiVersion: string;
  templates: { bill: string; billPdf: string; daily: string; reminder: string; lang: string };
  billAsPdf: boolean;
  hasToken: boolean;
  /** the last 4 characters of the saved token, to recognise it */
  tokenHint: string;
}

export interface AdminRow { id: string; email: string; name: string; active: boolean; totp: boolean; lastLogin: number; createdAt: number; you: boolean }
export interface SessionRow { id: string; createdAt: number; lastSeen: number; expiresAt: number; ip: string; current: boolean }
