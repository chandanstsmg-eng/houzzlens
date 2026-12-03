import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Deps } from '../app.ts';
import { all, one, run, tx, uid } from '../db.ts';
import {
  hashSecret, verifySecret, registerDevice, startSession, checkPin, pwThrottle, clearCookie,
  DEVICE_COOKIE, SESSION_COOKIE, HttpError, tokenHash,
} from '../auth.ts';
import type { Bootstrap } from '../../shared/types.ts';
import { aiAvailable } from '../ai.ts';

const pin = z.string().regex(/^\d{4}$/, 'The PIN must be 4 digits.');
const password = z.string().min(8, 'The owner password must be at least 8 characters.').max(200);
const counterName = z.string().trim().max(40).optional().default('');

export async function authRoutes(app: FastifyInstance, { db, bus, today, company, limits }: Deps) {
  app.get('/api/bootstrap', async (req): Promise<Bootstrap> => {
    const s = one(db, 'SELECT name, addr FROM settings WHERE id = 1');
    const deviceOk = !!req.deviceId;
    return {
      setupDone: !!s,
      deviceOk,
      shop: s ? { name: s.name, addr: s.addr } : null,
      // the staff list is shown only on a trusted counter
      staff: deviceOk ? all(db, `SELECT id, name, role FROM staff WHERE active = 1 ORDER BY role = 'owner' DESC, name COLLATE NOCASE`) as any : [],
      me: req.ctx?.me ?? null,
      today: today(),
      aiReader: aiAvailable(),
      company: company(),
    };
  });

  app.post('/api/setup', async (req, reply) => {
    // on the platform, the platform admin creates each shop with its owner
    if (company()) throw new HttpError(409, 'This shop is already set up. Reload the page.');
    const b = z.object({
      shop: z.string().trim().min(1, 'Enter the shop name.').max(60),
      name: z.string().trim().min(1, 'Enter the owner name.').max(30),
      pin, password, counter: counterName,
    }).parse(req.body);
    const id = uid('s');
    tx(db, () => {
      if (one(db, 'SELECT 1 FROM settings WHERE id = 1')) throw new HttpError(409, 'This shop is already set up. Reload the page.');
      run(db, `INSERT INTO settings (id, name, footer, owner_pw, created_at) VALUES (1, ?, 'Thank you. Visit again.', ?, ?)`, b.shop, hashSecret(b.password), Date.now());
      run(db, `INSERT INTO staff (id, name, role, pin_hash, created_at) VALUES (?, ?, 'owner', ?, ?)`, id, b.name, hashSecret(b.pin), Date.now());
    });
    const dev = registerDevice(db, reply, b.counter || 'Main counter');
    startSession(db, reply, id, dev);
    return { ok: true };
  });

  app.post('/api/counter/connect', async (req, reply) => {
    const b = z.object({ password: z.string().min(1, 'Enter the owner password.').max(200), counter: counterName }).parse(req.body);
    const s = one(db, 'SELECT owner_pw FROM settings WHERE id = 1');
    if (!s) throw new HttpError(409, 'This shop is not set up yet.');
    const th = pwThrottle(db, req.ip);
    if (th.blockedFor) throw new HttpError(429, `Too many wrong passwords. Try again in ${Math.ceil(th.blockedFor / 60e3)} minutes.`);
    if (!verifySecret(b.password, s.owner_pw)) { th.fail(); throw new HttpError(401, 'That is not the owner password.'); }
    th.clear();
    const max = limits().counters;
    if (max > 0 && Number(one(db, 'SELECT COUNT(*) AS n FROM devices WHERE revoked_at IS NULL')!.n) >= max) {
      throw new HttpError(403, `This shop's plan allows ${max} counter${max === 1 ? '' : 's'}. Remove an old one in Shop details > Counters, or upgrade to Pro.`);
    }
    registerDevice(db, reply, b.counter || 'Counter');
    bus.emit(['devices']);
    return { ok: true };
  });

  app.post('/api/login', async (req, reply) => {
    if (!req.deviceId) throw new HttpError(401, 'This counter is not connected. Enter the owner password first.');
    const b = z.object({ staffId: z.string().min(1).max(40), pin }).parse(req.body);
    const r = checkPin(db, b.staffId, b.pin);
    if (!r.ok && r.locked) bus.alertOwners({ title: 'PIN locked', body: `${r.locked}: too many wrong PINs on a counter` });
    if (!r.ok) throw new HttpError(401, r.msg);
    startSession(db, reply, b.staffId, req.deviceId);
    const me = one(db, 'SELECT id, name, role FROM staff WHERE id = ?', b.staffId);
    return { me };
  });

  app.post('/api/logout', async (req, reply) => {
    const t = req.cookies[SESSION_COOKIE];
    if (t) run(db, 'DELETE FROM sessions WHERE token_hash = ?', tokenHash(t));
    clearCookie(reply, SESSION_COOKIE);
    return { ok: true };
  });

  // owner: forget this counter (e.g. a shared laptop)
  app.post('/api/counter/forget', async (req, reply) => {
    const c = req.ctx!;
    if (c.me.role !== 'owner') throw new HttpError(403, 'Only the owner can do this.');
    run(db, 'DELETE FROM sessions WHERE device_id = ?', c.deviceId);
    run(db, 'UPDATE devices SET revoked_at = ? WHERE id = ?', Date.now(), c.deviceId);
    clearCookie(reply, SESSION_COOKIE);
    clearCookie(reply, DEVICE_COOKIE);
    bus.emit(['devices']);
    return { ok: true };
  });
}
