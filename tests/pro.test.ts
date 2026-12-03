import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../server/db.ts';
import { buildApp } from '../server/app.ts';
import { calcBill } from '../shared/calc.ts';
import { featuresOf, DEFAULT_LIMITS, type CompanyInfo, type Plan } from '../shared/plans.ts';

type App = Awaited<ReturnType<typeof buildApp>>;

function browser(app: App) {
  const jar: Record<string, string> = {};
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await app.inject({
      method: method as any, url, payload: body as any,
      headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...(body ? { 'content-type': 'application/json' } : {}) },
    });
    for (const c of ([] as string[]).concat(res.headers['set-cookie'] as any || [])) {
      const [kv] = c.split(';'); const [k, v] = kv.split('=');
      if (/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c) || !v) delete jar[k]; else jar[k] = v;
    }
    return { status: res.statusCode, body: res.headers['content-type']?.includes('json') ? res.json() : res.body };
  };
  return { get: (u: string) => call('GET', u), post: (u: string, b?: unknown) => call('POST', u, b ?? {}), put: (u: string, b: unknown) => call('PUT', u, b), del: (u: string) => call('DELETE', u) };
}

let company: CompanyInfo | null = null;
const onPlan = (plan: Plan) => {
  company = { code: 'test', name: 'Test Hardware', plan, status: 'active', renewsAt: '', daysLeft: null, readOnly: false, features: featuresOf(plan), limits: DEFAULT_LIMITS.pro };
};

let app: App;
let owner: ReturnType<typeof browser>, cashier: ReturnType<typeof browser>;
const P: Record<string, string> = {};
const stockOf = async (id: string) => (await owner.get('/api/products')).body.find((p: any) => p.id === id).stock;
const today = () => app.deps.today();
const sale = (extra: Record<string, unknown> = {}, lines = [{ pid: P.switch, q: 2, rate: 4500 }]) => ({
  lines, discType: 'amt', discVal: 0, cust: { name: 'Raju Plumber', phone: '9876543210', gstin: '' }, pay: { mode: 'cash', cash: 0, upi: 0, card: 0 }, ...extra,
});

beforeAll(async () => {
  app = await buildApp(openDb(':memory:'), { tenant: { info: () => company } });
  owner = browser(app);
  expect((await owner.post('/api/setup', { shop: 'Test Hardware', name: 'Ravi', pin: '1234', password: 'owner-pass-1' })).status).toBe(200);
  onPlan('pro');
  for (const [k, p] of Object.entries({
    switch: { sku: 'SW6', name: 'Anchor Roma Switch 6A', cat: 'Electrical', unit: 'pcs', cost: 3100, price: 4500, gst: 18, min: 0, stock: 100 },
    pipe: { sku: 'PVC1', name: 'PVC Pipe 1 inch', cat: 'Plumbing', unit: 'm', cost: 6000, price: 8550, gst: 18, min: 0, stock: 200 },
  })) {
    const r = await owner.post('/api/products', p);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    P[k] = r.body.id;
  }
  expect((await owner.post('/api/staff', { name: 'Meena', pin: '4321' })).status).toBe(200);
  const cid = (await owner.get('/api/staff')).body.find((s: any) => s.role === 'cashier').id;
  cashier = browser(app);
  await cashier.post('/api/counter/connect', { password: 'owner-pass-1' });
  expect((await cashier.post('/api/login', { staffId: cid, pin: '4321' })).status).toBe(200);
});
afterAll(async () => { await app.close(); });

describe('standard plan', () => {
  it('refuses credit sales, customers and quotations but still bills as before', async () => {
    onPlan('standard');
    try {
      const before = await stockOf(P.switch);
      const ok = await cashier.post('/api/sales', sale());
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(ok.body.sale.pay).toMatchObject({ mode: 'cash', cash: 9000, credit: 0 });
      expect(ok.body.sale.customer).toBeNull();
      expect(await stockOf(P.switch)).toBe(before - 2);
      for (const r of [
        await cashier.post('/api/sales', sale({ pay: { mode: 'credit', cash: 0, upi: 0, card: 0 }, customerId: 'cx' })),
        await cashier.post('/api/sales', sale({ pay: { mode: 'split', cash: 4000, upi: 0, card: 0, credit: 5000 }, customerId: 'cx' })),
        await cashier.post('/api/sales', sale({ quoteId: 'qx' })),
        await cashier.get('/api/customers'),
        await cashier.post('/api/customers', { name: 'X' }),
        await cashier.post('/api/customers/cx/payments', { amount: 100, mode: 'cash' }),
        await owner.get('/api/quotes'),
        await owner.post('/api/quotes', { lines: [{ pid: P.switch, q: 1, rate: 4500 }], discType: 'amt', discVal: 0, cust: { name: 'A' } }),
        await owner.post('/api/returns', { saleId: ok.body.sale.id, lines: [{ i: 0, q: 1 }], mode: 'credit' }),
      ]) expect(r.status).toBe(403);
      expect(await stockOf(P.switch)).toBe(before - 2);   // nothing refused moved stock
    } finally { onPlan('pro'); }
  });
});

describe('khata', () => {
  let raju = '', limited = '';
  beforeAll(async () => {
    const r = await cashier.post('/api/customers', { name: 'Raju Plumber', phone: '98765 43210' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    raju = r.body.id;
    expect(r.body.phone).toBe('9876543210');
    // a customer a cashier added has no limit: until the owner sets one, only the owner can give credit
    const noLimit = await cashier.post('/api/sales', sale({ pay: { mode: 'credit', cash: 0, upi: 0, card: 0 }, customerId: raju }));
    expect(noLimit.status).toBe(409);
    expect(noLimit.body.error).toMatch(/no credit limit/);
    expect((await owner.put(`/api/customers/${raju}`, { name: 'Raju Plumber', phone: '9876543210', limit: 10_000_000 })).status).toBe(200);
    expect((await cashier.post('/api/customers', { name: 'Someone', phone: '9876543210' })).status).toBe(409);
    expect((await cashier.post('/api/customers', { name: 'Limited', limit: 10000 })).status).toBe(403);
    const l = await owner.post('/api/customers', { name: 'Suresh Electrician', phone: '9000000001', limit: 20000 });
    expect(l.status).toBe(200);
    limited = l.body.id;
  });

  it('a credit sale writes the ledger with the bill, moves stock and numbers normally', async () => {
    const before = await stockOf(P.switch);
    const last = (await owner.get('/api/sales')).body.rows[0].no as string;
    const r = await cashier.post('/api/sales', sale({ pay: { mode: 'credit', cash: 0, upi: 0, card: 0 }, customerId: raju }));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const s = r.body.sale;
    expect(Number(s.no.split('-')[1])).toBe(Number(last.split('-')[1]) + 1);
    expect(s.pay).toMatchObject({ mode: 'credit', cash: 0, upi: 0, card: 0, credit: 9000 });
    expect(s.customer).toMatchObject({ id: raju, balance: 9000 });
    expect(await stockOf(P.switch)).toBe(before - 2);
    const st = (await cashier.get(`/api/customers/${raju}/statement`)).body;
    expect(st.closing).toBe(9000);
    expect(st.rows).toHaveLength(1);
    expect(st.rows[0]).toMatchObject({ kind: 'sale', amount: 9000, saleId: s.id, ref: s.no });
    // credit needs a customer
    expect((await cashier.post('/api/sales', sale({ pay: { mode: 'credit', cash: 0, upi: 0, card: 0 } }))).status).toBe(400);
  });

  it('a failed credit sale leaves no ledger row and no stock change', async () => {
    const before = await stockOf(P.switch), bal = (await owner.get(`/api/customers/${raju}`)).body.balance;
    const r = await cashier.post('/api/sales', sale({ pay: { mode: 'credit', cash: 0, upi: 0, card: 0 }, customerId: raju }, [{ pid: P.switch, q: 2, rate: 4500 }, { pid: P.pipe, q: 99999, rate: 8550 }]));
    expect(r.status).toBe(409);
    expect(await stockOf(P.switch)).toBe(before);
    expect((await owner.get(`/api/customers/${raju}`)).body.balance).toBe(bal);
  });

  it('split cash + credit: only the credit part goes on the account, only the cash counts as cash', async () => {
    const d = today();
    const s0 = (await owner.get(`/api/stats?from=${d}&to=${d}`)).body;
    const bal0 = (await owner.get(`/api/customers/${raju}`)).body.balance;
    const r = await cashier.post('/api/sales', sale({ pay: { mode: 'split', cash: 4000, upi: 0, card: 0, credit: 5000 }, customerId: raju }));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.sale.pay).toMatchObject({ mode: 'split', cash: 4000, credit: 5000 });
    expect((await owner.get(`/api/customers/${raju}`)).body.balance).toBe(bal0 + 5000);
    // parts must add up to the bill
    expect((await cashier.post('/api/sales', sale({ pay: { mode: 'split', cash: 4000, upi: 0, card: 0, credit: 4000 }, customerId: raju }))).status).toBe(400);
    const s1 = (await owner.get(`/api/stats?from=${d}&to=${d}`)).body;
    expect(s1.mode.cash - s0.mode.cash).toBe(4000);
    expect(s1.credit - s0.credit).toBe(5000);
    expect(s1.gross - s0.gross).toBe(9000);
  });

  it('a cashier cannot go over the credit limit; the owner can when they say so', async () => {
    const one = sale({ pay: { mode: 'credit', cash: 0, upi: 0, card: 0 }, customerId: limited });
    expect((await cashier.post('/api/sales', one)).status).toBe(200);              // 90 of 200
    expect((await cashier.post('/api/sales', one)).status).toBe(200);              // 180 of 200
    const over = await cashier.post('/api/sales', { ...one, overLimit: true });
    expect(over.status).toBe(409);
    expect(over.body.error).toMatch(/credit limit/);
    expect((await owner.post('/api/sales', one)).status).toBe(409);
    expect((await owner.post('/api/sales', { ...one, overLimit: true })).status).toBe(200);
    expect((await owner.get(`/api/customers/${limited}`)).body.balance).toBe(27000);
    // paying part now keeps it within the limit for a cashier: nothing more on credit than the limit allows
    expect((await cashier.post('/api/sales', sale({ pay: { mode: 'split', cash: 9000, upi: 0, card: 0, credit: 0 }, customerId: limited }))).status).toBe(200);
  });

  it('payments reduce the balance and count as money collected in the day', async () => {
    const d = today();
    const s0 = (await owner.get(`/api/stats?from=${d}&to=${d}`)).body;
    const bal0 = (await owner.get(`/api/customers/${raju}`)).body.balance;
    const p1 = await cashier.post(`/api/customers/${raju}/payments`, { amount: 3000, mode: 'cash' });
    expect(p1.status, JSON.stringify(p1.body)).toBe(200);
    expect(p1.body.ref).toMatch(/^PAY-\d{4}$/);
    expect((await cashier.post(`/api/customers/${raju}/payments`, { amount: 2000, mode: 'upi', note: 'GPay' })).status).toBe(200);
    expect((await cashier.post(`/api/customers/${raju}/payments`, { amount: 1e9, mode: 'cash' })).status).toBe(409);
    expect((await cashier.post(`/api/customers/${raju}/payments`, { amount: 0, mode: 'cash' })).status).toBe(400);
    const c = (await owner.get(`/api/customers/${raju}`)).body;
    expect(c.balance).toBe(bal0 - 5000);
    expect(c.lastPay).toBe(d);
    const s1 = (await owner.get(`/api/stats?from=${d}&to=${d}`)).body;
    expect(s1.collected.cash - s0.collected.cash).toBe(3000);
    expect(s1.collected.upi - s0.collected.upi).toBe(2000);
    // collections are not sales
    expect(s1.gross).toBe(s0.gross);
    expect(s1.mode.cash).toBe(s0.mode.cash);
  });

  it('a return of a credit bill comes off the balance, not out of the drawer', async () => {
    const d = today();
    const r = await cashier.post('/api/sales', sale({ pay: { mode: 'credit', cash: 0, upi: 0, card: 0 }, customerId: raju }));
    const id = r.body.sale.id;
    const bal0 = (await owner.get(`/api/customers/${raju}`)).body.balance, stock0 = await stockOf(P.switch);
    const s0 = (await owner.get(`/api/stats?from=${d}&to=${d}`)).body;
    const ret = await cashier.post('/api/returns', { saleId: id, lines: [{ i: 0, q: 1 }], mode: 'credit' });
    expect(ret.status, JSON.stringify(ret.body)).toBe(200);
    expect(ret.body.total).toBe(4500);
    expect((await owner.get(`/api/customers/${raju}`)).body.balance).toBe(bal0 - 4500);
    expect(await stockOf(P.switch)).toBe(stock0 + 1);
    const s1 = (await owner.get(`/api/stats?from=${d}&to=${d}`)).body;
    expect(s1.refundCash).toBe(s0.refundCash);
    expect(s1.ret - s0.ret).toBe(4500);
    expect((await owner.get(`/api/sales/${id}`)).body.returns[0].mode).toBe('credit');
    // a cash bill cannot be refunded to an account
    const cash = await cashier.post('/api/sales', sale());
    expect((await cashier.post('/api/returns', { saleId: cash.body.sale.id, lines: [{ i: 0, q: 1 }], mode: 'credit' })).status).toBe(400);
    // only the credit part of a split bill can go back to the account
    const sp = await cashier.post('/api/sales', sale({ pay: { mode: 'split', cash: 4500, upi: 0, card: 0, credit: 4500 }, customerId: raju }));
    expect((await cashier.post('/api/returns', { saleId: sp.body.sale.id, lines: [{ i: 0, q: 2 }], mode: 'credit' })).status).toBe(409);
    expect((await cashier.post('/api/returns', { saleId: sp.body.sale.id, lines: [{ i: 0, q: 1 }], mode: 'credit' })).status).toBe(200);
  });

  it('only the owner adjusts, changes limits or removes', async () => {
    expect((await cashier.post(`/api/customers/${raju}/adjust`, { amount: -100, note: 'discount' })).status).toBe(403);
    expect((await cashier.put(`/api/customers/${raju}`, { name: 'Raju Plumber', phone: '9876543210', limit: 500000 })).status).toBe(403);
    expect((await cashier.put(`/api/customers/${raju}`, { name: 'Raju P', phone: '9876543210', address: 'MG Road' })).status).toBe(200);
    expect((await cashier.del(`/api/customers/${raju}`)).status).toBe(403);
    const bal = (await owner.get(`/api/customers/${raju}`)).body.balance;
    const a = await owner.post(`/api/customers/${raju}/adjust`, { amount: -100, note: 'Round off' });
    expect(a.status).toBe(200);
    expect(a.body.balance).toBe(bal - 100);
    expect((await owner.post(`/api/customers/${raju}/adjust`, { amount: 100 })).status).toBe(400);   // needs a reason
    expect((await owner.del(`/api/customers/${raju}`)).status).toBe(409);   // still owes
  });

  it('lists customers with balances and sends reminders as a WhatsApp link when not sent', async () => {
    const list = (await cashier.get('/api/customers?q=raju')).body;
    expect(list).toHaveLength(1);
    expect(list[0].balance).toBeGreaterThan(0);
    expect((await cashier.get('/api/customers?q=98765')).body).toHaveLength(1);
    const st = (await cashier.get(`/api/customers/${raju}/statement`)).body;
    expect(st.rows.at(-1).balance).toBe(list[0].balance);
    const r = await cashier.post(`/api/customers/${raju}/remind`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    if (!r.body.sent) expect(r.body.link).toMatch(/^https:\/\/wa\.me\/919876543210/);
  });
});

describe('quotations', () => {
  it('totals match the same bill, stock does not move, and converting marks it billed', async () => {
    const ln = [{ pid: P.switch, q: 3, rate: 4500 }, { pid: P.pipe, q: 2.5, rate: 8550 }];
    const sw = await stockOf(P.switch), pp = await stockOf(P.pipe);
    const q = await cashier.post('/api/quotes', { lines: ln, discType: 'pct', discVal: 5, cust: { name: 'Builder Co', phone: '' }, validDays: 10 });
    expect(q.status, JSON.stringify(q.body)).toBe(200);
    expect(q.body.no).toMatch(/^QT-\d{4}$/);
    expect(q.body.status).toBe('open');
    const k = calcBill([{ q: 3, r: 4500, g: 18 }, { q: 2.5, r: 8550, g: 18 }], 'pct', 5);
    expect(q.body).toMatchObject({ sub: k.sub, disc: k.disc, round: k.round, total: k.total, taxable: k.taxable, tax: k.tax });
    expect(await stockOf(P.switch)).toBe(sw);
    expect(await stockOf(P.pipe)).toBe(pp);
    expect((await cashier.get(`/api/quotes/${q.body.id}`)).body.now[P.switch]).toMatchObject({ price: 4500, stock: sw });

    const b = await cashier.post('/api/sales', sale({ discType: 'pct', discVal: 5, quoteId: q.body.id }, ln));
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    expect(b.body.sale.total).toBe(q.body.total);
    expect(await stockOf(P.switch)).toBe(sw - 3);
    const after = (await cashier.get(`/api/quotes/${q.body.id}`)).body;
    expect(after).toMatchObject({ status: 'billed', saleId: b.body.sale.id, saleNo: b.body.sale.no });
    // billing it twice is refused, and nothing is saved
    const again = await cashier.post('/api/sales', sale({ quoteId: q.body.id }, ln));
    expect(again.status).toBe(409);
    expect(await stockOf(P.switch)).toBe(sw - 3);
    expect((await cashier.get('/api/quotes?status=billed')).body.some((x: any) => x.id === q.body.id)).toBe(true);
    expect((await cashier.get('/api/quotes?q=Builder')).body.length).toBeGreaterThan(0);
  });

  it('cancel only open ones', async () => {
    const q = await owner.post('/api/quotes', { lines: [{ pid: P.pipe, q: 1, rate: 8550 }], discType: 'amt', discVal: 0, cust: { name: 'Walk in' } });
    expect((await owner.post(`/api/quotes/${q.body.id}/cancel`)).status).toBe(200);
    expect((await owner.post(`/api/quotes/${q.body.id}/cancel`)).status).toBe(409);
    expect((await owner.post('/api/sales', sale({ quoteId: q.body.id }))).status).toBe(409);
  });
});

describe('migration', () => {
  it('rebuilds an old returns table so it accepts credit refunds, keeping its rows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rivetra-'));
    const file = join(dir, 'old.db');
    try {
      const old = new DatabaseSync(file);
      old.exec(`CREATE TABLE sales (id TEXT PRIMARY KEY, no TEXT NOT NULL UNIQUE, day TEXT NOT NULL, ts INTEGER NOT NULL, staff_id TEXT NOT NULL, staff_name TEXT NOT NULL,
          sub INTEGER NOT NULL, disc INTEGER NOT NULL, round INTEGER NOT NULL, total INTEGER NOT NULL, taxable INTEGER NOT NULL, tax INTEGER NOT NULL,
          pay_mode TEXT NOT NULL, pay_cash INTEGER NOT NULL, pay_upi INTEGER NOT NULL, pay_card INTEGER NOT NULL,
          refund INTEGER NOT NULL DEFAULT 0, credit_no TEXT, credit_amt INTEGER NOT NULL DEFAULT 0,
          cust_name TEXT NOT NULL DEFAULT '', cust_phone TEXT NOT NULL DEFAULT '', cust_gstin TEXT NOT NULL DEFAULT '');
        CREATE TABLE returns (id TEXT PRIMARY KEY, no TEXT NOT NULL UNIQUE, day TEXT NOT NULL, ts INTEGER NOT NULL,
          staff_id TEXT NOT NULL, staff_name TEXT NOT NULL, sale_id TEXT NOT NULL REFERENCES sales(id), sale_no TEXT NOT NULL,
          round INTEGER NOT NULL, total INTEGER NOT NULL, mode TEXT NOT NULL CHECK (mode IN ('cash','upi','exchange')),
          reason TEXT NOT NULL DEFAULT '', ex_sale_id TEXT, ex_no TEXT);
        CREATE TABLE return_lines (return_id TEXT NOT NULL REFERENCES returns(id), i INTEGER NOT NULL, product_id TEXT NOT NULL, name TEXT NOT NULL, unit TEXT NOT NULL,
          q_m INTEGER NOT NULL, amt INTEGER NOT NULL, tx INTEGER NOT NULL, gst INTEGER NOT NULL, cost INTEGER NOT NULL, restock INTEGER NOT NULL, PRIMARY KEY (return_id, i));
        INSERT INTO sales VALUES ('b1','INV-0001','2026-01-01',1,'s','S',100,0,0,100,85,15,'cash',100,0,0,0,NULL,0,'A','9999999999','');
        INSERT INTO returns VALUES ('r1','RN-0001','2026-01-02',2,'s','S','b1','INV-0001',0,100,'cash','',NULL,NULL);
        INSERT INTO return_lines VALUES ('r1',0,'p','P','pcs',1000,100,85,18,50,1);`);
      old.close();
      const db = openDb(file);
      expect(String((db.prepare(`SELECT sql FROM sqlite_master WHERE name = 'returns'`).get() as any).sql)).toContain("'credit'");
      expect((db.prepare('SELECT COUNT(*) AS n FROM returns').get() as any).n).toBe(1);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      db.prepare(`INSERT INTO returns VALUES ('r2','RN-0002','2026-01-03',3,'s','S','b1','INV-0001',0,50,'credit','',NULL,NULL)`).run();
      expect((db.prepare(`SELECT pay_credit, customer_id FROM sales WHERE id = 'b1'`).get() as any)).toEqual({ pay_credit: 0, customer_id: '' });
      db.close();
      openDb(file).close();   // opening again is a no-op
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
