import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { openDb } from '../server/db.ts';
import { buildApp } from '../server/app.ts';
import { csvCell } from '../server/routes/gst.ts';
import { type CompanyInfo, type Plan, featuresOf } from '../shared/plans.ts';
import type { GstReport } from '../shared/types.ts';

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
    return { status: res.statusCode, body: res.headers['content-type']?.includes('json') ? res.json() : res.body, headers: res.headers };
  };
  return { get: (u: string) => call('GET', u), post: (u: string, b?: unknown) => call('POST', u, b ?? {}), put: (u: string, b: unknown) => call('PUT', u, b) };
}

let app: App, owner: ReturnType<typeof browser>;
let co: CompanyInfo | null = null;
const setPlan = (plan: Plan) => { co = { code: 't', name: 'T', plan, status: 'active', renewsAt: '', daysLeft: null, readOnly: false, features: featuresOf(plan), limits: { counters: 0, staff: 0 } }; };
const P: Record<string, string> = {};
const S: Record<string, any> = {};
let day = '';
const KA_B2B = '29AAACB1234C1Z5', MH_B2B = '27AAACM5678D1Z2';

const bill = async (lines: [string, number, number][], gstin = '', name = 'Kumar', disc = 0) => {
  const r = await owner.post('/api/sales', {
    lines: lines.map(([k, q, rate]) => ({ pid: P[k], q, rate })), discType: 'amt', discVal: disc,
    cust: { name, phone: '9845012345', gstin }, pay: { mode: 'upi', cash: 0, upi: 0, card: 0 },
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.sale;
};
const report = async (): Promise<GstReport> => {
  const r = await owner.get(`/api/gst?from=${day}&to=${day}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};

beforeAll(async () => {
  app = await buildApp(openDb(':memory:'), { tenant: { info: () => co } });
  owner = browser(app);
  expect((await owner.post('/api/setup', { shop: 'Test Hardware', name: 'Ravi', pin: '1234', password: 'owner-pass-1' })).status).toBe(200);
  setPlan('pro');
  const s = (await owner.get('/api/settings')).body;
  expect((await owner.put('/api/settings', { ...s, gstin: '29ABCDE1234F1Z5' })).status).toBe(200);
  for (const [k, p] of Object.entries({
    switch: { sku: 'SW6', name: '=HYPERLINK("http://x","Switch, 6A")', cat: 'Electrical', unit: 'pcs', cost: 3100, price: 4537, gst: 18, hsn: '8536', min: 1, stock: 500 },
    wire: { sku: 'FW15', name: 'Finolex Wire 1.5', cat: 'Electrical', unit: 'roll', cost: 138500, price: 189013, gst: 18, hsn: '8544', min: 1, stock: 50 },
    cement: { sku: 'CEM', name: 'Cement 50 kg', cat: 'Building', unit: 'bag', cost: 33000, price: 41011, gst: 28, hsn: '2523', min: 1, stock: 200 },
    pipe: { sku: 'PIPE', name: 'PVC pipe', cat: 'Plumbing', unit: 'm', cost: 3000, price: 4099, gst: 12, hsn: '', min: 1, stock: 900 },
  })) {
    const r = await owner.post('/api/products', p);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    P[k] = r.body.id;
  }
  S.b2c = await bill([['switch', 3, 4537], ['cement', 2, 41011], ['pipe', 2.5, 4099]], '', 'Walk in', 7.3);
  S.intra = await bill([['wire', 1, 189013], ['switch', 7, 4537]], KA_B2B, 'Bharat Builders');
  S.inter = await bill([['cement', 5, 41011], ['wire', 2, 189013]], MH_B2B, '+Mumbai Infra, "MI"');
  S.bad = await bill([['switch', 1, 4537]], 'NOTAGSTIN', 'Odd Co');
  day = S.b2c.d;
  // credit notes: part of the inter-state B2B bill, and part of the B2C bill
  expect((await owner.post('/api/returns', { saleId: S.inter.id, lines: [{ i: 0, q: 2 }], mode: 'upi' })).status).toBe(200);
  expect((await owner.post('/api/returns', { saleId: S.b2c.id, lines: [{ i: 0, q: 1 }, { i: 2, q: 1 }], mode: 'cash' })).status).toBe(200);
});
afterAll(async () => { await app.close(); });

describe('GST returns', () => {
  it('is Pro only and owner only', async () => {
    setPlan('standard');
    expect((await owner.get(`/api/gst?from=${day}&to=${day}`)).status).toBe(403);
    expect((await owner.get(`/api/gst.csv?from=${day}&to=${day}&part=b2b`)).status).toBe(403);
    setPlan('pro');
    expect((await owner.get(`/api/gst?from=${day}&to=2020-01-01`)).status).toBe(400);
    expect((await owner.get(`/api/gst?from=2020-01-01&to=2023-01-01`)).status).toBe(400);
    expect((await owner.get(`/api/gst.csv?from=${day}&to=${day}&part=evil`)).status).toBe(400);
    const c = browser(app);
    await c.post('/api/counter/connect', { password: 'owner-pass-1' });
    expect((await owner.post('/api/staff', { name: 'Meena', pin: '4321' })).status).toBe(200);
    const id = (await owner.get('/api/staff')).body.find((s: any) => s.role === 'cashier').id;
    await c.post('/api/login', { staffId: id, pin: '4321' });
    expect((await c.get(`/api/gst?from=${day}&to=${day}`)).status).toBe(403);
  });

  it('splits B2B and B2C, uses IGST for another state and CGST + SGST within the state', async () => {
    const g = await report();
    expect(g.shopState).toBe('29');
    expect([...new Set(g.b2b.map((r) => r.no))].sort()).toEqual([S.intra.no, S.inter.no].sort());
    const intra = g.b2b.filter((r) => r.no === S.intra.no);
    expect(intra.length).toBe(1);   // both lines at 18%
    expect(intra[0]).toMatchObject({ gstin: KA_B2B, pos: '29', inter: false, igst: 0, rate: 18, value: S.intra.total });
    expect(intra[0].cgst + intra[0].sgst).toBe(intra[0].tax);
    expect(intra[0].cgst).toBe(Math.floor(intra[0].tax / 2));
    expect(intra[0].taxable).toBe(S.intra.taxable);
    expect(intra[0].tax).toBe(S.intra.tax);
    const inter = g.b2b.filter((r) => r.no === S.inter.no);
    expect(inter.map((r) => r.rate)).toEqual([18, 28]);
    for (const r of inter) expect(r).toMatchObject({ pos: '27', posName: 'Maharashtra', inter: true, cgst: 0, sgst: 0, igst: r.tax });
    expect(inter.reduce((a, r) => a + r.taxable, 0)).toBe(S.inter.taxable);
    // the invalid GSTIN bill is B2C, with a warning
    expect(g.warnings.join(' ')).toContain(S.bad.no);
    expect(g.warnings.join(' ')).toMatch(/no HSN code/);
    expect(g.b2c.every((r) => r.pos === '29' && !r.inter && r.igst === 0)).toBe(true);
    expect(g.b2c.map((r) => r.rate)).toEqual([12, 18, 28]);
  });

  it('lists credit notes and nets B2C credit notes out of the B2C summary', async () => {
    const g = await report();
    expect(g.cn.length).toBe(1 + 2);
    const b2bCn = g.cn.filter((r) => r.type === 'B2B');
    expect(b2bCn.length).toBe(1);
    expect(b2bCn[0]).toMatchObject({ saleNo: S.inter.no, gstin: MH_B2B, inter: true, rate: 28, cgst: 0, sgst: 0 });
    expect(b2bCn[0].igst).toBe(b2bCn[0].tax);
    expect(g.totals.cdnr.taxable).toBe(b2bCn[0].taxable);
    const b2cCn = g.cn.filter((r) => r.type === 'B2C');
    expect(b2cCn.map((r) => r.rate).sort()).toEqual([12, 18]);
    // B2C = B2C sales - B2C credit notes
    const sales = S.b2c.lines.concat(S.bad.lines).reduce((a: number, l: any) => a + l.tx, 0);
    expect(g.totals.b2c.taxable).toBe(sales - b2cCn.reduce((a, r) => a + r.taxable, 0));
    expect(g.b2c.reduce((a, r) => a + r.taxable, 0)).toBe(g.totals.b2c.taxable);
    expect(g.docs).toEqual([
      { kind: 'Invoices for outward supply', from: S.b2c.no, to: S.bad.no, count: 4, cancelled: 0 },
      { kind: 'Credit notes', from: 'RN-0001', to: 'RN-0002', count: 2, cancelled: 0 },
    ]);
  });

  it('HSN summary is net of returns and adds up to the same totals', async () => {
    const g = await report();
    const h8536 = g.hsn.find((r) => r.hsn === '8536')!;
    expect(h8536).toMatchObject({ uqc: 'PCS', rate: 18, qty: 3 + 7 + 1 - 1 });
    expect(h8536.desc).toContain('HYPERLINK');
    expect(g.hsn.find((r) => r.hsn === '2523')).toMatchObject({ uqc: 'BAG', rate: 28, qty: 2 + 5 - 2 });
    expect(g.hsn.find((r) => r.hsn === '')).toMatchObject({ uqc: 'MTR', rate: 12, qty: 1.5 });
    const sum = (k: 'taxable' | 'tax' | 'igst') => g.hsn.reduce((a, r) => a + r[k], 0);
    expect(sum('taxable')).toBe(g.totals.net.taxable);
    expect(sum('tax')).toBe(g.totals.net.tax);
    expect(sum('igst')).toBe(g.totals.net.igst);
    for (const r of g.hsn) expect(r.igst + r.cgst + r.sgst).toBe(r.tax);
  });

  it('totals reconcile with /api/stats for the same dates', async () => {
    const g = await report();
    const st = (await owner.get(`/api/stats?from=${day}&to=${day}`)).body;
    expect(g.totals.net.taxable).toBe(st.taxable);
    expect(g.totals.net.tax).toBe(st.tax);
    expect(g.totals.b2b.taxable + g.totals.b2c.taxable - g.totals.cdnr.taxable).toBe(st.taxable);
    expect(g.totals.net.igst + g.totals.net.cgst + g.totals.net.sgst).toBe(st.tax);
    for (const rate of st.byRate) {
      const tx = g.hsn.filter((h) => h.rate === rate.g).reduce((a, h) => a + h.taxable, 0);
      expect(tx, `rate ${rate.g}`).toBe(rate.tx);
    }
  });

  it('CSV downloads are escaped and safe to open in a spreadsheet', async () => {
    const b2b = await owner.get(`/api/gst.csv?from=${day}&to=${day}&part=b2b`);
    expect(b2b.status).toBe(200);
    expect(b2b.headers['content-type']).toMatch(/text\/csv/);
    expect(b2b.headers['content-disposition']).toBe(`attachment; filename="gstr1-b2b-${day}-to-${day}.csv"`);
    const text = String(b2b.body);
    expect(text.split('\r\n')[0]).toContain('GSTIN of recipient,Receiver name,Invoice number');
    expect(text).toContain(`"'+Mumbai Infra, ""MI"""`);
    expect(text).toContain('27-Maharashtra');
    const hsn = String((await owner.get(`/api/gst.csv?from=${day}&to=${day}&part=hsn`)).body);
    expect(hsn).toContain(`"'=HYPERLINK(""http://x"",""Switch, 6A"")"`);
    expect(hsn).not.toMatch(/(^|,)=/m);
    for (const part of ['b2c', 'cn']) expect((await owner.get(`/api/gst.csv?from=${day}&to=${day}&part=${part}`)).status).toBe(200);
  });

  it('csvCell guards formulas but leaves numbers alone', () => {
    expect(csvCell('=1+2')).toBe("'=1+2");
    expect(csvCell('+91 98450')).toBe("'+91 98450");
    expect(csvCell('-cmd|calc')).toBe("'-cmd|calc");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('\tx')).toBe("'\tx");
    expect(csvCell('-12.50')).toBe('-12.50');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(csvCell(null)).toBe('');
  });
});
