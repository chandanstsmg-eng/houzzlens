/* Subscription plans. Standard is the shop app as it was before plans existed; Pro adds the features below.
   The server is the only place a plan is enforced; the browser uses this list just to show or hide things. */

export type Plan = 'standard' | 'pro';
export const PLANS: Plan[] = ['standard', 'pro'];
export const PLAN_LABEL: Record<Plan, string> = { standard: 'Standard', pro: 'Pro' };

/** Pro-only features. Anything not listed here is in every plan. */
export const FEATURES = {
  whatsapp_auto: { label: 'Automatic WhatsApp messages', text: 'Bills, daily closing summary and payment reminders sent on WhatsApp by themselves.' },
  khata: { label: 'Customer credit (khata)', text: 'Sell on credit, take part payments, see who owes what, and remind them on WhatsApp.' },
  gst_reports: { label: 'GST return reports', text: 'GSTR-1 ready B2B, B2C and HSN summaries with CSV export for the accountant.' },
  quotations: { label: 'Quotations', text: 'Give contractors a quotation and turn it into a bill in one click.' },
} as const;
export type Feature = keyof typeof FEATURES;
export const ALL_FEATURES = Object.keys(FEATURES) as Feature[];

export const featuresOf = (plan: Plan): Feature[] => (plan === 'pro' ? [...ALL_FEATURES] : []);

/** 0 means no limit. The platform admin can change these per plan and per company. */
export interface Limits { counters: number; staff: number }
export const DEFAULT_LIMITS: Record<Plan, Limits> = {
  standard: { counters: 3, staff: 10 },
  pro: { counters: 0, staff: 0 },
};

export type CompanyStatus = 'trial' | 'active' | 'suspended' | 'cancelled';

/** What a shop's screens are told about its own subscription. */
export interface CompanyInfo {
  code: string; name: string; plan: Plan; status: CompanyStatus;
  /** yyyy-mm-dd, or '' for no end date */
  renewsAt: string;
  /** days until renewsAt (negative once past), null without an end date */
  daysLeft: number | null;
  /** past the renewal date and the grace period: the shop can look but not change anything */
  readOnly: boolean;
  features: Feature[];
  limits: Limits;
}
