/* One server for every company on the platform.

   /api/platform/*        the platform console (people who run HouzzLens)
   /api/company/*         choosing which shop this browser belongs to (a shop code)
   other /api/*           the chosen shop's own app, exactly as a single shop ran before
   everything else        the web app (both the shop screens and the /platform console)

   A browser belongs to one shop at a time: the shop code is kept in the rivetra_co cookie. The cookie only
   picks which shop's database to look in; it grants nothing by itself, since the counter and staff cookies
   are then checked inside that shop's own database. */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import fstatic from '@fastify/static';
import { z } from 'zod';
import { hardening, errors, trustProxySetting } from './app.ts';
import { HttpError, DEVICE_COOKIE, SESSION_COOKIE } from './auth.ts';
import { dayKey } from './db.ts';
import { openPlatform, type Platform } from './platform/registry.ts';
import { platformAuthRoutes, ipThrottle } from './platform/auth.ts';
import { platformRoutes } from './platform/routes.ts';
import type { Row } from './db.ts';
import { billPdfFile } from './whatsapp.ts';

export const COMPANY_COOKIE = 'rivetra_co';
const COMPANY_TTL = 400 * 864e5;
/** Paths a shop that has run out of subscription can still use, so people can sign in, look and sign out. */
const READONLY_OK = new Set(['/api/login', '/api/logout', '/api/counter/connect', '/api/counter/forget']);

const secure = () => process.env.COOKIE_SECURE === 'true' || (process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== 'false');

function cookieOf(req: IncomingMessage, name: string) {
  const h = req.headers.cookie;
  if (!h) return '';
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) { try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return ''; } }
  }
  return '';
}

function json(res: ServerResponse, status: number, body: unknown) {
  const s = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(s), 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    ...(process.env.NODE_ENV === 'production' ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
  });
  res.end(s);
}

export async function buildGateway(opts: { dataDir: string; webDir?: string; logger?: boolean; defaultCompany?: string }) {
  if (process.env.RIVETRA_SIGNING_KEY) throw new Error('RIVETRA_SIGNING_KEY is for the single-shop Vercel demo only. Remove it on a platform server.');
  const p = openPlatform(opts.dataDir, { logger: opts.logger });

  let platformHandler!: (req: IncomingMessage, res: ServerResponse) => void;
  const server = createServer((req, res) => { route(req, res).catch((e) => { app.log.error({ err: e }, 'gateway failed'); if (!res.headersSent) json(res, 500, { error: 'Something went wrong on the server. Try again.' }); else res.end(); }); });
  const app = Fastify({
    logger: opts.logger ? { level: process.env.LOG_LEVEL || 'info' } : false,
    trustProxy: trustProxySetting() as boolean,   // also a hop count or address list at runtime
    bodyLimit: 2 * 1024 * 1024,
    serverFactory: (handler) => { platformHandler = handler; return server; },
  });

  /** Which company this request is for: the shop-code cookie, else (for counters set up before the
      platform existed, or a one-shop server) the default company. */
  function companyFor(req: IncomingMessage): Row | null {
    const code = cookieOf(req, COMPANY_COOKIE);
    if (code) return p.byCode(code) ?? null;
    const fallback = opts.defaultCompany ? p.byCode(opts.defaultCompany) : (cookieOf(req, DEVICE_COOKIE) ? p.db.prepare('SELECT * FROM companies WHERE legacy = 1').get() as Row | undefined : undefined);
    return fallback ?? null;
  }

  const blockedMessage = (c: Row) => c.status === 'suspended'
    ? `${c.name} is paused on HouzzLens${c.suspended_reason ? ': ' + c.suspended_reason : ''}. Contact support to turn it back on.`
    : `${c.name} has been closed on HouzzLens. Contact support if this is a mistake.`;

  async function route(req: IncomingMessage, res: ServerResponse) {
    const path = (req.url || '/').split('?')[0];
    const shopApi = path.startsWith('/api/') && !path.startsWith('/api/platform/') && !path.startsWith('/api/company/') && path !== '/api/health';
    const c = shopApi ? companyFor(req) : null;
    if (!c) return platformHandler(req, res);

    if (c.status === 'suspended' || c.status === 'cancelled') {
      const s = p.settings();
      if (path === '/api/bootstrap') {
        return json(res, 200, {
          setupDone: true, deviceOk: false, shop: { name: c.name, addr: '' }, staff: [], me: null, today: dayKey(Date.now(), 'Asia/Kolkata'), aiReader: false,
          company: p.info(c), blocked: { status: c.status, message: blockedMessage(c), support: { phone: s.supportPhone, email: s.supportEmail } },
        });
      }
      return json(res, 403, { error: blockedMessage(c) });
    }
    const info = p.info(c);
    if (info.readOnly && req.method !== 'GET' && req.method !== 'HEAD' && !READONLY_OK.has(path)) {
      return json(res, 402, { error: `The HouzzLens subscription for ${c.name} ended on ${c.renews_at}. You can still look at everything, but nothing can be changed until it is renewed.` });
    }
    const t = await p.tenant(c);
    t.app.routing(req, res);
  }

  await app.register(cookie);
  hardening(app);
  errors(app);

  app.get('/api/health', async () => ({ ok: true, time: Date.now() }));

  /* ----- choosing a shop on this browser ----- */
  app.get('/api/bootstrap', async () => ({
    needCompany: true, setupDone: true, deviceOk: false, shop: null, staff: [], me: null, today: dayKey(Date.now(), 'Asia/Kolkata'), aiReader: false, company: null,
  }));
  app.post('/api/company/select', async (req, reply) => {
    const b = z.object({ code: z.string().trim().toLowerCase().min(1, 'Enter the shop code.').max(40) }).parse(req.body);
    const th = ipThrottle(p, 'co', req.ip, 30);
    if (th.blockedFor) throw new HttpError(429, `Too many wrong shop codes. Try again in ${Math.ceil(th.blockedFor / 60e3)} minutes.`);
    const c = p.byCode(b.code);
    if (!c || c.status === 'cancelled') { th.fail(); throw new HttpError(404, 'No shop has that code. Check it with whoever set up HouzzLens for you.'); }
    // a different shop than before: the old counter and sign-in belong to the old shop's database
    if (cookieOf(req.raw, COMPANY_COOKIE).toLowerCase() !== c.code) {
      reply.clearCookie(DEVICE_COOKIE, { path: '/' });
      reply.clearCookie(SESSION_COOKIE, { path: '/' });
    }
    reply.setCookie(COMPANY_COOKIE, c.code, { path: '/', httpOnly: true, sameSite: 'lax', secure: secure(), maxAge: Math.floor(COMPANY_TTL / 1000) });
    return { name: c.name };
  });
  /* ----- a shop's own link, https://<site>/s/<shop code>: picks the shop on this computer and goes straight
     to the owner-password screen the first time, and straight to the PIN screen after that ----- */
  app.get('/s/:code', async (req, reply) => {
    const code = String((req.params as { code: string }).code || '').toLowerCase();
    const th = ipThrottle(p, 'co', req.ip, 30);
    const c = /^[a-z0-9-]{3,30}$/.test(code) && !th.blockedFor ? p.byCode(code) : null;
    if (!c || c.status === 'cancelled') { if (!th.blockedFor) th.fail(); return reply.redirect('/', 302); }
    // a different shop than before: the old counter and sign-in belong to the old shop's database
    if (cookieOf(req.raw, COMPANY_COOKIE).toLowerCase() !== c.code) {
      reply.clearCookie(DEVICE_COOKIE, { path: '/' });
      reply.clearCookie(SESSION_COOKIE, { path: '/' });
    }
    reply.setCookie(COMPANY_COOKIE, c.code, { path: '/', httpOnly: true, sameSite: 'lax', secure: secure(), maxAge: Math.floor(COMPANY_TTL / 1000) });
    reply.header('Cache-Control', 'no-store');
    return reply.redirect('/', 302);
  });

  /* ----- a customer opening the bill link from WhatsApp: no sign-in, only the long random token ----- */
  // the same bill opened again within a minute is served from memory, so a link opened in a loop costs nothing
  const pdfCache = new Map<string, { at: number; f: { data: Buffer; filename: string } }>();
  app.get('/b/:co/:token', async (req, reply) => {
    const { co, token } = req.params as { co: string; token: string };
    const nope = () => { reply.code(404).type('text/html; charset=utf-8'); return '<!doctype html><meta name=viewport content="width=device-width"><title>Bill not found</title><p style="font:16px sans-serif;padding:24px">This bill link is not valid or has expired. Please ask the shop for a new one.</p>'; };
    // guesses are limited per address, but only once a token turns out wrong: customers sharing a mobile
    // network address are never locked out of a real bill by someone else's guessing
    const bad = () => {
      const th = ipThrottle(p, 'bill', req.ip, 60);
      if (th.blockedFor) { reply.code(429); return 'Too many tries. Try again later.'; }
      th.fail(); return nope();
    };
    if (!/^[A-Za-z0-9_-]{20,40}$/.test(token) || !/^[a-z0-9-]{3,30}$/.test(co)) return bad();
    const c = p.byCode(co);
    // a paused or closed shop's bills go dark with it
    if (!c || (c.status !== 'active' && c.status !== 'trial')) return bad();
    const t = await p.tenant(c);
    const link = t.db.prepare('SELECT sale_id FROM bill_links WHERE token = ? AND expires_at > ?').get(token, Date.now()) as Row | undefined;
    if (!link) return bad();
    const ok = ipThrottle(p, 'billok', req.ip, 300);
    if (ok.blockedFor) { reply.code(429); return 'Too many tries. Try again later.'; }
    ok.fail();
    const key = c.code + ':' + token;
    let e = pdfCache.get(key);
    if (!e || Date.now() - e.at > 60e3) {
      e = { at: Date.now(), f: await billPdfFile(t.app.deps, link.sale_id) };
      pdfCache.set(key, e);
      if (pdfCache.size > 300) pdfCache.delete(pdfCache.keys().next().value!);
    }
    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', `inline; filename="${e.f.filename}"`);
    reply.header('Cache-Control', 'private, no-store');
    reply.header('X-Robots-Tag', 'noindex, nofollow');
    reply.header('Referrer-Policy', 'no-referrer');
    return reply.send(e.f.data);
  });

  app.post('/api/company/leave', async (_req, reply) => {
    for (const k of [COMPANY_COOKIE, DEVICE_COOKIE, SESSION_COOKIE]) reply.clearCookie(k, { path: '/', httpOnly: true, sameSite: 'lax', secure: secure() });
    return { ok: true };
  });

  /* ----- the platform console ----- */
  await platformAuthRoutes(app, p);
  await platformRoutes(app, p);

  // any other shop API call without a shop chosen
  app.all('/api/*', async () => { throw new HttpError(401, 'Choose your shop first.'); });

  const webDir = opts.webDir && resolve(opts.webDir);
  if (webDir && existsSync(join(webDir, 'index.html'))) {
    await app.register(fstatic, { root: webDir, wildcard: true, maxAge: '1y', immutable: true, index: false, setHeaders: (res: any, path: string) => { if (path.endsWith('index.html')) (res.raw ?? res).setHeader('Cache-Control', 'no-cache'); } });
    // the app shell: never cached, so a new version reaches every screen on reload. Files are looked up on
    // each request (wildcard), so a rebuild while running never serves a page whose scripts are missing.
    app.get('/', (_req, reply) => { reply.header('Cache-Control', 'no-cache'); return reply.sendFile('index.html', { maxAge: 0, immutable: false }); });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.status(404).send({ error: 'Not found.' });
      reply.header('Cache-Control', 'no-cache');
      return reply.sendFile('index.html', { maxAge: 0, immutable: false });
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: 'Not found.' }));
  }

  app.addHook('onClose', async () => { await p.closeAll(); });
  await app.ready();
  return { app, server, platform: p as Platform };
}
