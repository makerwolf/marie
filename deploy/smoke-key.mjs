// Run inside the image by smoke-test.sh: the first person and the first backup key through the HTTP API, as a person
// does it in the browser (ADR-0034). Needs SMOKE_SETUP_TOKEN and SMOKE_ORIGIN (the public origin of the installation).
// Prints exactly three lines for the shell to keep in variables: `backup <key>`, `secret <key>` and `totp <authenticator secret>` (for smoke-restore.mjs). Nothing else goes to
// stdout; a failure writes the step and the status to stderr, never a body that could hold a key.
import { createHmac } from 'node:crypto';

const origin = process.env.SMOKE_ORIGIN;
const setupToken = process.env.SMOKE_SETUP_TOKEN;
if (!origin || !setupToken) throw new Error('SMOKE_ORIGIN and SMOKE_SETUP_TOKEN are required');
const base = 'http://127.0.0.1:3940';
const email = 'smoke@example.test';
const password = 'a-long-smoke-test-password-2026';

const headers = { 'content-type': 'application/json', 'x-marie-request': '1', origin, 'sec-fetch-site': 'same-origin' };
let cookie;
async function post(step, path, body, expose = false) {
  const response = await fetch(base + path, { method: 'POST', headers: { ...headers, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${step}: status ${response.status}${expose ? ` ${text}` : ''}`);
  const set = response.headers.getSetCookie().find((value) => /^(__Host-)?marie_session=/u.test(value));
  if (set) cookie = set.split(';')[0];
  return JSON.parse(text);
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Decode(text) {
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of text.replace(/[\s=]/gu, '').toUpperCase()) {
    value = (value << 5) | BASE32.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}
const stepOf = (at) => Math.floor(at / 1000 / 30);
function code(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = digest.at(-1) & 0x0f;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
// The server accepts a code once and only for a later time step than the last one it took: wait for the next step each time.
let lastStep = 0;
async function freshCode(secret) {
  while (stepOf(Date.now()) <= lastStep) await new Promise((resolve) => setTimeout(resolve, 1000));
  lastStep = stepOf(Date.now());
  return code(secret, lastStep);
}

const started = await post('setup', '/api/setup', { setupToken, email, displayName: 'Smoke Test', password, organizationName: 'Smoke GmbH', country: 'AT' }, true);
const secret = started.totp.secret;
await post('setup confirm', '/api/setup/confirm', { setupToken, code: await freshCode(secret) });
const pending = await post('sign-in', '/api/auth/sign-in', { email, password });
await post('second factor', '/api/auth/second-factor', { pendingToken: pending.pendingToken, code: await freshCode(secret) });
const sheet = await post('backup key', '/api/installation/backup-key', { currentPassword: password, code: await freshCode(secret) });
const current = sheet.backupKeys.find((entry) => entry.current);
if (!current || typeof sheet.secretKey !== 'string') throw new Error('backup key: the sheet is incomplete');
console.log(`backup ${current.key}`);
console.log(`secret ${sheet.secretKey}`);
console.log(`totp ${secret}`);
