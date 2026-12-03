// Bundles the API server into one file: dist/server.mjs
import { build } from 'esbuild';

const common = { bundle: true, platform: 'node', target: 'node22', format: 'esm', packages: 'external', sourcemap: true, logLevel: 'info' };

// the command-line tool for platform admins, usable on a production server without dev tools:
//   node dist/platform-admin.mjs list
await build({ ...common, entryPoints: ['scripts/platform-admin.ts'], outfile: 'dist/platform-admin.mjs' });

await build({
  entryPoints: ['server/index.ts'],
  outfile: 'dist/server.mjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  packages: 'external',
  sourcemap: true,
  logLevel: 'info',
});
