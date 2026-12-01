import { useEffect, useMemo, type ReactNode } from 'react';
import { useBoot, useShop, useProducts, useLive, api, queryClient } from './api.ts';
import { navigate, useRoute, Toasts, Tooltip, stockState, toastErr } from './ui.tsx';
import { setTz } from './format.ts';
import { loadWork } from './store.ts';
import { SetupScreen, ConnectScreen, PinScreen } from './views/Login.tsx';
import { Billing } from './views/Billing.tsx';
import { Dashboard } from './views/Dashboard.tsx';
import { Products } from './views/Products.tsx';
import { Stock } from './views/Stock.tsx';
import { Bills } from './views/Bills.tsx';
import { Returns } from './views/Returns.tsx';
import { Expenses } from './views/Expenses.tsx';
import { Reports } from './views/Reports.tsx';
import { Staff } from './views/Staff.tsx';
import { Settings } from './views/Settings.tsx';
import type { Me } from '../../shared/types.ts';

type Page = { path: string; label: string; el: () => ReactNode; owner?: boolean; cashierLabel?: string };
const PAGES: (Page | string)[] = [
  { path: '/dashboard', label: 'Dashboard', el: () => <Dashboard />, owner: true },
  { path: '/billing', label: 'Billing', el: () => <Billing /> },
  { path: '/returns', label: 'Returns & exchange', el: () => <Returns /> },
  { path: '/bills', label: 'Bills', el: () => <Bills /> },
  'Stock room',
  { path: '/products', label: 'Products', cashierLabel: 'Price & stock check', el: () => <Products /> },
  { path: '/stock', label: 'Stock', el: () => <Stock />, owner: true },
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

function Shell({ me }: { me: Me }) {
  const path = useRoute();
  const shop = useShop();
  const prods = useProducts();
  const live = useLive(true);
  const owner = me.role === 'owner';
  useMemo(() => loadWork(me.id), [me.id]);
  useEffect(() => { if (shop.data) setTz(shop.data.tz); }, [shop.data]);

  const pages = PAGES.filter((p) => typeof p === 'string' ? owner : !p.owner || owner) as (Page | string)[];
  const page = pages.find((p): p is Page => typeof p !== 'string' && p.path === path);
  useEffect(() => { if (!page) navigate(owner ? '/dashboard' : '/billing', true); }, [page, owner]);
  const low = owner ? (prods.data || []).filter((p) => p.active && stockState(p) !== 'ok').length : 0;

  const lock = async () => {
    try { await api('POST', '/api/logout'); } catch (e) { toastErr(e); }
    // forget everything the signed-in person could see, then return to the PIN screen
    queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'boot' });
    await queryClient.refetchQueries({ queryKey: ['boot'] });
  };

  return (
    <div className="shell">
      <aside className="rail">
        <div><div className="brand"><b>Galla</b><span>{shop.data?.name}</span></div><div className="tape thin" /></div>
        <nav className="nav" aria-label="Main">
          {pages.map((p, i) => typeof p === 'string'
            ? <div className="grp" key={i}>{p}</div>
            : <button key={p.path} type="button" aria-current={p.path === path ? 'page' : undefined} onClick={() => navigate(p.path)}>
                <span>{!owner && p.cashierLabel ? p.cashierLabel : p.label}</span>
                {p.path === '/stock' && low > 0 && <span className="cnt" title={`${low} products need restocking`}>{low}</span>}
              </button>)}
        </nav>
        <div className={'sync' + (live ? '' : ' local')}><i />{live ? 'Live on all counters' : 'Reconnecting…'}</div>
        <div className="who"><div><b>{me.name}</b><span className="small">{owner ? 'Owner' : 'Cashier'}</span></div><button className="btn sm" type="button" onClick={lock}>Lock</button></div>
      </aside>
      <main className="main" id="main">
        {!live && <div className="offline">Connection to the shop server is lost. Bills cannot be saved until it is back. Retrying…</div>}
        {page ? page.el() : null}
      </main>
    </div>
  );
}
