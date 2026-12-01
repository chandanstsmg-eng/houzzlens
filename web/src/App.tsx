import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useBoot, useShop, useAlerts, useLive, api, queryClient, invalidate } from './api.ts';
import { navigate, useRoute, Toasts, Tooltip, toast, toastErr } from './ui.tsx';
import { setTz } from './format.ts';
import { loadWork } from './store.ts';
import { BRAND, Logo } from './brand.tsx';
import { SetupScreen, ConnectScreen, PinScreen } from './views/Login.tsx';
import { Billing } from './views/Billing.tsx';
import { Dashboard } from './views/Dashboard.tsx';
import { Inventory } from './views/Inventory.tsx';
import { Products } from './views/Products.tsx';
import { Prices } from './views/Prices.tsx';
import { Stock } from './views/Stock.tsx';
import { Suppliers } from './views/Suppliers.tsx';
import { Bills } from './views/Bills.tsx';
import { Returns } from './views/Returns.tsx';
import { Expenses } from './views/Expenses.tsx';
import { Reports } from './views/Reports.tsx';
import { Staff } from './views/Staff.tsx';
import { Settings } from './views/Settings.tsx';
import type { Me } from '../../shared/types.ts';

type Page = { path: string; label: string; el: () => ReactNode; owner?: boolean; cashierLabel?: string; badge?: 'alerts' };
const PAGES: (Page | string)[] = [
  { path: '/dashboard', label: 'Dashboard', el: () => <Dashboard />, owner: true },
  { path: '/billing', label: 'Billing', el: () => <Billing /> },
  { path: '/returns', label: 'Returns & exchange', el: () => <Returns /> },
  { path: '/bills', label: 'Bills', el: () => <Bills /> },
  'Stock room',
  { path: '/inventory', label: 'Inventory', el: () => <Inventory />, owner: true, badge: 'alerts' },
  { path: '/stock', label: 'Stock in', el: () => <Stock />, owner: true },
  { path: '/suppliers', label: 'Suppliers', el: () => <Suppliers />, owner: true },
  { path: '/products', label: 'Products', cashierLabel: 'Price & stock check', el: () => <Products /> },
  { path: '/prices', label: 'Prices', el: () => <Prices />, owner: true },
  'Money',
  { path: '/expenses', label: 'Expenses', el: () => <Expenses />, owner: true },
  { path: '/reports', label: 'Reports', el: () => <Reports />, owner: true },
  'Shop',
  { path: '/staff', label: 'Staff', el: () => <Staff />, owner: true },
  { path: '/settings', label: 'Shop details', el: () => <Settings />, owner: true },
];

export function App() {
  const boot = useBoot();
  let body: ReactNode;
  if (boot.isPending) body = <div className="boot"><span className="spin" />Opening the shop…</div>;
  else if (boot.isError) body = <div className="boot"><p>{boot.error.message}</p><button className="btn" onClick={() => boot.refetch()}>Try again</button></div>;
  else {
    const b = boot.data;
    if (!b.setupDone) body = <SetupScreen />;
    else if (!b.deviceOk) body = <ConnectScreen shop={b.shop!} />;
    else if (!b.me) body = <PinScreen boot={b} />;
    else body = <Shell me={b.me} key={b.me.id} />;
  }
  return <>{body}<Toasts /><Tooltip /></>;
}

/** A sale on any counter pushed something low: tell the owner here and, if allowed, on the desktop. */
function onAlert(a: { title: string; body: string }) {
  invalidate(['products']);
  toast(a.title + '. ' + a.body);
  try {
    if ('Notification' in window && Notification.permission === 'granted' && document.visibilityState !== 'visible') new Notification(a.title, { body: a.body, icon: '/favicon.svg', tag: 'rivetra-stock' });
  } catch { /* some browsers block notifications from pages; the toast is enough */ }
}

function Shell({ me }: { me: Me }) {
  const path = useRoute();
  const shop = useShop();
  const owner = me.role === 'owner';
  const alerts = useAlerts(owner);
  const live = useLive(true, owner ? onAlert : undefined);
  useMemo(() => loadWork(me.id), [me.id]);
  useEffect(() => { if (shop.data) setTz(shop.data.tz); }, [shop.data]);

  const pages = PAGES.filter((p) => (typeof p === 'string' ? owner : !p.owner || owner));
  const page = pages.find((p): p is Page => typeof p !== 'string' && p.path === path);
  useEffect(() => { if (!page) navigate(owner ? '/dashboard' : '/billing', true); }, [page, owner]);
  const urgent = (alerts.data || []).filter((a) => a.kind !== 'soon').length;

  const lock = async () => {
    try { await api('POST', '/api/logout'); } catch (e) { toastErr(e); }
    queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'boot' });
    await queryClient.refetchQueries({ queryKey: ['boot'] });
  };

  return (
    <div className="shell">
      <aside className="rail">
        <div>
          <div className="brand"><div className="brand-row"><Logo size={26} /><b>{BRAND}</b></div><span>{shop.data?.name}</span></div>
          <div className="tape thin" />
        </div>
        <nav className="nav" aria-label="Main">
          {pages.map((p, i) => typeof p === 'string'
            ? <div className="grp" key={i}>{p}</div>
            : <button key={p.path} type="button" aria-current={p.path === path ? 'page' : undefined} onClick={() => navigate(p.path)}>
                <span>{!owner && p.cashierLabel ? p.cashierLabel : p.label}</span>
                {p.badge === 'alerts' && urgent > 0 && <span className="cnt" title={`${urgent} products need restocking`}>{urgent}</span>}
              </button>)}
        </nav>
        <div className={'sync' + (live ? '' : ' local')}><i />{live ? 'Live on all counters' : 'Reconnecting…'}</div>
        <div className="who">
          <div><b>{me.name}</b><span className="small">{owner ? 'Owner' : 'Cashier'}</span></div>
          <span style={{ display: 'flex', gap: 6 }}>
            {owner && <Bell count={(alerts.data || []).length} urgent={urgent} />}
            <button className="btn sm" type="button" onClick={lock}>Lock</button>
          </span>
        </div>
      </aside>
      <main className="main" id="main">
        {!live && <div className="offline">Connection to the shop server is lost. Bills cannot be saved until it is back. Retrying…</div>}
        {page ? page.el() : null}
      </main>
    </div>
  );
}

function Bell({ count, urgent }: { count: number; urgent: number }) {
  const [open, setOpen] = useState(false);
  const alerts = useAlerts(true);
  const box = useRef<HTMLDivElement>(null);
  const [perm, setPerm] = useState(typeof Notification !== 'undefined' ? Notification.permission : 'denied');
  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', out);
    return () => document.removeEventListener('mousedown', out);
  }, [open]);
  const list = alerts.data || [];
  return (
    <div className="bell" ref={box}>
      <button className="btn sm bell-btn" type="button" aria-label={`Stock alerts: ${count}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22Zm7-6V11a7 7 0 0 0-5.5-6.84V3a1.5 1.5 0 0 0-3 0v1.16A7 7 0 0 0 5 11v5l-2 2v1h18v-1l-2-2Z" /></svg>
        {count > 0 && <span className={'bell-n' + (urgent ? ' bad' : '')}>{count}</span>}
      </button>
      {open && (
        <div className="bell-pop fadein" role="dialog" aria-label="Stock alerts">
          <header><b>Stock alerts</b><button className="linkbtn" type="button" onClick={() => { setOpen(false); navigate('/inventory?f=reorder'); }}>Reorder list</button></header>
          <div className="bell-list">
            {list.length ? list.slice(0, 12).map((a) => (
              <button key={a.id} type="button" className="bell-item" onClick={() => { setOpen(false); navigate('/inventory?f=reorder'); }}>
                <span className={'dot ' + a.kind} /><span><b>{a.name}</b><span className="small muted" style={{ display: 'block' }}>{a.text}</span></span>
              </button>
            )) : <div className="empty">Nothing needs restocking.</div>}
            {list.length > 12 && <div className="small muted" style={{ padding: '6px 12px' }}>and {list.length - 12} more</div>}
          </div>
          {'Notification' in window && perm !== 'granted' && (
            <footer>{perm === 'denied' ? <span className="small muted">Desktop alerts are blocked in this browser’s site settings.</span>
              : <button className="btn sm" type="button" onClick={async () => setPerm(await Notification.requestPermission())}>Alert me on this computer</button>}</footer>
          )}
        </div>
      )}
    </div>
  );
}
