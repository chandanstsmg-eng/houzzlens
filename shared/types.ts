/* Shapes the API sends to the browser. Money in paise, quantities as decimals. */

export type Role = 'owner' | 'cashier';
export type PayMode = 'cash' | 'upi' | 'card' | 'split' | 'exchange';

export interface Shop {
  name: string; addr: string; phone: string; gstin: string; prefix: string; footer: string;
  tz: string; paper: 'a5' | 'a4' | '80mm';
  /** GST rate filled in for new products; margin on cost used to suggest prices; days of stock to aim for */
  default_gst: number; markup: number; cover_days: number;
}
export interface Me { id: string; name: string; role: Role }
export interface StaffBrief { id: string; name: string; role: Role }

export interface Bootstrap {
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
export interface Pay { mode: PayMode; cash: number; upi: number; card: number }
export interface SaleSummary {
  id: string; no: string; d: string; ts: number; by: string; byName: string; total: number;
  pay: Pay; items: number; first: string; hasReturn: boolean; isExchange: boolean;
}
export interface ReturnLine { i: number; p: string; n: string; u: string; q: number; amt: number; tx: number; restock: boolean }
export interface ReturnRec {
  id: string; no: string; d: string; ts: number; byName: string; saleId: string; saleNo: string;
  lines: ReturnLine[]; round: number; total: number; mode: 'cash' | 'upi' | 'exchange'; reason: string; exNo: string | null;
}
export interface Sale {
  id: string; no: string; d: string; ts: number; by: string; byName: string;
  lines: SaleLine[]; sub: number; disc: number; round: number; total: number; taxable: number; tax: number;
  pay: Pay; refund: number; credit: { no: string; amt: number } | null;
  cust: { name: string; phone: string; gstin: string };
  returns: ReturnRec[];
  /** quantity and amount already returned per line index */
  returned: Record<number, { q: number; amt: number }>;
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
