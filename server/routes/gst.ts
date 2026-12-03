/* GST return figures (GSTR-1) for a date range, for the shop's accountant.
   Rules used throughout:
   - taxable value and GST come straight from the stored bill and return lines (the same numbers the bill,
     /api/stats and the Reports page use), so the totals here always equal theirs;
   - a sale is inter-state (IGST) when the shop's GSTIN and the customer's GSTIN have different state codes,
     exactly as the printed invoice decides it; otherwise GST is split into CGST and SGST;
   - the split is made per document and rate (CGST = half rounded down to the paisa, SGST = the rest), which is
     how the printed invoice shows it; the HSN table splits per document, HSN and rate the same way;
   - B2C figures are net of B2C credit notes (as filed in B2CS); credit notes to registered customers are listed
     for CDNR; the HSN summary is net of all credit notes. */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../app.ts';
import { type DB, all, one, fromM } from '../db.ts';
import { needOwner, HttpError } from '../auth.ts';
import { gstState, isInterState } from '../../shared/calc.ts';
import type { GstReport, GstTax, GstB2B, GstB2C, GstHsn, GstCn, GstDocs } from '../../shared/types.ts';

const date = z.string().regex(/^\d{4}-\d\d-\d\d$/, 'Choose the dates.');
const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/;

/** Unit Quantity Codes the GST portal accepts, for the units the shop uses. */
const UQC: Record<string, string> = {
  pcs: 'PCS', pc: 'PCS', nos: 'NOS', no: 'NOS', kg: 'KGS', kgs: 'KGS', g: 'GMS', gm: 'GMS', m: 'MTR', mtr: 'MTR', ltr: 'LTR', l: 'LTR', ml: 'MLT',
  box: 'BOX', bag: 'BAG', roll: 'ROL', pkt: 'PAC', pack: 'PAC', set: 'SET', pair: 'PRS', dozen: 'DOZ', doz: 'DOZ', bundle: 'BDL', btl: 'BTL',
  can: 'CAN', ctn: 'CTN', drum: 'DRM', sqft: 'SQF', sqm: 'SQM', ton: 'TON', qtl: 'QTL', unit: 'UNT', units: 'UNT',
};
export const uqcOf = (unit: string) => UQC[String(unit || '').trim().toLowerCase()] || 'OTH';

const zero = (): GstTax => ({ taxable: 0, igst: 0, cgst: 0, sgst: 0, tax: 0 });
/** GST of one document at one rate, split the way the printed invoice splits it. */
function split(taxable: number, tax: number, inter: boolean): GstTax {
  if (inter) return { taxable, igst: tax, cgst: 0, sgst: 0, tax };
  const c = Math.floor(tax / 2);
  return { taxable, igst: 0, cgst: c, sgst: tax - c, tax };
}
function add(a: GstTax, b: GstTax, sign = 1) {
  a.taxable += sign * b.taxable; a.igst += sign * b.igst; a.cgst += sign * b.cgst; a.sgst += sign * b.sgst; a.tax += sign * b.tax;
}
const stateName = (code: string) => gstState(code)?.name ?? '';

export function gstReport(db: DB, from: string, to: string): GstReport {
  const shopGstin = String(one(db, 'SELECT gstin FROM settings WHERE id = 1')?.gstin || '').toUpperCase();
  const shopState = gstState(shopGstin)?.code ?? '';
  const warnings: string[] = [];
  if (!shopGstin) warnings.push('The shop GSTIN is not set in Shop details. Every sale is treated as within the state (CGST + SGST).');

  const sales = all(db, 'SELECT id, no, day, ts, total, cust_name, cust_gstin FROM sales WHERE day BETWEEN ? AND ? ORDER BY ts, no', from, to);
  const sLines = all(db, `SELECT l.sale_id, l.name, l.unit, l.hsn, l.q_m, l.gst, l.net, l.tx FROM sale_lines l JOIN sales s ON s.id = l.sale_id
    WHERE s.day BETWEEN ? AND ? ORDER BY l.sale_id, l.i`, from, to);
  const rets = all(db, `SELECT r.id, r.no, r.day, r.ts, r.total, r.sale_no, s.day AS sale_day, s.cust_name, s.cust_gstin FROM returns r JOIN sales s ON s.id = r.sale_id
    WHERE r.day BETWEEN ? AND ? ORDER BY r.ts, r.no`, from, to);
  const rLines = all(db, `SELECT l.return_id, l.name, l.unit, l.q_m, l.gst, l.amt, l.tx, COALESCE(sl.hsn, '') AS hsn FROM return_lines l
    JOIN returns r ON r.id = l.return_id LEFT JOIN sale_lines sl ON sl.sale_id = r.sale_id AND sl.i = l.i
    WHERE r.day BETWEEN ? AND ? ORDER BY l.return_id, l.i`, from, to);

  const badGstin = new Set<string>();
  /** who the customer is for GST: registered (valid GSTIN) or not, and where the supply goes */
  const party = (gstinRaw: string, no: string) => {
    const gstin = String(gstinRaw || '').trim().toUpperCase();
    const reg = GSTIN_RE.test(gstin) && !!gstState(gstin);
    if (gstin && !reg) badGstin.add(no);
    const inter = !!shopGstin && isInterState(shopGstin, gstin);
    const pos = inter || reg ? gstin.slice(0, 2) : shopState;
    return { gstin: reg ? gstin : '', reg, inter, pos };
  };

  const b2b: GstB2B[] = [], cn: GstCn[] = [];
  const b2cMap = new Map<string, GstB2C>(), hsnMap = new Map<string, GstHsn>();
  const totals = { b2b: zero(), b2c: zero(), cdnr: zero(), cn: zero(), net: zero() };

  const hsnRow = (hsn: string, rate: number, unit: string, name: string) => {
    const uqc = uqcOf(unit), k = `${hsn}|${uqc}|${rate}`;
    let h = hsnMap.get(k);
    if (!h) hsnMap.set(k, (h = { hsn, desc: name, uqc, qty: 0, rate, value: 0, ...zero() }));
    return h;
  };
  const b2cRow = (rate: number, pos: string, inter: boolean) => {
    const k = `${rate}|${pos}|${inter ? 1 : 0}`;
    let r = b2cMap.get(k);
    if (!r) b2cMap.set(k, (r = { rate, pos, posName: stateName(pos), inter, docs: 0, ...zero() }));
    return r;
  };

  // ----- invoices -----
  const linesBy = new Map<string, typeof sLines>();
  for (const l of sLines) (linesBy.get(l.sale_id) || linesBy.set(l.sale_id, []).get(l.sale_id)!).push(l);
  let noHsn = 0;
  for (const s of sales) {
    const p = party(s.cust_gstin, s.no);
    const lines = linesBy.get(s.id) || [];
    const byRate = new Map<number, { tx: number; tax: number }>();
    const byHsn = new Map<string, { hsn: string; rate: number; unit: string; name: string; q: number; tx: number; tax: number }>();
    for (const l of lines) {
      const r = byRate.get(l.gst) || { tx: 0, tax: 0 }; r.tx += l.tx; r.tax += l.net - l.tx; byRate.set(l.gst, r);
      if (!l.hsn) noHsn++;
      const hk = `${l.hsn}|${uqcOf(l.unit)}|${l.gst}`;
      const h = byHsn.get(hk) || { hsn: l.hsn, rate: l.gst, unit: l.unit, name: l.name, q: 0, tx: 0, tax: 0 };
      h.q += l.q_m; h.tx += l.tx; h.tax += l.net - l.tx; byHsn.set(hk, h);
    }
    for (const [rate, r] of [...byRate].sort((a, b) => a[0] - b[0])) {
      const t = split(r.tx, r.tax, p.inter);
      if (p.reg) {
        b2b.push({ no: s.no, d: s.day, gstin: p.gstin, name: s.cust_name, pos: p.pos, posName: stateName(p.pos), inter: p.inter, rate, value: s.total, ...t });
        add(totals.b2b, t);
      } else {
        const row = b2cRow(rate, p.pos, p.inter);
        add(row, t); row.docs++;
        add(totals.b2c, t);
      }
    }
    for (const h of byHsn.values()) {
      const row = hsnRow(h.hsn, h.rate, h.unit, h.name);
      const t = split(h.tx, h.tax, p.inter);
      add(row, t); row.qty += h.q; row.value += h.tx + h.tax;
    }
  }

  // ----- credit notes (returns) -----
  const rBy = new Map<string, typeof rLines>();
  for (const l of rLines) (rBy.get(l.return_id) || rBy.set(l.return_id, []).get(l.return_id)!).push(l);
  for (const r of rets) {
    const p = party(r.cust_gstin, r.sale_no);
    const lines = rBy.get(r.id) || [];
    const byRate = new Map<number, { tx: number; tax: number }>();
    const byHsn = new Map<string, { hsn: string; rate: number; unit: string; name: string; q: number; tx: number; tax: number }>();
    for (const l of lines) {
      const x = byRate.get(l.gst) || { tx: 0, tax: 0 }; x.tx += l.tx; x.tax += l.amt - l.tx; byRate.set(l.gst, x);
      const hk = `${l.hsn}|${uqcOf(l.unit)}|${l.gst}`;
      const h = byHsn.get(hk) || { hsn: l.hsn, rate: l.gst, unit: l.unit, name: l.name, q: 0, tx: 0, tax: 0 };
      h.q += l.q_m; h.tx += l.tx; h.tax += l.amt - l.tx; byHsn.set(hk, h);
    }
    for (const [rate, x] of [...byRate].sort((a, b) => a[0] - b[0])) {
      const t = split(x.tx, x.tax, p.inter);
      cn.push({ no: r.no, d: r.day, saleNo: r.sale_no, saleDay: r.sale_day, gstin: p.gstin, name: r.cust_name, pos: p.pos, inter: p.inter, rate, value: r.total, type: p.reg ? 'B2B' : 'B2C', ...t });
      add(totals.cn, t);
      if (p.reg) add(totals.cdnr, t);
      else { const row = b2cRow(rate, p.pos, p.inter); add(row, t, -1); add(totals.b2c, t, -1); }
    }
    for (const h of byHsn.values()) {
      const row = hsnRow(h.hsn, h.rate, h.unit, h.name);
      const t = split(h.tx, h.tax, p.inter);
      add(row, t, -1); row.qty -= h.q; row.value -= h.tx + h.tax;
    }
  }
  add(totals.net, totals.b2b); add(totals.net, totals.b2c); add(totals.net, totals.cdnr, -1);

  if (badGstin.size) warnings.push(`These bills have a customer GSTIN that is not valid, so they are reported as B2C: ${[...badGstin].slice(0, 10).join(', ')}${badGstin.size > 10 ? ` and ${badGstin.size - 10} more` : ''}.`);
  if (noHsn) warnings.push(`${noHsn} bill ${noHsn === 1 ? 'line has' : 'lines have'} no HSN code. Add HSN codes to the products so the HSN summary is complete.`);

  const docs: GstDocs[] = [];
  if (sales.length) docs.push({ kind: 'Invoices for outward supply', from: sales[0].no, to: sales[sales.length - 1].no, count: sales.length, cancelled: 0 });
  if (rets.length) docs.push({ kind: 'Credit notes', from: rets[0].no, to: rets[rets.length - 1].no, count: rets.length, cancelled: 0 });

  return {
    from, to, shopGstin, shopState,
    b2b,
    b2c: [...b2cMap.values()].filter((r) => r.taxable || r.tax).sort((a, b) => a.rate - b.rate || a.pos.localeCompare(b.pos)),
    hsn: [...hsnMap.values()].map((h) => ({ ...h, qty: fromM(h.qty) })).filter((h) => h.qty || h.taxable || h.tax)
      .sort((a, b) => a.hsn.localeCompare(b.hsn) || a.rate - b.rate),
    cn, docs, totals, warnings,
  };
}

/* ----- CSV ----- */
/** One CSV cell. Text that a spreadsheet would run as a formula (= + - @, tab, CR) gets a ' in front. */
export function csvCell(v: unknown) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
const n2 = (p: number) => (p / 100).toFixed(2);
const q3 = (q: number) => String(Math.round(q * 1000) / 1000);
const posText = (pos: string) => (pos ? `${pos}-${stateName(pos)}` : '');

function csv(reply: FastifyReply, name: string, rows: unknown[][]) {
  reply.header('Content-Type', 'text/csv; charset=utf-8');
  reply.header('Content-Disposition', `attachment; filename="${name}"`);
  reply.header('Cache-Control', 'no-store');
  return '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export async function gstRoutes(app: FastifyInstance, { db, requireFeature }: Deps) {
  const range = (q: unknown) => {
    const f = z.object({ from: date, to: date }).parse(q);
    if (f.from > f.to) throw new HttpError(400, 'The start date is after the end date.');
    if ((Date.parse(f.to) - Date.parse(f.from)) / 864e5 > 366) throw new HttpError(400, 'Choose at most one year.');
    return f;
  };

  app.get('/api/gst', async (req) => {
    needOwner(req);
    requireFeature('gst_reports');
    const f = range(req.query);
    return gstReport(db, f.from, f.to);
  });

  app.get('/api/gst.csv', async (req, reply) => {
    needOwner(req);
    requireFeature('gst_reports');
    const f = range(req.query);
    const part = z.object({ part: z.enum(['b2b', 'b2c', 'hsn', 'cn']) }).parse(req.query).part;
    const g = gstReport(db, f.from, f.to);
    const file = `gstr1-${part}-${f.from}-to-${f.to}.csv`;
    if (part === 'b2b') {
      return csv(reply, file, [<unknown[]>['GSTIN of recipient', 'Receiver name', 'Invoice number', 'Invoice date', 'Invoice value', 'Place of supply', 'Reverse charge', 'Invoice type', 'Rate', 'Taxable value', 'IGST', 'CGST', 'SGST', 'Cess']]
        .concat(g.b2b.map((r) => [r.gstin, r.name, r.no, r.d, n2(r.value), posText(r.pos), 'N', 'Regular B2B', r.rate, n2(r.taxable), n2(r.igst), n2(r.cgst), n2(r.sgst), '0.00'])));
    }
    if (part === 'b2c') {
      return csv(reply, file, [<unknown[]>['Type', 'Place of supply', 'Rate', 'Taxable value', 'IGST', 'CGST', 'SGST', 'Cess', 'Bills']]
        .concat(g.b2c.map((r) => ['OE', posText(r.pos), r.rate, n2(r.taxable), n2(r.igst), n2(r.cgst), n2(r.sgst), '0.00', r.docs])));
    }
    if (part === 'hsn') {
      return csv(reply, file, [<unknown[]>['HSN', 'Description', 'UQC', 'Total quantity', 'Total value', 'Rate', 'Taxable value', 'IGST', 'CGST', 'SGST', 'Cess']]
        .concat(g.hsn.map((r) => [r.hsn, r.desc, r.uqc, q3(r.qty), n2(r.value), r.rate, n2(r.taxable), n2(r.igst), n2(r.cgst), n2(r.sgst), '0.00'])));
    }
    return csv(reply, file, [<unknown[]>['Type', 'GSTIN of recipient', 'Receiver name', 'Note number', 'Note date', 'Original invoice', 'Original invoice date', 'Note type', 'Place of supply', 'Note value', 'Rate', 'Taxable value', 'IGST', 'CGST', 'SGST', 'Cess']]
      .concat(g.cn.map((r) => [r.type, r.gstin, r.name, r.no, r.d, r.saleNo, r.saleDay, 'C', posText(r.pos), n2(r.value), r.rate, n2(r.taxable), n2(r.igst), n2(r.cgst), n2(r.sgst), '0.00'])));
  });
}
