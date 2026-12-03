import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import fstatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ZodError } from 'zod';
import { type DB, one, dayKey } from './db.ts';
import { Bus } from './events.ts';
import { deviceOf, sessionOf, HttpError } from './auth.ts';
import { authRoutes } from './routes/auth.ts';
import { productRoutes } from './routes/products.ts';
import { saleRoutes } from './routes/sales.ts';
import { stockRoutes } from './routes/stock.ts';
import { moneyRoutes } from './routes/money.ts';
import { adminRoutes } from './routes/admin.ts';
import { invoiceRoutes } from './routes/invoice.ts';
import { supplierRoutes } from './routes/suppliers.ts';
import { analyticsRoutes } from './routes/analytics.ts';
import { whatsappRoutes } from './routes/whatsapp.ts';
import { gstRoutes } from './routes/gst.ts';
import { customerRoutes } from './routes/customers.ts';
import { quoteRoutes } from './routes/quotes.ts';
import { type CompanyInfo, type Feature, type Limits, FEATURES, ALL_FEATURES } from '../shared/plans.ts';
import type { WhatsAppConfig } from './platform/registry.ts';

/** How a shop app learns about its company on the platform. Absent when the app runs on its own
    (tests, the single-shop Vercel demo): then every feature is on and nothing is limited. */
export interface TenantHooks { info: () => CompanyInfo | null; whatsapp?: () => WhatsAppConfig | null }

export interface Deps {
  db: DB; bus: Bus; tz: () => string; today: () => string;
  /** this shop's company on the platform, or null when running on its own */
  company: () => CompanyInfo | null;
  has: (f: Feature) => boolean;
  /** throws 403 unless the shop's plan includes the feature */
  requireFeature: (f: Feature) => void;
  limits: () => Limits;
  whatsapp: () => WhatsAppConfig | null;
}

const PUBLIC = new Set(['/api/health', '/api/bootstrap', '/api/setup', '/api/counter/connect', '/api/login', '/api/logout']);

export async function buildApp(db: DB, opts: { webDir?: string; logger?: boolean; tenant?: TenantHooks } = {}): Promise<FastifyInstance & { deps: Deps }> {
  const app = Fastify({
    logger: opts.logger ? { level: process.env.LOG_LEVEL || 'info' } : false,
    trustProxy: trustProxySetting() as boolean,   // also a hop count or address list at runtime
    // small by default; only the supplier-bill reader takes files (see routes/invoice.ts)
    bodyLimit: 2 * 1024 * 1024,
  });
  const bus = new Bus();
  const tz = () => (one(db, 'SELECT tz FROM settings WHERE id = 1')?.tz as string) || 'Asia/Kolkata';
  const company = () => opts.tenant?.info() ?? null;
  const has = (f: Feature) => { const c = company(); return c ? c.features.includes(f) : ALL_FEATURES.includes(f); };
  const deps: Deps = {
    db, bus, tz, today: () => dayKey(Date.now(), tz()),
    company, has,
    requireFeature: (f) => { if (!has(f)) throw new HttpError(403, `${FEATURES[f].label} is part of the Pro plan. Ask your HouzzLens provider to upgrade this shop.`); },
    limits: () => company()?.limits ?? { counters: 0, staff: 0 },
    whatsapp: () => opts.tenant?.whatsapp?.() ?? null,
  };

  await app.register(cookie);
  hardening(app);

  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/api/')) return;
    req.deviceId = deviceOf(db, req);
    req.ctx = sessionOf(db, req) ?? undefined;
    const path = req.url.split('?')[0];
    if (!PUBLIC.has(path) && !req.ctx) throw new HttpError(401, 'Sign in again.');
  });

  errors(app);

  app.get('/api/health', async () => ({ ok: true, time: Date.now() }));

  await authRoutes(app, deps);
  await productRoutes(app, deps);
  await saleRoutes(app, deps);
  await stockRoutes(app, deps);
  await moneyRoutes(app, deps);
  await adminRoutes(app, deps);
  await invoiceRoutes(app, deps);
  await supplierRoutes(app, deps);
  await analyticsRoutes(app, deps);
  await whatsappRoutes(app, deps);
  await gstRoutes(app, deps);
  await customerRoutes(app, deps);
  await quoteRoutes(app, deps);

  app.get('/api/events', (req, reply) => {
    const c = req.ctx!;
    bus.attach(reply, c.me.id, c.deviceId, c.me.role);
  });

  const webDir = opts.webDir && resolve(opts.webDir);
  if (webDir && existsSync(join(webDir, 'index.html'))) {
    await app.register(fstatic, { root: webDir, wildcard: true, maxAge: '1y', immutable: true, index: false, setHeaders: (res: any, path: string) => { if (path.endsWith('index.html')) (res.raw ?? res).setHeader('Cache-Control', 'no-cache'); } });
    // the app shell: never cached, so a new version reaches every screen on reload. Files are looked up on
    // each request (wildcard), so a rebuild while running never serves a page whose scripts are missing.
    app.get('/', (_req, reply) => { reply.header('Cache-Control', 'no-cache'); return reply.sendFile('index.html', { maxAge: 0, immutable: false }); });
    // the app shell must never be cached, so a new version reaches every counter on reload
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.status(404).send({ error: 'Not found.' });
      reply.header('Cache-Control', 'no-cache');
      return reply.sendFile('index.html', { maxAge: 0, immutable: false });
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: 'Not found.' }));
  }

  app.addHook('onClose', async () => bus.closeAll());
  app.decorate('deps', deps);
  return app as unknown as FastifyInstance & { deps: Deps };
}

/** Which proxy's word to take for the visitor's address. TRUST_PROXY=true means one reverse proxy (nginx, Caddy)
    in front: the address it appends is used. Never the leftmost X-Forwarded-For entry, which any visitor can
    write, and which would let them dodge every sign-in throttle. Unset: the direct connection's address. */
export function trustProxySetting(): boolean | number | string {
  const v = process.env.TRUST_PROXY || '';
  if (v === 'true') return 1;
  if (/^\d+$/.test(v)) return Number(v);
  if (v && v !== 'false') return v;   // a list of proxy addresses / subnets
  return false;
}

/** Security headers and the cross-site request check, shared by the shop app and the platform console. */
export function hardening(app: FastifyInstance) {
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    if (!reply.hasHeader('Referrer-Policy')) reply.header('Referrer-Policy', 'same-origin');
    reply.header('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
    reply.header('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    if (process.env.NODE_ENV === 'production') reply.header('Strict-Transport-Security', 'max-age=31536000');
    if (_req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    return payload;
  });
  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/api/')) return;
    // CSRF: browsers only send cross-site requests with a foreign Origin; reject those for changes.
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.headers.origin;
      if (origin) {
        const host = req.headers['x-forwarded-host'] || req.headers.host;
        let ok = false;
        try { ok = new URL(origin).host === host; } catch { /* a malformed Origin is foreign */ }
        if (!ok) throw new HttpError(403, 'Request blocked.');
      }
    }
  });
}

export function errors(app: FastifyInstance) {
  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof ZodError) {
      const i = err.issues[0];
      return reply.status(400).send({ error: i?.message && !/^(Invalid|Expected|Too)/.test(i.message) ? i.message : `Check the ${String(i?.path?.join(' ') || 'details')} and try again.` });
    }
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message });
    if (err.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: err.statusCode === 413 ? 'That file is too large. Keep it under 12 MB.' : 'The request could not be read.' });
    if (/UNIQUE constraint failed: products.sku/.test(err.message)) return reply.status(409).send({ error: 'Another product already uses this code.' });
    req.log.error(err);
    return reply.status(500).send({ error: 'Something went wrong on the server. Try again.' });
  });
}
