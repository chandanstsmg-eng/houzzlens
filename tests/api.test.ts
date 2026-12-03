import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { openDb } from '../server/db.ts';
import { buildApp } from '../server/app.ts';

type App = Awaited<ReturnType<typeof buildApp>>;

/** A browser: keeps cookies between requests. */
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
  return { get: (u: string) => call('GET', u), post: (u: string, b?: unknown) => call('POST', u, b ?? {}), patch: (u: string, b: unknown) => call('PATCH', u, b), put: (u: string, b: unknown) => call('PUT', u, b), del: (u: string) => call('DELETE', u), jar };
}

let app: App;
let owner: ReturnType<typeof browser>;
let cashierId = '';
const P: Record<string, string> = {};

beforeAll(async () => {
  app = await buildApp(openDb(':memory:'));
  owner = browser(app);
  const s = await owner.post('/api/setup', { shop: 'Test Hardware', name: 'Ravi', pin: '1234', password: 'owner-pass-1' });
  expect(s.status).toBe(200);
  for (const [k, p] of Object.entries({
    switch: { sku: 'SW6', name: 'Anchor Roma Switch 6A', cat: 'Electrical', unit: 'pcs', cost: 3100, price: 4500, gst: 18, min: 10, stock: 50 },
    wire: { sku: 'FW15', name: 'Finolex Wire 1.5 sq mm 90 m', cat: 'Electrical', unit: 'roll', cost: 138500, price: 189000, gst: 18, min: 2, stock: 3 },
    cement: { sku: 'CEM', name: 'UltraTech Cement 50 kg', cat: 'Building', unit: 'bag', cost: 33000, price: 41000, gst: 28, min: 5, stock: 20 },
  })) {
    const r = await owner.post('/api/products', p);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    P[k] = r.body.id;
  }
  expect((await owner.post('/api/staff', { name: 'Meena', pin: '4321' })).status).toBe(200);
  cashierId = (await owner.get('/api/staff')).body.find((s: any) => s.role === 'cashier').id;
});
afterAll(async () => { await app.close(); });

describe('access', () => {
  it('a new browser sees no staff and cannot sign in until connected with the owner password', async () => {
    const b = browser(app);
    const boot = await b.get('/api/bootstrap');
    expect(boot.body.setupDone).toBe(true);
    expect(boot.body.deviceOk).toBe(false);
    expect(boot.body.staff).toEqual([]);
    expect((await b.post('/api/login', { staffId: cashierId, pin: '4321' })).status).toBe(401);
    expect((await b.get('/api/products')).status).toBe(401);
    expect((await b.post('/api/counter/connect', { password: 'wrong-password' })).status).toBe(401);
    expect((await b.post('/api/counter/connect', { password: 'owner-pass-1', counter: 'Counter 2' })).status).toBe(200);
    expect((await b.get('/api/bootstrap')).body.staff.length).toBe(2);
    expect((await b.post('/api/login', { staffId: cashierId, pin: '4321' })).status).toBe(200);
  });

  it('locks a person after 5 wrong PINs', async () => {
    const b = browser(app);
    await b.post('/api/counter/connect', { password: 'owner-pass-1' });
    const id = (await owner.get('/api/staff')).body.find((s: any) => s.role === 'owner').id;
    for (let i = 0; i < 4; i++) expect((await b.post('/api/login', { staffId: id, pin: '0000' })).body.error).toMatch(/Wrong PIN/);
    expect((await b.post('/api/login', { staffId: id, pin: '0000' })).body.error).toMatch(/Locked/);
    expect((await b.post('/api/login', { staffId: id, pin: '1234' })).body.error).toMatch(/Too many/);
    await owner.patch(`/api/staff/${id}`, { pin: '1234' });   // owner reset clears the lock
    expect((await b.post('/api/login', { staffId: id, pin: '1234' })).status).toBe(200);
  });

  it('cashiers never receive costs and cannot open owner pages', async () => {
    const c = browser(app);
    await c.post('/api/counter/connect', { password: 'owner-pass-1' });
    await c.post('/api/login', { staffId: cashierId, pin: '4321' });
    const prods = (await c.get('/api/products')).body;
    expect(prods.length).toBe(3);
    expect(prods[0].cost).toBeUndefined();
    for (const u of ['/api/stats?from=2026-01-01&to=2026-01-31', '/api/expenses?from=2026-01-01&to=2026-01-31', '/api/staff', '/api/backup', '/api/moves'])
      expect((await c.get(u)).status, u).toBe(403);
    expect((await c.post('/api/products', {})).status).toBe(403);
  });

  it('rejects changes from another website', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/logout', headers: { origin: 'https://evil.example', host: 'shop.example' } });
    expect(res.statusCode).toBe(403);
  });
});

describe('billing', () => {
  let saleId = '';
  it('computes the bill on the server: discount, GST and round-off', async () => {
    const r = await owner.post('/api/sales', {
      lines: [{ pid: P.switch, q: 3, rate: 4500 }, { pid: P.cement, q: 2, rate: 41000 }],
      discType: 'amt', discVal: 10.5, cust: { name: 'Kumar', phone: '+91 98450 12345', gstin: '' }, pay: { mode: 'cash', cash: 0, upi: 0, card: 0 },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const s = r.body.sale;
    saleId = s.id;
    expect(s.sub).toBe(3 * 4500 + 2 * 41000);          // 95,500 paise
    expect(s.disc).toBe(1050);
    expect(s.total % 100).toBe(0);                      // rounded to the rupee
    expect(s.total).toBe(Math.round((95500 - 1050) / 100) * 100);
    expect(s.lines[0].net + s.lines[1].net).toBe(95500 - 1050);
    expect(s.pay.cash).toBe(s.total);
    expect(s.no).toBe('INV-0001');
    expect(s.cust.name).toBe('Kumar');
    expect(s.cust.phone).toBe('9845012345');   // saved as plain digits, whatever way it was typed
    const prods = (await owner.get('/api/products')).body;
    expect(prods.find((p: any) => p.id === P.switch).stock).toBe(47);
  });

  it('refuses a bill without the customer’s name and a valid mobile number', async () => {
    const bill = (cust: { name: string; phone: string }) => owner.post('/api/sales', {
      lines: [{ pid: P.switch, q: 1, rate: 4500 }], discType: 'amt', discVal: 0, cust: { ...cust, gstin: '' }, pay: { mode: 'cash', cash: 0, upi: 0, card: 0 },
    });
    const stock = async () => (await owner.get('/api/products')).body.find((p: any) => p.id === P.switch).stock;
    const before = await stock();
    const noName = await bill({ name: '  ', phone: '9845012345' });
    expect(noName.status).toBe(400);
    expect(noName.body.error).toMatch(/customer’s name/);
    for (const phone of ['', '98450', '98450 1234x', '984501234567']) {
      const r = await bill({ name: 'Kumar', phone });
      expect(r.status, phone).toBe(400);
      expect(r.body.error).toMatch(/10-digit mobile/);
    }
    expect(await stock()).toBe(before);   // nothing was sold
  });

  it('never sells more than is in stock, even with the item on two lines', async () => {
    const r = await owner.post('/api/sales', {
      lines: [{ pid: P.wire, q: 2, rate: 189000 }, { pid: P.wire, q: 2, rate: 189000 }],
      discType: 'amt', discVal: 0, cust: { name: 'Walk-in', phone: '9845012345', gstin: '' }, pay: { mode: 'upi', cash: 0, upi: 0, card: 0 },
    });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/Only 3 roll/);
  });

  it('two counters billing the last units at once: exactly one wins', async () => {
    const body = { lines: [{ pid: P.wire, q: 3, rate: 189000 }], discType: 'amt', discVal: 0, cust: { name: 'Walk-in', phone: '9845012345', gstin: '' }, pay: { mode: 'card', cash: 0, upi: 0, card: 0 } };
    const res = await Promise.all([owner.post('/api/sales', body), owner.post('/api/sales', body)]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await owner.get('/api/products')).body.find((p: any) => p.id === P.wire).stock).toBe(0);
  });

  it('split payments must add up', async () => {
    const r = await owner.post('/api/sales', { lines: [{ pid: P.switch, q: 1, rate: 4500 }], discType: 'amt', discVal: 0, cust: { name: 'Walk-in', phone: '9845012345', gstin: '' }, pay: { mode: 'split', cash: 2000, upi: 2000, card: 0 } });
    expect(r.status).toBe(400);
    const ok = await owner.post('/api/sales', { lines: [{ pid: P.switch, q: 1, rate: 4500 }], discType: 'amt', discVal: 0, cust: { name: 'Walk-in', phone: '9845012345', gstin: '' }, pay: { mode: 'split', cash: 2000, upi: 2500, card: 0 } });
    expect(ok.status).toBe(200);
  });

  it('refunds part of a bill at the discounted price and restocks it', async () => {
    const r = await owner.post('/api/returns', { saleId, lines: [{ i: 0, q: 1 }], reason: 'Not needed', mode: 'cash' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const sale = (await owner.get(`/api/sales/${saleId}`)).body;
    expect(r.body.lines[0].amt).toBe(Math.round(sale.lines[0].net / 3));
    expect(sale.returned[0].q).toBe(1);
    expect((await owner.get('/api/products')).body.find((p: any) => p.id === P.switch).stock).toBe(47);
    // cannot return more than what is left
    expect((await owner.post('/api/returns', { saleId, lines: [{ i: 0, q: 3 }], mode: 'cash' })).status).toBe(409);
    // returning the rest refunds exactly what was paid for the line
    const rest = await owner.post('/api/returns', { saleId, lines: [{ i: 0, q: 2, damaged: true }], mode: 'upi' });
    const sale2 = (await owner.get(`/api/sales/${saleId}`)).body;
    expect(r.body.lines[0].amt + rest.body.lines[0].amt).toBe(sale2.lines[0].net);
    expect((await owner.get('/api/products')).body.find((p: any) => p.id === P.switch).stock).toBe(47); // damaged stays out
  });

  it('exchange: returned items are credited against the new bill', async () => {
    const r = await owner.post('/api/sales', {
      lines: [{ pid: P.switch, q: 1, rate: 4500 }], discType: 'amt', discVal: 0, cust: { name: 'Walk-in', phone: '9845012345', gstin: '' }, pay: { mode: 'cash', cash: 0, upi: 0, card: 0 },
      exchange: { saleId, lines: [{ i: 1, q: 1 }], reason: 'Wrong item given' },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const s = r.body.sale;
    expect(s.credit.no).toMatch(/^RN-/);
    expect(s.pay.mode).toBe('exchange');
    expect(s.refund).toBe(s.credit.amt - s.total);
  });

  it('the stats add up: net sales = bills - returns, profit uses cost at the time of sale', async () => {
    const t = (await owner.get('/api/bootstrap')).body.today;
    const st = (await owner.get(`/api/stats?from=${t}&to=${t}`)).body;
    const sales = (await owner.get(`/api/sales?from=${t}&to=${t}`)).body;
    const rets = (await owner.get(`/api/returns?from=${t}&to=${t}`)).body;
    expect(st.gross).toBe(sales.total);
    expect(st.ret).toBe(rets.total);
    expect(st.net).toBe(sales.total - rets.total);
    expect(st.bills).toBe(sales.count);
    expect(st.gp).toBe(st.taxable - st.cogs + st.round);
  });
});

describe('stock and money', () => {
  it('receives stock, logs every movement and updates cost', async () => {
    const t = (await owner.get('/api/bootstrap')).body.today;
    const r = await owner.post('/api/stock-in', { supplier: 'Sri Electricals', inv: 'SE/123', date: t, updCost: true, lines: [{ pid: P.wire, q: 5, cost: 140000 }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.no).toBe('GRN-0001');
    const w = (await owner.get('/api/products')).body.find((p: any) => p.id === P.wire);
    expect(w.stock).toBe(5);
    expect(w.cost).toBe(140000);
    const moves = (await owner.get(`/api/moves?pid=${P.wire}`)).body;
    expect(moves.rows.map((m: any) => m.type)).toEqual(['Received', 'Sold', 'Opening stock']);
    expect((await owner.post('/api/stock-in', { date: '2999-01-01', lines: [{ pid: P.wire, q: 1, cost: 0 }] })).status).toBe(400);
  });

  it('adjusts stock to the shelf count', async () => {
    const r = await owner.post(`/api/products/${P.cement}/adjust`, { q: 10, reason: 'Damaged' });
    expect(r.body.diff).toBe(10 - 19);
  });

  it('expenses are deleted softly and leave the totals', async () => {
    const t = (await owner.get('/api/bootstrap')).body.today;
    await owner.post('/api/expenses', { d: t, cat: 'Rent', amt: 1500000, note: 'December', mode: 'upi' });
    let list = (await owner.get(`/api/expenses?from=${t}&to=${t}`)).body;
    expect(list.length).toBe(1);
    expect((await owner.get(`/api/stats?from=${t}&to=${t}`)).body.exp).toBe(1500000);
    await owner.del(`/api/expenses/${list[0].id}`);
    list = (await owner.get(`/api/expenses?from=${t}&to=${t}`)).body;
    expect(list.length).toBe(0);
  });

  it('reads pasted invoice lines without the AI reader', async () => {
    const r = await owner.post('/api/invoice/read', { text: 'Anchor Roma Switch 6A, 100, 31.00\nUltraTech Cement 50 kg, 40, 330\nTotal, 9999' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.lines.length).toBe(2);
    expect(r.body.lines[0].pid).toBe(P.switch);
    expect(r.body.lines[1]).toMatchObject({ qty: 40, rate: 330, pid: P.cement });
  });

  it('downloads a backup and CSV exports', async () => {
    const b = await app.inject({ method: 'GET', url: '/api/backup', headers: { cookie: Object.entries(owner.jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
    expect(b.statusCode).toBe(200);
    expect(b.rawPayload.subarray(0, 15).toString()).toBe('SQLite format 3');
    const csv = await owner.get('/api/export/products.csv');
    expect(csv.body).toContain('Anchor Roma Switch 6A');
  });

  it('suppliers: details, linked products and purchases', async () => {
    const r = await owner.post('/api/suppliers', { name: 'Karnataka Pipes', contact: 'Imran', phone: '99000 54321', address: 'Avenue Road', productIds: [P.cement] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const t = (await owner.get('/api/bootstrap')).body.today;
    const g = await owner.post('/api/stock-in', { supplierId: r.body.id, inv: 'KP/9', date: t, lines: [{ pid: P.switch, q: 10, cost: 3200 }] });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    expect(g.body.costChanged).toEqual([{ pid: P.switch, name: 'Anchor Roma Switch 6A', old: 3100, now: 3200 }]);
    const d = (await owner.get(`/api/suppliers/${r.body.id}`)).body;
    expect(d.phone).toBe('99000 54321');
    expect(d.items.map((p: any) => p.id).sort()).toEqual([P.cement, P.switch].sort());
    expect(d.purchases.length).toBe(1);
    expect(d.purchased).toBe(32000);
    // the cost change is in the price history
    const h = (await owner.get(`/api/products/${P.switch}/prices`)).body;
    expect(h[0]).toMatchObject({ oldCost: 3100, newCost: 3200, oldPrice: 4500, newPrice: 4500 });
    // duplicate names are refused
    expect((await owner.post('/api/suppliers', { name: 'karnataka pipes' })).status).toBe(409);
  });

  it('a supplier bill can create new products, and its wording is remembered', async () => {
    const t = (await owner.get('/api/bootstrap')).body.today;
    const sup = (await owner.get('/api/suppliers')).body.find((s: any) => s.name === 'Karnataka Pipes');
    const r = await owner.post('/api/stock-in', { supplierId: sup.id, date: t, src: 'invoice', lines: [
      { create: { name: 'Gate Valve Brass 1 inch', cat: 'Plumbing', unit: 'pcs', gst: 18, price: 52000 }, q: 12, cost: 36000, text: 'GATE VALVE BR 1"' },
      { pid: P.cement, q: 5, cost: 33000, text: 'ULTRATECH OPC53 50KG' },
    ] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.created).toBe(1);
    const gv = (await owner.get('/api/products')).body.find((p: any) => p.name === 'Gate Valve Brass 1 inch');
    expect(gv).toMatchObject({ stock: 12, cost: 36000, price: 52000 });
    expect(gv.sku).toMatch(/^GAT-VAL/);
    expect(gv.suppliers[0].name).toBe('Karnataka Pipes');
    // next bill from the same supplier: the odd wording matches by itself
    const read = await owner.post('/api/invoice/read', { supplierId: sup.id, text: 'ULTRATECH OPC53 50KG, 10, 330\nGATE VALVE BR 1", 4, 360' });
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.lines.map((l: any) => l.pid)).toEqual([P.cement, gv.id]);
    expect(read.body.supplierId).toBe(sup.id);
  });

  it('bulk price changes are saved with history and reach billing', async () => {
    const r = await owner.post('/api/prices', { reason: 'Diwali revision', changes: [{ id: P.switch, price: 4800 }, { id: P.cement, price: 41000 }] });
    expect(r.body.changed).toBe(1);   // cement price unchanged
    const p = (await owner.get('/api/products')).body.find((x: any) => x.id === P.switch);
    expect(p.price).toBe(4800);
    expect((await owner.get(`/api/products/${P.switch}/prices`)).body[0]).toMatchObject({ oldPrice: 4500, newPrice: 4800, reason: 'Diwali revision' });
    expect((await owner.post('/api/prices', { changes: [{ id: P.switch, price: 0 }] })).status).toBe(400);
  });

  it('analytics and stock alerts for the owner', async () => {
    const a = await owner.get('/api/analytics');
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body.months.length).toBe(12);
    expect(a.body.stock.items).toBeGreaterThan(0);
    const sw = a.body.products.find((p: any) => p.id === P.switch);
    expect(sw.perDay).toBeGreaterThan(0);
    expect(sw.daysLeft).not.toBeNull();
    expect(Array.isArray(a.body.insights)).toBe(true);
    // wire was sold out and restocked to 5 against a minimum of 2: alerts list only what needs action
    const al = (await owner.get('/api/alerts')).body;
    expect(al.every((x: any) => ['out', 'low', 'soon'].includes(x.kind))).toBe(true);
  });

  it('blocking a cashier ends their session', async () => {
    const c = browser(app);
    await c.post('/api/counter/connect', { password: 'owner-pass-1' });
    await c.post('/api/login', { staffId: cashierId, pin: '4321' });
    expect((await c.get('/api/products')).status).toBe(200);
    await owner.patch(`/api/staff/${cashierId}`, { active: false });
    expect((await c.get('/api/products')).status).toBe(401);
  });
});

describe('shop details', () => {
  it('saves the bill paper, accepting old and new names of a time zone', async () => {
    const shop = (await owner.get('/api/settings')).body;
    for (const [tz, paper] of [['Asia/Kolkata', 'a4'], ['Asia/Calcutta', '80mm'], ['Asia/Kolkata', 'a5']] as const) {
      const r = await owner.put('/api/settings', { ...shop, tz, paper });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect((await owner.get('/api/settings')).body.paper).toBe(paper);
    }
    const bad = await owner.put('/api/settings', { ...shop, tz: 'Mars/Olympus' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/time zone/);
  });
});
