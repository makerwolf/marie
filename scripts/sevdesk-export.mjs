#!/usr/bin/env node
// Read-only export of a sevdesk account (HTTP GET only) for migration research.
// Usage: node scripts/sevdesk-export.mjs [--all-files]
//
// - Token is read from private/sevdesk.env (SEVDESK_API_TOKEN=...) and sent ONLY as the
//   Authorization header to https://my.sevdesk.de/api/v1. It is never printed or written.
// - Raw responses and files are written only under private/sevdesk-export/ (git-ignored).
// - Console output and summary.json contain STRUCTURE ONLY: counts, field names, types,
//   fill rates, distributions of whitelisted non-personal enum-like fields, date ranges, sizes.
// - manifest.json is written last and seals the export (docs/adr/0022, section 6): for every file written
//   its path, size, SHA-256, fetch time and API request path (never host, query or token). A run that
//   ends early writes no manifest, so an incomplete export never looks sealed.
// - Importing this file runs nothing: `buildManifest` is exported for tests; the export starts only when
//   the file is run as a script.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'private/sevdesk-export');
const BASE = 'https://my.sevdesk.de/api/v1';
const ALL_FILES = process.argv.includes('--all-files');
const DELAY_MS = 350;
const PAGE = 100;

function loadToken() {
  const txt = readFileSync(resolve(ROOT, 'private/sevdesk.env'), 'utf8');
  const m = txt.match(/^\s*SEVDESK_API_TOKEN\s*=\s*(.+?)\s*$/m);
  if (!m) throw new Error('SEVDESK_API_TOKEN not found in private/sevdesk.env');
  return m[1].replace(/^["']|["']$/g, '');
}
let TOKEN = null; // read when the export starts, never on import

const MANIFEST_VERSION = 1;
const SCRIPT_VERSION = '1';
const MANIFEST_NAME = 'manifest.json';
/** Every file written under OUT: path (relative, forward slashes) -> manifest entry. */
const written = new Map();

/** Same ordering the verifier requires: by UTF-16 code units, not by locale. */
const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/**
 * The manifest of an export. Pure: `files` is a list of {path, size, sha256, fetchedAt, requestPath}; they are
 * copied, sorted by path. `requestPath` is the API path only (no host, no query string), null where no request
 * made the file.
 */
export function buildManifest({ files, scriptVersion, createdAt }) {
  return {
    manifestVersion: MANIFEST_VERSION,
    sourceSystem: 'sevdesk',
    scriptVersion,
    createdAt,
    files: files
      .map((f) => ({ path: f.path, size: f.size, sha256: f.sha256, fetchedAt: f.fetchedAt, requestPath: f.requestPath }))
      .sort(byPath)
  };
}

/** The bytes of manifest.json for a manifest object. */
export function serializeManifest(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** Writes bytes under OUT and records them (hash of exactly the bytes written). */
function writeRecorded(relPath, bytes, requestPath) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  writeFileSync(resolve(OUT, relPath), buf);
  written.set(relPath, {
    path: relPath,
    size: buf.length,
    sha256: createHash('sha256').update(buf).digest('hex'),
    fetchedAt: new Date().toISOString(),
    requestPath
  });
}

/** API path of a request: the path of BASE plus `path`; no host, no query string. */
const apiPath = (path) => new URL(BASE).pathname + path;

function listFiles(dir, prefix = '') {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix + e.name;
    if (e.isDirectory()) out.push(...listFiles(resolve(dir, e.name), rel + '/'));
    else out.push(rel);
  }
  return out;
}

function writeManifest() {
  const manifest = buildManifest({ files: [...written.values()], scriptVersion: SCRIPT_VERSION, createdAt: new Date().toISOString() });
  writeFileSync(resolve(OUT, MANIFEST_NAME), serializeManifest(manifest));
  const unlisted = listFiles(OUT).filter((f) => f !== MANIFEST_NAME && !f.endsWith('.DS_Store') && !written.has(f)).length;
  log(`\nmanifest.json written: ${manifest.files.length} files sealed.`);
  if (unlisted > 0) log(`WARNING: ${unlisted} files in the export directory were not written by this run; the import will refuse it. Export into an empty directory.`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);
const requestLog = []; // method/host/status only
const rateHeaders = {};
let requestCount = 0;

/** The only network primitive: GET against my.sevdesk.de. Returns {status, json?, buf?, headers}. */
async function get(path, params = {}, { binary = false } = {}) {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
  if (url.host !== 'my.sevdesk.de') throw new Error('refusing foreign host');
  let backoff = 30000;
  for (let attempt = 0; attempt < 6; attempt++) {
    await sleep(DELAY_MS);
    requestCount++;
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: TOKEN,
        Accept: 'application/json',
        'User-Agent': 'MARIE read-only migration export'
      }
    });
    for (const [k, v] of res.headers) if (/ratelimit|retry-after|^x-rate/i.test(k)) rateHeaders[k] = v;
    requestLog.push(res.status);
    if (res.status === 429) {
      const ra = Number(res.headers.get('retry-after'));
      const wait = Number.isFinite(ra) && ra > 0 ? ra * 1000 : backoff;
      log(`  429 on ${path}; backing off ${Math.round(wait / 1000)}s (attempt ${attempt + 1})`);
      await sleep(wait);
      backoff *= 2;
      continue;
    }
    if (res.status >= 500 && attempt < 2) {
      await sleep(3000 * (attempt + 1));
      continue;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const out = { status: res.status, headers: res.headers, bytes: buf.length };
    if (binary) out.buf = buf;
    try {
      out.json = JSON.parse(buf.toString('utf8'));
    } catch {
      out.json = undefined;
    }
    return out;
  }
  throw new Error('still rate limited after retries on ' + path);
}

const save = (name, data, requestPath) => writeRecorded(name, JSON.stringify(data), requestPath === null ? null : apiPath(requestPath));

/** Page through a list endpoint. Returns {status, objects, total}. */
async function fetchAll(path, params = {}) {
  const objects = [];
  let total = null;
  let offset = 0;
  const seenFirst = new Set();
  for (let page = 0; page < 2000; page++) {
    const r = await get(path, { ...params, limit: PAGE, offset, countAll: 'true' });
    if (r.status !== 200) return { status: r.status, objects, total, errorKeys: r.json ? Object.keys(r.json) : [] };
    const j = r.json ?? {};
    if (page === 0 && j.total !== undefined) total = Number(j.total);
    const arr = Array.isArray(j.objects) ? j.objects : j.objects ? [j.objects] : [];
    if (arr.length && arr[0]?.id !== undefined) {
      if (seenFirst.has(arr[0].id)) break; // endpoint ignored offset
      seenFirst.add(arr[0].id);
    }
    objects.push(...arr);
    if (arr.length < PAGE) break;
    offset += PAGE;
  }
  return { status: 200, objects, total };
}

// ---------- structure-only analysis ----------
const ENUM_FIELDS = new Set([
  'status', 'invoiceType', 'voucherType', 'creditDebit', 'taxType', 'currency', 'taxRate', 'type',
  'orderType', 'version', 'showNet', 'sendType', 'net', 'isAsset', 'importType', 'defaultAccount',
  'main', 'booked', 'isEInvoice', 'mapAll', 'discount', 'taxText', 'objectName'
]);
const REF_ENUM_FIELDS = new Set([
  'taxRule', 'taxSet', 'accountDatev', 'accountingType', 'paymentMethod', 'category', 'costCentre',
  'unity', 'key', 'addressCountry', 'country', 'origin', 'checkAccount', 'sevClient', 'currency'
]);
const DATE_FIELDS = new Set([
  'invoiceDate', 'voucherDate', 'orderDate', 'entryDate', 'valueDate', 'create', 'update', 'payDate',
  'deliveryDate', 'sendDate', 'enshrined'
]);

function kind(v) {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'object') return 'object';
  if (typeof v === 'string') {
    if (/^-?\d+$/.test(v)) return 'int-string';
    if (/^-?\d+\.\d+$/.test(v)) return 'decimal-string';
    if (/^\d{4}-\d{2}-\d{2}T/.test(v)) return 'datetime-string';
    return 'string';
  }
  return typeof v;
}
const filled = (v) => !(v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0));

function analyze(records, resolver) {
  const n = records.length;
  const f = {};
  for (const rec of records) {
    for (const [k, v] of Object.entries(rec)) {
      const e = (f[k] ??= { filled: 0, types: {}, enums: {}, refs: {}, resolved: 0, refTotal: 0, min: null, max: null, keys: new Set() });
      if (filled(v)) e.filled++;
      const t = kind(v);
      e.types[t] = (e.types[t] ?? 0) + 1;
      if (t === 'object') {
        for (const kk of Object.keys(v)) e.keys.add(kk);
        if (v.objectName) {
          e.refs[v.objectName] = (e.refs[v.objectName] ?? 0) + 1;
          if (v.id !== undefined && resolver) {
            const known = resolver(v.objectName);
            if (known) {
              e.refTotal++;
              if (known.has(String(v.id))) e.resolved++;
            }
          }
          if (REF_ENUM_FIELDS.has(k) && v.id !== undefined) e.enums[`id:${v.id}`] = (e.enums[`id:${v.id}`] ?? 0) + 1;
        }
      } else if (ENUM_FIELDS.has(k) && filled(v) && String(v).length <= 40) {
        e.enums[String(v)] = (e.enums[String(v)] ?? 0) + 1;
      }
      if (DATE_FIELDS.has(k) && typeof v === 'string' && /^\d{4}-/.test(v)) {
        if (e.min === null || v < e.min) e.min = v;
        if (e.max === null || v > e.max) e.max = v;
      }
    }
  }
  const fields = {};
  for (const [k, e] of Object.entries(f)) {
    const o = { fill: n ? +(e.filled / n).toFixed(3) : 0, types: e.types };
    if (e.keys.size) o.objectKeys = [...e.keys].sort();
    if (Object.keys(e.refs).length) o.refObjectNames = e.refs;
    if (e.refTotal) o.refsResolvedInExport = `${e.resolved}/${e.refTotal}`;
    const en = Object.entries(e.enums);
    if (en.length) {
      o.distinctEnumValues = en.length;
      if (en.length <= 30) o.enum = Object.fromEntries(en.sort((a, b) => b[1] - a[1]));
    }
    if (e.min) o.dateRange = [e.min.slice(0, 10), e.max.slice(0, 10)];
    fields[k] = o;
  }
  return { fieldCount: Object.keys(fields).length, fields };
}

// ---------- run ----------
const summary = { generatedAt: new Date().toISOString(), allFiles: ALL_FILES, resources: {}, probes: {}, files: {}, notes: [] };
const idSets = {}; // objectName -> Set(ids)
const data = {}; // resource name -> objects (kept in memory for linking)
const resolver = (on) => idSets[on];

async function resource(name, path, params = {}, objectName = null) {
  const r = await fetchAll(path, params);
  const entry = { endpoint: path, params: Object.keys(params).length ? params : undefined, httpStatus: r.status };
  if (r.status === 200) {
    entry.count = r.objects.length;
    if (r.total !== null) entry.totalReportedByCountAll = r.total;
    save(`${name}.json`, { total: r.total, objects: r.objects }, path);
    data[name] = r.objects;
    if (objectName) idSets[objectName] = new Set(r.objects.map((o) => String(o.id)));
    Object.assign(entry, { analysis: analyze(r.objects, resolver) });
  } else {
    entry.errorResponseKeys = r.errorKeys;
  }
  summary.resources[name] = entry;
  log(`${name.padEnd(26)} GET ${path}  http=${r.status}  count=${entry.count ?? '-'}${r.total !== null ? ' total=' + r.total : ''}`);
  return r;
}

async function main() {
  TOKEN = loadToken();
  mkdirSync(resolve(OUT, 'files'), { recursive: true });
  rmSync(resolve(OUT, MANIFEST_NAME), { force: true }); // a manifest of an earlier run must not seal this one
  log(`sevdesk read-only export; all-files=${ALL_FILES}`);

  // system version + settings
  const v = await get('/Tools/bookkeepingSystemVersion');
  summary.bookkeepingSystemVersion = v.status === 200 ? v.json?.objects?.version ?? null : `http ${v.status}`;
  log('bookkeepingSystemVersion', v.status, summary.bookkeepingSystemVersion);

  // core resources (order matters for reference resolution; contacts first)
  await resource('contacts', '/Contact', { depth: 1, embed: 'category' }, 'Contact');
  await resource('contactAddresses', '/ContactAddress', {}, 'ContactAddress');
  await resource('communicationWays', '/CommunicationWay', {}, 'CommunicationWay');
  await resource('communicationWayKeys', '/CommunicationWayKey', {}, 'CommunicationWayKey');
  await resource('accountingContacts', '/AccountingContact', {}, 'AccountingContact');
  await resource('contactCustomFields', '/ContactCustomField', {}, 'ContactCustomField');
  await resource('contactCustomFieldSettings', '/ContactCustomFieldSetting', {}, 'ContactCustomFieldSetting');
  await resource('parts', '/Part', {}, 'Part');
  await resource('invoices', '/Invoice', {}, 'Invoice');
  await resource('orders', '/Order', {}, 'Order');
  await resource('creditNotes', '/CreditNote', {}, 'CreditNote');
  await resource('vouchers', '/Voucher', {}, 'Voucher');
  await resource('checkAccounts', '/CheckAccount', {}, 'CheckAccount');
  await resource('checkAccountTransactions', '/CheckAccountTransaction', {}, 'CheckAccountTransaction');
  await resource('privateTransactionRules', '/PrivateTransactionRule', {}, 'PrivateTransactionRule');
  await resource('tags', '/Tag', {}, 'Tag');
  await resource('tagRelations', '/TagRelation', {}, 'TagRelation');

  // positions: try unfiltered list; fall back to per-parent filter if the API refuses or returns less
  const posDefs = [
    ['invoicePositions', '/InvoicePos', 'invoices', 'invoice', 'Invoice'],
    ['orderPositions', '/OrderPos', 'orders', 'order', 'Order'],
    ['creditNotePositions', '/CreditNotePos', 'creditNotes', 'creditNote', 'CreditNote'],
    ['voucherPositions', '/VoucherPos', 'vouchers', 'voucher', 'Voucher']
  ];
  for (const [name, path, parentName, parentKey, parentObj] of posDefs) {
    const r = await resource(name, path, {}, null);
    const parents = data[parentName] ?? [];
    const havingParents = new Set((data[name] ?? []).map((p) => String(p[parentKey]?.id)));
    const missing = parents.filter((p) => !havingParents.has(String(p.id)));
    if (parents.length && (r.status !== 200 || missing.length > 0)) {
      log(`  ${name}: unfiltered list covers ${parents.length - missing.length}/${parents.length} parents; fetching rest per parent`);
      const extra = r.status === 200 ? [...data[name]] : [];
      for (const p of missing) {
        const rr = await fetchAll(path, { [`${parentKey}[id]`]: p.id, [`${parentKey}[objectName]`]: parentObj });
        if (rr.status === 200) extra.push(...rr.objects);
      }
      save(`${name}.json`, { total: extra.length, objects: extra }, path);
      data[name] = extra;
      summary.resources[name].count = extra.length;
      summary.resources[name].fallbackPerParentUsed = true;
      summary.resources[name].parentsWithoutPositionsAfterFallback = parents.filter(
        (p) => !extra.some((x) => String(x[parentKey]?.id) === String(p.id))
      ).length;
      summary.resources[name].analysis = analyze(extra, resolver);
    } else if (parents.length) {
      summary.resources[name].parentsWithoutPositions = missing.length;
    }
  }

  // booking accounts / tax rules via documented ReceiptGuidance (documented GET)
  await resource('receiptGuidanceAllAccounts', '/ReceiptGuidance/forAllAccounts', {}, null);

  // documented single GETs
  const nn = await get('/Contact/Factory/getNextCustomerNumber');
  summary.nextCustomerNumberEndpoint = { httpStatus: nn.status, responseKeys: nn.json ? Object.keys(nn.json) : [] };
  if (nn.status === 200) save('nextCustomerNumber.json', nn.json, '/Contact/Factory/getNextCustomerNumber');

  // UNDOCUMENTED collection GETs (not in openapi.yaml): probe once each, status only if refused
  const undocumented = [
    'CostCentre', 'Unity', 'AccountingType', 'AccountDatev', 'SevClient', 'Category', 'TaxSet', 'TaxRule',
    'PaymentMethod', 'Document', 'SevSequence', 'CheckAccountTransactionLog', 'Country', 'Currency'
  ];
  for (const ep of undocumented) {
    const r = await get(`/${ep}`, { limit: 1, countAll: 'true' });
    summary.probes[ep] = { httpStatus: r.status };
    if (r.status === 200) {
      const full = await resource(`undocumented_${ep}`, `/${ep}`, {}, ep);
      summary.probes[ep].count = full.objects.length;
      summary.resources[`undocumented_${ep}`].undocumentedEndpoint = true;
    } else {
      log(`probe /${ep}: http=${r.status}`);
    }
  }

  // probe: how is a document marked paid? Look at structure of one paid invoice (no values printed)
  const paidInv = (data.invoices ?? []).find((i) => String(i.status) === '1000');
  if (paidInv) {
    const r = await get(`/Invoice/${paidInv.id}/getIsPartiallyPaid`);
    summary.probes.invoiceGetIsPartiallyPaid = { httpStatus: r.status, responseKeys: r.json ? Object.keys(r.json) : [], objectsType: kind(r.json?.objects) };
  }
  const vProbe = await get('/Voucher', { limit: 1, embed: 'document' });
  summary.probes.voucherEmbedDocument = {
    httpStatus: vProbe.status,
    documentKeys: vProbe.json?.objects?.[0]?.document && typeof vProbe.json.objects[0].document === 'object' ? Object.keys(vProbe.json.objects[0].document).sort() : null
  };

  // ---------- files ----------
  await exportFiles();

  summary.http = { methodsUsed: ['GET'], hosts: ['my.sevdesk.de'], requestCount, statusCounts: requestLog.reduce((a, s) => ((a[s] = (a[s] ?? 0) + 1), a), {}), rateLimitHeadersSeen: rateHeaders };
  writeRecorded('summary.json', JSON.stringify(summary, null, 2), null);
  writeManifest();
  printSummary();
}

// ---------- files ----------
function sniff(buf) {
  const h = buf.slice(0, 8);
  if (h.slice(0, 4).toString() === '%PDF') return 'application/pdf';
  if (h[0] === 0x89 && h.slice(1, 4).toString() === 'PNG') return 'image/png';
  if (h[0] === 0xff && h[1] === 0xd8) return 'image/jpeg';
  if (h.slice(0, 3).toString() === 'GIF') return 'image/gif';
  if (h.slice(0, 2).toString() === 'PK') return 'application/zip-or-office';
  if (buf.slice(0, 5).toString() === '<?xml') return 'application/xml';
  return 'unknown';
}
const EXT = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'application/xml': 'xml', 'application/zip-or-office': 'zip' };

/** Voucher files: voucher.document.id -> UNDOCUMENTED GET /Document/{id}/download (JSON with base64 content). */
async function voucherFiles(list, label) {
  const st = { vouchersWithDocument: list.length, requested: list.length, ok: 0, failedStatuses: {}, emptyContent: 0, totalBytes: 0, minBytes: null, maxBytes: 0, sniffedTypes: {}, declaredMimeTypes: {}, responseShape: 'json{filename,mimetype,base64Encoded,content}' };
  for (const v of list) {
    const r = await get(`/Document/${v.document.id}/download`);
    const o = r.json?.objects;
    if (r.status === 200 && o?.content) {
      const buf = Buffer.from(o.content, o.base64Encoded === false ? 'utf8' : 'base64');
      const t = sniff(buf);
      writeRecorded(`files/voucher-${v.id}.${EXT[t] ?? 'bin'}`, buf, apiPath(`/Document/${v.document.id}/download`));
      st.ok++; st.totalBytes += buf.length; st.maxBytes = Math.max(st.maxBytes, buf.length);
      st.minBytes = st.minBytes === null ? buf.length : Math.min(st.minBytes, buf.length);
      st.sniffedTypes[t] = (st.sniffedTypes[t] ?? 0) + 1;
      const dm = String(o.mimetype ?? 'null'); st.declaredMimeTypes[dm] = (st.declaredMimeTypes[dm] ?? 0) + 1;
    } else if (r.status === 200) {
      st.emptyContent++;
    } else {
      st.failedStatuses[r.status] = (st.failedStatuses[r.status] ?? 0) + 1;
    }
  }
  return st;
}

async function exportFiles() {
  log('\n--- files ---');
  const f = summary.files;
  const withDoc = [...(data.vouchers ?? [])].filter((v) => v.document?.id).sort((a, b) => String(b.create).localeCompare(String(a.create)));
  const pick = ALL_FILES ? withDoc : withDoc.slice(0, 5);
  f.vouchers = { totalVouchers: (data.vouchers ?? []).length, vouchersWithDocumentRef: withDoc.length, ...(await voucherFiles(pick, 'voucher')) };
  log('voucher files', JSON.stringify(f.vouchers));

  // PDFs of invoices / orders / credit notes (non-draft only; preventSendBy so nothing is marked as sent)
  const pdfKinds = [
    ['invoice', 'invoices', '/Invoice', 3],
    ['order', 'orders', '/Order', 0],
    ['creditNote', 'creditNotes', '/CreditNote', 0]
  ];
  for (const [label, res, path, sample] of pdfKinds) {
    if (!ALL_FILES && sample === 0) continue;
    const list = [...(data[res] ?? [])]
      .filter((x) => Number(x.status) >= 200)
      .sort((a, b) => String(b.create).localeCompare(String(a.create)));
    const pick = ALL_FILES ? list : list.slice(0, sample);
    const st = { eligibleNonDraft: list.length, requested: pick.length, ok: 0, failedStatuses: {}, totalBytes: 0, mimeTypes: {}, pdfMagicOk: 0 };
    for (const d of pick) {
      const r = await get(`${path}/${d.id}/getPdf`, { preventSendBy: 'true' });
      const o = r.json?.objects;
      if (r.status === 200 && o?.content) {
        const buf = Buffer.from(o.content, o.base64encoded === false ? 'utf8' : 'base64');
        writeRecorded(`files/${label}-${d.id}.pdf`, buf, apiPath(`${path}/${d.id}/getPdf`));
        st.ok++; st.totalBytes += buf.length;
        const mt = String(o.mimetype ?? o.mimeType ?? 'unknown'); st.mimeTypes[mt] = (st.mimeTypes[mt] ?? 0) + 1;
        if (buf.slice(0, 4).toString() === '%PDF') st.pdfMagicOk++;
      } else {
        st.failedStatuses[r.status] = (st.failedStatuses[r.status] ?? 0) + 1;
      }
    }
    f[`${label}Pdfs`] = st;
    log(`${label} pdfs`, JSON.stringify(st));
  }
}

function printSummary() {
  log('\n================ SUMMARY (structure only) ================');
  log('bookkeepingSystemVersion:', summary.bookkeepingSystemVersion);
  for (const [name, e] of Object.entries(summary.resources)) {
    log(`\n## ${name}  ${e.endpoint}  http=${e.httpStatus}  count=${e.count ?? '-'}${e.totalReportedByCountAll !== undefined ? ' total=' + e.totalReportedByCountAll : ''}${e.fallbackPerParentUsed ? ' [per-parent fallback]' : ''}`);
    if (!e.analysis) continue;
    for (const [k, o] of Object.entries(e.analysis.fields)) {
      const types = Object.entries(o.types).map(([t, c]) => `${t}${c}`).join('/');
      let line = `   ${k}: fill=${o.fill} types=${types}`;
      if (o.refObjectNames) line += ` ref=${JSON.stringify(o.refObjectNames)}`;
      if (o.refsResolvedInExport) line += ` resolved=${o.refsResolvedInExport}`;
      if (o.enum) line += ` enum=${JSON.stringify(o.enum)}`;
      else if (o.distinctEnumValues) line += ` distinct=${o.distinctEnumValues}`;
      if (o.dateRange) line += ` dates=${o.dateRange.join('..')}`;
      log(line);
    }
  }
  log('\n## probes');
  log(JSON.stringify(summary.probes));
  log('\n## files');
  log(JSON.stringify(summary.files, null, 1));
  log('\n## http');
  log(JSON.stringify(summary.http));
}

// An export that ends early writes summary.json (with the failure) but no manifest: it must not look sealed.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch((e) => {
  console.error('FAILED:', e.message);
  summary.failed = e.message;
  summary.http = { methodsUsed: ['GET'], hosts: ['my.sevdesk.de'], requestCount, statusCounts: requestLog.reduce((a, s) => ((a[s] = (a[s] ?? 0) + 1), a), {}) };
  try { writeFileSync(resolve(OUT, 'summary.json'), JSON.stringify(summary, null, 2)); } catch {}
  process.exit(1);
});
