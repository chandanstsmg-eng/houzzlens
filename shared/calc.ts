/* Money maths shared by the server (which decides) and the browser (which previews).
   All money is integer paise. Prices include GST. Quantities are decimals rounded to 3 places. */

export const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
export const r3 = (q: number) => Math.round(q * 1000) / 1000;
export const parseNum = (s: unknown) => {
  const n = parseFloat(String(s ?? '').replace(/[,₹\s]/g, ''));
  return Number.isFinite(n) ? n : 0;
};
/** rupees text -> paise */
export const toP = (s: unknown) => Math.round(parseNum(s) * 100);

export interface CalcLine { q: number; r: number; g: number }
export interface CalcOut { gross: number; disc: number; net: number; tx: number; tax: number }
export interface Bill {
  lines: CalcOut[]; sub: number; disc: number; netSum: number; round: number; total: number;
  taxable: number; tax: number; credit: number; payable: number;
}

/** Bill maths. lines: q = quantity, r = rate (paise, GST included), g = GST %.
 *  The bill discount is spread over lines in proportion to their value; the last line takes the remainder
 *  so line discounts add up exactly. The total is rounded to the rupee. */
export function calcBill(lines: CalcLine[], discType: 'amt' | 'pct', discVal: number, creditP = 0): Bill {
  const gross = lines.map((l) => Math.round(l.q * l.r));
  const sub = sum(gross);
  let disc = discType === 'pct'
    ? Math.round((sub * Math.min(Math.max(discVal, 0), 100)) / 100)
    : Math.round(discVal * 100);
  disc = Math.max(0, Math.min(disc, sub));
  let left = disc;
  let lastIdx = -1;
  gross.forEach((g, i) => { if (g > 0) lastIdx = i; });
  const out = lines.map((l, i) => {
    const share = sub > 0 ? (i === lastIdx ? left : Math.min(left, Math.round((disc * gross[i]) / sub))) : 0;
    left -= share;
    const net = gross[i] - share;
    const tx = Math.round((net * 100) / (100 + l.g));
    return { gross: gross[i], disc: share, net, tx, tax: net - tx };
  });
  const netSum = sum(out.map((o) => o.net));
  const total = Math.round(netSum / 100) * 100;
  return {
    lines: out, sub, disc, netSum, round: total - netSum, total,
    taxable: sum(out.map((o) => o.tx)), tax: sum(out.map((o) => o.tax)),
    credit: creditP, payable: total - creditP,
  };
}

/** GST summary of stored bill lines, split into CGST and SGST (intra-state sale). */
export function rateSplit(lines: { g: number; tx: number; net: number }[]) {
  const m: Record<number, { tx: number; tax: number }> = {};
  lines.forEach((l) => {
    const e = (m[l.g] ||= { tx: 0, tax: 0 });
    e.tx += l.tx; e.tax += l.net - l.tx;
  });
  return Object.keys(m).map(Number).sort((a, b) => a - b).map((g) => {
    const t = m[g]; const c = Math.floor(t.tax / 2);
    return { g, tx: t.tx, cgst: c, sgst: t.tax - c, tax: t.tax };
  });
}

/** Refund for part of a bill line: whole remaining quantity returns exactly what is left of the line. */
export function refundFor(lineNet: number, lineQ: number, alreadyQ: number, alreadyAmt: number, q: number) {
  const avail = r3(lineQ - alreadyQ);
  return q >= avail ? lineNet - alreadyAmt : Math.round((lineNet * q) / lineQ);
}

/** Rupees in words, Indian numbering. */
export function inWords(paise: number) {
  const one = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const ten = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const two = (n: number) => (n < 20 ? one[n] : ten[Math.floor(n / 10)] + (n % 10 ? ' ' + one[n % 10] : ''));
  const three = (n: number) => (n >= 100 ? one[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' ' : '') : '') + two(n % 100);
  let n = Math.floor(Math.abs(paise) / 100);
  const ps = Math.abs(paise) % 100;
  if (n === 0 && ps === 0) return 'Zero rupees';
  const parts: string[] = [];
  const cr = Math.floor(n / 1e7); n %= 1e7;
  const lk = Math.floor(n / 1e5); n %= 1e5;
  const th = Math.floor(n / 1000); n %= 1000;
  if (cr) parts.push((cr >= 100 ? three(cr) : two(cr)) + ' Crore');
  if (lk) parts.push(two(lk) + ' Lakh');
  if (th) parts.push(two(th) + ' Thousand');
  if (n) parts.push(three(n));
  let s = parts.length ? 'Rupees ' + parts.join(' ') : '';
  if (ps) s += (s ? ' and ' : '') + two(ps) + ' Paise';
  return s + ' only';
}

/** Read "name, qty, rate" style lines from pasted text or a CSV when the AI reader is not available. */
export function parseInvoiceText(text: string) {
  const rows = String(text).split(/\r?\n/).map((r) => r.trim()).filter(Boolean);
  if (!rows.length) return [] as { text: string; qty: number; rate: number | null }[];
  const split = (r: string) => (r.includes('\t') ? r.split('\t') : r.includes(',') ? r.split(',') : r.split(/\s{2,}|\s\|\s/));
  let qi = -1, ni = -1, ri = -1, start = 0;
  split(rows[0]).map((c) => c.trim().toLowerCase()).forEach((c, i) => {
    if (qi < 0 && /^(qty|quantity|qnty|nos|pcs)\b/.test(c)) qi = i;
    if (ni < 0 && /(item|description|particular|product|name)/.test(c)) ni = i;
    if (ri < 0 && /(rate|price|cost)/.test(c)) ri = i;
  });
  if (qi >= 0) start = 1;
  const out: { text: string; qty: number; rate: number | null }[] = [];
  for (let k = start; k < rows.length; k++) {
    const cells = split(rows[k]).map((c) => c.trim()).filter((c) => c !== '');
    if (cells.length < 2) continue;
    if (/^(total|sub ?total|grand|cgst|sgst|igst|gst|round|freight|amount in)/i.test(cells.join(' '))) continue;
    let name: string, qty: number, rate: number | null = null;
    if (qi >= 0) {
      name = cells[ni >= 0 ? ni : 0]; qty = parseNum(cells[qi]);
      if (ri >= 0) rate = parseNum(cells[ri]) || null;
    } else {
      const ti = cells.findIndex((c) => /[a-z]{2,}/i.test(c));
      if (ti < 0) continue;
      name = cells[ti];
      const nums = cells.slice(ti + 1)
        .map((c) => c.replace(/(pcs|nos|kg|mtr|m|ltr|l|box|bag|roll|pkt|set)\.?$/i, '').trim())
        .filter((c) => /^[\d,.]+$/.test(c)).map(parseNum);
      if (!nums.length) continue;
      qty = nums[0]; rate = nums.length > 1 ? nums[1] : null;
    }
    if (name && qty > 0) out.push({ text: name, qty, rate });
  }
  return out;
}

/** Best catalogue match for an invoice line: exact code first, then shared words. */
export function matchProduct(text: string, products: { id: string; sku: string; name: string }[]) {
  const t = String(text).toLowerCase();
  const words = new Set(t.split(/[^a-z0-9.]+/).filter((w) => w.length > 1));
  let best: string | null = null, score = 0;
  for (const p of products) {
    if (p.sku && t.includes(p.sku.toLowerCase())) return p.id;
    const pw = p.name.toLowerCase().split(/[^a-z0-9.]+/).filter((w) => w.length > 1);
    if (!pw.length) continue;
    const hit = pw.filter((w) => words.has(w)).length;
    const sc = hit / Math.max(pw.length, words.size || 1);
    if (sc > score) { score = sc; best = p.id; }
  }
  return score >= 0.6 ? best : null;
}

export const EXP_CATS = ['Rent', 'Salaries', 'Electricity', 'Transport', 'Loading & unloading', 'Tea & refreshments', 'Repairs', 'Packaging', 'Miscellaneous'];
export const UNITS = ['pcs', 'kg', 'm', 'ft', 'ltr', 'box', 'bag', 'roll', 'pkt', 'set'];
export const GST_RATES = [0, 5, 12, 18, 28];
