import { QueryClient, useQuery, keepPreviousData } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { Customer, Statement, Quote, QuoteSummary } from '../../shared/types.ts';
import type { WaStatus, WaLogRow, GstReport } from '../../shared/types.ts';
import type { Bootstrap, Product, Shop, Sale, SaleSummary, ReturnRec, StockIn, Move, Expense, Stats, StaffRow, Device, Supplier, SupplierDetail, Analytics, Alert, PriceChange } from '../../shared/types.ts';

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, refetchOnWindowFocus: true, retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 },
  },
});

export async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method, credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the shop server. Check the internet connection and try again.');
  }
  const data = res.headers.get('content-type')?.includes('json') ? await res.json().catch(() => ({})) : null;
  if (!res.ok) {
    // session ended elsewhere (blocked, counter removed, expired): go back to the sign-in screen
    if (res.status === 401 && !url.startsWith('/api/login') && !url.startsWith('/api/counter')) queryClient.invalidateQueries({ queryKey: ['boot'] });
    throw new ApiError(res.status, (data && data.error) || 'Something went wrong. Try again.');
  }
  return data as T;
}
export const get = <T,>(url: string) => api<T>('GET', url);
export const qs = (o: Record<string, unknown>) => {
  const p = new URLSearchParams();
  Object.entries(o).forEach(([k, v]) => { if (v !== '' && v != null) p.set(k, String(v)); });
  const s = p.toString();
  return s ? '?' + s : '';
};

/* ----- queries ----- */
export const useBoot = () => useQuery({ queryKey: ['boot'], queryFn: () => get<Bootstrap>('/api/bootstrap'), staleTime: 60_000, retry: 3 });
export const useShop = () => useQuery({ queryKey: ['settings'], queryFn: () => get<Shop>('/api/settings'), staleTime: 300_000 });
export const useProducts = () => useQuery({ queryKey: ['products'], queryFn: () => get<Product[]>('/api/products') });
export const useSale = (id: string | null) => useQuery({ queryKey: ['sale', id], queryFn: () => get<Sale>(`/api/sales/${id}`), enabled: !!id });
export const useSales = (f: Record<string, unknown>) => useQuery({ queryKey: ['sales', f], queryFn: () => get<{ rows: SaleSummary[]; count: number; total: number }>('/api/sales' + qs(f)), placeholderData: keepPreviousData });
export const useReturns = (f: Record<string, unknown>) => useQuery({ queryKey: ['returns', f], queryFn: () => get<{ rows: ReturnRec[]; count: number; total: number }>('/api/returns' + qs(f)), placeholderData: keepPreviousData });
export const useStockIn = (f: Record<string, unknown>) => useQuery({ queryKey: ['stockin', f], queryFn: () => get<StockIn[]>('/api/stock-in' + qs(f)), placeholderData: keepPreviousData });
export const useSuppliers = () => useQuery({ queryKey: ['suppliers'], queryFn: () => get<Supplier[]>('/api/suppliers') });
export const useSupplier = (id: string | null) => useQuery({ queryKey: ['supplier', id], queryFn: () => get<SupplierDetail>(`/api/suppliers/${id}`), enabled: !!id });
export const useAnalytics = () => useQuery({ queryKey: ['analytics'], queryFn: () => get<Analytics>('/api/analytics'), staleTime: 60_000 });
export const useAlerts = (enabled: boolean) => useQuery({ queryKey: ['alerts'], queryFn: () => get<Alert[]>('/api/alerts'), enabled, staleTime: 60_000, refetchInterval: 5 * 60_000 });
export const usePriceHistory = (id: string | null) => useQuery({ queryKey: ['prices', id], queryFn: () => get<PriceChange[]>(`/api/products/${id}/prices`), enabled: !!id });
export const useQuickIds = () => useQuery({ queryKey: ['quick'], queryFn: () => get<string[]>('/api/products/quick'), staleTime: 300_000 });
export const useLastReceived = () => useQuery({ queryKey: ['lastrecv'], queryFn: () => get<Record<string, { d: string; supplier: string }>>('/api/stock/last-received') });
export const useMoves = (f: Record<string, unknown>, enabled = true) => useQuery({ queryKey: ['moves', f], queryFn: () => get<{ rows: Move[]; count: number; unitsIn: number; unitsOut: number }>('/api/moves' + qs(f)), placeholderData: keepPreviousData, enabled });
export const useStats = (from: string, to: string, enabled = true) => useQuery({ queryKey: ['stats', from, to], queryFn: () => get<Stats>('/api/stats' + qs({ from, to })), placeholderData: keepPreviousData, enabled });
export const useExpenses = (f: Record<string, unknown>) => useQuery({ queryKey: ['expenses', f], queryFn: () => get<Expense[]>('/api/expenses' + qs(f)), placeholderData: keepPreviousData });
export const useStaff = () => useQuery({ queryKey: ['staff'], queryFn: () => get<StaffRow[]>('/api/staff') });
export const useDevices = () => useQuery({ queryKey: ['devices'], queryFn: () => get<Device[]>('/api/devices') });

/* Pro: customer credit (khata) and quotations */
export const useCustomers = (f: Record<string, unknown>, enabled = true) => useQuery({ queryKey: ['customers', f], queryFn: () => get<Customer[]>('/api/customers' + qs(f)), placeholderData: keepPreviousData, enabled });
export const useCustomer = (id: string | null) => useQuery({ queryKey: ['customer', id], queryFn: () => get<Customer>(`/api/customers/${id}`), enabled: !!id });
export const useStatement = (id: string | null, f: Record<string, unknown>) => useQuery({ queryKey: ['statement', id, f], queryFn: () => get<Statement>(`/api/customers/${id}/statement` + qs(f)), enabled: !!id, placeholderData: keepPreviousData });
export const useQuotes = (f: Record<string, unknown>) => useQuery({ queryKey: ['quotes', f], queryFn: () => get<QuoteSummary[]>('/api/quotes' + qs(f)), placeholderData: keepPreviousData });
export const useQuote = (id: string | null) => useQuery({ queryKey: ['quote', id], queryFn: () => get<Quote>(`/api/quotes/${id}`), enabled: !!id });

/* WhatsApp (links for every plan, automatic sending on Pro) and GST returns (Pro) */
export const useWaStatus = () => useQuery({ queryKey: ['wastatus'], queryFn: () => get<WaStatus>('/api/whatsapp/status'), staleTime: 300_000 });
export const useWaLog = (enabled = true) => useQuery({ queryKey: ['walog'], queryFn: () => get<WaLogRow[]>('/api/whatsapp/log'), enabled, refetchInterval: 60_000 });
export const useGst = (from: string, to: string) => useQuery({ queryKey: ['gst', from, to], queryFn: () => get<GstReport>('/api/gst' + qs({ from, to })), placeholderData: keepPreviousData });

/* ----- live updates from other counters ----- */
const TOPIC_KEYS: Record<string, string[]> = {
  products: ['products', 'lastrecv', 'analytics', 'alerts', 'supplier', 'prices'],
  sales: ['sales', 'sale', 'stats', 'staff', 'analytics', 'alerts'],
  returns: ['returns', 'sale', 'sales', 'stats', 'analytics'],
  stock: ['stockin', 'moves', 'suppliers', 'supplier', 'lastrecv', 'stats', 'analytics', 'alerts'],
  suppliers: ['suppliers', 'supplier'],
  expenses: ['expenses', 'stats', 'analytics'],
  staff: ['staff', 'boot'],
  settings: ['settings', 'boot'],
  devices: ['devices'],
  customers: ['customers', 'customer', 'statement', 'stats'],
  quotes: ['quotes', 'quote'],
};
export function invalidate(topics: string[]) {
  const keys = new Set(topics.flatMap((t) => TOPIC_KEYS[t] || [t]));
  queryClient.invalidateQueries({ predicate: (q) => keys.has(String(q.queryKey[0])) });
}

/** Listens for changes made on other counters. Returns whether the live link is up. */
export function useLive(enabled: boolean, onAlert?: (a: { title: string; body: string }) => void) {
  const [up, setUp] = useState(true);
  useEffect(() => {
    if (!enabled) return;
    let es: EventSource | null = null, retry: ReturnType<typeof setTimeout> | undefined, downSince = 0;
    const open = () => {
      es = new EventSource('/api/events');
      es.addEventListener('open', () => {
        if (downSince) invalidate(Object.keys(TOPIC_KEYS));   // catch up on anything missed while offline
        downSince = 0; setUp(true);
      });
      es.addEventListener('changed', (e) => { try { invalidate(JSON.parse((e as MessageEvent).data).topics); } catch { /* ignore */ } });
      es.addEventListener('signout', () => queryClient.invalidateQueries({ queryKey: ['boot'] }));
      es.addEventListener('alert', (e) => { try { onAlert?.(JSON.parse((e as MessageEvent).data)); } catch { /* ignore */ } });
      es.addEventListener('error', () => {
        if (!downSince) downSince = Date.now();
        setTimeout(() => { if (downSince && Date.now() - downSince > 4000) setUp(false); }, 4500);
        if (es && es.readyState === EventSource.CLOSED) { retry = setTimeout(() => { queryClient.invalidateQueries({ queryKey: ['boot'] }); open(); }, 5000); }
      });
    };
    open();
    // release the connection the moment the page is left, so tabs never exhaust the browser's connection limit
    const hide = () => es?.close();
    const show = (e: PageTransitionEvent) => { if (e.persisted) open(); };
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    return () => { es?.close(); clearTimeout(retry); window.removeEventListener('pagehide', hide); window.removeEventListener('pageshow', show); };
  }, [enabled]);
  return up;
}

/** File -> base64 (without the data: prefix) for upload. */
export const fileToB64 = (f: Blob) => new Promise<string>((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result).split(',')[1] || '');
  r.onerror = () => rej(new Error('read failed'));
  r.readAsDataURL(f);
});
