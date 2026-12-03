import { scryptSync, randomBytes, timingSafeEqual, createHash, createHmac } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { type DB, one, run } from './db.ts';
import type { Me } from '../shared/types.ts';

/* Two layers, like a real counter:
   1. A browser becomes a trusted "counter" once, with the owner's password. It gets a long-lived device cookie.
   2. On a trusted counter, staff unlock with their 4-digit PIN. That gives a short session cookie.
   Without a device cookie nobody can even see the staff list, so PINs cannot be guessed from the internet. */

export const DEVICE_COOKIE = 'galla_counter';
export const SESSION_COOKIE = 'galla_session';
const DEVICE_TTL = 400 * 864e5;            // ~13 months; refreshed on use
export const SESSION_TTL = 14 * 3600e3;    // one long shop day
const PIN_MAX_FAILS = 5, PIN_LOCK_MS = 5 * 60e3;
const PW_MAX_FAILS = 8, PW_WINDOW_MS = 15 * 60e3, PW_LOCK_MS = 15 * 60e3;

export function hashSecret(secret: string) {
  const salt = randomBytes(16);
  const h = scryptSync(secret, salt, 32, { N: 16384, r: 8, p: 1 });
  return `s1$${salt.toString('base64')}$${h.toString('base64')}`;
}
export function verifySecret(secret: string, stored: string) {
  const [v, s, h] = String(stored).split('$');
  if (v !== 's1' || !s || !h) return false;
  const want = Buffer.from(h, 'base64');
  const got = scryptSync(secret, Buffer.from(s, 'base64'), want.length, { N: 16384, r: 8, p: 1 });
  return want.length === got.length && timingSafeEqual(want, got);
}
export const newToken = () => randomBytes(32).toString('base64url');
export const tokenHash = (t: string) => createHash('sha256').update(t).digest('hex');

/* Signed tokens, for hosts that run several copies of the server, each with its own database copy
   (the Vercel demo). The cookie then carries who the counter or person is, sealed with a key only the
   server knows, so any copy can rebuild the row another copy wrote. Without RIVETRA_SIGNING_KEY,
   tokens stay plain random strings and only the database decides, as on a normal shop server. */
const SIGNING_KEY = process.env.RIVETRA_SIGNING_KEY || '';
const seal = (body: string) => createHmac('sha256', SIGNING_KEY).update(body).digest('base64url');
function mint(claims: Record<string, unknown>) {
  if (!SIGNING_KEY) return newToken();
  const body = Buffer.from(JSON.stringify({ ...claims, n: randomBytes(12).toString('base64url') })).toString('base64url');
  return body + '.' + seal(body);
}
function claimsOf(token: string): Record<string, any> | null {
  if (!SIGNING_KEY) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const want = Buffer.from(seal(body)), got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try { return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
}

export interface Ctx { me: Me; deviceId: string; sessionHash: string }
declare module 'fastify' {
  interface FastifyRequest { ctx?: Ctx; deviceId?: string | null }
}

const secureCookies = () => process.env.COOKIE_SECURE === 'true' || (process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== 'false');
export function setCookie(reply: FastifyReply, name: string, value: string, maxAgeMs: number) {
  reply.setCookie(name, value, { path: '/', httpOnly: true, sameSite: 'lax', secure: secureCookies(), maxAge: Math.floor(maxAgeMs / 1000) });
}
export function clearCookie(reply: FastifyReply, name: string) {
  reply.clearCookie(name, { path: '/', httpOnly: true, sameSite: 'lax', secure: secureCookies() });
}

/** Device id for this browser, or null. Touches last_seen at most once a minute. */
export function deviceOf(db: DB, req: FastifyRequest): string | null {
  const t = req.cookies[DEVICE_COOKIE];
  if (!t) return null;
  let d = one(db, 'SELECT id, last_seen FROM devices WHERE token_hash = ? AND revoked_at IS NULL', tokenHash(t));
  if (!d) {
    // connected on another copy of the server: rebuild the counter from its signed cookie
    const c = claimsOf(t);
    if (c?.k !== 'd' || typeof c.id !== 'string') return null;
    run(db, 'INSERT OR IGNORE INTO devices (id, name, token_hash, created_at, last_seen) VALUES (?, ?, ?, ?, ?)', c.id, String(c.name || 'Counter').slice(0, 40), tokenHash(t), Number(c.at) || Date.now(), Date.now());
    d = one(db, 'SELECT id, last_seen FROM devices WHERE token_hash = ? AND revoked_at IS NULL', tokenHash(t));
    if (!d) return null;
  }
  if (Date.now() - d.last_seen > 60e3) run(db, 'UPDATE devices SET last_seen = ? WHERE id = ?', Date.now(), d.id);
  return d.id as string;
}

export function registerDevice(db: DB, reply: FastifyReply, name: string) {
  const id = 'd' + randomBytes(8).toString('hex'), now = Date.now(), nm = name.slice(0, 40) || 'Counter';
  const token = mint({ k: 'd', id, name: nm, at: now });
  run(db, 'INSERT INTO devices (id, name, token_hash, created_at, last_seen) VALUES (?, ?, ?, ?, ?)', id, nm, tokenHash(token), now, now);
  setCookie(reply, DEVICE_COOKIE, token, DEVICE_TTL);
  return id;
}

export function startSession(db: DB, reply: FastifyReply, staffId: string, deviceId: string) {
  const now = Date.now(), token = mint({ k: 's', staff: staffId, dev: deviceId, exp: now + SESSION_TTL });
  run(db, 'DELETE FROM sessions WHERE expires_at < ?', now);
  run(db, 'INSERT INTO sessions (token_hash, staff_id, device_id, created_at, last_seen, expires_at) VALUES (?, ?, ?, ?, ?, ?)', tokenHash(token), staffId, deviceId, now, now, now + SESSION_TTL);
  setCookie(reply, SESSION_COOKIE, token, SESSION_TTL);
}

/** Who is signed in on this request, or null. A session dies with its device or a blocked staff member. */
export function sessionOf(db: DB, req: FastifyRequest): Ctx | null {
  const t = req.cookies[SESSION_COOKIE];
  if (!t) return null;
  const h = tokenHash(t);
  const q = () => one(db, `SELECT s.staff_id, s.device_id, s.expires_at, st.name, st.role, st.active
    FROM sessions s JOIN staff st ON st.id = s.staff_id JOIN devices d ON d.id = s.device_id
    WHERE s.token_hash = ? AND d.revoked_at IS NULL`, h);
  let s = q();
  if (!s) {
    // signed in on another copy of the server: rebuild the session, but only on the same counter
    const c = claimsOf(t);
    if (c?.k !== 's' || typeof c.staff !== 'string' || c.dev !== req.deviceId || !(c.exp > Date.now())) return null;
    run(db, 'INSERT OR IGNORE INTO sessions (token_hash, staff_id, device_id, created_at, last_seen, expires_at) SELECT ?, id, ?, ?, ?, ? FROM staff WHERE id = ?',
      h, c.dev, Date.now(), Date.now(), c.exp, c.staff);
    s = q();
  }
  if (!s || s.expires_at < Date.now() || !s.active) return null;
  return { me: { id: s.staff_id, name: s.name, role: s.role }, deviceId: s.device_id, sessionHash: h };
}

/** PIN check with lockout: 5 wrong PINs lock that person for 5 minutes. */
export function checkPin(db: DB, staffId: string, pin: string): { ok: true } | { ok: false; msg: string; locked?: string } {
  const s = one(db, 'SELECT name, pin_hash, active, failed, locked_until, lock_count FROM staff WHERE id = ?', staffId);
  if (!s || !s.active) return { ok: false, msg: 'This person cannot sign in. Ask the owner.' };
  const now = Date.now();
  if (s.locked_until > now) return { ok: false, msg: `Too many wrong PINs. Try again in ${Math.ceil((s.locked_until - now) / 60e3)} min, or ask the owner to reset the PIN.` };
  if (verifySecret(pin, s.pin_hash)) {
    run(db, 'UPDATE staff SET failed = 0, locked_until = 0, lock_count = 0 WHERE id = ?', staffId);
    return { ok: true };
  }
  const failed = s.failed + 1;
  if (failed >= PIN_MAX_FAILS) {
    // each lock in a row doubles, so a 4-digit PIN cannot be worked through by patient guessing
    const ms = Math.min(PIN_LOCK_MS * 2 ** (s.lock_count || 0), 24 * 3600e3);
    run(db, 'UPDATE staff SET failed = 0, locked_until = ?, lock_count = lock_count + 1 WHERE id = ?', now + ms, staffId);
    const mins = Math.round(ms / 60e3);
    return { ok: false, msg: `Too many wrong PINs. Locked for ${mins >= 60 ? Math.round(mins / 60) + ' hour' + (mins >= 120 ? 's' : '') : mins + ' minutes'}. The owner can reset the PIN.`, locked: s.name };
  }
  run(db, 'UPDATE staff SET failed = ? WHERE id = ?', failed, staffId);
  return { ok: false, msg: `Wrong PIN. ${PIN_MAX_FAILS - failed} ${PIN_MAX_FAILS - failed === 1 ? 'try' : 'tries'} left.` };
}

/** Throttle for the owner password (counter activation). Keyed by IP address. */
export function pwThrottle(db: DB, ip: string) {
  const k = 'pw:' + ip, now = Date.now();
  const r = one(db, 'SELECT fails, until, first FROM throttle WHERE k = ?', k);
  return {
    blockedFor: r && r.until > now ? r.until - now : 0,
    fail() {
      if (!r || now - r.first > PW_WINDOW_MS) run(db, 'INSERT OR REPLACE INTO throttle (k, fails, until, first) VALUES (?, 1, 0, ?)', k, now);
      else run(db, 'UPDATE throttle SET fails = fails + 1, until = CASE WHEN fails + 1 >= ? THEN ? ELSE until END WHERE k = ?', PW_MAX_FAILS, now + PW_LOCK_MS, k);
    },
    clear() { run(db, 'DELETE FROM throttle WHERE k = ?', k); },
  };
}

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export const need = (req: FastifyRequest): Ctx => {
  if (!req.ctx) throw new HttpError(401, 'Sign in again.');
  return req.ctx;
};
export const needOwner = (req: FastifyRequest): Ctx => {
  const c = need(req);
  if (c.me.role !== 'owner') throw new HttpError(403, 'Only the owner can do this.');
  return c;
};
