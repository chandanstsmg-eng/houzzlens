/* Small shared pieces of the platform console. */
import { useState, type ReactNode } from 'react';
import { toast } from '../ui.tsx';
import { fmtD, fmtDY, dayKey } from '../format.ts';
import { PLAN_LABEL, type Plan } from '../../../shared/plans.ts';
import { DISPLAY_LABEL, type DisplayStatus, type AuditRow } from '../../../shared/platform-api.ts';

const STATUS_CLS: Record<DisplayStatus, string> = { trial: 'info', active: 'ok', grace: 'warn', readonly: 'bad', suspended: 'bad', cancelled: 'plain' };
export const StatusPill = ({ s }: { s: DisplayStatus }) => <span className={'pill ' + STATUS_CLS[s]}>{DISPLAY_LABEL[s]}</span>;
export const PlanPill = ({ p }: { p: Plan }) => <span className={'pplan ' + p}>{PLAN_LABEL[p]}</span>;

export async function copyText(text: string, what = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(what); }
  catch { toast('Copy did not work in this browser. Select the text and copy it.', true); }
}

/** A secret shown once, with a copy button. */
export function Secret({ label, value }: { label: string; value: string }) {
  return (
    <div className="psecret">
      <span className="small muted">{label}</span>
      <div><code>{value}</code><button className="btn sm" type="button" onClick={() => copyText(value, label + ' copied')}>Copy</button></div>
    </div>
  );
}

export function Renewal({ renewsAt, daysLeft }: { renewsAt: string; daysLeft: number | null }) {
  if (!renewsAt) return <span className="muted">No end date</span>;
  const d = daysLeft ?? 0;
  return <>{fmtDY(renewsAt)}<span className={'sub' + (d < 0 ? ' pbad' : d <= 14 ? ' pwarn' : '')}>{d === 0 ? 'today' : d > 0 ? `${d} days left` : `${-d} days ago`}</span></>;
}

export function ago(ts: number) {
  if (!ts) return 'never';
  const s = (Date.now() - ts) / 1000;
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)} days ago`;
  return fmtD(dayKey(ts));
}
export const when = (ts: number) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(ts));

/** Rupees typed by a person -> paise, or null when it is not a number. */
export function toPaise(s: string): number | null {
  const t = s.replace(/[,\s₹]/g, '');
  if (!/^\d+(\.\d{0,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}

const ACTION_LABEL: Record<string, string> = {
  'company.created': 'Created company', 'company.updated': 'Edited details', 'company.plan_changed': 'Changed plan', 'company.subscription_changed': 'Changed subscription',
  'company.suspended': 'Suspended', 'company.reactivated': 'Reactivated', 'company.cancelled': 'Cancelled', 'company.owner_password_reset': 'Reset owner password',
  'company.owner_pin_reset': 'Reset owner PIN', 'company.backup_downloaded': 'Downloaded backup', 'company.adopted': 'Registered existing shop',
  'payment.recorded': 'Recorded payment', 'settings.plans_changed': 'Changed plans', 'settings.whatsapp_changed': 'Changed WhatsApp settings', 'settings.whatsapp_test': 'Sent WhatsApp test',
  'admin.login': 'Signed in', 'admin.login_failed': 'Failed sign-in', 'admin.added': 'Added administrator', 'admin.deactivated': 'Turned off administrator',
  'admin.activated': 'Turned on administrator', 'admin.password_changed': 'Changed own password', 'admin.totp_enabled': 'Turned on two-step sign-in',
  'admin.totp_disabled': 'Turned off two-step sign-in', 'admin.sessions_revoked': 'Signed out other sessions', 'admin.seeded': 'First administrator created',
  'export.companies': 'Exported companies', 'export.payments': 'Exported payments',
};
export const actionLabel = (a: string) => ACTION_LABEL[a] || a;

/** The audit detail JSON as short readable text. */
export function detailText(r: AuditRow) {
  if (!r.detail) return '';
  try {
    const d = JSON.parse(r.detail);
    if (!d || typeof d !== 'object') return String(d);
    return Object.entries(d).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => {
      if (v && typeof v === 'object' && 'from' in (v as object) && 'to' in (v as object)) return `${k}: ${fmtVal((v as any).from)} → ${fmtVal((v as any).to)}`;
      return `${k}: ${fmtVal(v)}`;
    }).join(' · ');
  } catch { return r.detail; }
}
const fmtVal = (v: unknown): string => (v === '' ? '(none)' : v && typeof v === 'object' ? JSON.stringify(v) : String(v));

export function Section({ title, sub, actions, children }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="panel psec">
      <header><div><h2>{title}</h2>{sub && <div className="small muted">{sub}</div>}</div>{actions && <div className="acts">{actions}</div>}</header>
      <div className="pad">{children}</div>
    </section>
  );
}

export function useForm<T extends Record<string, any>>(init: T) {
  const [f, setF] = useState(init);
  const set = <K extends keyof T>(k: K) => (v: T[K]) => setF((o) => ({ ...o, [k]: v }));
  return { f, setF, set };
}
