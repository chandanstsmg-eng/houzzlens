/* WhatsApp helpers shared by the server (API sends, log) and the browser (wa.me links), so a bill reads the
   same whichever way it goes out. */

/** The number as WhatsApp wants it (country code, digits only), or null if it is not a usable Indian mobile.
    Digits only; 10 digits get 91 in front; 12 digits starting 91 are kept; anything else is refused. */
export function waNumber(phone: string): string | null {
  const d = String(phone ?? '').replace(/\D/g, '');
  if (d.length === 10) return '91' + d;
  if (d.length === 12 && d.startsWith('91')) return d;
  return null;
}

/** Click-to-chat link that opens WhatsApp with the message typed in. Indian 10-digit numbers get 91. */
export function waLink(phone: string, text = '') {
  const p = String(phone ?? '').replace(/\D/g, '');
  const n = p.length === 10 ? '91' + p : p;
  return `https://wa.me/${n}${text ? '?text=' + encodeURIComponent(text) : ''}`;
}

/** Template parameter text as Meta accepts it: no newlines, tabs or other line breaks (any whitespace but a plain space), no runs of more than 4 spaces, not empty. */
export function cleanParam(s: unknown, max = 200) {
  const t = String(s ?? '').replace(/[^\S ]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, max).trim();
  return t || '-';
}

/** Paise as plain rupees for a message: 1,234 or 1,234.50 (the template already says "Rs"). */
export function rupees(p: number) {
  const r = Math.abs(p) / 100;
  const s = r.toLocaleString('en-IN', { minimumFractionDigits: p % 100 ? 2 : 0, maximumFractionDigits: 2 });
  return (p < 0 ? '-' : '') + s;
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** yyyy-mm-dd -> 3 Dec 2026 */
export function waDay(k: string) {
  const [y, m, d] = String(k).split('-').map(Number);
  return y && m && d ? `${d} ${MON[m - 1]} ${y}` : String(k);
}

export interface BillFacts { shop: string; footer?: string; no: string; day: string; items: number; total: number; customer?: string }

/** The bill as a chat message, for the wa.me link. */
export function billText(b: BillFacts) {
  return [
    b.customer ? `Hi ${b.customer},` : '',
    `Thank you for shopping at ${b.shop}.`,
    `Bill ${b.no} dated ${waDay(b.day)}`,
    `${b.items} ${b.items === 1 ? 'item' : 'items'}, total Rs ${rupees(b.total)}`,
    b.footer || 'Visit again.',
  ].filter(Boolean).join('\n');
}

/** Body parameters of the bill_receipt template: [customerName, shopName, billNo, amountRupees, date]. */
export const billParams = (b: BillFacts) => [b.customer || 'Customer', b.shop, b.no, rupees(b.total), waDay(b.day)].map((x) => cleanParam(x));
