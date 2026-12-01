/* Shapes the API sends to the browser. Money in paise, quantities as decimals. */

export type Role = 'owner' | 'cashier';
export type PayMode = 'cash' | 'upi' | 'card' | 'split' | 'exchange';

export interface Shop {
  name: string; addr: string; phone: string; gstin: string; prefix: string; footer: string;
  tz: string; paper: 'a5' | 'a4' | '80mm';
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
  cost?: number; d?: string; byName?: string;
}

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
}
