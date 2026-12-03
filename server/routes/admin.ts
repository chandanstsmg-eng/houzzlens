import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync, rmSync } from 'node:fs';
import type { Deps } from '../app.ts';
import { all, one, run, tx, uid } from '../db.ts';
import { need, needOwner, hashSecret, verifySecret, HttpError } from '../auth.ts';
import type { Shop, StaffRow, Device } from '../../shared/types.ts';
import { normPhone } from '../../shared/calc.ts';

const pin = z.string().regex(/^\d{4}$/, 'The PIN must be 4 digits.');
/** A time zone Node can actually use. Checked by trying it, because the built-in list names some zones
    by older aliases depending on the Node version (Asia/Calcutta instead of Asia/Kolkata on Vercel). */
const validTz = (t: string) => { try { new Intl.DateTimeFormat('en-US', { timeZone: t }); return true; } catch { return false; } };

export async function adminRoutes(app: FastifyInstance, { db, bus, today, limits, has }: Deps) {
  app.get('/api/settings', async (req): Promise<Shop> => {
    need(req);   // cashiers need the shop details to print bills
    const s = one(db, 'SELECT name, addr, phone, gstin, prefix, footer, tz, paper, default_gst, markup, cover_days, wa_auto_bill, wa_owner_phone, wa_daily, wa_daily_hour FROM settings WHERE id = 1');
    if (!s) throw new HttpError(409, 'This shop is not set up yet.');
    return { ...s, wa_auto_bill: !!s.wa_auto_bill, wa_daily: !!s.wa_daily } as Shop;
  });

  app.put('/api/settings', async (req) => {
    needOwner(req);
    const b = z.object({
      name: z.string().trim().min(1, 'Enter the shop name.').max(60),
      addr: z.string().trim().max(120).default(''),
      phone: z.string().trim().max(20).default(''),
      gstin: z.string().trim().toUpperCase().refine((g) => !g || /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(g), 'The GSTIN should be 15 characters, like 29ABCDE1234F1Z5.'),
      prefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,6}$/, 'The bill prefix can only have letters and numbers, up to 6.'),
      footer: z.string().trim().max(140).default(''),
      tz: z.string().refine(validTz, 'Pick a valid time zone.').default('Asia/Kolkata'),
      paper: z.enum(['a5', 'a4', '80mm']).default('a5'),
      default_gst: z.number().refine((g) => [0, 5, 12, 18, 28].includes(g), 'Pick a GST rate.').default(18),
      markup: z.number().int().min(0, 'The margin cannot be negative.').max(500).default(25),
      cover_days: z.number().int().min(3, 'Keep at least 3 days of stock.').max(180).default(30),
      // WhatsApp (Pro). Left out = unchanged, so older screens that send the shop details keep these as they are.
      wa_auto_bill: z.boolean().optional(),
      wa_owner_phone: z.string().trim().max(20).transform((p, ctx) => (p === '' ? '' : normPhone(p) ?? (ctx.addIssue({ code: 'custom', message: 'Enter the owner’s 10-digit WhatsApp number.' }), z.NEVER))).optional(),
      wa_daily: z.boolean().optional(),
      wa_daily_hour: z.number().int().min(0, 'Pick an hour from 0 to 23.').max(23, 'Pick an hour from 0 to 23.').optional(),
    }).parse(req.body);
    // without Pro these switches stay as they are (sending also checks the plan, so they would do nothing)
    if (!has('whatsapp_auto')) { b.wa_auto_bill = undefined; b.wa_daily = undefined; }
    const ownerPhone = b.wa_owner_phone ?? (one(db, 'SELECT wa_owner_phone FROM settings WHERE id = 1')?.wa_owner_phone || '');
    if (b.wa_daily && !ownerPhone) throw new HttpError(400, 'Enter the owner’s WhatsApp number for the daily summary.');
    tx(db, () => {
      run(db, 'UPDATE settings SET name = ?, addr = ?, phone = ?, gstin = ?, prefix = ?, footer = ?, tz = ?, paper = ?, default_gst = ?, markup = ?, cover_days = ? WHERE id = 1',
        b.name, b.addr, b.phone, b.gstin, b.prefix, b.footer, b.tz, b.paper, b.default_gst, b.markup, b.cover_days);
      run(db, 'UPDATE settings SET wa_auto_bill = COALESCE(?, wa_auto_bill), wa_owner_phone = COALESCE(?, wa_owner_phone), wa_daily = COALESCE(?, wa_daily), wa_daily_hour = COALESCE(?, wa_daily_hour) WHERE id = 1',
        b.wa_auto_bill === undefined ? null : b.wa_auto_bill ? 1 : 0, b.wa_owner_phone ?? null, b.wa_daily === undefined ? null : b.wa_daily ? 1 : 0, b.wa_daily_hour ?? null);
    });
    bus.emit(['settings']);
    return { ok: true };
  });

  app.post('/api/settings/password', async (req) => {
    needOwner(req);
    const b = z.object({ current: z.string().min(1, 'Enter the current password.'), next: z.string().min(8, 'The new password must be at least 8 characters.').max(200) }).parse(req.body);
    const s = one(db, 'SELECT owner_pw FROM settings WHERE id = 1')!;
    if (!verifySecret(b.current, s.owner_pw)) throw new HttpError(400, 'The current password is not right.');
    run(db, 'UPDATE settings SET owner_pw = ? WHERE id = 1', hashSecret(b.next));
    return { ok: true };
  });

  app.get('/api/staff', async (req) => {
    needOwner(req);
    const from = today().slice(0, 8) + '01';
    const agg = new Map(all(db, 'SELECT staff_id, COUNT(*) AS n, SUM(total) AS t FROM sales WHERE day >= ? GROUP BY staff_id', from).map((r) => [r.staff_id, r]));
    return all(db, `SELECT * FROM staff ORDER BY role = 'owner' DESC, name COLLATE NOCASE`).map((s): StaffRow => ({
      id: s.id, name: s.name, role: s.role, active: !!s.active, bills: agg.get(s.id)?.n ?? 0, total: agg.get(s.id)?.t ?? 0, locked: s.locked_until > Date.now(),
    }));
  });

  app.post('/api/staff', async (req) => {
    needOwner(req);
    const b = z.object({ name: z.string().trim().min(1, 'Enter a name.').max(30), pin }).parse(req.body);
    if (one(db, 'SELECT 1 FROM staff WHERE name = ? COLLATE NOCASE', b.name)) throw new HttpError(409, 'Someone already has that name. Add an initial to tell them apart.');
    const max = limits().staff;
    if (max > 0 && Number(one(db, 'SELECT COUNT(*) AS n FROM staff WHERE active = 1')!.n) >= max) {
      throw new HttpError(403, `This shop's plan allows ${max} people. Block someone who has left, or upgrade to Pro.`);
    }
    run(db, `INSERT INTO staff (id, name, role, pin_hash, created_at) VALUES (?, ?, 'cashier', ?, ?)`, uid('s'), b.name, hashSecret(b.pin), Date.now());
    bus.emit(['staff']);
    return { ok: true };
  });

  app.patch('/api/staff/:id', async (req) => {
    const c = needOwner(req);
    const id = (req.params as any).id as string;
    const b = z.object({ pin: pin.optional(), active: z.boolean().optional() }).parse(req.body);
    const s = one(db, 'SELECT role FROM staff WHERE id = ?', id);
    if (!s) throw new HttpError(404, 'This person was not found.');
    tx(db, () => {
      if (b.pin) run(db, 'UPDATE staff SET pin_hash = ?, failed = 0, locked_until = 0 WHERE id = ?', hashSecret(b.pin), id);
      if (b.active !== undefined) {
        if (s.role === 'owner' || id === c.me.id) throw new HttpError(400, 'The owner cannot be blocked.');
        run(db, 'UPDATE staff SET active = ? WHERE id = ?', b.active ? 1 : 0, id);
        if (!b.active) run(db, 'DELETE FROM sessions WHERE staff_id = ?', id);
      }
    });
    if (b.active === false) bus.kick({ staffId: id });
    bus.emit(['staff']);
    return { ok: true };
  });

  app.get('/api/devices', async (req) => {
    const c = needOwner(req);
    return all(db, 'SELECT * FROM devices WHERE revoked_at IS NULL ORDER BY last_seen DESC').map((d): Device => ({ id: d.id, name: d.name, created: d.created_at, lastSeen: d.last_seen, current: d.id === c.deviceId }));
  });

  app.delete('/api/devices/:id', async (req) => {
    const c = needOwner(req);
    const id = (req.params as any).id as string;
    if (id === c.deviceId) throw new HttpError(400, 'This is the counter you are using. Use “Disconnect this counter” instead.');
    tx(db, () => {
      run(db, 'DELETE FROM sessions WHERE device_id = ?', id);
      run(db, 'UPDATE devices SET revoked_at = ? WHERE id = ?', Date.now(), id);
    });
    bus.kick({ deviceId: id });
    bus.emit(['devices']);
    return { ok: true };
  });

  /** A consistent copy of the whole database, safe to take while the shop is billing. */
  app.get('/api/backup', async (req, reply) => {
    needOwner(req);
    const file = join(tmpdir(), `rivetra-backup-${process.pid}-${Date.now()}.db`);
    try {
      db.prepare('VACUUM INTO ?').run(file);
      const buf = readFileSync(file);
      reply.header('Content-Type', 'application/vnd.sqlite3');
      reply.header('Content-Disposition', `attachment; filename="houzzlens-backup-${today()}.db"`);
      reply.header('Cache-Control', 'no-store');
      return reply.send(buf);
    } finally {
      rmSync(file, { force: true });
    }
  });
}
