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

/** GST state codes: the first two digits of a GSTIN. */
const GST_STATES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana',
  '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland',
  '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand',
  '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory',
};
export function gstState(gstin: string) {
  const code = String(gstin || '').slice(0, 2);
  return GST_STATES[code] ? { code, name: GST_STATES[code] } : null;
}
/** A sale to a registered business in another state is taxed as IGST instead of CGST + SGST. */
export const isInterState = (shopGstin: string, custGstin: string) =>
  !!(gstState(shopGstin) && gstState(custGstin) && shopGstin.slice(0, 2) !== custGstin.slice(0, 2));

/** A customer's 10-digit Indian phone number as plain digits, or null if it is not one.
    Accepts how people write it: spaces, dashes, +91, 91 or a leading 0. */
export function normPhone(s: string) {
  let d = String(s).replace(/[\s\-().]/g, '');
  if (!/^\+?\d+$/.test(d)) return null;
  d = d.replace(/^\+/, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^\d{10}$/.test(d) ? d : null;
}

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

const UNIT_RE = /^(pcs?|nos?|no\.?|kgs?|mtrs?|m|ltrs?|l|box(es)?|bags?|rolls?|pkts?|sets?|pairs?|ft|units?|each|ea)\.?$/i;
const SKIP_RE = /^(bill(ed)? to|ship(ped)? to|sold to|buyer|consignee|deliver(y|ed)? to|total|sub ?total|grand|cgst|sgst|igst|gst|round|freight|amount in|taxable|net amount|discount|bank|a\/c|ifsc|invoice|bill no|date|gstin|phone|mobile|thank|e\.? ?& ?o\.?e|declaration|terms|signature|for )/i;

/** Pulls item lines out of messy invoice text (OCR, PDF, pasted): finds the description and the
 *  quantity and rate among the numbers, preferring a pair whose product matches an amount on the line. */
function parseLoose(rows: string[]) {
  const out: { text: string; qty: number; rate: number | null }[] = [];
  for (const raw of rows) {
    const row = raw.replace(/[|]/g, ' ').replace(/₹|Rs\.?/gi, ' ').replace(/\s+/g, ' ').trim();
    if (row.length < 4 || SKIP_RE.test(row)) continue;
    const toks = row.split(' ');
    const isNum = (t: string) => /^[\d,]+(\.\d+)?$/.test(t);
    // the description starts at the first word and runs up to the numbers block at the end of the line
    const s = toks.findIndex((t) => /[a-z]{2,}/i.test(t) && !UNIT_RE.test(t));
    if (s < 0) continue;
    let e: number;
    // an HSN code (4–8 digits followed by more numbers) marks the end of the description
    const h = toks.findIndex((t, i) => i > s && /^\d{4,8}$/.test(t) && toks.slice(i + 1).filter(isNum).length >= 2);
    if (h > s) e = h - 1;
    else {
      // otherwise walk back from the end over numbers, units and percentages: at most qty, rate and amount
      e = toks.length - 1; let n = 0;
      while (e > s && (isNum(toks[e]) || UNIT_RE.test(toks[e]) || /%$/.test(toks[e]))) { if (isNum(toks[e]) && ++n > 3) break; e--; }
    }
    let name = toks.slice(s, e + 1).join(' ');
    const after = toks.slice(h > s ? h + 1 : e + 1);
    const nums: number[] = [], unitAfter: boolean[] = [];
    after.forEach((t, i) => {
      if (/%$/.test(t)) return;
      const n = parseNum(t);
      if (isNum(t) && n > 0) { nums.push(n); unitAfter.push(UNIT_RE.test(after[i + 1] || '')); }
    });
    if (!nums.length) {
      // "Teflon Tape 50" — the quantity may be the last token of the run
      const m = /^(.*\D)\s(\d+(\.\d+)?)$/.exec(name);
      if (!m) continue;
      name = m[1]; nums.push(Number(m[2])); unitAfter.push(false);
    }
    let qty = 0, rate: number | null = null;
    // bills print quantity before rate; the pair whose product equals a later amount is the one
    found: for (let i = 0; i < nums.length; i++) for (let j = i + 1; j < nums.length; j++) {
      for (let k = j + 1; k < nums.length; k++) {
        const want = nums[i] * nums[j];
        if (want > 0 && Math.abs(want - nums[k]) <= Math.max(1, nums[k] * 0.01)) {
          qty = nums[i]; rate = nums[j];
          // "Rate Qty Amount" layouts: the unit word sits after the quantity
          if (unitAfter[j] && !unitAfter[i]) { qty = nums[j]; rate = nums[i]; }
          break found;
        }
      }
    }
    if (!qty) {
      const ui = unitAfter.indexOf(true);
      qty = ui >= 0 ? nums[ui] : nums[0];
      const rest = nums.filter((_, i) => i !== (ui >= 0 ? ui : 0));
      rate = rest.length ? rest[0] : null;
    }
    name = name.replace(/^\d+[.)]?\s+/, '').trim();
    if (name.length >= 3 && qty > 0 && qty < 1e6) out.push({ text: name, qty, rate });
  }
  return out;
}

/** Read item lines from pasted text, a CSV/Excel sheet, a PDF's text or OCR output. */
export function parseInvoiceText(text: string) {
  const all = String(text).split(/\r?\n/).map((r) => r.trim()).filter(Boolean);
  // commas inside Indian amounts (18,250.00 or 1,01,933.28) do not make a line comma-separated
  const cols = (r: string) => r.replace(/(\d),(?=\d)/g, '$1');
  const tabular = all.filter((r) => r.includes('\t') || (cols(r).match(/,/g) || []).length >= 1).length >= all.length * 0.6;
  const strict = tabular ? parseStrict(all) : [];
  return strict.length ? strict : parseLoose(all);
}

function parseStrict(rows: string[]) {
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

/** Text reduced to comparable words: lower case, "6 A" -> "6a", "1.5sqmm" -> "1.5 sqmm". */
export function normText(s: string) {
  return String(s).toLowerCase()
    .replace(/(\d)\s+(a|w|mm|m|kg|g|ltr|l|inch|in|ft|sq)\b/g, '$1$2')
    .replace(/[^a-z0-9.]+/g, ' ').replace(/\s+/g, ' ').trim();
}
const words = (s: string) => normText(s).split(' ').filter((w) => w.length > 1 || /\d/.test(w));
/** Edit distance ≤ 1 for longer words, to forgive OCR slips like "Finolcx" or "Swltch". */
function near(a: string, b: string) {
  if (a === b) return true;
  if (a.length < 4 || b.length < 4 || Math.abs(a.length - b.length) > 1 || /\d/.test(a + b)) return false;
  let i = 0, j = 0, d = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++d > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return d + (a.length - i) + (b.length - j) <= 1;
}

/** Best catalogue match for an invoice line: exact code first, then shared words (numbers must agree). */
export function matchProduct(text: string, products: { id: string; sku: string; name: string }[]) {
  const t = String(text).toLowerCase();
  const tw = words(text);
  let best: string | null = null, score = 0;
  for (const p of products) {
    if (p.sku && p.sku.length >= 3 && new RegExp(`(^|[^a-z0-9])${p.sku.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`).test(t)) return p.id;
    const pw = words(p.name);
    if (!pw.length) continue;
    const hit = pw.filter((w) => tw.some((x) => near(w, x))).length;
    // sizes and ratings (6a, 16a, 1.5, 90m) must not contradict
    const pn = pw.filter((w) => /\d/.test(w)), tn = tw.filter((w) => /\d/.test(w));
    if (pn.length && tn.length && !pn.some((w) => tn.includes(w))) continue;
    // nor the brand: names start with it ("Ambuja Cement PPC" is not "ACC Cement PPC"), so when neither
    // first word appears anywhere in the other name, they are different products
    const brandOf = (ws: string[]) => (ws[0] && /^[a-z]{3,}$/.test(ws[0]) ? ws[0] : '');
    const pb = brandOf(pw), tb = brandOf(tw);
    if (pb && tb && !tw.some((x) => near(pb, x)) && !pw.some((x) => near(tb, x))) continue;
    const sc = hit / Math.max(pw.length, Math.min(tw.length, pw.length + 3));
    if (sc > score) { score = sc; best = p.id; }
  }
  return score >= 0.55 ? best : null;
}

/** Rounds a price (paise) up to a tidy shelf price: ₹1 steps under ₹100, ₹5 under ₹1,000, then ₹10. */
export function tidyPrice(p: number) {
  const step = p < 10000 ? 100 : p < 100000 ? 500 : 1000;
  return Math.max(step, Math.ceil(p / step) * step);
}
/** Selling price (GST included) for a purchase cost (before GST) and a margin on cost. */
export function priceFor(cost: number, gst: number, markupPct: number) {
  return tidyPrice(Math.round(cost * (1 + markupPct / 100) * (1 + gst / 100)));
}
/** Margin on the selling price before GST, in %. */
export function marginOf(price: number, cost: number, gst: number) {
  const ex = (price * 100) / (100 + gst);
  return ex > 0 ? ((ex - cost) / ex) * 100 : 0;
}

export const EXP_CATS =['Rent', 'Salaries', 'Electricity', 'Transport', 'Loading & unloading', 'Tea & refreshments', 'Repairs', 'Packaging', 'Miscellaneous'];
export const UNITS = ['pcs', 'kg', 'm', 'ft', 'ltr', 'box', 'bag', 'roll', 'pkt', 'set'];
export const GST_RATES = [0, 5, 12, 18, 28];
