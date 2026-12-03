import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Product } from '../../shared/types.ts';
import { Icon } from './icons.tsx';

/* ----- router: real URLs, no library ----- */
const routeSubs = new Set<() => void>();
window.addEventListener('popstate', () => routeSubs.forEach((f) => f()));
export function navigate(path: string, replace = false) {
  if (location.pathname + location.search === path) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  routeSubs.forEach((f) => f());
  window.scrollTo(0, 0);
}
const subRoute = (f: () => void) => { routeSubs.add(f); return () => { routeSubs.delete(f); }; };
export const useRoute = () => useSyncExternalStore(subRoute, () => location.pathname);
/** Pages that read ?query values re-render when only the query changes (tabs, filters, ?open=). */
export const useUrl = () => useSyncExternalStore(subRoute, () => location.pathname + location.search);

/* ----- toasts ----- */
type T = { id: number; msg: string; bad: boolean };
let toasts: T[] = [];
const toastSubs = new Set<() => void>();
let tid = 0;
export function toast(msg: string, bad = false) {
  const t = { id: ++tid, msg, bad };
  toasts = [...toasts, t];
  toastSubs.forEach((f) => f());
  setTimeout(() => { toasts = toasts.filter((x) => x !== t); toastSubs.forEach((f) => f()); }, bad ? 5200 : 3000);
}
export const toastErr = (e: unknown) => toast(e instanceof Error ? e.message : 'Something went wrong. Try again.', true);
export function Toasts() {
  const list = useSyncExternalStore((f) => { toastSubs.add(f); return () => toastSubs.delete(f); }, () => toasts);
  return <div id="toast" aria-live="polite">{list.map((t) => <div key={t.id} className={t.bad ? 'bad' : ''} role={t.bad ? 'alert' : undefined}>{t.msg}</div>)}</div>;
}

/* ----- tooltip (charts use data-tip) ----- */
export function Tooltip() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const mv = (e: MouseEvent) => {
      const tip = ref.current!; const el = (e.target as Element)?.closest?.('[data-tip]') as HTMLElement | null;
      if (!el) { tip.style.display = 'none'; return; }
      tip.textContent = el.dataset.tip || ''; tip.style.display = 'block';
      const w = tip.offsetWidth, h = tip.offsetHeight;
      tip.style.left = Math.min(window.innerWidth - w - 8, e.clientX + 14) + 'px';
      tip.style.top = Math.max(8, e.clientY - h - 10) + 'px';
    };
    document.addEventListener('mousemove', mv);
    return () => document.removeEventListener('mousemove', mv);
  }, []);
  return <div id="tip" ref={ref} />;
}

/* ----- modal ----- */
let openModals = 0;
export const modalOpen = () => openModals > 0;
/** Overlay only; the child supplies the .dlg box (as a div or a form). */
export function Modal({ children, onClose, label }: { children: ReactNode; onClose: () => void; label?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    openModals++;
    const prev = document.activeElement as HTMLElement | null;
    const f = box.current?.querySelector<HTMLElement>('input:not([type=hidden]):not([disabled]),select,textarea,button.pri');
    f?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close.current(); } };
    document.addEventListener('keydown', key);
    return () => { openModals--; document.removeEventListener('keydown', key); prev?.focus?.(); };
  }, []);
  return createPortal(
    <div id="modal" className="on" role="dialog" aria-modal="true" aria-label={label} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} className="fadein" style={{ display: 'contents' }}>{children}</div>
    </div>, document.body);
}
export function DlgHead({ title, onClose, children }: { title: ReactNode; onClose?: () => void; children?: ReactNode }) {
  return <header><h2>{title}</h2>{children}{onClose && <button className="icon-btn" type="button" onClick={onClose} aria-label="Close"><Icon name="x" size={16} /></button>}</header>;
}

/** The one search field used on every page: icon inside, clear button once there is text. */
export function SearchBox({ value, onChange, placeholder, label = 'Search', big, autoFocus, inputRef, onKeyDown, onClear, id }: {
  value: string; onChange: (v: string) => void; placeholder: string; label?: string; big?: boolean; autoFocus?: boolean;
  inputRef?: React.Ref<HTMLInputElement>; onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void; onClear?: () => void; id?: string;
}) {
  return (
    <div className={'search' + (big ? ' big' : '')} role="search">
      <Icon name="search" size={big ? 18 : 16} />
      <input ref={inputRef} id={id} className="inp" type="search" value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={onKeyDown}
        placeholder={placeholder} aria-label={label} autoFocus={autoFocus} autoComplete="off" spellCheck={false} />
      {value && <button type="button" className="search-x" aria-label="Clear search" onClick={() => { onChange(''); onClear?.(); }}><Icon name="x" size={14} /></button>}
    </div>
  );
}

/** Yes/no question. Resolves through onYes; shows a spinner while it runs. */
export function Confirm({ title, text, yes, onYes, onClose }: { title: string; text: ReactNode; yes: string; onYes: () => Promise<unknown> | void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal onClose={onClose} label={title}>
      <div className="dlg">
        <DlgHead title={title} />
        <div className="body"><p style={{ margin: 0 }}>{text}</p></div>
        <footer>
          <button className="btn" type="button" onClick={onClose}>Cancel</button>
          <button className="btn dark" type="button" disabled={busy} onClick={async () => { setBusy(true); try { await onYes(); onClose(); } catch (e) { toastErr(e); setBusy(false); } }}>{busy ? <span className="spin sm" /> : yes}</button>
        </footer>
      </div>
    </Modal>
  );
}

/* ----- small pieces ----- */
export const stockState = (p: Pick<Product, 'stock' | 'min'>) => (p.stock <= 0 ? 'out' : p.stock <= p.min ? 'low' : 'ok');
export function StockPill({ p }: { p: Product }) {
  if (!p.active) return <span className="pill plain">Hidden</span>;
  const s = stockState(p);
  return s === 'out' ? <span className="pill bad">Out of stock</span> : s === 'low' ? <span className="pill warn">Low stock</span> : <span className="pill ok">In stock</span>;
}

export function Seg<V extends string>({ value, options, onChange, label, small }: { value: V; options: [V, string][]; onChange: (v: V) => void; label?: string; small?: boolean }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([k, l]) => <button key={k} type="button" aria-pressed={value === k} style={small ? { height: 30 } : undefined} onClick={() => onChange(k)}>{l}</button>)}
    </div>
  );
}

export function DateIn({ label, value, onChange, max }: { label: string; value: string; onChange: (v: string) => void; max?: string }) {
  return <label className="fld"><span>{label}</span><input type="date" className="inp" value={value} max={max} onChange={(e) => onChange(e.target.value)} /></label>;
}

export function Empty({ children }: { children: ReactNode }) { return <div className="empty">{children}</div>; }
export function Loading({ cols }: { cols: number }) { return <tr className="loadrow"><td colSpan={cols}><span className="spin sm" /> Loading…</td></tr>; }

export function PageHead({ title, sub, children }: { title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return <div className="phead"><div><h1>{title}</h1>{sub && <div className="muted small">{sub}</div>}</div>{children && <div className="acts">{children}</div>}</div>;
}

/** Downloads a server file (CSV, backup) through the browser. */
export async function download(url: string) {
  try {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || 'The download failed.'); }
    const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || 'download';
    saveBlob(await res.blob(), name);
  } catch (e) { toastErr(e); }
}
export function saveBlob(b: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(b); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  toast('Saved ' + name);
}

/** Holds the latest value without re-running effects. */
export function useLatest<T>(v: T) { const r = useRef(v); r.current = v; return r; }
