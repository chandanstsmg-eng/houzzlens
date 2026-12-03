import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { openDb, dayKey, addDays, all, one, run } from '../server/db.ts';
import { buildApp } from '../server/app.ts';
import { sendWhatsApp, testSend, dailyTick, waOpts, billMessage } from '../server/whatsapp.ts';
import { cleanParam, waNumber, waLink } from '../shared/wa.ts';
import { type CompanyInfo, type Plan, featuresOf } from '../shared/plans.ts';
import type { WhatsAppConfig } from '../server/platform/registry.ts';

type App = Awaited<ReturnType<typeof buildApp>>;
const TOKEN = 'EAAG-SECRET-TOKEN-0123456789';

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
    return { status: res.statusCode, body: res.headers['content-type']?.includes('json') ? res.json() : res.body, raw: res.body };
  };
  return { get: (u: string) => call('GET', u), post: (u: string, b?: unknown) => call('POST', u, b ?? {}), put: (u: string, b: unknown) => call('PUT', u, b) };
}

let app: App, owner: ReturnType<typeof browser>, cashier: ReturnType<typeof browser>;
let co: CompanyInfo | null = null;
let cfg: WhatsAppConfig | null = null;
let pid = '';
const setPlan = (plan: Plan) => { co = { code: 't', name: 'T', plan, status: 'active', renewsAt: '', daysLeft: null, readOnly: false, features: featuresOf(plan), limits: { counters: 0, staff: 0 } }; };
const goodCfg = (): WhatsAppConfig => ({ enabled: true, phoneNumberId: '123456789012345', accessToken: TOKEN, apiVersion: 'v21.0', templates: { bill: 'bill_receipt', billPdf: 'bill_pdf', daily: 'daily_summary', reminder: 'payment_reminder', lang: 'en' }, billAsPdf: false });

/** fetch that answers like Meta, recording every call */
function metaOk() {
  const f = vi.fn(async (_url: string, _init: any) => new Response(JSON.stringify({ messaging_product: 'whatsapp', messages: [{ id: 'wamid.TEST' + f.mock.calls.length }] }), { status: 200, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', f);
  return f;
}
const bodyOf = (f: any, i = 0) => JSON.parse(f.mock.calls[i][1].body);

const sale = (b: ReturnType<typeof browser>, cust: { name: string; phone: string } = { name: 'Kumar', phone: '98450 12345' }) => b.post('/api/sales', {
  lines: [{ pid, q: 2, rate: 4500 }], discType: 'amt', discVal: 0, cust: { ...cust, gstin: '' }, pay: { mode: 'cash', cash: 0, upi: 0, card: 0 },
});
const settings = async (patch: Record<string, unknown>) => {
  const s = (await owner.get('/api/settings')).body;
  return owner.put('/api/settings', { ...s, ...patch });
};
const logRows = () => all(app.deps.db, 'SELECT * FROM wa_log ORDER BY id');

beforeAll(async () => {
  app = await buildApp(openDb(':memory:'), { tenant: { info: () => co, whatsapp: () => cfg } });
  owner = browser(app);
  expect((await owner.post('/api/setup', { shop: 'Sri Ganesh Hardware', name: 'Ravi', pin: '1234', password: 'owner-pass-1' })).status).toBe(200);
  setPlan('pro');
  const p = await owner.post('/api/products', { sku: 'SW6', name: 'Anchor Switch 6A', cat: 'Electrical', unit: 'pcs', cost: 3100, price: 4500, gst: 18, min: 10, stock: 500 });
  pid = p.body.id;
  expect((await owner.post('/api/staff', { name: 'Meena', pin: '4321' })).status).toBe(200);
  const staff = (await owner.get('/api/staff')).body.find((s: any) => s.role === 'cashier');
  cashier = browser(app);
  await cashier.post('/api/counter/connect', { password: 'owner-pass-1' });
  expect((await cashier.post('/api/login', { staffId: staff.id, pin: '4321' })).status).toBe(200);
});
afterAll(async () => { await app.close(); });
afterEach(() => { vi.unstubAllGlobals(); waOpts.timeoutMs = 10_000; cfg = null; setPlan('pro'); });

describe('helpers', () => {
  it('normalises numbers for the API and links', () => {
    expect(waNumber('98450 12345')).toBe('919845012345');
    expect(waNumber('+91 98450-12345')).toBe('919845012345');
    expect(waNumber('919845012345')).toBe('919845012345');
    expect(waNumber('12345')).toBeNull();
    expect(waNumber('449845012345')).toBeNull();
    expect(waLink('9845012345', 'Hi there')).toBe('https://wa.me/919845012345?text=Hi%20there');
  });
  it('cleans template parameters the way Meta requires', () => {
    expect(cleanParam('Ravi\n\tKumar      & Sons\r\n')).toBe('Ravi Kumar & Sons');
    expect(cleanParam('   ')).toBe('-');
    expect(cleanParam('a'.repeat(500)).length).toBe(200);
  });
});

describe('sending a bill', () => {
  it('Pro + platform set up: sends the bill_receipt template with the params in order, once, after the sale', async () => {
    cfg = goodCfg();
    expect((await settings({ wa_auto_bill: true })).status).toBe(200);
    const f = metaOk();
    const r = await sale(cashier, { name: 'Kumar\tSwamy', phone: '98450 12345' });
    expect(r.status).toBe(200);
    await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('https://graph.facebook.com/v21.0/123456789012345/messages');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer ' + TOKEN);
    const body = bodyOf(f);
    expect(body).toMatchObject({ messaging_product: 'whatsapp', to: '919845012345', type: 'template', template: { name: 'bill_receipt', language: { code: 'en' } } });
    const params = body.template.components[0].parameters;
    expect(body.template.components[0].type).toBe('body');
    expect(params.every((p: any) => p.type === 'text')).toBe(true);
    const s = r.body.sale;
    const [y, m, d] = s.d.split('-').map(Number);
    expect(params.map((p: any) => p.text)).toEqual(['Kumar Swamy', 'Sri Ganesh Hardware', s.no, '90', `${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${y}`]);
    await vi.waitFor(() => expect(logRows().at(-1)?.status).toBe('sent'));
    const last = logRows().at(-1)!;
    expect(last).toMatchObject({ kind: 'bill', phone: '919845012345', ref: s.no, msg_id: 'wamid.TEST1' });
    await settings({ wa_auto_bill: false });
  });

  it('the token is never in any answer or in the log', async () => {
    cfg = goodCfg();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: `Invalid OAuth access token ${TOKEN}`, code: 190 } }), { status: 401, headers: { 'content-type': 'application/json' } })));
    const s = (await sale(owner)).body.sale;
    const r = await owner.post(`/api/sales/${s.id}/whatsapp`, {});
    expect(r.body.sent).toBe(false);
    expect(r.body.error).toMatch(/Invalid OAuth/);
    for (const u of ['/api/whatsapp/status', '/api/whatsapp/log', '/api/settings', '/api/bootstrap', `/api/sales/${s.id}`]) {
      const x = await owner.get(u);
      expect(x.status, u).toBe(200);
      expect(x.raw, u).not.toContain(TOKEN);
    }
    expect(r.raw).not.toContain(TOKEN);
    expect(JSON.stringify(logRows())).not.toContain(TOKEN);
    expect((await owner.get('/api/whatsapp/status')).body).toEqual({ plan: true, configured: true, canSend: true });
  });

  it('Standard plan: never calls the API; gives the wa.me link instead', async () => {
    cfg = goodCfg();
    const f = metaOk();
    setPlan('standard');
    const r = await sale(owner);
    expect(r.status).toBe(200);
    const w = await cashier.post(`/api/sales/${r.body.sale.id}/whatsapp`, {});
    expect(w.status).toBe(200);
    expect(w.body.sent).toBe(false);
    expect(w.body.link).toMatch(/^https:\/\/wa\.me\/919845012345\?text=/);
    expect(decodeURIComponent(w.body.link.split('text=')[1])).toContain(r.body.sale.no);
    await new Promise((ok) => setTimeout(ok, 30));
    expect(f).not.toHaveBeenCalled();
    expect(logRows().at(-1)!.status).toBe('link');
    expect((await owner.get('/api/whatsapp/status')).body).toEqual({ plan: false, configured: true, canSend: false });
  });

  it('not set up on the platform: link only', async () => {
    const f = metaOk();
    cfg = { ...goodCfg(), enabled: false };
    const r = await sale(owner);
    const w = await owner.post(`/api/sales/${r.body.sale.id}/whatsapp`, {});
    expect(w.body.sent).toBe(false);
    expect(w.body.link).toContain('wa.me/');
    cfg = { ...goodCfg(), accessToken: '' };
    expect((await owner.post(`/api/sales/${r.body.sale.id}/whatsapp`, {})).body.sent).toBe(false);
    cfg = null;
    expect((await owner.post(`/api/sales/${r.body.sale.id}/whatsapp`, {})).body.sent).toBe(false);
    await new Promise((ok) => setTimeout(ok, 30));
    expect(f).not.toHaveBeenCalled();
  });

  it('a typed number can be used; an invalid one is refused or logged as failed', async () => {
    cfg = goodCfg();
    const f = metaOk();
    const r = await sale(owner);
    expect((await owner.post(`/api/sales/${r.body.sale.id}/whatsapp`, { phone: '12345' })).status).toBe(400);
    const ok = await owner.post(`/api/sales/${r.body.sale.id}/whatsapp`, { phone: '+91 70000 11111' });
    expect(ok.body.sent).toBe(true);
    expect(bodyOf(f).to).toBe('917000011111');
    const msg = billMessage(app.deps.db, r.body.sale.id, '555')!;
    const bad = await sendWhatsApp(app.deps, msg);
    expect(bad.sent).toBe(false);
    expect(bad.error).toMatch(/valid mobile/);
    expect(logRows().at(-1)).toMatchObject({ status: 'failed', phone: '555' });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('limits API sends of one bill per hour', async () => {
    cfg = goodCfg();
    metaOk();
    const r = await sale(owner);
    for (let i = 0; i < 3; i++) expect((await owner.post(`/api/sales/${r.body.sale.id}/whatsapp`, {})).body.sent).toBe(true);
    expect((await owner.post(`/api/sales/${r.body.sale.id}/whatsapp`, {})).status).toBe(429);
  });

  it('the sale succeeds and answers at once even when WhatsApp throws or hangs', async () => {
    cfg = goodCfg();
    await settings({ wa_auto_bill: true });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('getaddrinfo ENOTFOUND graph.facebook.com'); }));
    const a = await sale(owner);
    expect(a.status).toBe(200);
    await vi.waitFor(() => expect(logRows().at(-1)).toMatchObject({ status: 'failed', ref: a.body.sale.no }));
    expect(logRows().at(-1)!.error).toMatch(/Could not reach WhatsApp/);

    waOpts.timeoutMs = 80;
    vi.stubGlobal('fetch', vi.fn((_u: string, init: any) => new Promise((_ok, no) => init.signal.addEventListener('abort', () => no(Object.assign(new Error('aborted'), { name: 'AbortError' }))))));
    const t0 = Date.now();
    const b = await sale(owner);
    expect(b.status).toBe(200);
    expect(Date.now() - t0).toBeLessThan(70);
    await vi.waitFor(() => expect(logRows().at(-1)).toMatchObject({ status: 'failed', ref: b.body.sale.no }));
    expect(logRows().at(-1)!.error).toMatch(/did not answer/);
    await settings({ wa_auto_bill: false });
  });

  it('auto-send is off unless the shop turns it on', async () => {
    cfg = goodCfg();
    const f = metaOk();
    await settings({ wa_auto_bill: false });
    expect((await sale(owner)).status).toBe(200);
    await new Promise((ok) => setTimeout(ok, 30));
    expect(f).not.toHaveBeenCalled();
  });

  it('the log is for the owner only', async () => {
    expect((await cashier.get('/api/whatsapp/log')).status).toBe(403);
    const l = await owner.get('/api/whatsapp/log');
    expect(l.status).toBe(200);
    expect(l.body.length).toBeGreaterThan(0);
    expect(l.body[0]).toHaveProperty('status');
  });
});

describe('test message from the platform console', () => {
  it('sends hello_world in en_US with no parameters', async () => {
    const f = metaOk();
    const r = await testSend({ ...goodCfg(), enabled: false }, '9845012345');
    expect(r).toEqual({ ok: true, id: 'wamid.TEST1' });
    expect(bodyOf(f)).toEqual({ messaging_product: 'whatsapp', to: '919845012345', type: 'template', template: { name: 'hello_world', language: { code: 'en_US' } } });
    expect((await testSend(goodCfg(), '12')).ok).toBe(false);
    expect((await testSend({ ...goodCfg(), accessToken: '' }, '9845012345')).ok).toBe(false);
    expect((await testSend({ ...goodCfg(), phoneNumberId: '../evil' }, '9845012345')).ok).toBe(false);
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe('daily closing summary', () => {
  const tz = 'Asia/Kolkata';
  const at = (day: string, h: number) => Date.parse(`${day}T${String(h).padStart(2, '0')}:30:00+05:30`);
  it('sends once a day, only after the chosen hour, with the params in order', async () => {
    cfg = goodCfg();
    expect((await settings({ wa_daily: true, wa_owner_phone: '99000 11223', wa_daily_hour: 21 })).status).toBe(200);
    run(app.deps.db, `DELETE FROM meta WHERE k LIKE 'wa_daily%'`);
    const f = metaOk();
    const today = dayKey(Date.now(), tz);
    expect(await dailyTick(app.deps, at(today, 20))).toBe(false);
    expect(f).not.toHaveBeenCalled();
    expect(await dailyTick(app.deps, at(today, 21))).toBe(true);
    expect(await dailyTick(app.deps, at(today, 22))).toBe(false);
    expect(f).toHaveBeenCalledTimes(1);
    const body = bodyOf(f);
    expect(body.to).toBe('919900011223');
    expect(body.template.name).toBe('daily_summary');
    const p = body.template.components[0].parameters.map((x: any) => x.text);
    const st = (await owner.get(`/api/stats?from=${today}&to=${today}`)).body;
    expect(p.length).toBe(7);
    expect(p[0]).toBe('Sri Ganesh Hardware');
    expect(p[2]).toBe(String(st.bills));
    expect(p[3]).toBe((st.net / 100).toLocaleString('en-IN'));
    expect(p[4]).toBe((st.mode.cash / 100).toLocaleString('en-IN'));
    expect(p[5]).toBe((st.mode.upi / 100).toLocaleString('en-IN'));
    expect(p[6]).toBe('none');
    expect(await dailyTick(app.deps, at(addDays(today, 1), 21))).toBe(true);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('a failed send is retried on later ticks, at most 3 times a day', async () => {
    cfg = goodCfg();
    run(app.deps.db, `DELETE FROM meta WHERE k LIKE 'wa_daily%'`);
    const f = vi.fn(async () => new Response('{}', { status: 500 }));
    vi.stubGlobal('fetch', f);
    const day = addDays(dayKey(Date.now(), tz), 5);
    for (let i = 0; i < 5; i++) expect(await dailyTick(app.deps, at(day, 22))).toBe(false);
    expect(f).toHaveBeenCalledTimes(3);
  });

  it('not for Standard shops or when the platform is not set up', async () => {
    run(app.deps.db, `DELETE FROM meta WHERE k LIKE 'wa_daily%'`);
    const f = metaOk();
    const day = addDays(dayKey(Date.now(), tz), 9);
    cfg = null;
    expect(await dailyTick(app.deps, at(day, 22))).toBe(false);
    cfg = goodCfg(); setPlan('standard');
    expect(await dailyTick(app.deps, at(day, 22))).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });
});

describe('settings', () => {
  it('validates the WhatsApp settings and keeps them when other screens save the shop', async () => {
    expect((await settings({ wa_daily_hour: 24 })).status).toBe(400);
    expect((await settings({ wa_daily_hour: 7.5 })).status).toBe(400);
    expect((await settings({ wa_owner_phone: 'call me' })).status).toBe(400);
    expect((await settings({ wa_daily: true, wa_owner_phone: '' })).status).toBe(400);
    expect((await settings({ wa_auto_bill: true, wa_daily: true, wa_owner_phone: '+91 99000 11223', wa_daily_hour: 20 })).status).toBe(200);
    const s = (await owner.get('/api/settings')).body;
    expect(s).toMatchObject({ wa_auto_bill: true, wa_daily: true, wa_owner_phone: '9900011223', wa_daily_hour: 20 });
    // an older screen that does not know these fields
    const { wa_auto_bill: _a, wa_daily: _b, wa_owner_phone: _c, wa_daily_hour: _d, ...plain } = s;
    expect((await owner.put('/api/settings', { ...plain, footer: 'Thanks' })).status).toBe(200);
    expect((await owner.get('/api/settings')).body).toMatchObject({ wa_auto_bill: true, wa_daily: true, wa_daily_hour: 20, footer: 'Thanks' });
    expect((await cashier.put('/api/settings', { ...s, wa_auto_bill: false })).status).toBe(403);
  });

  it('a Standard shop cannot switch automatic sending on', async () => {
    await settings({ wa_auto_bill: false, wa_daily: false });
    setPlan('standard');
    expect((await settings({ wa_auto_bill: true, wa_daily: true })).status).toBe(200);
    expect(one(app.deps.db, 'SELECT wa_auto_bill, wa_daily FROM settings')).toEqual({ wa_auto_bill: 0, wa_daily: 0 });
  });
});

describe('bill as a PDF with the thank-you template', () => {
  /** fetch that answers the media upload with an id and messages with a message id */
  function metaPdf(opts: { uploadFails?: boolean; templateFails?: boolean } = {}) {
    const f = vi.fn(async (url: string, init: any) => {
      if (String(url).endsWith('/media')) {
        return opts.uploadFails
          ? new Response(JSON.stringify({ error: { message: 'upload refused' } }), { status: 400, headers: { 'content-type': 'application/json' } })
          : new Response(JSON.stringify({ id: 'MEDIA123' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      const body = JSON.parse(init.body);
      if (opts.templateFails && body.template.name === 'bill_pdf') {
        return new Response(JSON.stringify({ error: { message: 'Template name does not exist in the translation', code: 132001 } }), { status: 404, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.PDF' + f.mock.calls.length }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', f);
    return f;
  }
  const pdfCfg = (): WhatsAppConfig => ({ ...goodCfg(), billAsPdf: true });

  it('uploads the bill PDF and sends it as a document with the thank-you template', async () => {
    cfg = pdfCfg();
    const f = metaPdf();
    const r = await sale(owner);
    const send = await owner.post(`/api/sales/${r.body.sale.id}/whatsapp`, {});
    expect(send.status, JSON.stringify(send.body)).toBe(200);
    expect(send.body.sent).toBe(true);
    expect(f.mock.calls[0][0]).toBe('https://graph.facebook.com/v21.0/123456789012345/media');
    const form = f.mock.calls[0][1].body as FormData;
    const file = form.get('file') as File;
    expect(file.type).toBe('application/pdf');
    expect(file.name).toMatch(/^Bill-.+\.pdf$/);
    expect(Buffer.from(await file.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
    expect(f.mock.calls[0][1].headers.Authorization).toBe('Bearer ' + TOKEN);
    const body = bodyOf(f, 1);
    expect(body.template.name).toBe('bill_pdf');
    expect(body.template.components[0]).toEqual({ type: 'header', parameters: [{ type: 'document', document: { id: 'MEDIA123', filename: file.name } }] });
    expect(body.template.components[1].parameters.map((p: any) => p.text)).toEqual(['Kumar', 'Sri Ganesh Hardware', r.body.sale.no, expect.any(String), expect.any(String)]);
    expect(logRows().at(-1)).toMatchObject({ kind: 'bill', status: 'sent' });
  });

  it('falls back to the text bill when the PDF template is not approved yet', async () => {
    cfg = pdfCfg();
    const f = metaPdf({ templateFails: true });
    const r = await sale(owner);
    const send = await owner.post(`/api/sales/${r.body.sale.id}/whatsapp`, {});
    expect(send.body.sent).toBe(true);
    expect(bodyOf(f, 2).template.name).toBe('bill_receipt');
    const rows = logRows().slice(-2);
    expect(rows[0]).toMatchObject({ status: 'failed' });
    expect(rows[0].error).toMatch(/PDF/);
    expect(rows[1]).toMatchObject({ status: 'sent' });
  });

  it('falls back to the text bill when the upload is refused', async () => {
    cfg = pdfCfg();
    const f = metaPdf({ uploadFails: true });
    const r = await sale(owner);
    expect((await owner.post(`/api/sales/${r.body.sale.id}/whatsapp`, {})).body.sent).toBe(true);
    expect(bodyOf(f, 1).template.name).toBe('bill_receipt');
  });
});
