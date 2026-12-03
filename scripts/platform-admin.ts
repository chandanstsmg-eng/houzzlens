/* Platform administrators from the server's command line, for when nobody can sign in to the console.

   npm run platform:admin -- list
   npm run platform:admin -- add <email> [password] [name]
   npm run platform:admin -- reset-password <email> [password]
   npm run platform:admin -- disable-totp <email>

   Without a password one is made and printed once. Uses DATA_DIR (from the environment or .env), like the server. */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomInt } from 'node:crypto';
import { all } from '../server/db.ts';
import { openPlatform } from '../server/platform/registry.ts';

if (existsSync('.env')) process.loadEnvFile('.env');
const DATA_DIR = resolve(process.env.DATA_DIR || 'data');

const [cmd, email, pw, ...nameParts] = process.argv.slice(2);
const usage = () => {
  console.log('Usage: npm run platform:admin -- list | add <email> [password] [name] | reset-password <email> [password] | disable-totp <email>');
  process.exit(1);
};
const makePassword = () => {
  const A = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => A[randomInt(A.length)]).join('')).join('-');
};

if (!cmd || (cmd !== 'list' && !email)) usage();
const p = openPlatform(DATA_DIR);
try {
  const who = { action: '', adminEmail: 'cli', detail: { email } };
  if (cmd === 'list') {
    for (const a of all(p.db, 'SELECT email, name, active, totp_secret, last_login FROM platform_admins ORDER BY email')) {
      console.log(`${a.active ? 'active ' : 'off    '} ${a.totp_secret ? '2fa' : '   '}  ${a.email}  (${a.name})  last sign-in ${a.last_login ? new Date(a.last_login).toISOString() : 'never'}`);
    }
  } else if (cmd === 'add') {
    const password = pw || makePassword();
    p.addAdmin(email, nameParts.join(' ') || 'Platform admin', password);
    p.audit({ ...who, action: 'admin.added' });
    console.log(`Added ${email}.${pw ? '' : `\nPassword (shown once): ${password}`}`);
  } else if (cmd === 'reset-password') {
    const a = p.adminByEmail(email);
    if (!a) throw new Error(`No administrator ${email}.`);
    const password = pw || makePassword();
    p.resetAdminPassword(a.id, password);
    p.audit({ ...who, action: 'admin.password_reset_cli', adminId: a.id });
    console.log(`Password reset for ${email}; the account is unlocked and active, and its sessions ended.${pw ? '' : `\nNew password (shown once): ${password}`}`);
  } else if (cmd === 'disable-totp') {
    const a = p.adminByEmail(email);
    if (!a) throw new Error(`No administrator ${email}.`);
    p.disableAdminTotp(a.id);
    p.audit({ ...who, action: 'admin.totp_disabled_cli', adminId: a.id });
    console.log(`Two-step sign-in turned off for ${email}; its sessions ended.`);
  } else usage();
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await p.closeAll();
}
