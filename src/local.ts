import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const internalKey = randomBytes(32).toString('hex');
const entry = fileURLToPath(new URL('./main.js', import.meta.url));
const children = ['identity', 'rental', 'gateway'].map(role =>
  fork(entry, [role], {env: {...process.env, INTERNAL_KEY: internalKey}}));
let stopping = false;
function stop(code: number) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill();
}
for (const child of children) {
  child.once('error', error => { console.error(error); stop(1); });
  child.once('exit', code => stop(code || 1));
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
