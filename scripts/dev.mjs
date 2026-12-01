// Runs the API (with reload) and the Vite dev server together. Ctrl+C stops both.
import { spawn } from 'node:child_process';

const run = (script) => spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', script], { stdio: 'inherit', shell: process.platform === 'win32' });
const kids = [run('dev:server'), run('dev:web')];
const stop = () => { kids.forEach((k) => k.kill()); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
kids.forEach((k) => k.on('exit', (code) => { if (code) stop(); }));
