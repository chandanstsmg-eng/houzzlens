import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useBoot, useShop, useAlerts, useLive, api, queryClient, invalidate } from './api.ts';
import { navigate, useRoute, Toasts, Tooltip, toast, toastErr } from './ui.tsx';
import { setTz } from './format.ts';
import { loadWork } from './store.ts';
import { BRAND, Logo } from './brand.tsx';
import { Icon, type IconName } from './icons.tsx';
import { SetupScreen, ConnectScreen, PinScreen, CompanyScreen, BlockedScreen } from './views/Login.tsx';
import { ProGate, PlanBanner, useFeature } from './plan.tsx';
import type { Feature } from '../../shared/plans.ts';
import { Billing } from './views/Billing.tsx';
import { Dashboard } from './views/Dashboard.tsx';
import { Inventory } from './views/Inventory.tsx';
import { Products } from './views/Products.tsx';
import { Prices } from './views/Prices.tsx';
import { Stock } from './views/Stock.tsx';
import { Suppliers } from './views/Suppliers.tsx';
import { Bills } from './views/Bills.tsx';
import { Quotes } from './views/Quotes.tsx';
import { Customers } from './views/Customers.tsx';
import { Returns } from './views/Returns.tsx';
import { Expenses } from './views/Expenses.tsx';
import { Reports } from './views/Reports.tsx';
import { Gst } from './views/Gst.tsx';
import { Staff } from './views/Staff.tsx';
import { Settings } from './views/Settings.tsx';
import type { Me } from '../../shared/types.ts';

/** feature: a Pro page. Shops without it still see it in the menu, marked Pro, with what it does. */
type Page = { path: string; label: string; icon: IconName; el: () => ReactNode; owner?: boolean; cashierLabel?: string; badge?: 'alerts'; feature?: Feature };
const PAGES: (Page | string)[] = [
  { path: '/dashboard', label: 'Overview', icon: 'dashboard', el: () => <Dashboard />, owner: true },
  { path: '/billing', label: 'Billing', icon: 'billing', el: () => <Billing /> },
  { path: '/returns', label: 'Returns & exchange', icon: 'returns', el: () => <Returns /> },
  { path: '/bills', label: 'Bills', icon: 'bills', el: () => <Bills /> },
  { path: '/quotes', label: 'Quotations', icon: 'bills', el: () => <Quotes />, feature: 'quotations' },
  'Stock room',
  { path: '/inventory', label: 'Inventory', icon: 'inventory', el: () => <Inventory />, owner: true, badge: 'alerts' },
  { path: '/stock', label: 'Stock in', icon: 'stockin', el: () => <Stock />, owner: true },
  { path: '/suppliers', label: 'Suppliers', icon: 'suppliers', el: () => <Suppliers />, owner: true },
  { path: '/products', label: 'Products', icon: 'products', cashierLabel: 'Price & stock check', el: () => <Products /> },
  { path: '/prices', label: 'Prices', icon: 'prices', el: () => <Prices />, owner: true },
  'Money',
  { path: '/customers', label: 'Customers', icon: 'staff', el: () => <Customers />, feature: 'khata' },
  { path: '/expenses', label: 'Expenses', icon: 'expenses', el: () => <Expenses />, owner: true },
  { path: '/reports', label: 'Reports', icon: 'reports', el: () => <Reports />, owner: true },
  { path: '/gst', label: 'GST returns', icon: 'bills', el: () => <Gst />, owner: true, feature: 'gst_reports' },
  'Shop',
  { path: '/staff', label: 'Staff', icon: 'staff', el: () => <Staff />, owner: true },
  { path: '/settings', label: 'Shop details', icon: 'shop', el: () => <Settings />, owner: true },
];

const RAIL_KEY = 'rivetra.rail';

/** Full screen: the browser's tabs and address bar go away and the app fills the whole monitor.
    Esc (or the same button) brings them back. Hidden where the browser can't do it (e.g. iPhone). */
function useFullscreen() {
  const can = typeof document !== 'undefined' && !!document.fullscreenEnabled;
  const [on, setOn] = useState(() => !!document.fullscreenElement);
  useEffect(() => {
    const sync = () => setOn(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);
  const toggle = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    } catch { toast('This browser did not allow full screen. Press F11 instead.'); }
  };
  return { can, on, toggle };
}
const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

export function App() {
  const boot = useBoot();
  let body: ReactNode;
  if (boot.isPending) body = <div className="boot"><span className="spin" />Opening the shop…</div>;
  else if (boot.isError) body = <div className="boot"><p>{boot.error.message}</p><button className="btn" onClick={() => boot.refetch()}>Try again</button></div>;
  else {
    const b = boot.data;
    if (b.needCompany) body = <CompanyScreen />;
    else if (b.blocked) body = <BlockedScreen boot={b} />;
    else if (!b.setupDone) body = <SetupScreen />;
    else if (!b.deviceOk) body = <ConnectScreen shop={b.shop!} platform={!!b.company} />;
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

  // a slim icon-only rail gives the billing catalogue more room; remembered on this computer
  const [slim, setSlim] = useState(() => localStorage.getItem(RAIL_KEY) === 'slim');
  const toggleRail = () => setSlim((s) => { localStorage.setItem(RAIL_KEY, s ? 'full' : 'slim'); return !s; });
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); toggleRail(); } };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);
  const syncText = live ? 'Live on all counters' : 'Reconnecting…';
  const fs = useFullscreen();
  useEffect(() => {
    // Ctrl+Shift+F, so the shortcut works inside the app without fighting the browser's own F11
    const key = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'f') { e.preventDefault(); fs.toggle(); } };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);
  const fsBtn = (cls: string) => fs.can && (
    <button className={'icon-btn ' + cls} type="button" onClick={fs.toggle} aria-pressed={fs.on}
      title={(fs.on ? 'Exit full screen' : 'Full screen') + ' (Ctrl+Shift+F)'} aria-label={fs.on ? 'Exit full screen' : 'Full screen'}>
      <Icon name={fs.on ? 'fullscreenExit' : 'fullscreen'} />
    </button>
  );

  // phones and tablets: the sidebar is a drawer behind a menu button
  const [menu, setMenu] = useState(false);
  const railRef = useRef<HTMLElement>(null);
  useEffect(() => { setMenu(false); }, [path]);
  useEffect(() => {
    if (!menu) return;
    railRef.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false); };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [menu]);
  const pageLabel = page ? (!owner && page.cashierLabel ? page.cashierLabel : page.label) : '';

  return (
    <div className={'shell' + (slim ? ' slim' : '')}>
      <header className="topbar">
        <button className="icon-btn" type="button" onClick={() => setMenu(true)} aria-label="Open menu" aria-expanded={menu} aria-controls="main-nav"><Icon name="menu" size={20} /></button>
        <div className="tb-title"><Logo size={26} /><span>{pageLabel}</span></div>
        {fsBtn('tb-fs')}
        {owner && <Bell count={(alerts.data || []).length} urgent={urgent} />}
      </header>
      {menu && <div className="scrim" onClick={() => setMenu(false)} aria-hidden="true" />}
      <aside className={'rail' + (menu ? ' open' : '')} ref={railRef}>
        <div className="brand">
          <Logo size={30} />
          <div className="brand-t"><b>{BRAND}</b><span title={shop.data?.name}>{shop.data?.name || ' '}</span></div>
          {fsBtn('rail-fs')}
          <button className="icon-btn rail-toggle" type="button" onClick={toggleRail} aria-expanded={!slim} aria-controls="main-nav"
            title={(slim ? 'Expand' : 'Collapse') + ' sidebar (Ctrl+B)'} aria-label={slim ? 'Expand sidebar' : 'Collapse sidebar'}>
            <Icon name={slim ? 'railOpen' : 'railClose'} />
          </button>
        </div>
        <nav className="nav" id="main-nav" aria-label="Main">
          {pages.map((p, i) => {
            if (typeof p === 'string') return <div className="grp" key={i}>{p}</div>;
            const label = !owner && p.cashierLabel ? p.cashierLabel : p.label;
            return (
              <button key={p.path} type="button" aria-current={p.path === path ? 'page' : undefined} onClick={() => navigate(p.path)}
                title={slim ? label : undefined} aria-label={slim ? label : undefined}>
                <Icon name={p.icon} />
                <span className="lbl">{label}</span>
                {p.feature && <ProTag feature={p.feature} />}
                {p.badge === 'alerts' && urgent > 0 && <span className="cnt" title={`${urgent} products need restocking`}>{urgent}</span>}
              </button>
            );
          })}
        </nav>
        <div className="rail-foot">
          <div className={'sync' + (live ? '' : ' local')} title={slim ? syncText : undefined}><i /><span className="sync-t">{syncText}</span></div>
          <div className="who">
            <span className="av" aria-hidden="true" title={slim ? `${me.name}, ${owner ? 'Owner' : 'Cashier'}` : undefined}>{initials(me.name)}</span>
            <div className="who-t"><b>{me.name}</b><span>{owner ? 'Owner' : 'Cashier'}</span></div>
            {owner && <Bell count={(alerts.data || []).length} urgent={urgent} />}
            <button className="icon-btn" type="button" onClick={lock} title="Lock this counter" aria-label="Lock this counter"><Icon name="lock" /></button>
          </div>
        </div>
      </aside>
      <main className="main" id="main">
        {!live && <div className="offline">Connection to the shop server is lost. Bills cannot be saved until it is back. Retrying…</div>}
        <PlanBanner owner={owner} />
        {page ? (page.feature ? <ProGate feature={page.feature}>{page.el()}</ProGate> : page.el()) : null}
      </main>
    </div>
  );
}

function ProTag({ feature }: { feature: Feature }) {
  return useFeature(feature) ? null : <span className="pro-tag" title="Pro plan">Pro</span>;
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
      <button className="icon-btn" type="button" title="Stock alerts" aria-label={`Stock alerts: ${count}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="bell" />
        {count > 0 && <span className={'bell-n' + (urgent ? ' bad' : '')}>{count}</span>}
      </button>
      {open && (
        <div className="bell-pop fadein" role="dialog" aria-label="Stock alerts">
          <header><h2>Stock alerts</h2><button className="linkbtn" type="button" onClick={() => { setOpen(false); navigate('/inventory?f=reorder'); }}>Reorder list</button></header>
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
