import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openDb, dayKey, one } from './db.ts';
import { buildApp } from './app.ts';

if (existsSync('.env')) process.loadEnvFile('.env');

const PORT = Number(process.env.PORT || 4310);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = resolve(process.env.DATA_DIR || 'data');
const BACKUP_DAYS = Number(process.env.BACKUP_KEEP_DAYS || 30);

const db = openDb(join(DATA_DIR, 'galla.db'));
const app = await buildApp(db, { webDir: process.env.WEB_DIR || 'dist/web', logger: true });

/* Nightly safety copy in DATA_DIR/backups, one per day, oldest removed after BACKUP_KEEP_DAYS.
   Copy that folder off the server (or use Shop details > Download backup) for an offsite copy. */
function backupNow() {
  try {
    if (!one(db, 'SELECT 1 FROM settings WHERE id = 1')) return;
    const dir = join(DATA_DIR, 'backups');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `galla-${dayKey(Date.now(), app.deps.tz())}.db`);
    if (existsSync(file)) return;
    db.prepare('VACUUM INTO ?').run(file);
    const old = readdirSync(dir).filter((f) => /^galla-\d{4}-\d\d-\d\d\.db$/.test(f)).sort();
    old.slice(0, Math.max(0, old.length - BACKUP_DAYS)).forEach((f) => rmSync(join(dir, f), { force: true }));
    app.log.info({ file }, 'daily backup written');
  } catch (e) {
    app.log.error({ err: e }, 'daily backup failed');
  }
}
const backupTimer = setInterval(backupNow, 3600e3);
setTimeout(backupNow, 30e3);

await app.listen({ port: PORT, host: HOST });
app.log.info(`Rivetra is running on http://localhost:${PORT}  (data in ${DATA_DIR})`);

let closing = false;
async function shutdown(sig: string) {
  if (closing) return;
  closing = true;
  app.log.info(`${sig} received, closing`);
  clearInterval(backupTimer);
  await app.close();
  db.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
