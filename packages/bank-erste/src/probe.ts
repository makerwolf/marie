/**
 * A hand-run check of the adapter against the SANDBOX of Erste Connect (never production: it is written into the code). Not part of any check.
 *
 *   MARIE_ERSTE_PROBE_DIR=<directory> pnpm erste:probe
 *
 * The directory holds `credentials.json` ({clientId, clientSecret, apiKey}), `certificate.pem` and `private-key.pem`; the wallet is written to
 * `wallet.json` there and reused. A login address, when one is needed, is written to `login-url.txt` there and not printed.
 * It prints structure only: steps, reasons, counts, names of fields and the share of entries that carry them. Never a value.
 */
import { chmod, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ConnectStep, ErsteConnectCredentials, ErsteConnectWallet, FetchOutcome } from '@marie/bank';
import { createErsteChecker } from './checker.js';
import { isObject, type Json } from './client.js';
import { createErsteConnection } from './connection.js';
import { createHttpsTransport, type Transport } from './transport.js';

const SANDBOX_IBAN = 'AT452011181938639895';

const say = (...parts: unknown[]): void => console.log(...parts);
const share = (count: number, of: number): string => (of === 0 ? '- (0 of 0)' : `${Math.round((100 * count) / of)} % (${count} of ${of})`);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function writePrivate(path: string, content: string): Promise<void> {
  await writeFile(path, content, { mode: 0o600 });
  await chmod(path, 0o600);
}

/** The names of the fields of an answer, never a value. A key that does not look like a field name (it could be data) is not printed. */
function fieldNames(value: unknown, path: string, names: Set<string>): void {
  if (Array.isArray(value)) for (const item of value) fieldNames(item, `${path}[]`, names);
  else if (isObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      const name = `${path}.${/^_?[A-Za-z]{1,45}$/.test(key) ? key : '?'}`;
      names.add(name);
      fieldNames(item, name, names);
    }
  }
}

function watching(transport: Transport, shapes: Map<string, Set<string>>): Transport {
  return async (request) => {
    const answer = await transport(request);
    // The last part of the path is a fixed word of the API (ids stand before it).
    const call = new URL(request.url).pathname.split('/').at(-1) ?? '';
    const label = `${request.method} ${call} -> ${answer.status}`;
    const names = shapes.get(label) ?? new Set<string>();
    shapes.set(label, names);
    try {
      fieldNames(JSON.parse(answer.text), '', names);
    } catch {
      names.add('(not JSON)');
    }
    return answer;
  };
}

const entriesOf = (outcome: Extract<FetchOutcome, { kind: 'fetched' }>): Json[] =>
  (JSON.parse(new TextDecoder().decode(outcome.raw)) as Json[]).flatMap((page) => ((page['transactions'] as Json)['booked'] ?? []) as Json[]);

const valuesOf = (entries: Json[], field: string): string[] => entries.map((entry) => entry[field]).filter((value): value is string => typeof value === 'string' && value !== '');

function describe(entries: Json[]): void {
  const fields = new Set(entries.flatMap((entry) => Object.keys(entry).filter((key) => /^_?[A-Za-z]{1,45}$/.test(key))));
  for (const field of [...fields].sort()) say(`  field ${field}: ${share(entries.filter((entry) => entry[field] !== undefined && entry[field] !== null && entry[field] !== '').length, entries.length)}`);
  for (const [label, negative] of [['negative', true], ['not negative', false]] as const) {
    const group = entries.filter((entry) => isObject(entry['transactionAmount']) && String(entry['transactionAmount']['amount']).startsWith('-') === negative);
    say(`  ${label} amounts: ${group.length}; with creditor name ${group.filter((entry) => entry['creditorName']).length}, creditor account ${group.filter((entry) => entry['creditorAccount']).length}, debtor name ${group.filter((entry) => entry['debtorName']).length}, debtor account ${group.filter((entry) => entry['debtorAccount']).length}`);
  }
  for (const field of ['entryReference', 'transactionId']) {
    const values = valuesOf(entries, field);
    say(`  ${field}: filled ${share(values.length, entries.length)}, unique ${new Set(values).size === values.length ? 'yes' : 'no'}`);
  }
}

async function main(): Promise<void> {
  const dir = process.env['MARIE_ERSTE_PROBE_DIR'];
  if (dir === undefined || dir === '') throw new Error('MARIE_ERSTE_PROBE_DIR is not set.');
  const file = (name: string): Promise<string> => readFile(join(dir, name), 'utf8');
  const secrets = JSON.parse(await file('credentials.json')) as { clientId: string; clientSecret: string; apiKey: string };
  const credentials: ErsteConnectCredentials = {
    environment: 'sandbox',
    clientId: secrets.clientId,
    clientSecret: secrets.clientSecret,
    apiKey: secrets.apiKey,
    certificate: await file('certificate.pem'),
    privateKey: await file('private-key.pem'),
  };
  const known = await file('wallet.json').then((content) => JSON.parse(content) as ErsteConnectWallet, () => undefined);
  const shapes = new Map<string, Set<string>>();
  const transport = watching(createHttpsTransport(credentials), shapes);

  try {
    const check = await createErsteChecker({ transport })(credentials, known);
    say(`checker: ${check.kind === 'ok' ? 'ok' : check.reason}`);
    if (check.kind !== 'ok') return;
    await writePrivate(join(dir, 'wallet.json'), JSON.stringify(check.wallet));

    const connection = createErsteConnection({ credentials: { ...credentials, ...check.wallet }, transport });
    const banks = await connection.searchBanks('George');
    say(`search: ${banks.length} bank(s)`);
    const account = { iban: process.env['MARIE_ERSTE_PROBE_IBAN'] ?? SANDBOX_IBAN, currency: 'EUR' };
    let step: ConnectStep = await connection.startConnection({ bankId: 'EBOE', returnUrl: 'https://localhost/unused', wanted: account, personAddress: '127.0.0.1' });
    say(`start: ${step.kind}${step.kind === 'failed' ? ` (${step.reason})` : ''}`);
    if (step.kind === 'redirect') {
      await writePrivate(join(dir, 'login-url.txt'), `${step.url}\n`);
      say('  open the address in login-url.txt (in the probe directory) and sign in; waiting up to 15 minutes');
      const flow = step.flow;
      do {
        await sleep(10_000);
        step = await connection.continueConnection(flow);
      } while (step.kind === 'waiting');
      await rm(join(dir, 'login-url.txt'), { force: true });
      say(`continue: ${step.kind}${step.kind === 'failed' ? ` (${step.reason})` : ''}`);
    }
    if (step.kind !== 'connected') return;
    const wanted = account.iban.replace(/\s+/g, '').toUpperCase();
    say(`  accounts: ${step.accounts.length}, wanted one among them: ${step.accounts.some((found) => found.iban.replace(/\s+/g, '').toUpperCase() === wanted) ? 'yes' : 'no'}, end of consent stated: ${step.consentUntil === undefined ? 'no' : 'yes'}`);

    const input = {
      bankId: 'EBOE',
      connectionData: step.connectionData,
      account,
      from: new Date(Date.now() - 89 * 86_400_000).toISOString().slice(0, 10),
      userPresent: true,
      personAddress: '127.0.0.1',
    };
    const first = await connection.fetchTransactions(input);
    say(`transactions: ${first.kind === 'fetched' ? 'ok' : first.reason}`);
    if (first.kind === 'fetched') {
      const entries = entriesOf(first);
      say(`  booked: ${first.entries.length}, pending: ${first.pending}`);
      describe(entries);
      const second = await connection.fetchTransactions(input);
      say(`second fetch: ${second.kind === 'fetched' ? 'ok' : second.reason}`);
      if (second.kind === 'fetched') {
        for (const field of ['entryReference', 'transactionId']) {
          const same = JSON.stringify(valuesOf(entries, field).sort()) === JSON.stringify(valuesOf(entriesOf(second), field).sort());
          say(`  same ${field} values: ${same ? 'yes' : 'no'}`);
        }
      }
    }
    const balance = await connection.fetchBalance(input);
    say(`balance: ${balance.kind === 'balance' ? (balance.booked === null ? 'none' : 'ok') : balance.reason}`);
  } finally {
    for (const [label, names] of shapes) say(`shape ${label}: ${[...names].sort().join(' ') || '(empty)'}`);
  }
}

// An error of the file system or of JSON may quote a path or a part of a file: only its kind is printed.
main().catch((error: unknown) => {
  console.error(`probe stopped: ${(error as { code?: string }).code ?? (error as Error).name}`);
  process.exitCode = 1;
});
