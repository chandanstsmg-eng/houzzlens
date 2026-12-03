import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dayKey } from './db.ts';
import { buildGateway } from './gateway.ts';
import { dailyTick } from './whatsapp.ts';

if (existsSync('.env')) process.loadEnvFile('.env');

const PORT = Number(process.env.PORT || 4310);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = resolve(process.env.DATA_DIR || 'data');
const BACKUP_DAYS = Number(process.env.BACKUP_KEEP_DAYS || 30);

const { app, server, platform } = await buildGateway({
  dataDir: DATA_DIR, webDir: process.env.WEB_DIR || 'dist/web', logger: true,
  defaultCompany: process.env.DEFAULT_COMPANY || undefined,
});

// a shop that ran here before the platform existed keeps working, as company LEGACY_COMPANY_CODE (default "main")
const adopted = platform.adoptLegacy(process.env.LEGACY_COMPANY_CODE || 'main');
if (adopted) app.log.info({ code: adopted.code }, 'existing shop data registered as a company');
if (platform.seedAdmin(process.env.PLATFORM_ADMIN_EMAIL, process.env.PLATFORM_ADMIN_PASSWORD, process.env.PLATFORM_ADMIN_NAME)) {
  app.log.info({ email: process.env.PLATFORM_ADMIN_EMAIL }, 'first platform admin created; remove PLATFORM_ADMIN_PASSWORD from the environment now');
}

/* Nightly safety copies in DATA_DIR/backups/<company code>/ (and platform.db), one per day,
   oldest removed after BACKUP_KEEP_DAYS. Copy that folder off the server for an offsite copy. */
function pruneNow() {
  try {
    platform.db.prepare('DELETE FROM throttle WHERE until < ? AND first < ?').run(Date.now(), Date.now() - 3600e3);
    platform.db.prepare(`DELETE FROM audit WHERE action = 'admin.login_failed' AND ts < ?`).run(Date.now() - 90 * 864e5);
  } catch (e) { app.log.error({ err: e }, 'prune failed'); }
}

async function backupNow() {
  const day = dayKey(Date.now(), 'Asia/Kolkata');
  const one = (name: string, take: (file: string) => void) => {
    try {
      const dir = join(DATA_DIR, 'backups', name);
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${name}-${day}.db`);
      if (existsSync(file)) return;
      take(file);
      const old = readdirSync(dir).filter((f) => /-\d{4}-\d\d-\d\d\.db$/.test(f)).sort();
      old.slice(0, Math.max(0, old.length - BACKUP_DAYS)).forEach((f) => rmSync(join(dir, f), { force: true }));
      app.log.info({ file }, 'daily backup written');
    } catch (e) {
      app.log.error({ err: e, name }, 'daily backup failed');
    }
  };
  one('platform', (f) => platform.db.prepare('VACUUM INTO ?').run(f));
  const companies = platform.db.prepare(`SELECT * FROM companies WHERE status <> 'cancelled'`).all() as any[];
  for (const c of companies) {
    const t = await platform.tenant(c).catch(() => null);
    if (t) one(c.code, (f) => t.db.prepare('VACUUM INTO ?').run(f));
  }
}
const backupTimer = setInterval(() => { pruneNow(); void backupNow(); }, 3600e3);

/* WhatsApp daily closing summary (Pro): every 10 minutes each Pro shop is asked whether its owner's summary
   is due (after the hour the owner chose, once a day). One shop failing never stops the others. */
let waBusy = false;
async function whatsappDaily() {
  if (waBusy) return;
  waBusy = true;
  try {
    const pros = platform.db.prepare(`SELECT * FROM companies WHERE plan = 'pro' AND status NOT IN ('cancelled', 'suspended')`).all() as any[];
    for (const c of pros) {
      try {
        const t = await platform.tenant(c);
        await dailyTick(t.app.deps);
      } catch (e) {
        app.log.error({ err: e, code: c.code }, 'WhatsApp daily summary failed');
      }
    }
  } finally {
    waBusy = false;
  }
}
const waTimer = setInterval(() => void whatsappDaily(), 10 * 60e3);
setTimeout(() => void backupNow(), 30e3);

await app.listen({ port: PORT, host: HOST });
app.log.info(`HouzzLens is running on http://localhost:${PORT}  (data in ${DATA_DIR}, platform console at /platform)`);

let closing = false;
async function shutdown(sig: string) {
  if (closing) return;
  closing = true;
  app.log.info(`${sig} received, closing`);
  clearInterval(backupTimer);
  clearInterval(waTimer);
  await app.close();
  server.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
