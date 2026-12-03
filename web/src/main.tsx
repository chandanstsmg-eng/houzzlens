import { StrictMode, lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/500.css';
import './design.css';
import './app.css';
import { queryClient } from './api.ts';
import { App } from './App.tsx';

// the platform console is its own small app, loaded only on /platform
const PlatformApp = lazy(() => import('./platform/PlatformApp.tsx').then((m) => ({ default: m.PlatformApp })));
const onPlatform = location.pathname === '/platform' || location.pathname.startsWith('/platform/');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      {onPlatform ? <Suspense fallback={<div className="boot"><span className="spin" />Opening the console…</div>}><PlatformApp /></Suspense> : <App />}
    </QueryClientProvider>
  </StrictMode>,
);

/* A screen left open all day keeps running the version it loaded. When the server has a newer one, say so
   and offer a reload (held bills and carts are kept in this browser, so nothing is lost). Checked every
   2 minutes and whenever the tab comes back into view. */
const mine = (document.querySelector('script[type="module"][src*="/assets/"]') as HTMLScriptElement | null)?.src.split('/assets/')[1];
async function checkVersion() {
  if (!mine || document.getElementById('new-version')) return;
  try {
    const html = await (await fetch('/', { cache: 'no-store' })).text();
    const live = /\/assets\/(index-[^"]+\.js)/.exec(html)?.[1];
    if (!live || live === mine) return;
    const bar = document.createElement('div');
    bar.id = 'new-version'; bar.className = 'new-version'; bar.setAttribute('role', 'status');
    bar.innerHTML = '<span>A new version of HouzzLens is ready.</span>';
    const b = document.createElement('button'); b.type = 'button'; b.className = 'btn sm pri'; b.textContent = 'Reload now';
    b.onclick = () => location.reload();
    bar.appendChild(b); document.body.appendChild(bar);
  } catch { /* offline: try again later */ }
}
setInterval(checkVersion, 120_000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void checkVersion(); });
