/* Entry point when the app runs as Vercel functions instead of one long-running server.

   Vercel starts several copies of this function, and none of them has a lasting disk. So that every
   copy shows the same bills and none are lost, each deployment carries the same starting database
   (the "base", pinned in .vercel/base.db by scripts/build-vercel.mjs) and the shop's history since then
   lives in a Redis list (Upstash, from the Vercel Marketplace):
     rivetra:<base>:log    item n = the exact SQL writes of the n-th change, oldest first
   Each copy starts from the base and replays the list, and replays new items before answering.
   A request that changes data runs inside a transaction and then appends its writes only if the list
   still has the length this copy last saw (one atomic script). If another copy appended first, the change
   is undone, the copy catches up and the request runs again, so two counters can never both take the same
   stock or bill number.

   Cost: the free Upstash plan counts commands, so a check for new changes is one command (LRANGE), checks
   from requests arriving together are shared, and open screens are only kept live by background checks
   while someone has used the shop in the last few minutes.

   Without Redis settings (e.g. running it locally) the copy simply keeps its own data. */
import { copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Redis } from '@upstash/redis';
import { openDb, recorder, replay, beginOuter, endOuter, type Op } from './db.ts';
import { buildApp } from './app.ts';
import type { Topic } from './events.ts';

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const BASE = process.env.RIVETRA_BASE_ID || 'local';
const LOG = `${process.env.RIVETRA_KEY_PREFIX || 'rivetra'}:${BASE}:log`;
const ALL_TOPICS: Topic[] = ['products', 'sales', 'returns', 'stock', 'expenses', 'staff', 'settings', 'devices', 'suppliers', 'customers', 'quotes'];

const shared = !!(URL_ && TOKEN);
const redis = shared ? new Redis({ url: URL_, token: TOKEN, automaticDeserialization: false }) : null;

const liveDb = join(tmpdir(), `rivetra-${process.pid}-${Date.now()}.db`);
copyFileSync(process.env.RIVETRA_BUNDLED_DB || fileURLToPath(new URL('./galla.db', import.meta.url)), liveDb);
const db = openDb(liveDb);
const app = await buildApp(db, { logger: true });
await app.ready();

let seq = 0;   // changes already applied to this copy

/* one change at a time inside this copy */
let chain: Promise<unknown> = Promise.resolve();
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const p = chain.then(fn, fn);
  chain = p.catch(() => undefined);
  return p;
}

/** Applies every change other copies made since this copy last looked: one Redis command. */
async function pull() {
  const items = await redis!.lrange<string>(LOG, seq, -1);
  for (const item of items) {
    try { replay(db, JSON.parse(item).ops as Op[]); }
    catch (e) { app.log.error({ err: e, entry: seq + 1 }, 'could not apply a shared change; skipping it'); }   // never let one entry stop the shop opening
    seq++;
  }
  if (items.length) app.deps.bus.emit(ALL_TOPICS);   // screens on this copy refetch what changed elsewhere
  return items.length;
}

/* Requests arriving together share one check for new changes, but only a check that started after the
   request arrived: one that was already under way may have looked before a change was saved, and the
   person who just saved a bill must see it on their very next screen. */
let tick = 0;
let running: { p: Promise<unknown>; at: number } | null = null;
async function catchUp(): Promise<unknown> {
  const arrived = tick;
  for (;;) {
    if (running && running.at > arrived) return running.p;
    if (running) { await running.p.catch(() => undefined); continue; }
    const p = locked(pull).finally(() => { if (running?.p === p) running = null; });
    running = { p, at: ++tick };
    return p;
  }
}

// Appends the change only if nobody else has since this copy last looked; returns the new length, or -1.
const APPEND = `if redis.call('LLEN', KEYS[1]) == tonumber(ARGV[1]) then return redis.call('RPUSH', KEYS[1], ARGV[2]) end return -1`;

let lastUse = 0;   // last request that was not just a live-update stream
const LIVE_FOR = 5 * 60_000, POLL_EVERY = 5_000;
if (shared) {
  // if Redis can't be reached now, each request tries again (and says so) instead of the copy failing to start
  await pull().catch((e) => app.log.error({ err: e }, 'could not load the shared history yet'));
  // screens left open on this copy hear about bills made on other copies within a few seconds,
  // while the shop is being used; an idle open tab costs nothing
  setInterval(() => {
    if (app.deps.bus.size && Date.now() - lastUse < LIVE_FOR) catchUp().catch((e) => app.log.error({ err: e }, 'sync failed'));
  }, POLL_EVERY).unref();
}

const readBody = (req: IncomingMessage) => new Promise<Buffer>((ok, fail) => {
  const parts: Buffer[] = [];
  req.on('data', (c) => parts.push(c)).on('end', () => ok(Buffer.concat(parts))).on('error', fail);
});

/** Runs a changing request so that it lands in the shared log exactly once, in order. */
async function change(req: IncomingMessage, body: Buffer) {
  return locked(async () => {
    for (let attempt = 0; attempt < 8; attempt++) {
      await pull();
      beginOuter(db);
      recorder.on = true; recorder.ops = [];
      let res;
      try {
        res = await app.inject({ method: req.method as any, url: req.url!, headers: req.headers as any, payload: body, remoteAddress: req.socket.remoteAddress });
      } catch (e) {
        recorder.on = false; endOuter(db, false); throw e;
      }
      recorder.on = false;
      const ops = recorder.ops; recorder.ops = [];
      if (!ops.length) { endOuter(db, true); return res; }
      let len: number;
      try {
        len = Number(await redis!.eval(APPEND, [LOG], [String(seq), JSON.stringify({ ops, at: Date.now() })]));
      } catch (e) { endOuter(db, false); throw e; }
      if (len === seq + 1) { seq = len; endOuter(db, true); return res; }
      endOuter(db, false);   // another copy saved first: catch up and run this request again on the new state
    }
    return null;
  });
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (!req.url?.startsWith('/api/events')) lastUse = Date.now();
    const changing = shared && req.method !== 'GET' && req.method !== 'HEAD' && req.url?.startsWith('/api/');
    if (!changing) {
      if (shared) await catchUp();
      app.server.emit('request', req, res);
      return;
    }
    const out = await change(req, await readBody(req));
    if (!out) {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'The shop is very busy right now. Try again.' }));
      return;
    }
    const headers = { ...out.headers };
    delete headers['transfer-encoding'];
    res.writeHead(out.statusCode, headers as any);
    res.end(out.rawPayload);
  } catch (e) {
    app.log.error({ err: e }, 'request failed');
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Something went wrong on the server. Try again.' }));
  }
}
