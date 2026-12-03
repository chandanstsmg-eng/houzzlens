/* Console API calls. A 401 anywhere means the console session ended: show the sign-in screen. */
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { api, ApiError, queryClient, qs } from '../api.ts';
import type { Overview, CompanyRow, CompanyDetail, Payment, AuditRow, PlansSettings, WhatsAppView, AdminRow, SessionRow } from '../../../shared/platform-api.ts';

export interface PAdmin { id: string; email: string; name: string; totp: boolean }

export async function papi<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  try {
    return await api<T>(method, url, body);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401 && url !== '/api/platform/login') queryClient.setQueryData(['pme'], null);
    throw e;
  }
}
const get = <T,>(url: string) => papi<T>('GET', url);

/** Refetches everything the console shows after a change. */
export const refresh = (...keys: string[]) => queryClient.invalidateQueries({ predicate: (q) => !keys.length || keys.includes(String(q.queryKey[0])) });

export const useMe = () => useQuery({
  queryKey: ['pme'], staleTime: 300_000, retry: false,
  queryFn: async () => {
    try { return (await api<{ admin: PAdmin }>('GET', '/api/platform/me')).admin; }
    catch (e) { if (e instanceof ApiError && e.status === 401) return null; throw e; }
  },
});
export const useOverview = () => useQuery({ queryKey: ['p-overview'], queryFn: () => get<Overview>('/api/platform/overview') });
export const useCompanies = (f: Record<string, unknown>) => useQuery({ queryKey: ['p-companies', f], queryFn: () => get<CompanyRow[]>('/api/platform/companies' + qs(f)), placeholderData: keepPreviousData });
export const useCompany = (id: string) => useQuery({ queryKey: ['p-company', id], queryFn: () => get<CompanyDetail>(`/api/platform/companies/${encodeURIComponent(id)}`) });
export const usePayments = (f: Record<string, unknown>) => useQuery({ queryKey: ['p-payments', f], queryFn: () => get<{ rows: Payment[]; count: number; total: number }>('/api/platform/payments' + qs(f)), placeholderData: keepPreviousData });
export const useAudit = (f: Record<string, unknown>) => useQuery({ queryKey: ['p-audit', f], queryFn: () => get<{ rows: AuditRow[]; total: number; page: number; size: number; actions: string[] }>('/api/platform/audit' + qs(f)), placeholderData: keepPreviousData });
export const usePlans = () => useQuery({ queryKey: ['p-plans'], queryFn: () => get<PlansSettings>('/api/platform/plans') });
export const useWhatsApp = () => useQuery({ queryKey: ['p-wa'], queryFn: () => get<WhatsAppView>('/api/platform/whatsapp') });
export const useAdmins = () => useQuery({ queryKey: ['p-admins'], queryFn: () => get<AdminRow[]>('/api/platform/admins') });
export const useAccount = () => useQuery({ queryKey: ['p-account'], queryFn: () => get<{ admin: PAdmin; sessions: SessionRow[] }>('/api/platform/account') });
