// Builds .vercel/output (Vercel Build Output API v3) for `vercel deploy --prebuilt`:
//   static/          the web app from dist/web
//   functions/api.func  the whole API in one bundled file, plus a snapshot of the shop database
// Run `npm run build` first. The snapshot is taken from DATA_DIR (default ./data) as it is right now.
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

if (existsSync('.env')) process.loadEnvFile('.env');
const OUT = '.vercel/output', FN = join(OUT, 'functions/api.func');
const DB = join(resolve(process.env.DATA_DIR || 'data'), 'galla.db');
if (!existsSync('dist/web/index.html')) throw new Error('Run `npm run build` first.');
if (!existsSync(DB)) throw new Error(`No database at ${DB}.`);

// Vercel runs several copies of the server, each with its own database copy, so sign-in cookies are
// signed and any copy can check them. The key is made once and kept (git-ignored) in .vercel/, so
// testers stay signed in across redeploys. Delete the file to sign everyone out.
const KEY_FILE = '.vercel/signing-key';
if (!existsSync(KEY_FILE)) { mkdirSync('.vercel', { recursive: true }); writeFileSync(KEY_FILE, randomBytes(32).toString('base64url')); }
const SIGNING_KEY = readFileSync(KEY_FILE, 'utf8').trim();

rmSync(OUT, { recursive: true, force: true });
mkdirSync(FN, { recursive: true });

cpSync('dist/web', join(OUT, 'static'), { recursive: true });

// The starting database every deployment carries. It is taken once from DATA_DIR and pinned in
// .vercel/base.db, so redeploys keep building on the changes testers saved (they are stored in Redis
// against this base's fingerprint). `npm run vercel:reset-data` removes the pin and starts over from
// the local data as it is then.
const BASE_FILE = '.vercel/base.db';
if (!existsSync(BASE_FILE)) {
  // a consistent copy, including anything still in the write-ahead log, while the shop server may be running
  const src = new DatabaseSync(DB, { readOnly: true });
  src.prepare('VACUUM INTO ?').run(BASE_FILE);
  src.close();
  console.log(`Pinned a new starting database from ${DB}.`);
}
cpSync(BASE_FILE, join(FN, 'galla.db'));
const BASE_ID = createHash('sha256').update(readFileSync(BASE_FILE)).digest('hex').slice(0, 16);

await build({
  entryPoints: ['server/vercel.ts'],
  outfile: join(FN, 'index.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  // CommonJS packages inside an ES module bundle still call require()
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  define: { 'process.env.RIVETRA_SIGNING_KEY': JSON.stringify(SIGNING_KEY), 'process.env.RIVETRA_BASE_ID': JSON.stringify(BASE_ID) },
  logLevel: 'warning',
});

writeFileSync(join(FN, '.vc-config.json'), JSON.stringify({
  runtime: 'nodejs22.x', handler: 'index.mjs', launcherType: 'Nodejs',
  shouldAddHelpers: false, supportsResponseStreaming: true, maxDuration: 300,
}, null, 2));

writeFileSync(join(OUT, 'config.json'), JSON.stringify({
  version: 3,
  routes: [
    { src: '^/assets/(.*)$', headers: { 'cache-control': 'public, max-age=31536000, immutable' }, continue: true },
    { src: '^/api(/.*)?$', dest: '/api' },
    { handle: 'filesystem' },
    // every other address is a page of the app; the shell is never cached so updates show on reload
    { src: '^/(.*)$', dest: '/index.html', headers: { 'cache-control': 'no-cache' } },
  ],
}, null, 2));

console.log(`Vercel output ready in ${OUT} (snapshot ${BASE_ID})`);
