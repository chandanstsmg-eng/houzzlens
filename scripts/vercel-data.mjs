// Manages the shared data of the Vercel demo, kept in the project's Upstash Redis (Vercel Marketplace).
//   node scripts/vercel-data.mjs status          how many changes testers have saved
//   node scripts/vercel-data.mjs reset           forget testers' changes; the next deploy starts from local data
//   node scripts/vercel-data.mjs import <dir>    add saved change files (000000001.json, …) to an empty history
// Reads KV_REST_API_URL / KV_REST_API_TOKEN from the environment, or pulls them with the Vercel CLI.
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Redis } from '@upstash/redis';

const ENV = '.vercel/.env.production.local';
const pick = (src, k) => new RegExp(`^${k}="?([^"\\n]+)"?`, 'm').exec(src)?.[1];
if (!process.env.KV_REST_API_URL || !process.env.KV_REST_API_TOKEN) {
  if (!existsSync(ENV) || !pick(readFileSync(ENV, 'utf8'), 'KV_REST_API_URL'))
    execSync(`npx -y vercel@latest env pull ${ENV} --environment=production --yes`, { stdio: 'inherit' });
  const src = readFileSync(ENV, 'utf8');
  process.env.KV_REST_API_URL = pick(src, 'KV_REST_API_URL');
  process.env.KV_REST_API_TOKEN = pick(src, 'KV_REST_API_TOKEN');
  if (!process.env.KV_REST_API_URL) throw new Error('No KV_REST_API_URL for the project. Is the Upstash Redis database connected?');
}
const redis = new Redis({ url: process.env.KV_REST_API_URL, token: process.env.KV_REST_API_TOKEN, automaticDeserialization: false });

const PREFIX = process.env.RIVETRA_KEY_PREFIX || 'rivetra';
const BASE_FILE = '.vercel/base.db';
const base = existsSync(BASE_FILE) ? createHash('sha256').update(readFileSync(BASE_FILE)).digest('hex').slice(0, 16) : null;
const LOG = `${PREFIX}:${base}:log`;
const cmd = process.argv[2] || 'status';

if (cmd === 'status') {
  if (!base) console.log('No starting database pinned yet: the next deploy takes one from your local data.');
  else console.log(`Starting database ${base}: ${await redis.llen(LOG)} saved changes since.`);
} else if (cmd === 'reset') {
  let cursor = '0', n = 0;
  do {
    const [next, keys] = await redis.scan(cursor, { match: `${PREFIX}:*`, count: 200 });
    if (keys.length) { await redis.del(...keys); n += keys.length; }
    cursor = String(next);
  } while (cursor !== '0');
  rmSync(BASE_FILE, { force: true });
  console.log(`Removed ${n} keys and the pinned starting database. Deploy (npm run deploy:vercel) to start from your current local data.`);
} else if (cmd === 'import') {
  if (!base) throw new Error('Pin a starting database first (.vercel/base.db).');
  if (await redis.llen(LOG)) throw new Error('The shared history is not empty; import only into a fresh one.');
  const dir = process.argv[3];
  const files = readdirSync(dir).filter((f) => /^\d{9}\.json$/.test(f)).sort();
  for (const f of files) await redis.rpush(LOG, readFileSync(join(dir, f), 'utf8'));
  console.log(`Imported ${files.length} changes into ${LOG}.`);
} else {
  console.error('Use: status | reset | import <dir>'); process.exit(1);
}
