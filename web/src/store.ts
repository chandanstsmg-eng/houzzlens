import { useSyncExternalStore } from 'react';

/* Work in progress on this counter (the open bill, held bills, the stock being received).
   Kept in this browser per person, so a refresh or a screen lock never loses a half-made bill. */

export interface CartLine { pid: string; qs: string; rs: string }
export interface Credit { amt: number; saleId: string; saleNo: string; lines: { i: number; q: number; damaged: boolean }[]; reason: string }
export interface Cart {
  lines: CartLine[]; discType: 'amt' | 'pct'; discS: string;
  custName: string; custPhone: string; custGstin: string;
  mode: 'cash' | 'upi' | 'card' | 'split' | 'credit'; cashS: string; upiS: string; cardS: string;
  credit: Credit | null;
  /** Pro khata: the customer account and the part of a split left on it (carts saved before may lack these) */
  customer?: CartCustomer | null; creditS?: string;
  /** Pro quotations: the quotation this bill is being made from */
  quote?: { id: string; no: string } | null;
}
export interface CartCustomer { id: string; name: string; phone: string; limit: number; balance: number }
export const blankCart = (): Cart => ({ lines: [], discType: 'amt', discS: '', custName: '', custPhone: '', custGstin: '', mode: 'cash', cashS: '', upiS: '', cardS: '', credit: null, customer: null, creditS: '', quote: null });

export interface Recv { supplier: string; supplierId?: string; inv: string; date: string; lines: { pid: string; qs: string; cs: string }[] }
export const blankRecv = (): Recv => ({ supplier: '', supplierId: '', inv: '', date: '', lines: [] });

interface Work { cart: Cart; held: { cart: Cart; ts: number }[]; recv: Recv }
const blank = (): Work => ({ cart: blankCart(), held: [], recv: blankRecv() });

let who = '';
let state: Work = blank();
const subs = new Set<() => void>();
const key = () => 'galla.work.' + who;

export function loadWork(staffId: string) {
  who = staffId;
  try { const raw = localStorage.getItem(key()); state = raw ? { ...blank(), ...JSON.parse(raw) } : blank(); } catch { state = blank(); }
  subs.forEach((f) => f());
}
export function setWork(fn: (w: Work) => Partial<Work>) {
  state = { ...state, ...fn(state) };
  if (who) { try { localStorage.setItem(key(), JSON.stringify(state)); } catch { /* storage full: keep in memory */ } }
  subs.forEach((f) => f());
}
export const getWork = () => state;
export const useWork = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => state);

export const setCart = (fn: (c: Cart) => Partial<Cart>) => setWork((w) => ({ cart: { ...w.cart, ...fn(w.cart) } }));
export const setRecv = (fn: (r: Recv) => Partial<Recv>) => setWork((w) => ({ recv: { ...w.recv, ...fn(w.recv) } }));
