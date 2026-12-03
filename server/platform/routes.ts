/* Platform console API: companies, plans, payments, audit, settings. Every route here runs after
   platformAuthRoutes has checked the admin's session (who()/needAdmin(req) returns them). */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { all, one, run, dayKey, addDays } from '../db.ts';
import { HttpError, verifySecret, tokenHash, hashSecret } from '../auth.ts';
import { testSend } from '../whatsapp.ts';
import type { Platform } from './registry.ts';
import { PLATFORM_COOKIE, ipThrottle } from './auth.ts';
import { newTotpSecret, totpCheck, totpUri } from './totp.ts';
import { companyRoutes } from './companies.ts';
import { who, email, money, displayOf, monthlyOf, usageOf, auditRow } from './util.ts';
import type { Plan } from '../../shared/plans.ts';
import type { Overview, DisplayStatus, PlansSettings, WhatsAppView, AdminRow, SessionRow } from '../../shared/platform-api.ts';

const TZ = 'Asia/Kolkata';

export async function platformRoutes(app: FastifyInstance, p: Platform) {
  await companyRoutes(app, p);

  /* ----- overview ----- */
  app.get('/api/platform/overview', async (req): Promise<Overview> => {
    who(p, req);
    const rows = all(p.db, 'SELECT * FROM companies');
    const byStatus: Record<DisplayStatus, number> = { trial: 0, active: 0, grace: 0, readonly: 0, suspended: 0, cancelled: 0 };
    const byPlan: Record<Plan, number> = { standard: 0, pro: 0 };
    let mrr = 0, mrrTrial = 0, bills30 = 0, sales30 = 0;
    const attention: Overview['attention'] = [];
    for (const c of rows) {
      const d = displayOf(p, c), i = p.info(c);
      byStatus[d]++;
      if (c.status !== 'cancelled') byPlan[c.plan as Plan]++;
      if (d === 'active' || d === 'grace') mrr += monthlyOf(p, c);
      if (d === 'trial') mrrTrial += monthlyOf(p, c);
      let reason = '';
      if (d === 'suspended') reason = c.suspended_reason ? `Suspended: ${c.suspended_reason}` : 'Suspended';
      else if (d === 'readonly') reason = 'Read-only: past the renewal date and the grace period';
      else if (d === 'grace') reason = 'Past the renewal date, still full access';
      else if ((d === 'active' || d === 'trial') && i.daysLeft !== null && i.daysLeft <= 14) reason = d === 'trial' ? 'Trial ends soon' : 'Renewal date is close';
      if (reason) attention.push({ id: c.id, code: c.code, name: c.name, display: d, renewsAt: c.renews_at, daysLeft: i.daysLeft, reason });
      if (c.status !== 'cancelled') {
        const u = await usageOf(p, c);
        if (u) { bills30 += u.bills30; sales30 += u.sales30; }
      }
    }
    attention.sort((a, b) => (a.daysLeft ?? -999) - (b.daysLeft ?? -999));
    const from30 = addDays(dayKey(Date.now(), TZ), -30);
    const paid30 = Number(one(p.db, 'SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE day >= ?', from30)!.n);
    const audit = all(p.db, 'SELECT a.*, c.code, c.name FROM audit a LEFT JOIN companies c ON c.id = a.company_id ORDER BY a.id DESC LIMIT 10').map(auditRow);
    return { companies: rows.length, byStatus, byPlan, mrr, mrrTrial, bills30, sales30, paid30, attention, audit };
  });

  /* ----- plans: prices, limits, grace, support contact ----- */
  const plansView = (): PlansSettings => { const s = p.settings(); return { prices: s.prices, limits: s.limits, graceDays: s.graceDays, supportPhone: s.supportPhone, supportEmail: s.supportEmail }; };
  app.get('/api/platform/plans', async (req) => { who(p, req); return plansView(); });
  app.put('/api/platform/plans', async (req) => {
    const w = who(p, req);
    const lim = z.object({ counters: z.number().int().min(0).max(1000), staff: z.number().int().min(0).max(1000) });
    const b = z.object({
      prices: z.object({ standard: money, pro: money }),
      limits: z.object({ standard: lim, pro: lim }),
      graceDays: z.number().int().min(0, 'Grace days cannot be negative.').max(90, 'Keep the grace period under 90 days.'),
      supportPhone: z.string().trim().max(20).default(''),
      supportEmail: email.default(''),
    }).parse(req.body);
    const before = plansView();
    p.saveSetting('prices', b.prices);
    p.saveSetting('limits', b.limits);
    p.saveSetting('graceDays', b.graceDays);
    p.saveSetting('supportPhone', b.supportPhone);
    p.saveSetting('supportEmail', b.supportEmail);
    w.audit('settings.plans_changed', undefined, { before, after: b });
    for (const c of all(p.db, `SELECT id FROM companies WHERE status <> 'cancelled'`)) await p.nudge(c.id);
    return plansView();
  });

  /* ----- WhatsApp Cloud API. The access token never goes back to a browser. ----- */
  const waView = (): WhatsAppView => {
    const w = p.settings().whatsapp;
    return { enabled: w.enabled, phoneNumberId: w.phoneNumberId, apiVersion: w.apiVersion, templates: w.templates, billAsPdf: w.billAsPdf !== false, hasToken: !!w.accessToken, tokenHint: w.accessToken ? w.accessToken.slice(-4) : '' };
  };
  app.get('/api/platform/whatsapp', async (req) => { who(p, req); return waView(); });
  app.put('/api/platform/whatsapp', async (req) => {
    const w = who(p, req);
    const tpl = z.string().trim().regex(/^[a-z0-9_]{1,512}$/, 'Template names use small letters, numbers and underscores.');
    const b = z.object({
      enabled: z.boolean(),
      phoneNumberId: z.string().trim().regex(/^\d{0,30}$/, 'The phone number ID is the long number from WhatsApp Manager, digits only.'),
      accessToken: z.string().trim().max(1000).default(''),
      clearToken: z.boolean().default(false),
      apiVersion: z.string().trim().regex(/^v\d{1,3}\.\d{1,2}$/, 'The API version looks like v21.0.'),
      billAsPdf: z.boolean().default(true),
      templates: z.object({ bill: tpl, billPdf: tpl.default('bill_pdf'), daily: tpl, reminder: tpl, lang: z.string().trim().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, 'The language code looks like en or en_US.') }),
    }).parse(req.body);
    const cur = p.settings().whatsapp;
    const token = b.clearToken ? '' : b.accessToken || cur.accessToken;
    if (b.enabled && (!b.phoneNumberId || !token)) throw new HttpError(400, 'To turn WhatsApp on, enter the phone number ID and the access token.');
    p.saveSetting('whatsapp', { enabled: b.enabled, phoneNumberId: b.phoneNumberId, accessToken: token, apiVersion: b.apiVersion, templates: b.templates, billAsPdf: b.billAsPdf });
    w.audit('settings.whatsapp_changed', undefined, { enabled: b.enabled, phoneNumberId: b.phoneNumberId, apiVersion: b.apiVersion, templates: b.templates, token: b.clearToken ? 'removed' : b.accessToken ? 'replaced' : 'kept' });
    return waView();
  });
  app.post('/api/platform/whatsapp/test', async (req) => {
    const w = who(p, req);
    const b = z.object({ to: z.string().trim().transform((s) => s.replace(/[\s()+-]/g, '')).pipe(z.string().regex(/^\d{10,15}$/, 'Enter a mobile number, 10 digits or with the country code.')) }).parse(req.body);
    const cfg = p.settings().whatsapp;
    if (!cfg.phoneNumberId || !cfg.accessToken) throw new HttpError(400, 'Save the phone number ID and access token first.');
    let r: { ok: boolean; error?: string; id?: string };
    try { r = await testSend(cfg, b.to); } catch (e) { r = { ok: false, error: (e as Error).message || 'The test message failed.' }; }
    // never let the token come back inside an error text
    const clean = (s?: string) => (s && cfg.accessToken ? s.split(cfg.accessToken).join('[token]') : s);
    w.audit('settings.whatsapp_test', undefined, { to: b.to.slice(0, -4).replace(/\d/g, '•') + b.to.slice(-4), ok: r.ok, error: clean(r.error)?.slice(0, 200) });
    return { ok: r.ok, error: clean(r.error), id: r.id };
  });

  /* ----- administrators ----- */
  app.get('/api/platform/admins', async (req) => {
    const w = who(p, req);
    return all(p.db, 'SELECT * FROM platform_admins ORDER BY active DESC, email').map((a): AdminRow => ({
      id: a.id, email: a.email, name: a.name, active: !!a.active, totp: !!a.totp_secret, lastLogin: a.last_login, createdAt: a.created_at, you: a.id === w.admin.id,
    }));
  });
  app.post('/api/platform/admins', async (req) => {
    const w = who(p, req);
    const b = z.object({
      email: email.refine((e) => !!e, 'Enter an e-mail address.'),
      name: z.string().trim().min(1, 'Enter a name.').max(60),
      password: z.string().min(10, 'The password must be at least 10 characters.').max(200),
    }).parse(req.body);
    if (p.adminByEmail(b.email)) throw new HttpError(409, 'An administrator with that e-mail already exists.');
    const id = p.addAdmin(b.email, b.name, b.password);
    w.audit('admin.added', undefined, { id, email: b.email, name: b.name });
    return { ok: true, id };
  });
  app.post('/api/platform/admins/:id/active', async (req) => {
    const w = who(p, req);
    const id = String((req.params as { id: string }).id);
    const b = z.object({ active: z.boolean() }).parse(req.body);
    const a = one(p.db, 'SELECT * FROM platform_admins WHERE id = ?', id);
    if (!a) throw new HttpError(404, 'That administrator was not found.');
    if (!b.active) {
      if (id === w.admin.id) throw new HttpError(400, 'You cannot turn off your own account. Ask another administrator.');
      const n = Number(one(p.db, 'SELECT COUNT(*) AS n FROM platform_admins WHERE active = 1 AND id <> ?', id)!.n);
      if (n < 1) throw new HttpError(400, 'At least one administrator must stay active.');
      run(p.db, 'UPDATE platform_admins SET active = 0 WHERE id = ?', id);
      run(p.db, 'DELETE FROM platform_sessions WHERE admin_id = ?', id);
    } else {
      run(p.db, 'UPDATE platform_admins SET active = 1, failed = 0, locked_until = 0 WHERE id = ?', id);
    }
    w.audit(b.active ? 'admin.activated' : 'admin.deactivated', undefined, { id, email: a.email });
    return { ok: true };
  });

  /* ----- my account: password, two-step sign-in, sessions ----- */
  const currentHash = (req: { cookies: Record<string, string | undefined> }) => tokenHash(req.cookies[PLATFORM_COOKIE] || '');
  /** Re-checks the password for sensitive account changes, with the same address throttle as sign-in. */
  function checkPassword(req: { ip: string }, adminId: string, password: string) {
    const th = ipThrottle(p, 'pacct', req.ip, 10);
    if (th.blockedFor) throw new HttpError(429, `Too many wrong passwords. Try again in ${Math.ceil(th.blockedFor / 60e3)} minutes.`);
    const a = one(p.db, 'SELECT pw_hash FROM platform_admins WHERE id = ?', adminId);
    if (!a || !verifySecret(password, a.pw_hash)) { th.fail(); throw new HttpError(400, 'Your current password is not right.'); }
  }

  app.get('/api/platform/account', async (req) => {
    const w = who(p, req);
    const cur = currentHash(req);
    const sessions = all(p.db, 'SELECT * FROM platform_sessions WHERE admin_id = ? AND expires_at > ? ORDER BY last_seen DESC', w.admin.id, Date.now()).map((s): SessionRow => ({
      id: String(s.token_hash).slice(0, 12), createdAt: s.created_at, lastSeen: s.last_seen, expiresAt: s.expires_at, ip: s.ip, current: s.token_hash === cur,
    }));
    return { admin: w.admin, sessions };
  });

  app.post('/api/platform/account/password', async (req) => {
    const w = who(p, req);
    const b = z.object({ current: z.string().min(1, 'Enter your current password.').max(200), next: z.string().min(10, 'The new password must be at least 10 characters.').max(200) }).parse(req.body);
    checkPassword(req, w.admin.id, b.current);
    if (b.current === b.next) throw new HttpError(400, 'Pick a password different from the current one.');
    run(p.db, 'UPDATE platform_admins SET pw_hash = ? WHERE id = ?', hashSecret(b.next), w.admin.id);
    run(p.db, 'DELETE FROM platform_sessions WHERE admin_id = ? AND token_hash <> ?', w.admin.id, currentHash(req));
    w.audit('admin.password_changed');
    return { ok: true };
  });

  app.post('/api/platform/account/sessions/revoke-others', async (req) => {
    const w = who(p, req);
    const r = run(p.db, 'DELETE FROM platform_sessions WHERE admin_id = ? AND token_hash <> ?', w.admin.id, currentHash(req));
    w.audit('admin.sessions_revoked', undefined, { count: Number(r.changes) });
    return { ok: true, count: Number(r.changes) };
  });

  // a secret waiting to be confirmed with a first code; kept in memory for 10 minutes
  const pendingTotp = new Map<string, { secret: string; exp: number }>();
  app.post('/api/platform/account/totp/setup', async (req) => {
    const w = who(p, req);
    if (w.admin.totp) throw new HttpError(409, 'Two-step sign-in is already on. Turn it off first to move it to a new phone.');
    const secret = newTotpSecret();
    pendingTotp.set(w.admin.id, { secret, exp: Date.now() + 10 * 60e3 });
    return { secret, uri: totpUri(secret, w.admin.email) };
  });
  app.post('/api/platform/account/totp/enable', async (req) => {
    const w = who(p, req);
    const b = z.object({ code: z.string().trim().min(6, 'Enter the 6-digit code from the app.').max(10) }).parse(req.body);
    const pend = pendingTotp.get(w.admin.id);
    if (!pend || pend.exp < Date.now()) throw new HttpError(400, 'Start the set-up again: the key has expired.');
    if (!totpCheck(pend.secret, b.code)) throw new HttpError(400, 'That code is not right. Check the phone’s clock and try the newest code.');
    run(p.db, 'UPDATE platform_admins SET totp_secret = ? WHERE id = ?', pend.secret, w.admin.id);
    pendingTotp.delete(w.admin.id);
    w.audit('admin.totp_enabled');
    return { ok: true };
  });
  app.post('/api/platform/account/totp/disable', async (req) => {
    const w = who(p, req);
    const b = z.object({ password: z.string().min(1, 'Enter your password.').max(200), code: z.string().trim().min(6, 'Enter the 6-digit code from the app.').max(10) }).parse(req.body);
    checkPassword(req, w.admin.id, b.password);
    const a = one(p.db, 'SELECT totp_secret FROM platform_admins WHERE id = ?', w.admin.id)!;
    if (!a.totp_secret) throw new HttpError(409, 'Two-step sign-in is not on.');
    if (!totpCheck(a.totp_secret, b.code)) throw new HttpError(400, 'That authenticator code is not right.');
    run(p.db, `UPDATE platform_admins SET totp_secret = '' WHERE id = ?`, w.admin.id);
    w.audit('admin.totp_disabled');
    return { ok: true };
  });

  /* ----- audit log ----- */
  app.get('/api/platform/audit', async (req) => {
    who(p, req);
    const q = z.object({
      companyId: z.string().max(60).default(''),
      action: z.string().trim().max(60).default(''),
      admin: z.string().trim().max(200).default(''),
      page: z.coerce.number().int().min(1).max(100000).default(1),
      size: z.coerce.number().int().min(10).max(200).default(50),
    }).parse(req.query);
    const w: string[] = [], a: unknown[] = [];
    if (q.companyId) { w.push('a.company_id = ?'); a.push(q.companyId); }
    if (q.action) { w.push(`a.action LIKE ? ESCAPE '\\'`); a.push(q.action.replace(/[\\%_]/g, (m) => '\\' + m) + '%'); }
    if (q.admin) { w.push(`a.admin_email LIKE ? ESCAPE '\\'`); a.push('%' + q.admin.replace(/[\\%_]/g, (m) => '\\' + m) + '%'); }
    const where = w.length ? 'WHERE ' + w.join(' AND ') : '';
    const total = Number(one(p.db, `SELECT COUNT(*) AS n FROM audit a ${where}`, ...a)!.n);
    const rows = all(p.db, `SELECT a.*, c.code, c.name FROM audit a LEFT JOIN companies c ON c.id = a.company_id ${where} ORDER BY a.id DESC LIMIT ? OFFSET ?`, ...a, q.size, (q.page - 1) * q.size).map(auditRow);
    const actions = all(p.db, 'SELECT DISTINCT action FROM audit ORDER BY action').map((r) => r.action as string);
    return { rows, total, page: q.page, size: q.size, actions };
  });
}
