// Run inside the image by smoke-test.sh: the restore during the first-run setup of an installation that has its own MARIE_SECRET_KEY
// (ADR-0034, amendment of 2026-12-20), through the HTTP API, as the setup page does it. Needs SMOKE_ORIGIN, SMOKE_SETUP_TOKEN, SMOKE_BACKUP_KEY and
// SMOKE_SECRET_KEY (the two keys of the recovery sheet of the OLD installation). Commands:
//   wrong             the archive comes on stdin: checks the refusals of the routes (wrong token, malformed key), uploads the archive, and
//                     makes two attempts that must fail and change nothing (another backup key: archive_not_opened; another secret key:
//                     secret_key_mismatch); the setup must stay open and the archive must stay; prints `uploaded <name>`
//   restore <name>    asks for the restore of that archive with the keys of the sheet; prints `job <id>`. It does not wait: the web server restarts
//                     during a restore, so the shell polls the status from outside
// Nothing but those lines goes to stdout. A failure writes the step and the status to stderr, never a key.
const origin = process.env.SMOKE_ORIGIN;
const setupToken = process.env.SMOKE_SETUP_TOKEN;
const backupKey = process.env.SMOKE_BACKUP_KEY;
const secretKey = process.env.SMOKE_SECRET_KEY;
if (!origin || !setupToken || !backupKey || !secretKey) throw new Error('SMOKE_ORIGIN, SMOKE_SETUP_TOKEN, SMOKE_BACKUP_KEY and SMOKE_SECRET_KEY are required');
const [command, argument] = process.argv.slice(2);
const base = 'http://127.0.0.1:3940';
const headers = { 'x-marie-request': '1', origin, 'sec-fetch-site': 'same-origin' };
const otherKey = Buffer.alloc(32, 7).toString('base64');

async function call(step, method, path, { json, body, extra = {}, expect = [200] } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { ...headers, ...(json ? { 'content-type': 'application/json' } : {}), ...(body ? { 'content-type': 'application/octet-stream' } : {}), ...extra },
    body: json ? JSON.stringify(json) : body,
  });
  const text = await response.text();
  if (!expect.includes(response.status)) throw new Error(`${step}: status ${response.status}`);
  return { status: response.status, body: JSON.parse(text) };
}
const reasonOf = (reply) => reply.body.error?.reason;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks);
}
async function failedJob(step, id) {
  for (let i = 0; i < 180; i += 1) {
    const { body } = await call(`${step}: status`, 'GET', `/api/installation/restore/${id}`);
    if (body.job.status === 'failed') return body.job;
    if (body.job.status === 'done') throw new Error(`${step}: the restore went through`);
    await sleep(1000);
  }
  throw new Error(`${step}: the job did not end`);
}
async function setupStillOpen(step) {
  const { body } = await call(`${step}: setup state`, 'GET', '/api/setup');
  if (body.needed !== true || body.stage !== 'none' || body.restore !== 'available') throw new Error(`${step}: the setup is not open and ready (${JSON.stringify(body)})`);
}

if (command === 'wrong') {
  await setupStillOpen('before');
  const archive = await readStdin();
  if (archive.subarray(0, 8).toString('ascii') !== 'MARIEBK1') throw new Error('stdin is not an encrypted archive');
  const wrongToken = await call('wrong token', 'POST', '/api/setup/restore/archives', { json: { setupToken: 'wrong' }, expect: [403] });
  if (reasonOf(wrongToken) !== 'invalid_setup_token') throw new Error('a wrong token was not refused as such');
  const noToken = await call('upload without token', 'POST', '/api/setup/restore/upload', { body: archive, expect: [403] });
  if (reasonOf(noToken) !== 'invalid_setup_token') throw new Error('an upload without a token was not refused');
  const uploaded = await call('upload', 'POST', '/api/setup/restore/upload', { body: archive, extra: { 'x-marie-setup-token': setupToken }, expect: [201] });
  const name = uploaded.body.archive.name;
  if (uploaded.body.archive.kind !== 'upload' || uploaded.body.archive.sizeBytes !== archive.length) throw new Error('the uploaded archive is not the one that was sent');
  const listed = await call('archives', 'POST', '/api/setup/restore/archives', { json: { setupToken } });
  if (!listed.body.archives.some((entry) => entry.name === name)) throw new Error('the uploaded archive is not listed');

  const malformed = await call('malformed key', 'POST', '/api/setup/restore', { json: { setupToken, archiveName: name, backupKey: 'abc', secretKey }, expect: [400] });
  if (reasonOf(malformed) !== 'invalid_backup_key') throw new Error('a malformed backup key was not refused as such');

  const attempts = [
    ['another backup key', otherKey, secretKey, 'archive_not_opened'],
    ['another secret key', backupKey, otherKey, 'secret_key_mismatch'],
  ];
  for (const [step, backup, secret, code] of attempts) {
    const started = await call(step, 'POST', '/api/setup/restore', { json: { setupToken, archiveName: name, backupKey: backup, secretKey: secret }, expect: [202] });
    const job = await failedJob(step, started.body.job.id);
    if (job.error?.code !== code || job.error.changed !== false) throw new Error(`${step}: expected ${code} unchanged, got ${job.error?.code} (changed: ${job.error?.changed})`);
    await setupStillOpen(step);
    const again = await call(`${step}: archives`, 'POST', '/api/setup/restore/archives', { json: { setupToken } });
    if (!again.body.archives.some((entry) => entry.name === name)) throw new Error(`${step}: the archive was removed`);
  }
  console.log(`uploaded ${name}`);
} else if (command === 'restore') {
  const started = await call('restore', 'POST', '/api/setup/restore', { json: { setupToken, archiveName: argument, backupKey, secretKey }, expect: [202] });
  console.log(`job ${started.body.job.id}`);
} else {
  throw new Error('usage: smoke-setup-restore.mjs wrong < archive | restore <archive>');
}
