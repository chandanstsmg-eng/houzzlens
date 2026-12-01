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

export interface Deps { db: DB; bus: Bus; tz: () => string; today: () => string }

const PUBLIC = new Set(['/api/health', '/api/bootstrap', '/api/setup', '/api/counter/connect', '/api/login', '/api/logout']);

export async function buildApp(db: DB, opts: { webDir?: string; logger?: boolean } = {}): Promise<FastifyInstance & { deps: Deps }> {
  const app = Fastify({
    logger: opts.logger ? { level: process.env.LOG_LEVEL || 'info' } : false,
    trustProxy: process.env.TRUST_PROXY === 'true' || process.env.NODE_ENV === 'production',
    bodyLimit: 16 * 1024 * 1024,
  });
  const bus = new Bus();
  const tz = () => (one(db, 'SELECT tz FROM settings WHERE id = 1')?.tz as string) || 'Asia/Kolkata';
  const deps: Deps = { db, bus, tz, today: () => dayKey(Date.now(), tz()) };

  await app.register(cookie);

  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
    reply.header('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    return payload;
  });

  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/api/')) return;
    // CSRF: browsers only send cross-site requests with a foreign Origin; reject those for changes.
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.headers.origin;
      if (origin) {
        const host = req.headers['x-forwarded-host'] || req.headers.host;
        if (new URL(origin).host !== host) throw new HttpError(403, 'Request blocked.');
      }
    }
    req.deviceId = deviceOf(db, req);
    req.ctx = sessionOf(db, req) ?? undefined;
    const path = req.url.split('?')[0];
    if (!PUBLIC.has(path) && !req.ctx) throw new HttpError(401, 'Sign in again.');
  });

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

  app.get('/api/events', (req, reply) => {
    const c = req.ctx!;
    bus.attach(reply, c.me.id, c.deviceId, c.me.role);
  });

  const webDir = opts.webDir && resolve(opts.webDir);
  if (webDir && existsSync(join(webDir, 'index.html'))) {
    await app.register(fstatic, { root: webDir, wildcard: false, maxAge: '1y', immutable: true, index: false });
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
