/* Shapes the API sends to the browser. Money in paise, quantities as decimals. */
import type { CompanyInfo } from './plans.ts';

export type Role = 'owner' | 'cashier';
export type PayMode = 'cash' | 'upi' | 'card' | 'split' | 'exchange' | 'credit';

export interface Shop {
  name: string; addr: string; phone: string; gstin: string; prefix: string; footer: string;
  tz: string; paper: 'a5' | 'a4' | '80mm';
  /** GST rate filled in for new products; margin on cost used to suggest prices; days of stock to aim for */
  default_gst: number; markup: number; cover_days: number;
  /** WhatsApp (Pro): send each bill to the customer; send the day's closing to wa_owner_phone at wa_daily_hour (0-23) */
  wa_auto_bill?: boolean; wa_owner_phone?: string; wa_daily?: boolean; wa_daily_hour?: number;
}
export interface Me { id: string; name: string; role: Role }
export interface StaffBrief { id: string; name: string; role: Role }

export interface Bootstrap {
  /** on a platform server: no shop chosen on this browser yet, show the shop-code screen */
  needCompany?: boolean;
  /** the shop's account is suspended or cancelled: nobody can sign in */
  blocked?: { status: string; message: string; support: { phone: string; email: string } };
  /** the shop's company and plan; null when the app runs on its own (every feature on) */
  company?: CompanyInfo | null;
  setupDone: boolean;
  deviceOk: boolean;
  shop: { name: string; addr: string } | null;
  staff: StaffBrief[];
  me: Me | null;
  today: string;
  aiReader: boolean;
}

export interface Product {
  id: string; sku: string; name: string; cat: string; unit: string;
  price: number; gst: number; hsn: string; min: number; rack: string; stock: number; active: boolean;
  /** owner only */
  cost?: number; d?: string; byName?: string; suppliers?: { id: string; name: string }[];
}

export interface Supplier {
  id: string; name: string; contact: string; phone: string; phone2: string; email: string; address: string; gstin: string; notes: string;
  active: boolean; products: number; lastDay: string | null; purchased: number; entries: number; lowItems: number;
}
export interface SupplierDetail extends Supplier {
  items: { id: string; name: string; sku: string; unit: string; lastCost: number; lastDay: string; stock: number; min: number; price: number; active: boolean }[];
  purchases: { id: string; no: string; d: string; inv: string; total: number; lines: number }[];
}

export interface ProductInsight {
  id: string; name: string; sku: string; cat: string; unit: string; stock: number; min: number; cost: number; price: number; gst: number;
  /** units sold per day over the last 30 days */
  perDay: number; sold30: number; sold90: number; lastSold: string | null;
  /** days the stock lasts at the current pace (null when it does not sell) */
  daysLeft: number | null; suggestQty: number; status: 'out' | 'low' | 'soon' | 'ok' | 'slow' | 'dead';
  value: number; supplier: string;
}
export interface Insight { kind: 'good' | 'warn' | 'bad' | 'info'; title: string; text: string; link?: string; action?: string }
export interface Analytics {
  today: string;
  stock: { items: number; valueCost: number; valueRetail: number; low: number; out: number; soon: number; deadValue: number; deadItems: number; slowItems: number };
  products: ProductInsight[];
  months: { m: string; sales: number; gp: number; bills: number }[];
  dow: { d: number; avg: number }[];
  hours: { h: number; avg: number }[];
  cats: { n: string; now: number; before: number; value: number }[];
  movers: { id: string; n: string; now: number; before: number }[];
  insights: Insight[];
  priceTips: { id: string; name: string; cost: number; price: number; gst: number; margin: number; suggested: number; why: string }[];
  periods: { today: number; yesterday: number; week: number; lastWeek: number; month: number; lastMonthSameDays: number; monthGp: number; monthExp: number; todayBills: number };
}
export interface Alert { id: string; kind: 'out' | 'low' | 'soon'; name: string; text: string; pid: string }
export interface PriceChange { ts: number; d: string; oldPrice: number; newPrice: number; oldCost: number; newCost: number; reason: string; by: string }

export interface SaleLine { i: number; p: string; n: string; u: string; hsn: string; q: number; r: number; g: number; net: number; tx: number; c?: number }
export interface Pay { mode: PayMode; cash: number; upi: number; card: number; /** Pro khata: part of the bill left on the customer's account */ credit?: number }
export interface SaleSummary {
  id: string; no: string; d: string; ts: number; by: string; byName: string; total: number;
  pay: Pay; items: number; first: string; hasReturn: boolean; isExchange: boolean;
}
export interface ReturnLine { i: number; p: string; n: string; u: string; q: number; amt: number; tx: number; restock: boolean }
export interface ReturnRec {
  id: string; no: string; d: string; ts: number; byName: string; saleId: string; saleNo: string;
  lines: ReturnLine[]; round: number; total: number; mode: 'cash' | 'upi' | 'exchange' | 'credit'; reason: string; exNo: string | null;
}
export interface Sale {
  id: string; no: string; d: string; ts: number; by: string; byName: string;
  lines: SaleLine[]; sub: number; disc: number; round: number; total: number; taxable: number; tax: number;
  pay: Pay; refund: number; credit: { no: string; amt: number } | null;
  cust: { name: string; phone: string; gstin: string };
  returns: ReturnRec[];
  /** quantity and amount already returned per line index */
  returned: Record<number, { q: number; amt: number }>;
  /** Pro khata: the customer account on this bill and what they owed right after it */
  customer?: { id: string; name: string; balance: number } | null;
}

export interface StockInLine { p: string; n: string; u: string; q: number; c: number }
export interface StockIn {
  id: string; no: string; d: string; ts: number; supplier: string; inv: string; total: number;
  src: 'manual' | 'invoice'; byName: string; lines: StockInLine[];
}
export interface Move { ts: number; p: string; n: string; u: string; type: string; q: number; ref: string; by: string }
export interface Expense { id: string; d: string; ts: number; cat: string; amt: number; note: string; mode: 'cash' | 'upi'; byName: string }
export interface StaffRow { id: string; name: string; role: Role; active: boolean; bills: number; total: number; locked: boolean }
export interface Device { id: string; name: string; created: number; lastSeen: number; current: boolean }

export interface DayStat { sales: number; gp: number; bills: number; exp: number }
export interface Stats {
  from: string; to: string;
  gross: number; ret: number; net: number; taxable: number; tax: number; cogs: number; round: number; disc: number;
  exp: number; gp: number; np: number; bills: number; returns: number; refundCash: number; cashExp: number; purchases: number;
  byDay: Record<string, DayStat>; byHour: Record<number, number>;
  mode: { cash: number; upi: number; card: number };
  /** Pro khata: billed on credit (not received), and old dues collected in this period by how they were paid */
  credit: number; collected: { cash: number; upi: number; card: number; bank: number };
  byStaff: { id: string; name: string; bills: number; total: number }[];
  byProd: { id: string; n: string; u: string; q: number; val: number; gp: number }[];
  byCat: { n: string; v: number }[];
  byRate: { g: number; tx: number; tax: number }[];
  expCat: { n: string; v: number }[];
}

export interface InvoiceRead {
  supplier: string | null; invoiceNo: string | null; date: string | null;
  lines: { text: string; qty: number; rate: number | null; pid: string | null }[];
  via: 'ai' | 'text';
  supplierId: string | null;
}

/* ----- Pro: customer credit (khata) ----- */
export type LedgerKind = 'sale' | 'payment' | 'adjust' | 'return';
export type PayInMode = 'cash' | 'upi' | 'card' | 'bank';
export interface Customer {
  id: string; name: string; phone: string; gstin: string; address: string; notes: string;
  /** paise; 0 = no limit */
  limit: number; active: boolean;
  /** what the customer owes now (negative = advance) */
  balance: number;
  lastPay: string | null;
  /** days since the last payment, or since the first credit bill if nothing was paid since; null when nothing is due */
  ageDays: number | null;
}
export interface LedgerRow {
  id: number; ts: number; d: string; kind: LedgerKind; amount: number; balance: number;
  saleId: string | null; ref: string; mode: string; note: string; byName: string;
}
export interface Statement { customer: Customer; from: string; to: string; opening: number; closing: number; rows: LedgerRow[] }

/* ----- Pro: quotations ----- */
export type QuoteStatus = 'open' | 'billed' | 'expired' | 'cancelled';
export interface QuoteLine { i: number; p: string; n: string; u: string; hsn: string; q: number; r: number; g: number; net: number; tx: number }
export interface QuoteSummary {
  id: string; no: string; d: string; ts: number; validUntil: string; byName: string; total: number; items: number; first: string;
  cust: { name: string; phone: string; gstin: string }; customerId: string; status: QuoteStatus; saleId: string | null; saleNo: string | null;
}
export interface Quote extends QuoteSummary {
  lines: QuoteLine[]; sub: number; disc: number; round: number; taxable: number; tax: number;
  discType: 'amt' | 'pct'; discVal: number; note: string;
  /** today's price and stock of each product, for turning the quotation into a bill */
  now: Record<string, { price: number; stock: number; active: boolean; gst: number } | null>;
}

/* ----- WhatsApp ----- */
/** plan: the shop's plan sends automatically; configured: the platform has a WhatsApp number set up */
export interface WaStatus { plan: boolean; configured: boolean; canSend: boolean }
export interface WaLogRow { id: number; ts: number; kind: string; to: string; ref: string; status: 'sent' | 'failed' | 'link'; error: string; msgId: string }

/* ----- GST returns (GSTR-1). Money in paise. ----- */
export interface GstTax { taxable: number; igst: number; cgst: number; sgst: number; tax: number }
export interface GstB2B extends GstTax { no: string; d: string; gstin: string; name: string; pos: string; posName: string; inter: boolean; rate: number; value: number }
export interface GstB2C extends GstTax { rate: number; pos: string; posName: string; inter: boolean; docs: number }
export interface GstHsn extends GstTax { hsn: string; desc: string; uqc: string; qty: number; rate: number; value: number }
export interface GstCn extends GstTax { no: string; d: string; saleNo: string; saleDay: string; gstin: string; name: string; pos: string; inter: boolean; rate: number; value: number; type: 'B2B' | 'B2C' }
export interface GstDocs { kind: string; from: string; to: string; count: number; cancelled: number }
export interface GstReport {
  from: string; to: string; shopGstin: string; shopState: string;
  b2b: GstB2B[]; b2c: GstB2C[]; hsn: GstHsn[]; cn: GstCn[]; docs: GstDocs[];
  /** b2c is net of B2C credit notes; cdnr = credit notes to registered customers; cn = all credit notes.
      net = b2b + b2c - cdnr, which equals the taxable value and GST of /api/stats for the same dates */
  totals: { b2b: GstTax; b2c: GstTax; cdnr: GstTax; cn: GstTax; net: GstTax };
  warnings: string[];
}
