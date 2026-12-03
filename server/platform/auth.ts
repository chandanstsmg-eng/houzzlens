/* Sign-in for the people who run the platform. Separate from shop sign-in in every way: its own table,
   its own cookie (sent only to /api/platform), strict same-site, shorter life, and lockouts per account
   and per address. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { one, run } from '../db.ts';
import { verifySecret, newToken, tokenHash, HttpError, hashSecret } from '../auth.ts';
import type { Platform } from './registry.ts';
import { totpCheck } from './totp.ts';

export const PLATFORM_COOKIE = 'rivetra_platform';
const DUMMY_HASH = hashSecret('timing-equaliser');
const TTL = 12 * 3600e3;
const ACCT_MAX_FAILS = 5, ACCT_LOCK_MS = 15 * 60e3;
const IP_MAX_FAILS = 20, IP_WINDOW_MS = 15 * 60e3;

export interface Admin { id: string; email: string; name: string; totp: boolean }
declare module 'fastify' {
  interface FastifyRequest { admin?: Admin }
}

const secure = () => process.env.COOKIE_SECURE === 'true' || (process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== 'false');
const setC = (reply: FastifyReply, v: string, ms: number) => reply.setCookie(PLATFORM_COOKIE, v, { path: '/api/platform', httpOnly: true, sameSite: 'strict', secure: secure(), maxAge: Math.floor(ms / 1000) });

/** Address-wide throttle in platform.db, shared by platform sign-in and shop-code lookups. */
export function ipThrottle(p: Platform, kind: string, ip: string, max = IP_MAX_FAILS) {
  const k = `${kind}:${ip}`, now = Date.now();
  const r = one(p.db, 'SELECT fails, until, first FROM throttle WHERE k = ?', k);
  return {
    blockedFor: r && r.until > now ? r.until - now : 0,
    fail() {
      if (!r || now - r.first > IP_WINDOW_MS) run(p.db, 'INSERT OR REPLACE INTO throttle (k, fails, until, first) VALUES (?, 1, 0, ?)', k, now);
      else run(p.db, 'UPDATE throttle SET fails = fails + 1, until = CASE WHEN fails + 1 >= ? THEN ? ELSE until END WHERE k = ?', max, now + IP_WINDOW_MS, k);
    },
    clear() { run(p.db, 'DELETE FROM throttle WHERE k = ?', k); },
  };
}

export function adminOf(p: Platform, req: FastifyRequest): Admin | null {
  const t = req.cookies[PLATFORM_COOKIE];
  if (!t) return null;
  const s = one(p.db, `SELECT a.id, a.email, a.name, a.totp_secret, s.expires_at, s.last_seen FROM platform_sessions s JOIN platform_admins a ON a.id = s.admin_id
    WHERE s.token_hash = ? AND a.active = 1`, tokenHash(t));
  if (!s || s.expires_at < Date.now()) return null;
  if (Date.now() - s.last_seen > 60e3) run(p.db, 'UPDATE platform_sessions SET last_seen = ? WHERE token_hash = ?', Date.now(), tokenHash(t));
  return { id: s.id, email: s.email, name: s.name, totp: !!s.totp_secret };
}

export const needAdmin = (req: FastifyRequest): Admin => {
  if (!req.admin) throw new HttpError(401, 'Sign in to the platform console again.');
  return req.admin;
};

export async function platformAuthRoutes(app: FastifyInstance, p: Platform) {
  app.addHook('onRequest', async (req) => {
    const path = req.routeOptions?.url || req.url.split('?')[0];
    if (!path.startsWith('/api/platform/') && !req.url.startsWith('/api/platform/')) return;
    req.admin = adminOf(p, req) ?? undefined;
    if (path !== '/api/platform/login' && path !== '/api/platform/logout' && !req.admin) throw new HttpError(401, 'Sign in to the platform console again.');
  });

  app.post('/api/platform/login', async (req, reply) => {
    const b = z.object({ email: z.string().trim().min(3, 'Enter your e-mail.').max(200), password: z.string().min(1, 'Enter your password.').max(200), code: z.string().trim().max(10).optional() }).parse(req.body);
    const th = ipThrottle(p, 'padm', req.ip);
    if (th.blockedFor) throw new HttpError(429, `Too many failed sign-ins from this network. Try again in ${Math.ceil(th.blockedFor / 60e3)} minutes.`);
    const a = one(p.db, 'SELECT * FROM platform_admins WHERE email = ?', b.email);
    const bad = (msg = 'That e-mail and password do not match.') => {
      th.fail();
      p.audit({ action: 'admin.login_failed', adminEmail: b.email.slice(0, 120), ip: req.ip });
      throw new HttpError(401, msg);
    };
    // same work whether or not the account exists, so response time does not reveal admin e-mails
    const pwOk = verifySecret(b.password, a && a.active ? a.pw_hash : DUMMY_HASH) && !!a && !!a.active;
    if (!pwOk) bad();
    if (a!.totp_secret) {
      if (!b.code) return { needCode: true };
      if (a!.locked_until > Date.now()) throw new HttpError(429, `Too many wrong authenticator codes. Try again in ${Math.ceil((a!.locked_until - Date.now()) / 60e3)} minutes.`);
      if (!totpCheck(a!.totp_secret, b.code)) {
        const f = a!.failed + 1;
        if (f >= ACCT_MAX_FAILS) run(p.db, 'UPDATE platform_admins SET failed = 0, locked_until = ? WHERE id = ?', Date.now() + ACCT_LOCK_MS, a!.id);
        else run(p.db, 'UPDATE platform_admins SET failed = ? WHERE id = ?', f, a!.id);
        bad('That authenticator code is not right.');
      }
    }
    th.clear();
    run(p.db, 'UPDATE platform_admins SET failed = 0, locked_until = 0, last_login = ? WHERE id = ?', Date.now(), a!.id);
    const token = newToken(), now = Date.now();
    run(p.db, 'DELETE FROM platform_sessions WHERE expires_at < ?', now);
    run(p.db, 'INSERT INTO platform_sessions (token_hash, admin_id, created_at, last_seen, expires_at, ip) VALUES (?, ?, ?, ?, ?, ?)', tokenHash(token), a!.id, now, now, now + TTL, req.ip);
    setC(reply, token, TTL);
    p.audit({ action: 'admin.login', adminId: a!.id, adminEmail: a!.email, ip: req.ip });
    return { admin: { id: a!.id, email: a!.email, name: a!.name, totp: !!a!.totp_secret } };
  });

  app.post('/api/platform/logout', async (req, reply) => {
    const t = req.cookies[PLATFORM_COOKIE];
    if (t) run(p.db, 'DELETE FROM platform_sessions WHERE token_hash = ?', tokenHash(t));
    reply.clearCookie(PLATFORM_COOKIE, { path: '/api/platform', httpOnly: true, sameSite: 'strict', secure: secure() });
    return { ok: true };
  });

  app.get('/api/platform/me', async (req) => ({ admin: needAdmin(req) }));
}
