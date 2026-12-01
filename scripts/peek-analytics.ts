/* Dev helper: prints the owner analytics for the database in DATA_DIR. Usage: tsx scripts/peek-analytics.ts */
import { join, resolve } from 'node:path';
import { openDb, one } from '../server/db.ts';
import { buildApp } from '../server/app.ts';

const db = openDb(join(resolve(process.env.DATA_DIR || 'data'), 'galla.db'));
const app = await buildApp(db);
const call = async (url: string, cookie = '', body?: unknown) => app.inject({ method: body ? 'POST' : 'GET', url, payload: body as any, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) } });
const pw = process.env.DEMO_PASSWORD || 'galla-demo-2026';
const r1 = await call('/api/counter/connect', '', { password: pw });
const dev = String(r1.headers['set-cookie']).split(';')[0];
const owner = one(db, "SELECT id FROM staff WHERE role = 'owner'")!.id;
const r2 = await call('/api/login', dev, { staffId: owner, pin: '1234' });
const cookie = dev + '; ' + String(([] as string[]).concat(r2.headers['set-cookie'] as any).find((c) => c.startsWith('galla_session'))).split(';')[0];
const t = Date.now();
const a = (await call('/api/analytics', cookie)).json();
console.log('analytics ms', Date.now() - t);
console.log(JSON.stringify({ stock: a.stock, periods: a.periods, months: a.months, dow: a.dow, cats: a.cats.slice(0, 5), insights: a.insights, tips: a.priceTips.length,
  statuses: a.products.reduce((m: any, p: any) => ((m[p.status] = (m[p.status] || 0) + 1), m), {}) }, null, 1));
const al = (await call('/api/alerts', cookie)).json();
console.log('alerts', al.length, al.slice(0, 3));
await app.close();
