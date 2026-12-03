/* The platform: every customer company (shop), who runs the platform, and each company's subscription.
   Each company keeps its shop data in its own SQLite file, so one shop can never read another's bills,
   and a company can be backed up, moved or deleted on its own. platform.db only holds the list below. */
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { openDb, type DB, type Row, all, one, run, tx, uid, dayKey, addDays } from '../db.ts';
import { buildApp } from '../app.ts';
import { hashSecret } from '../auth.ts';
import { type Plan, type CompanyStatus, type CompanyInfo, type Limits, DEFAULT_LIMITS, featuresOf } from '../../shared/plans.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY, code TEXT NOT NULL COLLATE NOCASE UNIQUE, name TEXT NOT NULL,
  legal_name TEXT NOT NULL DEFAULT '', contact_name TEXT NOT NULL DEFAULT '', contact_email TEXT NOT NULL DEFAULT '',
  contact_phone TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT '', gstin TEXT NOT NULL DEFAULT '',
  plan TEXT NOT NULL DEFAULT 'standard' CHECK (plan IN ('standard','pro')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('trial','active','suspended','cancelled')),
  renews_at TEXT NOT NULL DEFAULT '', cycle TEXT NOT NULL DEFAULT 'monthly' CHECK (cycle IN ('monthly','quarterly','half-yearly','yearly')),
  price INTEGER NOT NULL DEFAULT -1, max_counters INTEGER NOT NULL DEFAULT -1, max_staff INTEGER NOT NULL DEFAULT -1,
  db_file TEXT NOT NULL, legacy INTEGER NOT NULL DEFAULT 0, notes TEXT NOT NULL DEFAULT '',
  suspended_reason TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS platform_admins (
  id TEXT PRIMARY KEY, email TEXT NOT NULL COLLATE NOCASE UNIQUE, name TEXT NOT NULL, pw_hash TEXT NOT NULL,
  totp_secret TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, failed INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0, last_login INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS platform_sessions (
  token_hash TEXT PRIMARY KEY, admin_id TEXT NOT NULL REFERENCES platform_admins(id),
  created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, expires_at INTEGER NOT NULL, ip TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, admin_id TEXT NOT NULL DEFAULT '', admin_email TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL, company_id TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '', ip TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS audit_ts ON audit(ts);
CREATE INDEX IF NOT EXISTS audit_co ON audit(company_id, ts);
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES companies(id), ts INTEGER NOT NULL, day TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount >= 0), mode TEXT NOT NULL DEFAULT '', ref TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
  period_to TEXT NOT NULL DEFAULT '', admin_email TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS payments_co ON payments(company_id, ts);
CREATE TABLE IF NOT EXISTS platform_settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS throttle (k TEXT PRIMARY KEY, fails INTEGER NOT NULL, until INTEGER NOT NULL, first INTEGER NOT NULL);
`;

export const CODE_RE = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;
const PLATFORM_TZ = 'Asia/Kolkata';

/** Platform-wide settings, with their defaults. Stored as JSON in platform_settings. */
export interface PlatformSettings {
  /** monthly price in paise, per plan */
  prices: Record<Plan, number>;
  limits: Record<Plan, Limits>;
  /** days a company keeps full access after its renewal date before it turns read-only */
  graceDays: number;
  /** shown to shops whose account is suspended or expired */
  supportPhone: string; supportEmail: string;
  whatsapp: WhatsAppConfig;
}
/** WhatsApp Business Cloud API (Meta). One platform number sends for every Pro shop unless a company has its own. */
export interface WhatsAppConfig {
  enabled: boolean; phoneNumberId: string; accessToken: string; apiVersion: string;
  /** approved message template names, and their language code */
  templates: { bill: string; billPdf: string; daily: string; reminder: string; lang: string };
  /** send bills as a PDF document with the thank-you template (billPdf); falls back to the text bill */
  billAsPdf: boolean;
}
export const DEFAULT_SETTINGS: PlatformSettings = {
  prices: { standard: 49900, pro: 99900 },
  limits: DEFAULT_LIMITS,
  graceDays: 7,
  supportPhone: '', supportEmail: '',
  whatsapp: { enabled: false, phoneNumberId: '', accessToken: '', apiVersion: 'v21.0', templates: { bill: 'bill_receipt', billPdf: 'bill_pdf', daily: 'daily_summary', reminder: 'payment_reminder', lang: 'en' }, billAsPdf: true },
};

type TenantApp = Awaited<ReturnType<typeof buildApp>>;
interface Tenant { id: string; db: DB; app: TenantApp }

export function openPlatform(dataDir: string, opts: { logger?: boolean } = {}) {
  const root = resolve(dataDir);
  mkdirSync(join(root, 'companies'), { recursive: true });
  const pdb = openPlatformDb(join(root, 'platform.db'));
  const tenants = new Map<string, Promise<Tenant>>();

  const fileOf = (c: Row) => (isAbsolute(c.db_file) ? c.db_file : join(root, c.db_file));

  function settings(): PlatformSettings {
    const rows = all(pdb, 'SELECT k, v FROM platform_settings');
    const s: any = structuredClone(DEFAULT_SETTINGS);
    for (const r of rows) { try { s[r.k] = merge(s[r.k], JSON.parse(r.v)); } catch { /* keep the default */ } }
    return s;
  }
  function saveSetting<K extends keyof PlatformSettings>(k: K, v: PlatformSettings[K]) {
    run(pdb, 'INSERT INTO platform_settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, JSON.stringify(v));
  }

  const byCode = (code: string) => one(pdb, 'SELECT * FROM companies WHERE code = ?', String(code).toLowerCase());
  const byId = (id: string) => one(pdb, 'SELECT * FROM companies WHERE id = ?', id);

  function info(c: Row): CompanyInfo {
    const s = settings(), plan = c.plan as Plan, today = dayKey(Date.now(), PLATFORM_TZ);
    const daysLeft = c.renews_at ? Math.round((Date.parse(c.renews_at) - Date.parse(today)) / 864e5) : null;
    const lim = s.limits[plan] || DEFAULT_LIMITS[plan];
    return {
      code: c.code, name: c.name, plan, status: c.status as CompanyStatus, renewsAt: c.renews_at, daysLeft,
      readOnly: (c.status === 'active' || c.status === 'trial') && daysLeft !== null && daysLeft < -s.graceDays,
      features: featuresOf(plan),
      limits: { counters: c.max_counters >= 0 ? c.max_counters : lim.counters, staff: c.max_staff >= 0 ? c.max_staff : lim.staff },
    };
  }

  /** The company's own shop app, opened on first use and kept open. */
  function tenant(c: Row): Promise<Tenant> {
    let t = tenants.get(c.id);
    if (!t) {
      const id = c.id;
      t = (async () => {
        const db = openDb(fileOf(c));
        const app = await buildApp(db, {
          logger: opts.logger,
          tenant: {
            info: () => { const cur = byId(id); return cur ? info(cur) : null; },
            whatsapp: () => settings().whatsapp,
          },
        });
        await app.ready();
        return { id, db, app };
      })();
      t.catch(() => tenants.delete(id));
      tenants.set(c.id, t);
    }
    return t;
  }
  /** Tells a company's open screens to reload who they are (plan, status). */
  async function nudge(id: string) {
    const t = tenants.get(id);
    if (t) (await t).app.deps.bus.emit(['settings']);
  }
  async function closeTenant(id: string) {
    const t = tenants.get(id);
    if (!t) return;
    tenants.delete(id);
    const x = await t;
    await x.app.close();
    x.db.close();
  }

  /** A new company with its own database and its owner, ready to connect a counter. */
  function createCompany(b: {
    code: string; name: string; plan: Plan; status: CompanyStatus; renewsAt: string; cycle?: string;
    legalName?: string; contactName?: string; contactEmail?: string; contactPhone?: string; city?: string; state?: string; gstin?: string; notes?: string;
    ownerName: string; ownerPin: string; ownerPassword: string;
    /** monthly price override in paise (-1: the plan's price), and limit overrides (-1: the plan's limit) */
    price?: number; maxCounters?: number; maxStaff?: number;
  }) {
    const code = b.code.toLowerCase();
    if (!CODE_RE.test(code)) throw new Error('bad code');
    if (byCode(code)) throw new Error('code taken');
    const id = uid('c'), file = join('companies', `${id}.db`), now = Date.now();
    const db = openDb(join(root, file));
    try {
      tx(db, () => {
        run(db, `INSERT INTO settings (id, name, phone, gstin, footer, owner_pw, created_at) VALUES (1, ?, ?, ?, 'Thank you. Visit again.', ?, ?)`,
          b.name.slice(0, 60), (b.contactPhone || '').slice(0, 20), b.gstin || '', hashSecret(b.ownerPassword), now);
        run(db, `INSERT INTO staff (id, name, role, pin_hash, created_at) VALUES (?, ?, 'owner', ?, ?)`, uid('s'), b.ownerName.slice(0, 30), hashSecret(b.ownerPin), now);
      });
    } finally { db.close(); }
    run(pdb, `INSERT INTO companies (id, code, name, legal_name, contact_name, contact_email, contact_phone, city, state, gstin, plan, status, renews_at, cycle, price, max_counters, max_staff, db_file, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, code, b.name, b.legalName || '', b.contactName || '', b.contactEmail || '', b.contactPhone || '', b.city || '', b.state || '', b.gstin || '',
      b.plan, b.status, b.renewsAt, b.cycle || 'monthly', b.price ?? -1, b.maxCounters ?? -1, b.maxStaff ?? -1, file, b.notes || '', now, now);
    return byId(id)!;
  }

  /** New owner password for a company's shop. Optionally disconnects every counter, so the old password's
      counters must connect again with the new one. */
  async function setOwnerPassword(c: Row, password: string, signOutCounters = false) {
    const t = await tenant(c);
    tx(t.db, () => {
      run(t.db, 'UPDATE settings SET owner_pw = ? WHERE id = 1', hashSecret(password));
      run(t.db, `DELETE FROM throttle WHERE k LIKE 'pw:%'`);
      if (signOutCounters) {
        run(t.db, 'DELETE FROM sessions');
        run(t.db, 'UPDATE devices SET revoked_at = ? WHERE revoked_at IS NULL', Date.now());
      }
    });
    if (signOutCounters) {
      for (const d of all(t.db, 'SELECT id FROM devices')) t.app.deps.bus.kick({ deviceId: d.id });
      t.app.deps.bus.emit(['devices']);
    }
  }
  /** New PIN for the company's owner (the first owner, if there are several). Clears a PIN lockout. */
  async function setOwnerPin(c: Row, pin: string) {
    const t = await tenant(c);
    const o = one(t.db, `SELECT id, name FROM staff WHERE role = 'owner' ORDER BY created_at LIMIT 1`);
    if (!o) return null;
    run(t.db, 'UPDATE staff SET pin_hash = ?, failed = 0, locked_until = 0, active = 1 WHERE id = ?', hashSecret(pin), o.id);
    t.app.deps.bus.emit(['staff']);
    return { id: o.id as string, name: o.name as string };
  }
  /** The owner's name as the shop knows it. */
  async function ownerOf(c: Row) {
    const t = await tenant(c);
    return one(t.db, `SELECT id, name FROM staff WHERE role = 'owner' ORDER BY created_at LIMIT 1`) as { id: string; name: string } | undefined;
  }

  /* ----- platform administrators (also used by scripts/platform-admin.ts) ----- */
  const adminByEmail = (email: string) => one(pdb, 'SELECT * FROM platform_admins WHERE email = ?', email.trim());
  function addAdmin(email: string, name: string, password: string) {
    if (password.length < 10) throw new Error('The password must be at least 10 characters.');
    if (adminByEmail(email)) throw new Error('An administrator with that e-mail already exists.');
    const id = uid('a');
    run(pdb, 'INSERT INTO platform_admins (id, email, name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, email.trim(), name.trim() || 'Platform admin', hashSecret(password), Date.now());
    return id;
  }
  /** New password; also unlocks and re-activates the account and ends its sessions. */
  function resetAdminPassword(id: string, password: string) {
    if (password.length < 10) throw new Error('The password must be at least 10 characters.');
    tx(pdb, () => {
      run(pdb, 'UPDATE platform_admins SET pw_hash = ?, failed = 0, locked_until = 0, active = 1 WHERE id = ?', hashSecret(password), id);
      run(pdb, 'DELETE FROM platform_sessions WHERE admin_id = ?', id);
    });
  }
  function disableAdminTotp(id: string) {
    tx(pdb, () => {
      run(pdb, `UPDATE platform_admins SET totp_secret = '' WHERE id = ?`, id);
      run(pdb, 'DELETE FROM platform_sessions WHERE admin_id = ?', id);
    });
  }

  /** The shop that ran on this server before the platform existed becomes a company, in place. */
  function adoptLegacy(code: string) {
    const legacyFile = join(root, 'galla.db');
    if (!existsSync(legacyFile) || one(pdb, 'SELECT 1 FROM companies WHERE legacy = 1')) return null;
    const db = openDb(legacyFile);
    const s = one(db, 'SELECT name, phone, gstin FROM settings WHERE id = 1');
    db.close();
    if (!s) return null;
    let c = code.toLowerCase();
    if (!CODE_RE.test(c) || byCode(c)) c = 'main-' + Date.now().toString(36);
    const now = Date.now(), id = uid('c');
    run(pdb, `INSERT INTO companies (id, code, name, contact_phone, gstin, plan, status, renews_at, db_file, legacy, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'pro', 'active', '', 'galla.db', 1, ?, ?)`, id, c, s.name, s.phone || '', s.gstin || '', now, now);
    audit({ action: 'company.adopted', companyId: id, detail: { code: c, from: 'galla.db' } });
    return byId(id)!;
  }

  /** The first platform administrator, from the environment, only while there is none. */
  function seedAdmin(email?: string, password?: string, name = 'Platform admin') {
    if (!email || !password || one(pdb, 'SELECT 1 FROM platform_admins LIMIT 1')) return false;
    if (password.length < 10) throw new Error('PLATFORM_ADMIN_PASSWORD must be at least 10 characters.');
    run(pdb, 'INSERT INTO platform_admins (id, email, name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', uid('a'), email.trim(), name || 'Platform admin', hashSecret(password), Date.now());
    audit({ action: 'admin.seeded', detail: { email } });
    return true;
  }

  function audit(a: { action: string; adminId?: string; adminEmail?: string; companyId?: string; detail?: unknown; ip?: string }) {
    run(pdb, 'INSERT INTO audit (ts, admin_id, admin_email, action, company_id, detail, ip) VALUES (?, ?, ?, ?, ?, ?, ?)',
      Date.now(), a.adminId || '', a.adminEmail || '', a.action, a.companyId || '', a.detail === undefined ? '' : JSON.stringify(a.detail), a.ip || '');
  }

  /** Shop figures for the console. Opens the company's file read-only-ish without starting its app. */
  async function usage(c: Row) {
    const t = await tenant(c);
    const db = t.db, from30 = addDays(dayKey(Date.now(), PLATFORM_TZ), -30);
    const n = (sql: string, ...p: unknown[]) => Number(Object.values(one(db, sql, ...p) || { n: 0 })[0] || 0);
    let size = 0;
    try { size = statSync(fileOf(c)).size; } catch { /* not there yet */ }
    return {
      bills30: n('SELECT COUNT(*) AS n FROM sales WHERE day >= ?', from30),
      sales30: n('SELECT COALESCE(SUM(total), 0) AS n FROM sales WHERE day >= ?', from30),
      billsAll: n('SELECT COUNT(*) AS n FROM sales'),
      products: n('SELECT COUNT(*) AS n FROM products WHERE active = 1'),
      staff: n('SELECT COUNT(*) AS n FROM staff WHERE active = 1'),
      counters: n('SELECT COUNT(*) AS n FROM devices WHERE revoked_at IS NULL'),
      lastBill: n('SELECT COALESCE(MAX(ts), 0) AS n FROM sales'),
      lastSeen: n('SELECT COALESCE(MAX(last_seen), 0) AS n FROM devices'),
      dbBytes: size,
    };
  }

  async function closeAll() {
    for (const id of [...tenants.keys()]) await closeTenant(id).catch(() => undefined);
    pdb.close();
  }

  return {
    db: pdb, root, settings, saveSetting, byCode, byId, info, tenant, nudge, closeTenant, createCompany, adoptLegacy, seedAdmin, audit, usage, closeAll, fileOf,
    setOwnerPassword, setOwnerPin, ownerOf, adminByEmail, addAdmin, resetAdminPassword, disableAdminTotp,
    /** open company databases, for the nightly backup */
    openTenants: async () => Promise.all([...tenants.values()].map((t) => t.catch(() => null))).then((l) => l.filter(Boolean) as Tenant[]),
    relFile: (abs: string) => relative(root, abs),
  };
}
export type Platform = ReturnType<typeof openPlatform>;

function openPlatformDb(file: string): DB {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
  db.exec(SCHEMA);
  return db;
}

function merge(base: any, v: any): any {
  if (base && typeof base === 'object' && !Array.isArray(base) && v && typeof v === 'object' && !Array.isArray(v)) {
    const o: any = { ...base };
    for (const k of Object.keys(v)) o[k] = merge(base[k], v[k]);
    return o;
  }
  return v === undefined ? base : v;
}
