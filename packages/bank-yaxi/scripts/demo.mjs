// A hand-run check of the YAXI adapter against YAXI's INTEGRATION environment (demo banks only, no real data).
// Not part of any check. Build first (`pnpm exec tsc -b`), then from the repository root:
//   node packages/bank-yaxi/scripts/demo.mjs --env <file> --term <search term>
// The env file has the lines YAXI_KEY_ID=... and YAXI_SECRET=... (a key of the environment "Integration").
// The demo redirect bank has the id connection-a2c5b6e8-4646-4905-9853-ada53bf4a2b3; a search term that finds it is accepted.
// It prints structure only: kinds, counts and the share of entries that carry a field. Never a value.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createYaxiConnection } from '../dist/index.js';

const DEMO_BANK_ID = 'connection-a2c5b6e8-4646-4905-9853-ada53bf4a2b3';

const args = {};
for (let i = 2; i < process.argv.length; i += 2) {
  const name = process.argv[i];
  if (!name?.startsWith('--') || process.argv[i + 1] === undefined) {
    console.error('usage: node demo.mjs --env <file> --term <search term>');
    process.exit(2);
  }
  args[name.slice(2)] = process.argv[i + 1];
}
if (!args.env || !args.term) {
  console.error('usage: node demo.mjs --env <file> --term <search term>');
  process.exit(2);
}

const env = Object.fromEntries(
  readFileSync(args.env, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#') && line.includes('='))
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
);
if (!env.YAXI_KEY_ID || !env.YAXI_SECRET) {
  console.error('YAXI_KEY_ID and YAXI_SECRET are needed in the env file.');
  process.exit(2);
}

const say = (...parts) => console.log(...parts);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const share = (count, of) => (of === 0 ? '- (0 of 0)' : `${Math.round((100 * count) / of)} % (${count} of ${of})`);
const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

const connection = createYaxiConnection({ keyId: env.YAXI_KEY_ID, secret: env.YAXI_SECRET, environment: 'integration' });

// The return address: a page on this computer.
let returned = false;
const server = createServer((request, response) => {
  if (request.url?.startsWith('/return')) returned = true;
  response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  response.end('Done.');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const returnUrl = `http://127.0.0.1:${server.address().port}/return`;

/** Follows the redirect chain of the demo bank by itself (the demo bank needs no person). */
async function followRedirect(start) {
  let url = start;
  for (let hop = 0; hop < 10; hop += 1) {
    const response = await fetch(url, { redirect: 'manual' });
    const location = response.headers.get('location');
    if (response.status < 300 || response.status >= 400 || location === null) {
      say(`  redirect chain ended after ${hop + 1} request(s) with status ${response.status}`);
      return;
    }
    url = new URL(location, url).toString();
    if (url.startsWith(returnUrl)) {
      await fetch(url);
      say(`  redirect chain reached the return address after ${hop + 1} request(s)`);
      return;
    }
  }
  say('  redirect chain gave up after 10 hops');
}

try {
  say('1. Search');
  const banks = await connection.searchBanks(args.term);
  say(`   ${banks.length} bank(s); redirect: ${banks.filter((bank) => bank.redirect).length}; beta: ${banks.filter((bank) => bank.beta).length}`);
  const bankId = banks.some((bank) => bank.id === DEMO_BANK_ID) ? DEMO_BANK_ID : banks.find((bank) => bank.redirect)?.id;
  if (bankId === undefined) throw new Error('no redirect bank found; try another --term');
  say(`   using the demo bank: ${bankId === DEMO_BANK_ID ? 'yes' : 'no (another redirect bank)'}`);

  say('2. Connect');
  let step = await connection.startConnection({ bankId, returnUrl });
  const deadline = Date.now() + 5 * 60 * 1000;
  for (;;) {
    say(`   step: ${step.kind}${step.kind === 'failed' ? ` (${step.reason}${step.message ? ', with a message' : ''})` : ''}`);
    if (step.kind === 'connected' || step.kind === 'failed') break;
    if (Date.now() > deadline) throw new Error('gave up after 5 minutes');
    if (step.kind === 'redirect') {
      returned = false;
      await followRedirect(step.url);
    } else {
      await sleep(Math.max(1, step.retryAfterSeconds) * 1000);
    }
    step = await connection.continueConnection(step.flow);
  }
  if (step.kind !== 'connected') {
    process.exitCode = 1;
    throw null;
  }
  say(`   accounts: ${step.accounts.length}; fields present: ${['name', 'ownerName', 'bic'].map((field) => `${field} ${share(step.accounts.filter((a) => a[field] !== null).length, step.accounts.length)}`).join(', ')}`);
  say(`   connection data received: ${step.connectionData.length > 0 ? 'yes' : 'no'}`);
  const account = step.accounts[0];
  if (account === undefined) throw new Error('the bank returned no usable account');
  let connectionData = step.connectionData;

  // Transactions and balance go through the refresh client (ADR-0032): once with a person in session, once without (the bank's limit for
  // fetches without a person applies to the second kind only).
  say('3. Transactions of the last 30 days, person present (userPresent: true)');
  const fetched = await connection.fetchTransactions({ bankId, connectionData, account, from: daysAgo(30), userPresent: true });
  if (fetched.kind !== 'fetched') {
    say(`   failed: ${fetched.reason}${fetched.message ? ' (with a message)' : ''}`);
    process.exitCode = 1;
  } else {
    connectionData = fetched.connectionData;
    const n = fetched.entries.length;
    say(`   booked entries: ${n}; not booked: ${fetched.pending}; raw payload: ${fetched.raw.length} bytes`);
    const present = (read) => share(fetched.entries.filter(read).length, n);
    say(`   share of entries with: entryReference ${present((e) => e.entryReference !== null)}, value date ${present((e) => e.entry.valueDate !== null)},`);
    say(`     counterparty name ${present((e) => e.entry.counterpartyName !== null)}, counterparty IBAN ${present((e) => e.entry.counterpartyIban !== null)},`);
    say(`     remittance ${present((e) => e.entry.remittance !== null)}, end-to-end id ${present((e) => e.entry.endToEndId !== null)}, batch details ${present((e) => e.entry.details.length > 0)}`);
    say(`   money in ${fetched.entries.filter((e) => e.entry.amount > 0).length}, money out ${fetched.entries.filter((e) => e.entry.amount < 0).length}, zero ${fetched.entries.filter((e) => e.entry.amount === 0).length}`);
    say(`   distinct entry references: ${new Set(fetched.entries.map((e) => e.entryReference).filter((r) => r !== null)).size}`);
    say(`   connection data changed: ${fetched.connectionData !== step.connectionData ? 'yes' : 'no'}`);
  }

  say('4. The same fetch without a person (userPresent: false), as the schedule does it');
  const unattended = await connection.fetchTransactions({ bankId, connectionData, account, from: daysAgo(30), userPresent: false });
  if (unattended.kind !== 'fetched') {
    say(`   failed: ${unattended.reason}${unattended.message ? ' (with a message)' : ''}`);
  } else {
    say(`   booked entries: ${unattended.entries.length}; not booked: ${unattended.pending}; same count as with a person: ${fetched.kind === 'fetched' && fetched.entries.length === unattended.entries.length ? 'yes' : 'no'}`);
    say(`   connection data changed: ${unattended.connectionData !== connectionData ? 'yes' : 'no'}`);
  }
  if (unattended.connectionData !== null && unattended.connectionData !== undefined) connectionData = unattended.connectionData;

  for (const userPresent of [true, false]) {
    say(`5. Balance of the first account (userPresent: ${userPresent})`);
    const balance = await connection.fetchBalance({ bankId, connectionData, account, userPresent });
    say(balance.kind === 'balance' ? `   booked balance: ${balance.booked === null ? 'none' : 'present'}, currency ${balance.currency}` : `   failed: ${balance.reason}`);
    if (balance.connectionData !== null && balance.connectionData !== undefined) connectionData = balance.connectionData;
  }
} catch (error) {
  if (error !== null) {
    console.error(`Stopped: ${error?.constructor?.name ?? 'Error'}: ${String(error?.message ?? error).slice(0, 200)}`);
    process.exitCode = 1;
  }
} finally {
  server.close();
}
