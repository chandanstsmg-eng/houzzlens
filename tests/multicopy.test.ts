/* The Vercel demo runs several copies of the server, each with its own copy of the database.
   A counter connected (or a person signed in) on one copy must still work when the next
   request lands on another copy, and forged cookies must not. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.RIVETRA_SIGNING_KEY = 'test-key-for-multi-copy';
const { openDb } = await import('../server/db.ts');
const { buildApp } = await import('../server/app.ts');
type App = Awaited<ReturnType<typeof buildApp>>;

const dir = mkdtempSync(join(tmpdir(), 'rivetra-copies-'));
let a: App, b: App, ownerId = '';

/** One browser whose requests are spread over both copies, like Vercel does. */
function browser() {
  const jar: Record<string, string> = {};
  const call = async (app: App, method: string, url: string, body?: unknown) => {
    const res = await app.inject({
      method: method as any, url, payload: body as any,
      headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...(body ? { 'content-type': 'application/json' } : {}) },
    });
    for (const c of ([] as string[]).concat(res.headers['set-cookie'] as any || [])) {
      const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1);
    }
    return { status: res.statusCode, body: res.json() };
  };
  return { call, jar };
}

beforeAll(async () => {
  // set the shop up once, then give each copy its own snapshot of that database
  const seed = await buildApp(openDb(join(dir, 'seed.db')));
  const s = await browser().call(seed, 'POST', '/api/setup', { shop: 'Test Hardware', name: 'Ravi', pin: '1234', password: 'owner-pass-1' });
  expect(s.status).toBe(200);
  await seed.close();
  seed.deps.db.close();
  copyFileSync(join(dir, 'seed.db'), join(dir, 'a.db'));
  copyFileSync(join(dir, 'seed.db'), join(dir, 'b.db'));
  a = await buildApp(openDb(join(dir, 'a.db')));
  b = await buildApp(openDb(join(dir, 'b.db')));
});
afterAll(async () => {
  await a.close(); await b.close(); a.deps.db.close(); b.deps.db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('several server copies', () => {
  it('a counter connected on one copy is recognised by the other, and its sign-in works on both', async () => {
    const br = browser();
    expect((await br.call(a, 'POST', '/api/counter/connect', { password: 'owner-pass-1', counter: 'Front' })).status).toBe(200);
    const boot = await br.call(b, 'GET', '/api/bootstrap');
    expect(boot.body.deviceOk).toBe(true);
    ownerId = boot.body.staff.find((s: any) => s.role === 'owner').id;
    expect((await br.call(b, 'POST', '/api/login', { staffId: ownerId, pin: '1234' })).status).toBe(200);
    for (const app of [a, b, a, b]) {
      const r = await br.call(app, 'GET', '/api/bootstrap');
      expect(r.body.me?.id).toBe(ownerId);
      expect((await br.call(app, 'GET', '/api/products')).status).toBe(200);
    }
  });

  it('rejects a tampered counter cookie', async () => {
    const br = browser();
    await br.call(a, 'POST', '/api/counter/connect', { password: 'owner-pass-1' });
    const [body, sig] = br.jar.galla_counter.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), id: 'dforged' })).toString('base64url');
    br.jar.galla_counter = forged + '.' + sig;
    expect((await br.call(b, 'GET', '/api/bootstrap')).body.deviceOk).toBe(false);
  });

  it('a change recorded on one copy replays to the same result on another', async () => {
    const { recorder, replay, beginOuter, endOuter, one } = await import('../server/db.ts');
    const br = browser();
    await br.call(a, 'POST', '/api/counter/connect', { password: 'owner-pass-1' });
    await br.call(a, 'POST', '/api/login', { staffId: ownerId, pin: '1234' });
    beginOuter(a.deps.db); recorder.on = true; recorder.ops = [];
    const made = await br.call(a, 'POST', '/api/products', { sku: 'RP1', name: 'Replay Pipe', cat: 'Plumbing', unit: 'pcs', cost: 1000, price: 1500, gst: 18, min: 1, stock: 9 });
    recorder.on = false; endOuter(a.deps.db, true);
    expect(made.status).toBe(200);
    const ops = recorder.ops; recorder.ops = [];
    expect(ops.length).toBeGreaterThan(0);
    expect(one(b.deps.db, 'SELECT 1 FROM products WHERE sku = ?', 'RP1')).toBeUndefined();
    replay(b.deps.db, JSON.parse(JSON.stringify(ops)));   // as it travels through the shared log
    const row = (db: any) => one(db, 'SELECT id, name, price, stock_m FROM products WHERE sku = ?', 'RP1');
    expect(row(b.deps.db)).toEqual(row(a.deps.db));
  });

  it('replays a sign-in whose counter exists only on the copy that made it', async () => {
    // the counter row was rebuilt from its cookie on copy a while reading, so it never reached the log
    const { replay, one } = await import('../server/db.ts');
    const t = Date.now();
    replay(b.deps.db, [['INSERT INTO sessions (token_hash, staff_id, device_id, created_at, last_seen, expires_at) VALUES (?, ?, ?, ?, ?, ?)', ['h-only-on-a', ownerId, 'd-only-on-a', t, t, t + 60000]]]);
    expect(one(b.deps.db, 'SELECT staff_id FROM sessions WHERE token_hash = ?', 'h-only-on-a')).toEqual({ staff_id: ownerId });
    expect(one(b.deps.db, 'PRAGMA foreign_keys')).toEqual({ foreign_keys: 1 });
  });

  it('writes undone by a failed transaction are not recorded', async () => {
    const { recorder, tx, run } = await import('../server/db.ts');
    recorder.on = true; recorder.ops = [];
    expect(() => tx(a.deps.db, () => { run(a.deps.db, 'UPDATE settings SET footer = ? WHERE id = 1', 'temp'); throw new Error('boom'); })).toThrow('boom');
    recorder.on = false;
    expect(recorder.ops).toEqual([]);
  });

  it('a session cookie only works on the counter it was made on', async () => {
    const one = browser(), two = browser();
    await one.call(a, 'POST', '/api/counter/connect', { password: 'owner-pass-1' });
    await one.call(a, 'POST', '/api/login', { staffId: ownerId, pin: '1234' });
    await two.call(a, 'POST', '/api/counter/connect', { password: 'owner-pass-1' });
    two.jar.galla_session = one.jar.galla_session;   // stolen session, different counter
    expect((await two.call(b, 'GET', '/api/products')).status).toBe(401);
  });
});
