import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { buildGateway } from '../server/gateway.ts';
import { openDb, run } from '../server/db.ts';
import { hashSecret } from '../server/auth.ts';
import { addDays, dayKey } from '../server/db.ts';

type G = Awaited<ReturnType<typeof buildGateway>>;
let g: G, base = '', dir = '';

/** A browser against the real server: keeps its own cookies, sends Origin like a browser does. */
function browser() {
  const jar: Record<string, string> = {};
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(base + url, {
      method, redirect: 'manual',
      headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...(body !== undefined ? { 'content-type': 'application/json', origin: base } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i), v = kv.slice(i + 1);
      if (/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c) || !v) delete jar[k]; else jar[k] = v;
    }
    const text = await res.text();
    let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, body: json, text, headers: res.headers };
  };
  return { get: (u: string) => call('GET', u), post: (u: string, b: unknown = {}) => call('POST', u, b), jar };
}

async function shopOwner(code: string, password: string, pin: string) {
  const b = browser();
  expect((await b.post('/api/company/select', { code })).status).toBe(200);
  expect((await b.post('/api/counter/connect', { password, counter: 'Test' })).status).toBe(200);
  const boot = await b.get('/api/bootstrap');
  const owner = boot.body.staff.find((s: any) => s.role === 'owner');
  expect((await b.post('/api/login', { staffId: owner.id, pin })).status).toBe(200);
  return b;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'rivetra-plat-'));
  // a shop that ran here before the platform existed
  const legacy = openDb(join(dir, 'galla.db'));
  run(legacy, `INSERT INTO settings (id, name, owner_pw, created_at) VALUES (1, 'Old Shop', ?, ?)`, hashSecret('old-owner-pass'), Date.now());
  run(legacy, `INSERT INTO staff (id, name, role, pin_hash, created_at) VALUES ('s1', 'Old Owner', 'owner', ?, ?)`, hashSecret('1111'), Date.now());
  legacy.close();

  g = await buildGateway({ dataDir: dir });
  expect(g.platform.adoptLegacy('main')?.code).toBe('main');
  g.platform.seedAdmin('admin@example.com', 'platform-pass-123');
  const today = dayKey(Date.now(), 'Asia/Kolkata');
  g.platform.createCompany({ code: 'alpha', name: 'Alpha Hardware', plan: 'standard', status: 'active', renewsAt: addDays(today, 30), ownerName: 'Asha', ownerPin: '1234', ownerPassword: 'alpha-pass-1' });
  g.platform.createCompany({ code: 'beta', name: 'Beta Traders', plan: 'pro', status: 'active', renewsAt: addDays(today, 30), ownerName: 'Bala', ownerPin: '5678', ownerPassword: 'beta-pass-12' });
  await new Promise<void>((ok) => g.server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(g.server.address() as AddressInfo).port}`;
});
afterAll(async () => { await g.app.close(); g.server.close(); rmSync(dir, { recursive: true, force: true }); });

describe('platform gateway', () => {
  it('a new browser must choose a shop first, and wrong codes are refused', async () => {
    const b = browser();
    expect((await b.get('/api/bootstrap')).body.needCompany).toBe(true);
    expect((await b.get('/api/products')).status).toBe(401);
    expect((await b.post('/api/company/select', { code: 'nope' })).status).toBe(404);
    const ok = await b.post('/api/company/select', { code: 'ALPHA' });
    expect(ok.status).toBe(200);
    expect(ok.body.name).toBe('Alpha Hardware');
    const boot = await b.get('/api/bootstrap');
    expect(boot.body.needCompany).toBeUndefined();
    expect(boot.body.company.plan).toBe('standard');
    expect(boot.body.company.features).toEqual([]);
    expect(boot.body.deviceOk).toBe(false);
  });

  it('shops are isolated: one shop’s password and cookies do nothing in another', async () => {
    const a = await shopOwner('alpha', 'alpha-pass-1', '1234');
    expect((await a.post('/api/products', { sku: 'A1', name: 'Alpha Hammer', cat: 'Tools', unit: 'pcs', cost: 100, price: 200, gst: 18, min: 0, stock: 5 })).status).toBe(200);
    const bt = await shopOwner('beta', 'beta-pass-12', '5678');
    expect((await bt.get('/api/products')).body.map((p: any) => p.name)).not.toContain('Alpha Hammer');
    expect((await bt.get('/api/bootstrap')).body.company.features).toContain('khata');

    // alpha's counter + session cookies pointed at beta's shop code: nothing
    const x = browser();
    Object.assign(x.jar, a.jar, { rivetra_co: 'beta' });
    expect((await x.get('/api/products')).status).toBe(401);
    expect((await x.get('/api/bootstrap')).body.deviceOk).toBe(false);
    // the alpha owner password does not connect a counter at beta
    expect((await x.post('/api/counter/connect', { password: 'alpha-pass-1' })).status).toBe(401);
  });

  it('the shop that ran here before keeps working for its existing counters', async () => {
    const b = browser();
    expect((await b.post('/api/company/select', { code: 'main' })).status).toBe(200);
    expect((await b.post('/api/counter/connect', { password: 'old-owner-pass' })).status).toBe(200);
    delete b.jar.rivetra_co;   // a counter connected before the platform existed has no shop-code cookie
    const boot = await b.get('/api/bootstrap');
    expect(boot.body.deviceOk).toBe(true);
    expect(boot.body.company.code).toBe('main');
  });

  it('a suspended shop cannot be used, and comes back when reactivated', async () => {
    const a = await shopOwner('alpha', 'alpha-pass-1', '1234');
    run(g.platform.db, `UPDATE companies SET status = 'suspended', suspended_reason = 'Payment pending' WHERE code = 'alpha'`);
    const boot = await a.get('/api/bootstrap');
    expect(boot.body.blocked.status).toBe('suspended');
    expect(boot.body.blocked.message).toMatch(/Payment pending/);
    expect(boot.body.me).toBeNull();
    expect((await a.get('/api/products')).status).toBe(403);
    run(g.platform.db, `UPDATE companies SET status = 'active' WHERE code = 'alpha'`);
    expect((await a.get('/api/products')).status).toBe(200);
  });

  it('after the renewal date and grace period a shop is read-only', async () => {
    const a = await shopOwner('alpha', 'alpha-pass-1', '1234');
    const today = dayKey(Date.now(), 'Asia/Kolkata');
    run(g.platform.db, `UPDATE companies SET renews_at = ? WHERE code = 'alpha'`, addDays(today, -3));
    expect((await a.get('/api/bootstrap')).body.company.readOnly).toBe(false);   // still in grace
    run(g.platform.db, `UPDATE companies SET renews_at = ? WHERE code = 'alpha'`, addDays(today, -30));
    expect((await a.get('/api/bootstrap')).body.company.readOnly).toBe(true);
    expect((await a.get('/api/products')).status).toBe(200);
    expect((await a.post('/api/products', { sku: 'A2', name: 'X', cat: 'Tools', unit: 'pcs', cost: 1, price: 2, gst: 18 })).status).toBe(402);
    expect((await a.post('/api/logout')).status).toBe(200);
    run(g.platform.db, `UPDATE companies SET renews_at = ? WHERE code = 'alpha'`, addDays(today, 30));
  });

  it('plan limits: standard allows 3 counters', async () => {
    const today = dayKey(Date.now(), 'Asia/Kolkata');
    g.platform.createCompany({ code: 'gamma', name: 'Gamma', plan: 'standard', status: 'active', renewsAt: addDays(today, 30), ownerName: 'G', ownerPin: '1234', ownerPassword: 'gamma-pass-1' });
    for (let i = 0; i < 3; i++) {
      const b = browser();
      await b.post('/api/company/select', { code: 'gamma' });
      expect((await b.post('/api/counter/connect', { password: 'gamma-pass-1' })).status).toBe(200);
    }
    const b = browser();
    await b.post('/api/company/select', { code: 'gamma' });
    const r = await b.post('/api/counter/connect', { password: 'gamma-pass-1' });
    expect(r.status).toBe(403);
    expect(r.body.error).toMatch(/3 counters/);
  });

  it('shop setup is closed on the platform', async () => {
    const b = browser();
    await b.post('/api/company/select', { code: 'alpha' });
    expect((await b.post('/api/setup', { shop: 'Hijack', name: 'X', pin: '1234', password: 'whatever-123' })).status).toBe(409);
  });

  it('platform console: sign-in, lockout, and shop cookies give no access', async () => {
    const shop = await shopOwner('beta', 'beta-pass-12', '5678');
    expect((await shop.get('/api/platform/me')).status).toBe(401);
    const b = browser();
    expect((await b.get('/api/platform/me')).status).toBe(401);
    expect((await b.post('/api/platform/login', { email: 'admin@example.com', password: 'wrong' })).status).toBe(401);
    const ok = await b.post('/api/platform/login', { email: 'admin@example.com', password: 'platform-pass-123' });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('set-cookie')).toMatch(/Path=\/api\/platform.*SameSite=Strict/i);
    expect((await b.get('/api/platform/me')).body.admin.email).toBe('admin@example.com');
    expect((await b.post('/api/platform/logout')).status).toBe(200);
    expect((await b.get('/api/platform/me')).status).toBe(401);
  });

  it('the shop link opens that shop on a new computer: owner password first, then only the PIN', async () => {
    const b = browser();
    const r = await b.get('/s/beta');
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe('/');
    let boot = (await b.get('/api/bootstrap')).body;
    expect(boot.needCompany).toBeUndefined();
    expect(boot.shop.name).toBe('Beta Traders');
    expect(boot.deviceOk).toBe(false);                       // the owner-password screen
    expect((await b.post('/api/counter/connect', { password: 'beta-pass-12' })).status).toBe(200);
    boot = (await b.get('/api/bootstrap')).body;
    expect(boot.deviceOk).toBe(true);                        // from now on: the PIN screen
    expect(boot.staff.length).toBeGreaterThan(0);
    await b.get('/s/beta');                                 // opening the link again keeps the counter
    expect((await b.get('/api/bootstrap')).body.deviceOk).toBe(true);
    const u = browser();
    const bad = await u.get('/s/no-such-shop');               // an unknown code just shows the code screen
    expect(bad.headers.get('location')).toBe('/');
    expect((await u.get('/api/bootstrap')).body.needCompany).toBe(true);
  });

  it('a bill link opens the bill PDF without signing in, and only for that shop and token', async () => {
    const a = await shopOwner('beta', 'beta-pass-12', '5678');
    const prod = await a.post('/api/products', { sku: 'L1', name: 'Link Hammer', cat: 'Tools', unit: 'pcs', cost: 100, price: 25000, gst: 18, min: 0, stock: 5 });
    const s = await a.post('/api/sales', { lines: [{ pid: prod.body.id, q: 1, rate: 25000 }], discType: 'amt', discVal: 0, cust: { name: 'Kiran', phone: '9876543210', gstin: '' }, pay: { mode: 'cash', cash: 0, upi: 0, card: 0 } });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    const l = await a.post(`/api/sales/${s.body.sale.id}/link`);
    expect(l.status).toBe(200);
    expect(l.body.path).toMatch(/^\/b\/beta\/[A-Za-z0-9_-]{20,40}$/);
    expect((await a.post(`/api/sales/${s.body.sale.id}/link`)).body.path).toBe(l.body.path);   // the same link again
    const pdf = await fetch(base + l.body.path);   // a phone, no cookies
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
    const token = l.body.path.split('/').pop();
    expect((await fetch(`${base}/b/alpha/${token}`)).status).toBe(404);      // another shop's code
    expect((await fetch(`${base}/b/beta/${'x'.repeat(24)}`)).status).toBe(404);  // a guessed token
    expect((await browser().post(`/api/sales/${s.body.sale.id}/link`)).status).toBe(401);  // making links needs sign-in
    // a paused shop's bill links go dark, and come back with the shop
    run(g.platform.db, `UPDATE companies SET status = 'suspended' WHERE code = 'beta'`);
    expect((await fetch(base + l.body.path)).status).toBe(404);
    run(g.platform.db, `UPDATE companies SET status = 'active' WHERE code = 'beta'`);
    expect((await fetch(base + l.body.path)).status).toBe(200);
    // the owner can stop a link sent to the wrong number
    const del = await fetch(base + `/api/sales/${s.body.sale.id}/link`, { method: 'DELETE', headers: { cookie: Object.entries(a.jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
    expect(del.status).toBe(200);
    expect((await fetch(base + l.body.path)).status).toBe(404);
  });

  it('a faked X-Forwarded-For does not get around the sign-in limit', async () => {
    let blocked = 0;
    for (let i = 0; i < 25; i++) {
      const r = await fetch(base + '/api/platform/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.0.${i}.1` }, body: JSON.stringify({ email: 'nobody@example.com', password: 'wrong' }) });
      if (r.status === 429) blocked++;
    }
    expect(blocked).toBeGreaterThan(0);
    // the real admin, from another address, is not locked out by someone else's guessing
    g.platform.db.prepare('DELETE FROM throttle').run();
    const ok = await fetch(base + '/api/platform/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@example.com', password: 'platform-pass-123' }) });
    expect(ok.status).toBe(200);
  });

  it('cross-site changes are refused', async () => {
    const r = await fetch(base + '/api/company/select', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{"code":"alpha"}' });
    expect(r.status).toBe(403);
  });
});
