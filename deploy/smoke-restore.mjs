// Run inside the image by smoke-test.sh: the backup page of the web app through the HTTP API, as a person uses it (ADR-0034 and the page "Sicherung").
// Needs SMOKE_ORIGIN and SMOKE_TOTP_SECRET (the authenticator secret smoke-key.mjs printed), and one of these commands:
//   backup            starts a backup, waits for it, downloads it (it must start with MARIEBK1), uploads it again (a new archive of kind upload);
//                     prints `archive <name>` and `uploaded <name>`
//   restore <name>    signs in, asks for the restore of an archive with password and a fresh code; prints `job <id>`. It does not wait: the web server
//                     restarts during a restore, and this process lives in its container, so the shell polls the status from outside
//   after <name>      signs in again (the restored database must still let the person in) and checks that the page shows the restore of that archive
//                     and whether it says the recovery sheet is outdated (SMOKE_EXPECT_SHEET_OUTDATED=1: yes, else no)
// Nothing but those lines goes to stdout; a failure writes the step and the status to stderr.
import { createHmac } from 'node:crypto';

const origin = process.env.SMOKE_ORIGIN;
const totpSecret = process.env.SMOKE_TOTP_SECRET;
if (!origin || !totpSecret) throw new Error('SMOKE_ORIGIN and SMOKE_TOTP_SECRET are required');
const [command, argument] = process.argv.slice(2);
const base = 'http://127.0.0.1:3940';
const email = 'smoke@example.test';
const password = 'a-long-smoke-test-password-2026';

const headers = { 'x-marie-request': '1', origin, 'sec-fetch-site': 'same-origin' };
let cookie;
async function call(step, method, path, { json, body, expect = [200], binary = false } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { ...headers, ...(json ? { 'content-type': 'application/json' } : {}), ...(body ? { 'content-type': 'application/octet-stream', 'x-marie-file-name': encodeURIComponent('smoke archive.tar.enc') } : {}), ...(cookie ? { cookie } : {}) },
    body: json ? JSON.stringify(json) : body,
  });
  const set = response.headers.getSetCookie().find((value) => /^(__Host-)?marie_session=/u.test(value));
  if (set) cookie = set.split(';')[0];
  if (!expect.includes(response.status)) throw new Error(`${step}: status ${response.status}`);
  return binary ? Buffer.from(await response.arrayBuffer()) : JSON.parse(await response.text());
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
// A code is accepted once and only for a later time step than the last one taken. An earlier process used some steps: this one starts after the current step.
let lastStep = stepOf(Date.now());
async function freshCode() {
  while (stepOf(Date.now()) <= lastStep) await new Promise((resolve) => setTimeout(resolve, 1000));
  lastStep = stepOf(Date.now());
  return code(totpSecret, lastStep);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function signIn() {
  const pending = await call('sign-in', 'POST', '/api/auth/sign-in', { json: { email, password } });
  await call('second factor', 'POST', '/api/auth/second-factor', { json: { pendingToken: pending.pendingToken, code: await freshCode() } });
}

await signIn();
if (command === 'backup') {
  const started = await call('start a backup', 'POST', '/api/installation/backups', { json: { includeImport: true }, expect: [202] });
  let job;
  for (let i = 0; i < 120; i += 1) {
    const status = await call('status', 'GET', '/api/installation/backup');
    job = status.server?.job;
    if (job?.id === started.job.id && (job.status === 'done' || job.status === 'failed')) break;
    await sleep(1000);
  }
  if (job?.status !== 'done') throw new Error(`the backup did not finish: ${job?.status ?? 'no job'} ${job?.error?.code ?? ''}`);
  const name = job.archiveName;
  const bytes = await call('download', 'GET', `/api/installation/backups/${encodeURIComponent(name)}`, { binary: true });
  if (bytes.subarray(0, 8).toString('ascii') !== 'MARIEBK1') throw new Error('the download does not start with MARIEBK1');
  const uploaded = await call('upload', 'POST', '/api/installation/backups/upload', { body: bytes, expect: [201] });
  if (uploaded.archive.kind !== 'upload' || uploaded.archive.sizeBytes !== bytes.length) throw new Error('the uploaded archive is not the one that was downloaded');
  const refused = await fetch(`${base}/api/installation/backups/upload`, { method: 'POST', headers: { ...headers, 'content-type': 'application/octet-stream', cookie }, body: Buffer.from('not an archive') });
  if (refused.status !== 400) throw new Error(`a file without the magic was not refused (status ${refused.status})`);
  console.log(`archive ${name}`);
  console.log(`uploaded ${uploaded.archive.name}`);
} else if (command === 'restore') {
  const started = await call('restore', 'POST', '/api/installation/restore', { json: { archiveName: argument, currentPassword: password, code: await freshCode() }, expect: [202] });
  console.log(`job ${started.job.id}`);
} else if (command === 'after') {
  const status = await call('status after the restore', 'GET', '/api/installation/backup');
  if (status.lastRestore?.archiveName !== argument) throw new Error('the page does not show the restore');
  if (status.sheetOutdated !== (process.env.SMOKE_EXPECT_SHEET_OUTDATED === '1')) throw new Error(`the page says sheetOutdated ${status.sheetOutdated}`);
  console.log(`restored ${status.lastRestore.finishedAt}`);
} else {
  throw new Error('usage: smoke-restore.mjs backup | restore <archive> | after <archive>');
}
