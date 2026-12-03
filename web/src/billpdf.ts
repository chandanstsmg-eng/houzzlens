/* Everything a bill shows, and the bill as a PDF. No browser APIs here: the server uses this too, to send
   the very same PDF on WhatsApp. Money in paise. */
import { fmt, fmtDY, fmtT, fmtD, qf } from './format.ts';
import { rateSplit, inWords, gstState, isInterState } from '../../shared/calc.ts';
import type { Sale, Shop, Pay } from '../../shared/types.ts';

export const payLabel = (p: Pay) => p.mode === 'split'
  ? ([['cash', 'cash'], ['upi', 'UPI'], ['card', 'card'], ['credit', 'on credit']] as const).filter(([k]) => p[k]).map(([k, l]) => l + ' ' + fmt(p[k] ?? 0)).join(', ')
  : ({ cash: 'cash', upi: 'UPI', card: 'card', credit: 'on credit' } as Record<string, string>)[p.mode] || 'exchange';

/** A quotation is drawn with the bill layout; this is all that differs. */
export interface QuoteDoc { validUntil: string }
/** Pro khata: what was paid now, what went on the customer's account, and what they owe after this bill. */
export const khataOf = (s: Sale) => (s.pay.credit ? { now: s.pay.cash + s.pay.upi + s.pay.card, credit: s.pay.credit, due: s.customer?.balance ?? null } : null);

export const cap = (s: string) => s.replace(/^./, (c) => c.toUpperCase());
export const money = (p: number) => (p < 0 ? '−' : '') + (Math.abs(p) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const phone = (p: string) => (/^\d{10}$/.test(p) ? p.slice(0, 5) + ' ' + p.slice(5) : p);
export const PAPERS: [Shop['paper'], string][] = [['a4', 'A4'], ['a5', 'A5'], ['80mm', '80 mm receipt']];

/** Everything an invoice shows, worked out once for the screen, the printer and the PDF. */
export function facts(s: Sale, shop: Shop, quote?: QuoteDoc) {
  const gst = !!shop.gstin;   // without a GSTIN the shop issues a plain bill, not a tax invoice
  const igst = gst && isInterState(shop.gstin, s.cust.gstin);
  const split = rateSplit(s.lines);
  const tax = split.reduce((a, r) => ({ tx: a.tx + r.tx, cgst: a.cgst + r.cgst, sgst: a.sgst + r.sgst, tax: a.tax + r.tax }), { tx: 0, cgst: 0, sgst: 0, tax: 0 });
  const shopState = gstState(shop.gstin), custState = gstState(s.cust.gstin);
  const supply = custState || shopState;
  return {
    gst, igst, split, tax, shopState, custState,
    title: quote ? 'Quotation' : gst ? 'Tax invoice' : 'Bill',
    noLabel: quote ? 'Quotation no.' : gst ? 'Invoice no.' : 'Bill no.',
    supply: supply ? `${supply.name} (${supply.code})` : '',
    paid: quote ? '' : s.refund ? `Refunded in cash ${fmt(s.refund)}` : cap(payLabel(s.pay)),
    quote, khata: quote ? null : khataOf(s),
    qty: s.lines.reduce((a, l) => a + l.q, 0),
  };
}


/** The bill as a PDF document (jsPDF), the same in the browser and on the server. */
export function makeBillPDF(jsPDF: any, s: Sale, sh: Shop, paper: Shop['paper'] = sh.paper): any {
  const f = facts(s, sh), c = s.cust;
  if (paper === '80mm') {
    // draw once to measure the length, then again on a roll cut to fit
    const h = drawReceipt(new jsPDF({ unit: 'mm', format: [80, 1000] }), s, sh, f) + 6;
    const doc = new jsPDF({ unit: 'mm', format: [80, h] });
    drawReceipt(doc, s, sh, f);
    return doc;
  }
  const a4 = paper === 'a4', W = a4 ? 210 : 148, H = a4 ? 297 : 210, M = a4 ? 12 : 8, R = W - M, k = a4 ? 1 : 0.8;
  const doc = new jsPDF({ unit: 'mm', format: a4 ? 'a4' : 'a5' });
  const fs = (n: number) => doc.setFontSize(n * k + (a4 ? 0 : 0.6));
  const bold = (b = true) => doc.setFont('helvetica', b ? 'bold' : 'normal');
  const T = (t: string | string[], x: number, y: number, o?: any) => doc.text(t, x, y, o || {});
  const rs = (p: number) => money(p).replace('−', '-');
  const line = (y: number, w = 0.2, x1 = M, x2 = R) => { doc.setLineWidth(w); doc.line(x1, y, x2, y); };
  const box = (x: number, y: number, w: number, h: number) => { doc.setLineWidth(0.25); doc.rect(x, y, w, h); };
  let y = M + 4;

  // title band
  bold(); fs(11); T(f.title.toUpperCase(), W / 2, y, { align: 'center' }); bold(false); fs(7); T('Original for recipient', R, y, { align: 'right' });
  y += 3; line(y, 0.4);
  // shop
  y += 6; bold(); fs(15); T(sh.name, M, y); bold(false); fs(8.5);
  for (const l of doc.splitTextToSize(sh.addr || '', W - 2 * M)) { y += 4.2; T(l, M, y); }
  const ids = [sh.phone && 'Phone ' + sh.phone, sh.gstin && 'GSTIN ' + sh.gstin, f.shopState && `State ${f.shopState.name} (${f.shopState.code})`].filter(Boolean) as string[];
  if (ids.length) { y += 4.2; T(ids.join('    '), M, y); }
  y += 4;
  // parties
  const top = y, half = (W - 2 * M) / 2, ph = 27 * (a4 ? 1 : 0.95);
  box(M, top, W - 2 * M, ph); doc.line(M + half, top, M + half, top + ph);
  let yl = top + 5; fs(7); doc.setTextColor(100); T('BILL TO', M + 3, yl); doc.setTextColor(0);
  yl += 5; bold(); fs(10); T(c.name || 'Walk-in customer', M + 3, yl); bold(false); fs(8.5);
  if (c.phone) { yl += 4.4; T('Mobile ' + phone(c.phone), M + 3, yl); }
  if (c.gstin) { yl += 4.4; T('GSTIN ' + c.gstin, M + 3, yl); }
  if (f.custState) { yl += 4.4; T(`State ${f.custState.name} (${f.custState.code})`, M + 3, yl); }
  const factsRows: [string, string][] = [[f.gst ? 'Invoice no.' : 'Bill no.', s.no], ['Date', fmtDY(s.d) + ', ' + fmtT(s.ts)], ...(f.gst && f.supply ? [['Place of supply', f.supply] as [string, string]] : []), ['Payment', f.paid.replace(/₹/g, 'Rs. ')], ['Billed by', s.byName]];
  let yr = top + 5;
  for (const [a, b] of factsRows) { doc.setTextColor(100); fs(8); T(a, M + half + 3, yr); doc.setTextColor(0); bold(a.includes('no.')); fs(8.5); T(b, R - 3, yr, { align: 'right' }); bold(false); yr += 4.6; }
  y = top + ph + 5;
  // items
  const cols = f.gst ? [M + 2, M + 10, R - 66 * k - 4, R - 44 * k, R - 24 * k - 4, R - 2] : [M + 2, M + 10, R - 52 * k, R - 26 * k, 0, R - 2];
  const head = () => {
    doc.setFillColor(240, 237, 230); doc.rect(M, y - 4.2, W - 2 * M, 6.4, 'F');
    bold(); fs(8); T('#', cols[0], y); T('Item', cols[1], y); T('Qty', cols[2], y, { align: 'right' }); T('Rate', cols[3], y, { align: 'right' });
    if (f.gst) T('GST', cols[4], y, { align: 'right' }); T('Amount', cols[5], y, { align: 'right' }); bold(false);
    y += 2.2; line(y, 0.3); y += 4.6;
  };
  head();
  const nameW = cols[2] - cols[1] - 22 * k;
  s.lines.forEach((l, i) => {
    const nm = doc.splitTextToSize(l.n, nameW) as string[];
    const rowH = nm.length * 4 + (f.gst && l.hsn ? 3.6 : 0) + 2.4;
    if (y + rowH > H - M - 12) { doc.addPage(); y = M + 6; head(); }
    fs(8.5); T(String(i + 1), cols[0], y); T(nm, cols[1], y); T(qf(l.q) + ' ' + l.u, cols[2], y, { align: 'right' }); T(rs(l.r), cols[3], y, { align: 'right' });
    if (f.gst) T(l.g + '%', cols[4], y, { align: 'right' }); T(rs(Math.round(l.q * l.r)), cols[5], y, { align: 'right' });
    if (f.gst && l.hsn) { doc.setTextColor(110); fs(7); T('HSN ' + l.hsn, cols[1], y + nm.length * 4 - 0.6); doc.setTextColor(0); }
    y += rowH; line(y - 3.4, 0.1);
  });
  bold(); fs(8.5); T(`${s.lines.length} ${s.lines.length === 1 ? 'item' : 'items'}`, cols[1], y); T(qf(f.qty), cols[2], y, { align: 'right' }); T(rs(s.sub), cols[5], y, { align: 'right' }); bold(false);
  y += 2.4; line(y, 0.3); y += 6;
  // summary: GST table on the left, totals on the right
  const need = 44 + (f.gst ? f.split.length * 4.4 : 0);
  if (y + need > H - M) { doc.addPage(); y = M + 6; }
  const sumTop = y, tx = R - 62 * k;
  let yt = sumTop;
  const tot = (a: string, b: string, big = false) => { bold(big); fs(big ? 11 : 8.5); T(a, tx, yt); T(b, R - 2, yt, { align: 'right' }); bold(false); yt += big ? 6.4 : 4.6; };
  tot('Items total', rs(s.sub)); if (s.disc) tot('Discount', '- ' + rs(s.disc)); if (f.gst) { doc.setTextColor(100); tot('Includes GST', rs(f.tax.tax)); doc.setTextColor(0); }
  if (s.round) tot('Round off', (s.round > 0 ? '+ ' : '- ') + rs(Math.abs(s.round)));
  yt += 1; doc.setFillColor(29, 27, 24); doc.rect(tx - 3, yt - 5, R - tx + 3, 8, 'F'); doc.setTextColor(255); tot('Grand total', 'Rs. ' + rs(s.total), true); doc.setTextColor(0);
  if (s.credit) { tot('Less return ' + s.credit.no, '- ' + rs(s.credit.amt)); if (!f.khata) tot(s.refund ? 'Refunded' : 'Paid', 'Rs. ' + rs(s.refund || s.total - s.credit.amt)); }
  if (f.khata) { tot('Paid now', rs(f.khata.now)); tot('On credit', rs(f.khata.credit)); if (f.khata.due !== null) tot('Balance due', 'Rs. ' + rs(f.khata.due), true); }
  let yg = sumTop;
  if (f.gst) {
    const gx = [M + 2, M + 36 * k, M + 56 * k, M + 76 * k, M + 96 * k];
    bold(); fs(7.5); T('GST rate', gx[0], yg); T('Taxable', gx[1], yg, { align: 'right' });
    if (f.igst) { T('IGST', gx[2], yg, { align: 'right' }); } else { T('CGST', gx[2], yg, { align: 'right' }); T('SGST', gx[3], yg, { align: 'right' }); }
    T('Total tax', gx[4], yg, { align: 'right' }); bold(false); yg += 1.6; line(yg, 0.2, M, gx[4] + 1); yg += 3.8;
    const row = (a: string, r: { tx: number; cgst: number; sgst: number; tax: number }, b = false) => {
      bold(b); fs(7.5); T(a, gx[0], yg); T(rs(r.tx), gx[1], yg, { align: 'right' });
      if (f.igst) T(rs(r.tax), gx[2], yg, { align: 'right' }); else { T(rs(r.cgst), gx[2], yg, { align: 'right' }); T(rs(r.sgst), gx[3], yg, { align: 'right' }); }
      T(rs(r.tax), gx[4], yg, { align: 'right' }); bold(false); yg += 4.2;
    };
    f.split.forEach((r) => row(r.g + '%', r));
    line(yg - 3, 0.2, M, gx[4] + 1); row('Total', f.tax, true);
  }
  yg += 2; doc.setTextColor(100); fs(7); T('AMOUNT IN WORDS', M + 2, yg); doc.setTextColor(0); fs(8.5);
  for (const l of doc.splitTextToSize(inWords(s.total), tx - M - 8)) { yg += 4.2; T(l, M + 2, yg); }
  y = Math.max(yt, yg) + 8;
  // footer: terms and signature
  if (y + 26 > H - M) { doc.addPage(); y = M + 6; }
  line(y - 4, 0.2);
  if (sh.footer) { doc.setTextColor(100); fs(7); T('TERMS', M + 2, y); doc.setTextColor(0); fs(8); let yy = y; for (const l of doc.splitTextToSize(sh.footer, half - 6)) { yy += 4; T(l, M + 2, yy); } }
  fs(8.5); T('For ' + sh.name, R - 2, y, { align: 'right' }); line(y + 14, 0.2, R - 52 * k, R); fs(7.5); T('Authorised signatory', R - 2, y + 18, { align: 'right' });
  doc.setTextColor(120); fs(7); T(`This is a computer-generated ${f.gst ? 'invoice' : 'bill'}. Thank you for shopping with us.`, W / 2, H - M + 2, { align: 'center' });
  return doc;
}

/** Draws the 80 mm receipt and returns how long it is, in mm. */
function drawReceipt(doc: any, s: Sale, sh: Shop, f: ReturnType<typeof facts>): number {
  const W = 80, M = 4, R = W - M, c = s.cust;
  const rs = (p: number) => money(p).replace('−', '-');
  let y = 7;
  const T = (t: string | string[], x: number, o?: any) => doc.text(t, x, y, o || {});
  const center = (t: string, size: number, b = false) => { doc.setFont('helvetica', b ? 'bold' : 'normal'); doc.setFontSize(size); for (const l of doc.splitTextToSize(t, W - 2 * M)) { T(l, W / 2, { align: 'center' }); y += size * 0.42; } };
  const dash = () => { doc.setLineDashPattern([0.8, 0.8], 0); doc.setLineWidth(0.15); doc.line(M, y, R, y); doc.setLineDashPattern([], 0); y += 3.6; };
  const pair = (a: string, b: string, bold = false, size = 7.5) => { doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size); T(a, M); T(b, R, { align: 'right' }); y += size * 0.45; };
  center(sh.name, 11, true); if (sh.addr) center(sh.addr, 7); if (sh.phone) center('Phone ' + sh.phone, 7); if (sh.gstin) center('GSTIN ' + sh.gstin, 7);
  y += 1; center(f.title.toUpperCase(), 8.5, true); dash();
  pair((f.gst ? 'Invoice ' : 'Bill ') + s.no, fmtD(s.d) + ' ' + fmtT(s.ts)); pair(c.name || 'Walk-in customer', c.phone ? phone(c.phone) : ''); if (c.gstin) pair('GSTIN ' + c.gstin, '');
  dash();
  for (const l of s.lines) {
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5);
    for (const n of doc.splitTextToSize(l.n, W - 2 * M)) { T(n, M); y += 3.3; }
    pair(`  ${qf(l.q)} ${l.u} x ${rs(l.r)}${f.gst ? ' @' + l.g + '%' : ''}`, rs(Math.round(l.q * l.r)));
    y += 0.6;
  }
  dash();
  pair(`Items total (${s.lines.length})`, rs(s.sub)); if (s.disc) pair('Discount', '- ' + rs(s.disc)); if (s.round) pair('Round off', rs(s.round));
  y += 1; pair('TOTAL', 'Rs. ' + rs(s.total), true, 10); y += 1;
  if (s.credit) pair('Less return ' + s.credit.no, '- ' + rs(s.credit.amt));
  pair('Paid by', f.paid.replace(/₹/g, 'Rs. '));
  if (f.khata) { pair('Paid now', rs(f.khata.now)); pair('On credit', rs(f.khata.credit)); if (f.khata.due !== null) pair('Balance due', 'Rs. ' + rs(f.khata.due), true, 9); }
  if (f.gst) { dash(); for (const r of f.split) pair(`GST ${r.g}% on ${rs(r.tx)}`, f.igst ? 'IGST ' + rs(r.tax) : `C ${rs(r.cgst)} S ${rs(r.sgst)}`, false, 6.8); }
  dash(); if (sh.footer) center(sh.footer, 6.8); center(`Billed by ${s.byName}. Thank you!`, 6.8);
  return y;
}

