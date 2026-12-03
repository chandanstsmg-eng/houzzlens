/* The Vercel entry point (server/vercel.ts) with two copies of the server sharing one history list,
   as on Vercel, against an in-memory stand-in for Upstash Redis that answers with random delays.
   Bills made at the same moment on both copies must get distinct numbers, take stock exactly once,
   and both copies must end up with the same data. */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const lists = new Map<string, string[]>();
let commands = 0;
const later = <T>(v: () => T) => new Promise<T>((ok) => setTimeout(() => ok(v()), Math.random() * 8));
vi.mock('@upstash/redis', () => ({
  Redis: class {
    lrange(k: string, start: number, _end: number) { commands++; return later(() => (lists.get(k) || []).slice(start)); }
    eval(_script: string, [k]: string[], [len, item]: string[]) {
      commands++;
      return later(() => {   // the append script runs atomically in Redis
        const l = lists.get(k) || []; lists.set(k, l);
        if (l.length !== Number(len)) return -1;
        l.push(item); return l.length;
      });
    }
  },
}));

process.env.RIVETRA_SIGNING_KEY = 'test-key-for-vercel-sync';
process.env.KV_REST_API_URL = 'https://redis.test';
process.env.KV_REST_API_TOKEN = 'test';
const dir = mkdtempSync(join(tmpdir(), 'rivetra-sync-'));
const servers: Server[] = [];
let urls: string[] = [];

async function copy() {
  vi.resetModules();   // a fresh module graph: its own database, recorder and sync state, like a new Vercel copy
  const { default: handler } = await import('../server/vercel.ts');
  const s = createServer(handler);
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  servers.push(s);
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}

/** One browser; each request goes to whichever copy it is given. */
function browser() {
  const jar: Record<string, string> = {};
  return async (url: string, method: string, path: string, body?: unknown) => {
    const r = await fetch(url + path, {
      method, body: body ? JSON.stringify(body) : undefined,
      headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...(body ? { 'content-type': 'application/json' } : {}) },
    });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    return { status: r.status, body: await r.json() };
  };
}

beforeAll(async () => {
  const { openDb } = await import('../server/db.ts');
  const { buildApp } = await import('../server/app.ts');
  const seed = await buildApp(openDb(join(dir, 'seed.db')));
  const r = await seed.inject({ method: 'POST', url: '/api/setup', payload: { shop: 'Test Hardware', name: 'Ravi', pin: '1234', password: 'owner-pass-1' } });
  expect(r.statusCode).toBe(200);
  await seed.close(); seed.deps.db.close();
  process.env.RIVETRA_BUNDLED_DB = join(dir, 'seed.db');
  urls = [await copy(), await copy()];
});
afterAll(async () => {
  for (const s of servers) { s.closeAllConnections(); await new Promise((ok) => s.close(ok)); }
  rmSync(dir, { recursive: true, force: true });
});

describe('Vercel copies sharing one history', () => {
  it('bills made at once on both copies get distinct numbers and take stock exactly once', async () => {
    const [A, B] = urls;
    const owner = browser();
    expect((await owner(A, 'POST', '/api/counter/connect', { password: 'owner-pass-1' })).status).toBe(200);
    const ownerId = (await owner(B, 'GET', '/api/bootstrap')).body.staff.find((s: any) => s.role === 'owner').id;
    expect((await owner(B, 'POST', '/api/login', { staffId: ownerId, pin: '1234' })).status).toBe(200);
    expect((await owner(A, 'POST', '/api/products', { sku: 'SY1', name: 'Sync Pipe', cat: 'Plumbing', unit: 'pcs', cost: 1000, price: 1500, gst: 18, min: 1, stock: 12 })).status).toBe(200);
    const pid = (await owner(B, 'GET', '/api/products')).body.find((p: any) => p.sku === 'SY1')?.id;
    expect(pid, 'a product made on one copy is seen on the next request to the other').toBeTruthy();

    const sale = (url: string, i: number) => owner(url, 'POST', '/api/sales', {
      lines: [{ pid, q: 1, rate: 1500 }], discType: 'amt', discVal: 0, cust: { name: `Customer ${i}`, phone: '9845012345', gstin: '' }, pay: { mode: 'cash', cash: 0, upi: 0, card: 0 },
    });
    const done = await Promise.all(Array.from({ length: 10 }, (_, i) => sale(urls[i % 2], i)));
    for (const d of done) expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(new Set(done.map((d) => d.body.sale.no)).size).toBe(10);

    for (const url of urls) {
      const p = (await owner(url, 'GET', '/api/products')).body.find((x: any) => x.id === pid);
      expect(p.stock, url).toBe(2);
    }
  });

  it('a new copy starting now replays the whole history to the same state', async () => {
    const C = await copy();
    const owner = browser();
    await owner(C, 'POST', '/api/counter/connect', { password: 'owner-pass-1' });
    const ownerId = (await owner(C, 'GET', '/api/bootstrap')).body.staff.find((s: any) => s.role === 'owner').id;
    await owner(C, 'POST', '/api/login', { staffId: ownerId, pin: '1234' });
    expect((await owner(C, 'GET', '/api/products')).body.find((x: any) => x.sku === 'SY1').stock).toBe(2);
  });

  it('a page load costs about one Redis command', async () => {
    const owner = browser();
    await owner(urls[0], 'POST', '/api/counter/connect', { password: 'owner-pass-1' });
    const before = commands;
    await Promise.all(['/api/bootstrap', '/api/products', '/api/settings', '/api/bootstrap'].map((p) => owner(urls[0], 'GET', p)));
    expect(commands - before).toBeLessThanOrEqual(2);
  });
});
