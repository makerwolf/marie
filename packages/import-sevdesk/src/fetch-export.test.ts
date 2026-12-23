/**
 * The fetch of an export (ADR-0024, step 4a) against a fake of the old system: no network, invented data. What it proves: the files are
 * written and sealed so that the verifier and the plan accept them, paging, the refusal of a wrong token, the retry on a rate limit, the
 * cancellation that removes what was written, the request rules (method, redirect, header only) and that the token is in no file.
 */
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FetchExportError, assertSafeRemoteId, buildManifest, fetchExport, serializeManifest, sevdeskGet, type FetchExportOptions, type FetchProgress } from './fetch-export.js';
import { planFromDirectory } from './index.js';
import { verifyManifest } from './manifest.js';
import { fakeSevdeskFetch, syntheticExport } from './testing.js';

const TOKEN = 'tok-Zzyzx-0123456789abcdef-DISTINCT';
const NOW = new Date('2026-11-29T10:00:00.000Z');

let work: string;
beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'marie-fetch-export-'));
});
afterEach(() => rm(work, { recursive: true, force: true }));

const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

/** Options with a clock and a sleep that does not wait. */
function options(fake: ReturnType<typeof fakeSevdeskFetch>, extra: Partial<FetchExportOptions> = {}): FetchExportOptions {
  return { token: TOKEN, outDirectory: join(work, 'out'), fetch: fake.fetch, clock: () => NOW, sleep: async () => undefined, allFiles: true, removeOnFailure: true, ...extra };
}

async function everyFile(directory: string, prefix = ''): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await everyFile(directory, relative)));
    else found.push(relative);
  }
  return found;
}

describe('fetchExport', () => {
  it('writes the resources and the files, seals them, and the verifier and the plan accept the result', async () => {
    const fake = fakeSevdeskFetch({ token: TOKEN });
    const progress: FetchProgress[] = [];
    const result = await fetchExport(options(fake, { onProgress: (p) => progress.push(p) }));
    const out = join(work, 'out');
    expect(await verifyManifest(out)).toMatchObject({ status: 'ok' });
    expect(result.unlistedFiles).toBe(0);
    const paths = result.manifest.files.map((file) => file.path);
    for (const name of ['vouchers.json', 'voucherPositions.json', 'invoices.json', 'invoicePositions.json', 'checkAccounts.json', 'checkAccountTransactions.json', 'undocumented_CheckAccountTransactionLog.json', 'summary.json']) expect(paths).toContain(name);
    expect(paths.some((path) => /^files\/voucher-\d+\.pdf$/.test(path))).toBe(true);
    expect(paths.some((path) => /^files\/invoice-\d+\.pdf$/.test(path))).toBe(true);
    expect(result.manifest.files.find((file) => file.path === 'summary.json')?.requestPath).toBeNull();
    expect(result.manifest.files.find((file) => file.path === 'vouchers.json')?.requestPath).toBe('/api/v1/Voucher');
    // the same bytes as the synthetic account hold
    expect(JSON.parse(await readFile(join(out, 'vouchers.json'), 'utf8')).objects).toHaveLength(syntheticExport().resources.vouchers.length);
    const plan = await planFromDirectory(out, { cutover: '2026-01-01', closedThroughYear: 2025, today: '2026-11-26' });
    expect(plan.blockingResources).toEqual([]);
    expect(plan.exceptions.length).toBeGreaterThan(0);
    // progress: counts and a fixed name, ending with every resource done and every file done
    const last = progress[progress.length - 1] as FetchProgress;
    expect(last.resourcesDone).toBe(last.resourcesTotal);
    expect(last.filesTotal).not.toBeNull();
    expect(last.filesDone).toBe(last.filesTotal);
    expect(progress.some((p) => p.resource === 'vouchers')).toBe(true);
  });

  it('keeps the asset register and the lists that are not taken over; an empty one is fine', async () => {
    const lists = ['Asset', 'AssetPos', 'VatReport', 'Reminder', 'Letter', 'Discounts', 'Email', 'TextTemplate', 'Project', 'PartUnity', 'OrderLog'];
    const fake = fakeSevdeskFetch({
      token: TOKEN,
      override: (url) => {
        const name = url.pathname.replace('/api/v1/', '');
        const objects = name === 'Asset' ? [{ id: '1', objectName: 'Asset' }] : [];
        return lists.includes(name) ? new Response(JSON.stringify({ total: String(objects.length), objects }), { headers: { 'content-type': 'application/json' } }) : undefined;
      },
    });
    const result = await fetchExport(options(fake, { allFiles: false }));
    const paths = result.manifest.files.map((file) => file.path);
    for (const name of lists) expect(paths).toContain(`undocumented_${name}.json`);
    expect(JSON.parse(await readFile(join(work, 'out', 'undocumented_Asset.json'), 'utf8')).objects).toHaveLength(1);
  });

  it('pages through a list, and asks per parent for positions the unfiltered list lacks', async () => {
    const exported = syntheticExport();
    // 250 vouchers' worth of rows: three pages of 100
    const rows = Array.from({ length: 250 }, (_, index) => ({ id: String(7000 + index), objectName: 'Voucher', note: 'Zzyzx' }));
    exported.resources.vouchers = rows;
    const fake = fakeSevdeskFetch({ token: TOKEN, exported });
    const result = await fetchExport(options(fake, { allFiles: false }));
    expect(JSON.parse(await readFile(join(work, 'out', 'vouchers.json'), 'utf8')).objects).toHaveLength(250);
    expect(result.summary.resources['vouchers']).toMatchObject({ count: 250, totalReportedByCountAll: 250 });
    const pages = fake.requests.filter((request) => new URL(request.url).pathname === '/api/v1/Voucher' && new URL(request.url).searchParams.get('limit') === '100').map((request) => new URL(request.url).searchParams.get('offset'));
    expect(pages).toEqual(['0', '100', '200']);
  });

  it('stops at once on a 401 and leaves nothing behind', async () => {
    const fake = fakeSevdeskFetch({ token: 'another-token-entirely' });
    const failure = await fetchExport(options(fake)).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(FetchExportError);
    expect((failure as FetchExportError).code).toBe('import_fetch_unauthorized');
    expect(fake.requests).toHaveLength(1);
    expect(await exists(join(work, 'out'))).toBe(false);
  });

  it('waits and tries again after a 429, and fails with a code when the limit does not lift', async () => {
    const waits: number[] = [];
    let limited = 0;
    const retrying = fakeSevdeskFetch({
      token: TOKEN,
      override: (url) => (url.pathname === '/api/v1/Voucher' && limited++ < 2 ? new Response('{}', { status: 429, headers: { 'retry-after': '7' } }) : undefined),
    });
    await fetchExport(options(retrying, { allFiles: false, sleep: async (ms) => void waits.push(ms) }));
    expect(waits.filter((ms) => ms === 7000)).toHaveLength(2);

    const always = fakeSevdeskFetch({ token: TOKEN, override: (url) => (url.pathname === '/api/v1/Voucher' ? new Response('{}', { status: 429 }) : undefined) });
    const failure = await fetchExport(options(always)).catch((error: unknown) => error);
    expect((failure as FetchExportError).code).toBe('import_fetch_rate_limited');
    expect(await exists(join(work, 'out'))).toBe(false);
  });

  it('maps a failing network, an unexpected answer and a full disk to codes without passing their text on', async () => {
    const secretText = `connect failed for https://my.sevdesk.de/api/v1/Voucher with ${TOKEN}`;
    const down = fakeSevdeskFetch({ token: TOKEN });
    const broken = (async () => {
      throw new TypeError(secretText);
    }) as unknown as typeof fetch;
    const network = await fetchExport(options(down, { fetch: broken })).catch((error: unknown) => error);
    expect((network as FetchExportError).code).toBe('import_fetch_network');
    expect(JSON.stringify([(network as Error).message, (network as Error).stack])).not.toContain(TOKEN);
    expect((network as Error).cause).toBeUndefined();

    const htmlBody = fakeSevdeskFetch({ token: TOKEN, override: (url) => (url.pathname === '/api/v1/Voucher' ? new Response('<html>Zzyzx</html>', { status: 200 }) : undefined) });
    expect(((await fetchExport(options(htmlBody)).catch((error: unknown) => error)) as FetchExportError).code).toBe('import_fetch_unexpected_response');

    const refused = fakeSevdeskFetch({ token: TOKEN, override: (url) => (url.pathname === '/api/v1/VoucherPos' ? new Response('{}', { status: 403 }) : undefined) });
    // an essential resource the old system refuses (even after the per-parent attempts) fails the fetch
    expect(((await fetchExport(options(refused, { removeOnFailure: true })).catch((error: unknown) => error)) as FetchExportError).code).toBe('import_fetch_unexpected_response');

    const disk = fakeSevdeskFetch({ token: TOKEN });
    // the output directory cannot be created below a file
    await rm(join(work, 'out'), { recursive: true, force: true });
    const blocker = join(work, 'blocker');
    await (await import('node:fs/promises')).writeFile(blocker, 'x');
    const diskFailure = await fetchExport(options(disk, { outDirectory: join(blocker, 'out') })).catch((error: unknown) => error);
    expect((diskFailure as FetchExportError).code).toBe('import_fetch_disk');
  });

  it('is cancelled by the signal, and removes what it wrote', async () => {
    const controller = new AbortController();
    const fake = fakeSevdeskFetch({ token: TOKEN, override: (url) => { if (url.pathname === '/api/v1/Invoice') controller.abort(); return undefined; } });
    const failure = await fetchExport(options(fake, { signal: controller.signal })).catch((error: unknown) => error);
    expect((failure as FetchExportError).code).toBe('import_fetch_cancelled');
    expect(await exists(join(work, 'out'))).toBe(false);
    // not cancelled before it started either
    const early = new AbortController();
    early.abort();
    expect(((await fetchExport(options(fake, { signal: early.signal })).catch((error: unknown) => error)) as FetchExportError).code).toBe('import_fetch_cancelled');
  });

  it('keeps what it wrote, without a manifest, when removal is not asked for (the command line)', async () => {
    const fake = fakeSevdeskFetch({ token: TOKEN, override: (url) => (url.pathname === '/api/v1/CheckAccount' ? new Response('{}', { status: 429 }) : undefined) });
    const failure = await fetchExport(options(fake, { removeOnFailure: false })).catch((error: unknown) => error);
    expect((failure as FetchExportError).code).toBe('import_fetch_rate_limited');
    const files = await everyFile(join(work, 'out'));
    expect(files).toContain('vouchers.json');
    expect(files).not.toContain('manifest.json');
    expect((failure as FetchExportError).summary?.resources['vouchers']).toBeDefined();
  });

  it('sends GET, never follows a redirect, and puts the token in the Authorization header only', async () => {
    const fake = fakeSevdeskFetch({ token: TOKEN });
    await fetchExport(options(fake));
    expect(fake.requests.length).toBeGreaterThan(30);
    for (const request of fake.requests) {
      expect(request.method).toBe('GET');
      expect(request.redirect).toBe('error');
      expect(request.authorized).toBe(true);
      expect(request.hasBody).toBe(false);
      expect(request.url.startsWith('https://my.sevdesk.de/api/v1/')).toBe(true);
      expect(request.url).not.toContain(TOKEN);
      expect(request.url).not.toContain(encodeURIComponent(TOKEN));
    }
  });

  it('writes the token into no file, and no log line, error or summary holds it', async () => {
    const lines: string[] = [];
    const fake = fakeSevdeskFetch({ token: TOKEN });
    await fetchExport(options(fake, { log: (line) => lines.push(line) }));
    const out = join(work, 'out');
    for (const path of await everyFile(out)) expect((await readFile(join(out, path))).includes(TOKEN), path).toBe(false);
    expect(lines.join('\n')).not.toContain(TOKEN);
  });

  it('refuses to write over nothing it created: an existing manifest of an earlier run is removed first', async () => {
    const fake = fakeSevdeskFetch({ token: TOKEN });
    await fetchExport(options(fake, { allFiles: false }));
    const again = await fetchExport(options(fake, { allFiles: false }));
    expect(again.unlistedFiles).toBe(0);
    expect(await verifyManifest(join(work, 'out'))).toMatchObject({ status: 'ok' });
  });

  it('rejects malicious remote IDs and traversal/injection API paths before writing or fetching', async () => {
    for (const bad of ['../../pwn', '../evil', '1/../Other', '1?x=1', '1#frag', 'a/b', 'a\\b', '', '.']) {
      expect(() => assertSafeRemoteId(bad), bad).toThrow(FetchExportError);
    }
    expect(assertSafeRemoteId(12345)).toBe('12345');
    expect(assertSafeRemoteId('abc-123_XYZ')).toBe('abc-123_XYZ');

    const getOpts = { token: TOKEN, fetch: (async () => new Response('{}')) as typeof fetch, delayMs: 0, wait: async () => undefined };
    for (const badPath of ['../evil', '/Invoice/../Secret', '/Invoice//1', '@evil.com/x', '/Invoice/1?x=1', 'Invoice/1']) {
      await expect(sevdeskGet(getOpts, badPath)).rejects.toMatchObject({ code: 'import_fetch_unexpected_response' });
    }

    // Traversal in voucher.id
    const exportedBadVoucher = syntheticExport();
    exportedBadVoucher.resources.vouchers[0] = { ...(exportedBadVoucher.resources.vouchers[0] as Record<string, unknown>), id: '../../pwn' };
    const fakeBadVoucher = fakeSevdeskFetch({ token: TOKEN, exported: exportedBadVoucher });
    await expect(fetchExport(options(fakeBadVoucher))).rejects.toMatchObject({ code: 'import_fetch_unexpected_response' });
    expect(await exists(join(work, 'pwn.pdf'))).toBe(false);

    // Injection in voucher.document.id
    const exportedBadDoc = syntheticExport();
    exportedBadDoc.resources.vouchers[0] = { ...(exportedBadDoc.resources.vouchers[0] as Record<string, unknown>), document: { id: '1/../Other', objectName: 'Document' } };
    const fakeBadDoc = fakeSevdeskFetch({ token: TOKEN, exported: exportedBadDoc });
    await expect(fetchExport(options(fakeBadDoc))).rejects.toMatchObject({ code: 'import_fetch_unexpected_response' });
    expect(fakeBadDoc.requests.some((r) => r.url.includes('Other'))).toBe(false);

    // Traversal in invoice.id (also covers paidInvoice.id probe)
    const exportedBadInvoice = syntheticExport();
    exportedBadInvoice.resources.invoices[0] = { ...(exportedBadInvoice.resources.invoices[0] as Record<string, unknown>), id: '../evil', status: '1000' };
    const fakeBadInvoice = fakeSevdeskFetch({ token: TOKEN, exported: exportedBadInvoice });
    await expect(fetchExport(options(fakeBadInvoice))).rejects.toMatchObject({ code: 'import_fetch_unexpected_response' });
    expect(fakeBadInvoice.requests.some((r) => r.url.includes('getIsPartiallyPaid'))).toBe(false);
    expect(await exists(join(work, 'invoice-../evil.pdf'))).toBe(false);

    // Injection in invoice.id with non-1000 status (reaches #exportFiles)
    const exportedBadInvoicePdf = syntheticExport();
    exportedBadInvoicePdf.resources.invoices[0] = { ...(exportedBadInvoicePdf.resources.invoices[0] as Record<string, unknown>), id: '1?x=1', status: '200' };
    const fakeBadInvoicePdf = fakeSevdeskFetch({ token: TOKEN, exported: exportedBadInvoicePdf });
    await expect(fetchExport(options(fakeBadInvoicePdf))).rejects.toMatchObject({ code: 'import_fetch_unexpected_response' });
    expect(fakeBadInvoicePdf.requests.some((r) => r.url.includes('getPdf'))).toBe(false);
  });
});

describe('the command line and the module', () => {
  const scriptPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../../scripts/sevdesk-export.mjs');

  it('the script writes its manifest with the functions of the module (one implementation)', async () => {
    const script = (await import(/* @vite-ignore */ pathToFileURL(scriptPath).href)) as { buildManifest: typeof buildManifest; serializeManifest: typeof serializeManifest };
    // the script imports the built module (dist), the test the source: same input, same bytes
    const input = { scriptVersion: '1', createdAt: '2026-11-29T10:00:00.000Z', files: [{ path: 'b.json', size: 1, sha256: 'a'.repeat(64), fetchedAt: '2026-11-29T10:00:00.000Z', requestPath: '/api/v1/B' }, { path: 'a.json', size: 2, sha256: 'b'.repeat(64), fetchedAt: '2026-11-29T10:00:00.000Z', requestPath: null }] };
    expect(script.serializeManifest(script.buildManifest(input))).toBe(serializeManifest(buildManifest(input)));
  });

  it('the manifest of the module is what the verifier reads, in the order it requires', () => {
    const manifest = buildManifest({
      scriptVersion: '1',
      createdAt: '2026-11-29T10:00:00.000Z',
      files: [
        { path: 'summary.json', size: 2, sha256: 'b'.repeat(64), fetchedAt: '2026-11-29T10:00:02.000Z', requestPath: null },
        { path: 'files/voucher-1.pdf', size: 5, sha256: 'a'.repeat(64), fetchedAt: '2026-11-29T10:00:01.000Z', requestPath: '/api/v1/Document/9/download' },
      ],
    });
    expect(manifest.files.map((file) => file.path)).toEqual(['files/voucher-1.pdf', 'summary.json']);
    expect(serializeManifest(manifest).endsWith('\n')).toBe(true);
  });
});
