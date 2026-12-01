/* Display helpers. Money arrives in paise; days are 'YYYY-MM-DD' in the shop's time zone. */
import { r3 } from '../../shared/calc.ts';

let TZ = 'Asia/Kolkata';
export const setTz = (tz: string) => { TZ = tz || 'Asia/Kolkata'; };

export const fmt = (p: number) => (p < 0 ? '−' : '') + '₹' + (Math.abs(p) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const fmt0 = (p: number) => (p < 0 ? '−' : '') + '₹' + Math.round(Math.abs(p) / 100).toLocaleString('en-IN');
export const fmtK = (p: number) => { const r = p / 100; return r >= 1e7 ? '₹' + +(r / 1e7).toFixed(2) + 'Cr' : r >= 1e5 ? '₹' + +(r / 1e5).toFixed(2) + 'L' : r >= 1000 ? '₹' + +(r / 1000).toFixed(1) + 'k' : '₹' + Math.round(r); };
/** paise -> plain input text */
export const rs = (p: number) => (p / 100).toFixed(2).replace(/\.00$/, '');
export const qf = (q: number) => String(r3(q));

export const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const p2 = (n: number) => String(n).padStart(2, '0');

export const dayKey = (ts: number) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts));
export const today = () => dayKey(Date.now());
export const dparse = (k: string) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
export const addDays = (k: string, n: number) => { const d = dparse(k); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()); };
export const dayDiff = (a: string, b: string) => Math.round((dparse(b).getTime() - dparse(a).getTime()) / 864e5);
export const fmtD = (k?: string | null) => { if (!k) return ''; const d = dparse(k); return d.getDate() + ' ' + MON[d.getMonth()]; };
export const fmtDY = (k?: string | null) => { if (!k) return ''; const d = dparse(k); return d.getDate() + ' ' + MON[d.getMonth()] + ' ' + d.getFullYear(); };
export const fmtT = (ts: number) => new Intl.DateTimeFormat('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(ts)).replace(/\s?([ap])\.?m\.?/i, (_m, a) => ' ' + a.toLowerCase() + 'm');
export const fmtDT = (ts: number) => fmtD(dayKey(ts)) + ', ' + fmtT(ts);

export function rangeOf(r: string, from: string, to: string): [string, string] {
  const t = today();
  if (r === 'today') return [t, t];
  if (r === '7d') return [addDays(t, -6), t];
  if (r === '30d') return [addDays(t, -29), t];
  if (r === 'month') return [t.slice(0, 8) + '01', t];
  const f = from || addDays(t, -6), e = to || t;
  return f <= e ? [f, e] : [e, f];
}

export const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
