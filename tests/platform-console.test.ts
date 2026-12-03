import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { buildGateway } from '../server/gateway.ts';
import { addDays, dayKey, one } from '../server/db.ts';
import { totpAt } from '../server/platform/totp.ts';

type G = Awaited<ReturnType<typeof buildGateway>>;
let g: G, base = '', dir = '';
const today = () => dayKey(Date.now(), 'Asia/Kolkata');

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
  return {
    get: (u: string) => call('GET', u), post: (u: string, b: unknown = {}) => call('POST', u, b),
    put: (u: string, b: unknown = {}) => call('PUT', u, b), patch: (u: string, b: unknown = {}) => call('PATCH', u, b), jar,
  };
}
type B = ReturnType<typeof browser>;

async function admin(email = 'admin@example.com', password = 'platform-pass-123') {
  const b = browser();
  const r = await b.post('/api/platform/login', { email, password });
  expect(r.status).toBe(200);
  return b;
}
async function shopOwner(code: string, password: string, pin: string) {
  const b = browser();
  expect((await b.post('/api/company/select', { code })).status).toBe(200);
  const c = await b.post('/api/counter/connect', { password, counter: 'Test' });
  expect(c.status).toBe(200);
  const boot = await b.get('/api/bootstrap');
  const owner = boot.body.staff.find((s: any) => s.role === 'owner');
  expect((await b.post('/api/login', { staffId: owner.id, pin })).status).toBe(200);
  return b;
}
const newCo = (a: B, code: string, extra: Record<string, unknown> = {}) => a.post('/api/platform/companies', {
  code, name: `Shop ${code}`, plan: 'standard', status: 'active', renewsAt: addDays(today(), 30), ownerName: 'Ravi', ownerPin: '2468', ...extra,
});

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'rivetra-console-'));
  g = await buildGateway({ dataDir: dir });
  g.platform.seedAdmin('admin@example.com', 'platform-pass-123');
  await new Promise<void>((ok) => g.server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(g.server.address() as AddressInfo).port}`;
});
afterAll(async () => { await g.app.close(); g.server.close(); rmSync(dir, { recursive: true, force: true }); });

describe('platform console', () => {
  it('every console endpoint needs a platform admin; shop cookies give nothing', async () => {
    const a = await admin();
    const co = (await newCo(a, 'gate-shop', { ownerPassword: 'gate-pass-1' })).body.company;
    const shop = await shopOwner('gate-shop', 'gate-pass-1', '2468');
    const id = co.id;
    const routes: [string, string][] = [
      ['GET', '/api/platform/overview'], ['GET', '/api/platform/companies'], ['GET', `/api/platform/companies/${id}`], ['POST', '/api/platform/companies'],
      ['PATCH', `/api/platform/companies/${id}`], ['PUT', `/api/platform/companies/${id}/subscription`], ['POST', `/api/platform/companies/${id}/suspend`],
      ['POST', `/api/platform/companies/${id}/reactivate`], ['POST', `/api/platform/companies/${id}/cancel`], ['POST', `/api/platform/companies/${id}/owner-password`],
      ['POST', `/api/platform/companies/${id}/owner-pin`], ['GET', `/api/platform/companies/${id}/backup`], ['POST', `/api/platform/companies/${id}/payments`],
      ['GET', '/api/platform/payments'], ['GET', '/api/platform/payments.csv'], ['GET', '/api/platform/companies.csv'],
      ['GET', '/api/platform/plans'], ['PUT', '/api/platform/plans'], ['GET', '/api/platform/whatsapp'], ['PUT', '/api/platform/whatsapp'], ['POST', '/api/platform/whatsapp/test'],
      ['GET', '/api/platform/admins'], ['POST', '/api/platform/admins'], ['POST', `/api/platform/admins/x/active`],
      ['GET', '/api/platform/account'], ['POST', '/api/platform/account/password'], ['POST', '/api/platform/account/sessions/revoke-others'],
      ['POST', '/api/platform/account/totp/setup'], ['POST', '/api/platform/account/totp/enable'], ['POST', '/api/platform/account/totp/disable'],
      ['GET', '/api/platform/audit'],
    ];
    for (const who of [browser(), shop]) {
      for (const [m, u] of routes) {
        const r = m === 'GET' ? await who.get(u) : m === 'POST' ? await who.post(u, {}) : m === 'PUT' ? await who.put(u, {}) : await who.patch(u, {});
        expect([m, u, r.status]).toEqual([m, u, 401]);
      }
    }
    // the signed-in admin does reach them
    expect((await a.get('/api/platform/overview')).status).toBe(200);
  });

  it('creates a company; the owner signs in at the shop with the generated password', async () => {
    const a = await admin();
    const r = await newCo(a, 'new-shop', { contactEmail: 'owner@shop.in', gstin: '29abcde1234f1z5', city: 'Bengaluru' });
    expect(r.status).toBe(200);
    expect(r.body.passwordGenerated).toBe(true);
    expect(r.body.ownerPassword).toMatch(/^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/);
    expect(JSON.stringify(r.body)).not.toMatch(/s1\$/);   // no hashes
    const shop = await shopOwner('new-shop', r.body.ownerPassword, '2468');
    expect((await shop.get('/api/bootstrap')).body.company.code).toBe('new-shop');
    // a code already in use is refused, and bad input is a 400
    expect((await newCo(a, 'new-shop')).status).toBe(409);
    expect((await newCo(a, 'Bad Code!')).status).toBe(400);
    expect((await newCo(a, 'pin-bad', { ownerPin: '12' })).status).toBe(400);
    expect((await newCo(a, 'pw-bad', { ownerPassword: 'short' })).status).toBe(400);
    expect((await newCo(a, 'date-bad', { renewsAt: '2026-02-30' })).status).toBe(400);
    // details show up, the code cannot be changed
    const id = r.body.company.id;
    const d = await a.get(`/api/platform/companies/${id}`);
    expect(d.body.gstin).toBe('29ABCDE1234F1Z5');
    expect(d.body.owner.name).toBe('Ravi');
    expect(JSON.stringify(d.body)).not.toMatch(/s1\$|pw_hash|owner_pw/);
    const p = await a.patch(`/api/platform/companies/${id}`, { code: 'stolen', city: 'Mysuru' });
    expect(p.status).toBe(200);
    expect(p.body.code).toBe('new-shop');
    expect(p.body.city).toBe('Mysuru');
    expect(p.body.contactEmail).toBe('owner@shop.in');   // fields not sent are kept
    expect((await a.patch(`/api/platform/companies/${id}`, { contactEmail: 'not-an-email' })).status).toBe(400);
    const list = await a.get('/api/platform/companies?q=new-shop');
    expect(list.body.map((c: any) => c.code)).toEqual(['new-shop']);
    expect(list.body[0].usage.counters).toBe(1);
  });

  it('a plan change reaches the shop', async () => {
    const a = await admin();
    const r = await newCo(a, 'plan-shop', { ownerPassword: 'plan-pass-1' });
    const shop = await shopOwner('plan-shop', 'plan-pass-1', '2468');
    expect((await shop.get('/api/bootstrap')).body.company.features).toEqual([]);
    const s = await a.put(`/api/platform/companies/${r.body.company.id}/subscription`, { plan: 'pro', maxStaff: 4 });
    expect(s.status).toBe(200);
    const boot = (await shop.get('/api/bootstrap')).body;
    expect(boot.company.plan).toBe('pro');
    expect(boot.company.features).toContain('khata');
    expect(boot.company.limits.staff).toBe(4);
    expect((await a.put(`/api/platform/companies/${r.body.company.id}/subscription`, { plan: 'gold' })).status).toBe(400);
    expect((await a.put(`/api/platform/companies/${r.body.company.id}/subscription`, { maxCounters: -5 })).status).toBe(400);
  });

  it('suspend blocks the shop, reactivate brings it back; cancel closes it', async () => {
    const a = await admin();
    const id = (await newCo(a, 'pause-shop', { ownerPassword: 'pause-pass-1' })).body.company.id;
    const shop = await shopOwner('pause-shop', 'pause-pass-1', '2468');
    expect((await a.post(`/api/platform/companies/${id}/suspend`, {})).status).toBe(400);   // a reason is needed
    expect((await a.post(`/api/platform/companies/${id}/suspend`, { reason: 'Payment pending' })).status).toBe(200);
    expect((await shop.get('/api/products')).status).toBe(403);
    expect((await shop.get('/api/bootstrap')).body.blocked.message).toMatch(/Payment pending/);
    expect((await a.post(`/api/platform/companies/${id}/reactivate`, {})).status).toBe(200);
    expect((await shop.get('/api/products')).status).toBe(200);
    expect((await a.post(`/api/platform/companies/${id}/cancel`, { reason: 'Closed down' })).status).toBe(200);
    expect((await shop.get('/api/products')).status).toBe(403);
    expect((await browser().post('/api/company/select', { code: 'pause-shop' })).status).toBe(404);
    const list = await a.get('/api/platform/companies?status=cancelled');
    expect(list.body.map((c: any) => c.code)).toContain('pause-shop');
  });

  it('owner password reset: the new one works and the old one fails', async () => {
    const a = await admin();
    const id = (await newCo(a, 'pw-shop', { ownerPassword: 'old-pass-123' })).body.company.id;
    const old = await shopOwner('pw-shop', 'old-pass-123', '2468');
    const r = await a.post(`/api/platform/companies/${id}/owner-password`, { signOutCounters: true });
    expect(r.status).toBe(200);
    const fresh = r.body.password as string;
    expect(fresh.length).toBeGreaterThanOrEqual(12);
    const b = browser();
    await b.post('/api/company/select', { code: 'pw-shop' });
    expect((await b.post('/api/counter/connect', { password: 'old-pass-123' })).status).toBe(401);
    expect((await b.post('/api/counter/connect', { password: fresh })).status).toBe(200);
    // the counters connected with the old password were signed out
    expect((await old.get('/api/products')).status).toBe(401);
    // PIN reset
    const pin = await a.post(`/api/platform/companies/${id}/owner-pin`, {});
    expect(pin.body.pin).toMatch(/^\d{4}$/);
    await shopOwner('pw-shop', fresh, pin.body.pin);
    expect((await a.post(`/api/platform/companies/${id}/owner-pin`, { pin: 'abcd' })).status).toBe(400);
    const audit = await a.get(`/api/platform/audit?companyId=${id}`);
    const actions = audit.body.rows.map((x: any) => x.action);
    expect(actions).toEqual(expect.arrayContaining(['company.created', 'company.owner_password_reset', 'company.owner_pin_reset']));
    expect(JSON.stringify(audit.body)).not.toContain(fresh);
  });

  it('recording a payment extends the renewal date by one cycle', async () => {
    const a = await admin();
    const id = (await newCo(a, 'pay-shop', { status: 'trial', renewsAt: '2026-01-31', cycle: 'monthly' })).body.company.id;
    const r = await a.post(`/api/platform/companies/${id}/payments`, { amount: 49900, mode: 'upi', ref: 'UTR123', extend: 'cycle' });
    expect(r.status).toBe(200);
    expect(r.body.company.renewsAt).toBe('2026-02-28');
    expect(r.body.company.status).toBe('active');
    expect(r.body.payment.periodTo).toBe('2026-02-28');
    const r2 = await a.post(`/api/platform/companies/${id}/payments`, { amount: 100, mode: 'cash', extend: 'date', renewTo: '2027-01-01' });
    expect(r2.body.company.renewsAt).toBe('2027-01-01');
    expect((await a.post(`/api/platform/companies/${id}/payments`, { amount: 0, mode: 'upi' })).status).toBe(400);
    expect((await a.post(`/api/platform/companies/${id}/payments`, { amount: 10.5, mode: 'upi' })).status).toBe(400);
    expect((await a.post(`/api/platform/companies/${id}/payments`, { amount: 100, mode: 'bitcoin' })).status).toBe(400);
    const list = await a.get(`/api/platform/payments?companyId=${id}`);
    expect(list.body.count).toBe(2);
    expect(list.body.total).toBe(50000);
    const csv = await a.get('/api/platform/payments.csv');
    expect(csv.headers.get('content-disposition')).toMatch(/attachment/);
    expect(csv.text).toContain('UTR123');
    const cos = await a.get('/api/platform/companies.csv');
    expect(cos.text).toContain('pay-shop');
  });

  it('downloads a company backup', async () => {
    const a = await admin();
    const id = (await newCo(a, 'bk-shop')).body.company.id;
    const r = await a.get(`/api/platform/companies/${id}/backup`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-disposition')).toMatch(/houzzlens-bk-shop-.*\.db/);
    expect(r.text.startsWith('SQLite format 3')).toBe(true);
    expect((await a.get('/api/platform/companies/nope/backup')).status).toBe(404);
  });

  it('WhatsApp settings never send the token back', async () => {
    const a = await admin();
    const token = 'EAAGsecretTOKENvalue9876';
    const body = { enabled: true, phoneNumberId: '1234567890', accessToken: token, apiVersion: 'v21.0', templates: { bill: 'bill_receipt', daily: 'daily_summary', reminder: 'payment_reminder', lang: 'en' } };
    const s = await a.put('/api/platform/whatsapp', body);
    expect(s.status).toBe(200);
    expect(s.text).not.toContain(token);
    expect(s.body.hasToken).toBe(true);
    expect(s.body.tokenHint).toBe('9876');
    // saving again with an empty token keeps it
    const s2 = await a.put('/api/platform/whatsapp', { ...body, accessToken: '' });
    expect(s2.body.hasToken).toBe(true);
    expect(g.platform.settings().whatsapp.accessToken).toBe(token);
    const view = await a.get('/api/platform/whatsapp');
    expect(view.text).not.toContain(token);
    const audit = await a.get('/api/platform/audit?action=settings.');
    expect(audit.text).not.toContain(token);
    // Meta is not called from tests: a stand-in that fails and (badly) echoes the token in its error
    const realFetch = globalThis.fetch;
    let sentTo = '';
    globalThis.fetch = (async (url: any, init?: any) => {
      if (String(url).startsWith('https://graph.facebook.com/')) {
        sentTo = String(url);
        return new Response(JSON.stringify({ error: { message: `Invalid OAuth access token ${token}`, code: 190 } }), { status: 401, headers: { 'content-type': 'application/json' } });
      }
      return realFetch(url, init);
    }) as typeof fetch;
    try {
      const t = await a.post('/api/platform/whatsapp/test', { to: '98450 12345' });
      expect(t.status).toBe(200);
      expect(t.body.ok).toBe(false);
      expect(sentTo).toContain('/1234567890/messages');
      expect(t.text).not.toContain(token);
      expect((await a.get('/api/platform/audit?action=settings.whatsapp_test')).text).not.toContain(token);
    } finally { globalThis.fetch = realFetch; }
    expect((await a.post('/api/platform/whatsapp/test', { to: '12' })).status).toBe(400);
    expect((await a.put('/api/platform/whatsapp', { ...body, apiVersion: 'latest' })).status).toBe(400);
  });

  it('plans: prices, limits and grace days are saved and validated', async () => {
    const a = await admin();
    const cur = (await a.get('/api/platform/plans')).body;
    const next = { ...cur, prices: { standard: 59900, pro: 129900 }, graceDays: 5 };
    const r = await a.put('/api/platform/plans', next);
    expect(r.status).toBe(200);
    expect(r.body.prices.pro).toBe(129900);
    expect(g.platform.settings().graceDays).toBe(5);
    expect((await a.put('/api/platform/plans', { ...next, graceDays: -1 })).status).toBe(400);
    const ov = await a.get('/api/platform/overview');
    expect(ov.body.mrr).toBeGreaterThan(0);
  });

  it('admins: add, sign in, cannot turn off yourself or the last active admin', async () => {
    const a = await admin();
    const me = (await a.get('/api/platform/me')).body.admin;
    expect((await a.post(`/api/platform/admins/${me.id}/active`, { active: false })).status).toBe(400);
    expect((await a.post('/api/platform/admins', { email: 'two@example.com', name: 'Two', password: 'short' })).status).toBe(400);
    const add = await a.post('/api/platform/admins', { email: 'two@example.com', name: 'Two', password: 'second-pass-123' });
    expect(add.status).toBe(200);
    expect((await a.post('/api/platform/admins', { email: 'two@example.com', name: 'Two', password: 'second-pass-123' })).status).toBe(409);
    const two = await admin('two@example.com', 'second-pass-123');
    const list = (await two.get('/api/platform/admins')).body;
    expect(JSON.stringify(list)).not.toMatch(/pw_hash|s1\$/);
    // two turns off the first admin; then two is the last one and cannot be turned off by anyone
    expect((await two.post(`/api/platform/admins/${me.id}/active`, { active: false })).status).toBe(200);
    expect((await a.get('/api/platform/me')).status).toBe(401);
    const twoId = add.body.id;
    expect((await two.post(`/api/platform/admins/${twoId}/active`, { active: false })).status).toBe(400);
    expect((await two.post(`/api/platform/admins/${me.id}/active`, { active: true })).status).toBe(200);
    const audit = (await two.get('/api/platform/audit?action=admin.')).body.rows.map((x: any) => x.action);
    expect(audit).toEqual(expect.arrayContaining(['admin.added', 'admin.deactivated', 'admin.activated']));
  });

  it('account: change password, two-step sign-in on and off', async () => {
    const a = await admin();
    await a.post('/api/platform/admins', { email: 'three@example.com', name: 'Three', password: 'third-pass-123' });
    const t = await admin('three@example.com', 'third-pass-123');
    const other = await admin('three@example.com', 'third-pass-123');
    expect((await t.post('/api/platform/account/password', { current: 'wrong-one', next: 'third-pass-456' })).status).toBe(400);
    expect((await t.post('/api/platform/account/password', { current: 'third-pass-123', next: 'third-pass-456' })).status).toBe(200);
    expect((await other.get('/api/platform/me')).status).toBe(401);   // other sessions end
    expect((await t.get('/api/platform/me')).status).toBe(200);

    const setup = await t.post('/api/platform/account/totp/setup');
    expect(setup.body.uri).toMatch(/^otpauth:\/\/totp\//);
    const code = () => totpAt(setup.body.secret, Math.floor(Date.now() / 30e3));
    expect((await t.post('/api/platform/account/totp/enable', { code: '000000' === code() ? '111111' : '000000' })).status).toBe(400);
    expect((await t.post('/api/platform/account/totp/enable', { code: code() })).status).toBe(200);
    const b = browser();
    const step1 = await b.post('/api/platform/login', { email: 'three@example.com', password: 'third-pass-456' });
    expect(step1.body.needCode).toBe(true);
    expect((await b.get('/api/platform/me')).status).toBe(401);
    expect((await b.post('/api/platform/login', { email: 'three@example.com', password: 'third-pass-456', code: code() })).status).toBe(200);
    expect((await t.post('/api/platform/account/totp/disable', { password: 'third-pass-456', code: '12' })).status).toBe(400);
    expect((await t.post('/api/platform/account/totp/disable', { password: 'third-pass-456', code: code() })).status).toBe(200);
    expect(one(g.platform.db, `SELECT totp_secret FROM platform_admins WHERE email = 'three@example.com'`)!.totp_secret).toBe('');
  });

  it('audit log pages newest first and filters', async () => {
    const a = await admin();
    const r = await a.get('/api/platform/audit?size=10&page=1');
    expect(r.body.rows.length).toBe(10);
    expect(r.body.total).toBeGreaterThan(10);
    expect(r.body.rows[0].id).toBeGreaterThan(r.body.rows[1].id);
    const p2 = await a.get('/api/platform/audit?size=10&page=2');
    expect(p2.body.rows[0].id).toBeLessThan(r.body.rows[9].id);
    const f = await a.get('/api/platform/audit?action=payment.');
    expect(f.body.rows.every((x: any) => x.action.startsWith('payment.'))).toBe(true);
    expect((await a.get('/api/platform/audit?size=5000')).status).toBe(400);
  });
});
