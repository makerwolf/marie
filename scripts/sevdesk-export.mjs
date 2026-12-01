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
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The fetching and the seal live in @marie/import-sevdesk (packages/import-sevdesk/src/fetch-export.ts): the server uses the same code.
// This script needs the built package: `pnpm build` (or any `pnpm` script that runs `tsc -b`) first.
const FETCH_MODULE = new URL('../packages/import-sevdesk/dist/fetch-export.js', import.meta.url);
const { fetchExport, buildManifest, serializeManifest, FetchExportError } = await import(FETCH_MODULE.href).catch(() => {
  console.error('The package @marie/import-sevdesk is not built. Run `pnpm build` first.');
  process.exit(1);
});
export { buildManifest, serializeManifest };

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'private/sevdesk-export');
const ALL_FILES = process.argv.includes('--all-files');
const SCRIPT_VERSION = '1';

function loadToken() {
  const txt = readFileSync(resolve(ROOT, 'private/sevdesk.env'), 'utf8');
  const m = txt.match(/^\s*SEVDESK_API_TOKEN\s*=\s*(.+?)\s*$/m);
  if (!m) throw new Error('SEVDESK_API_TOKEN not found in private/sevdesk.env');
  return m[1].replace(/^["']|["']$/g, '');
}

const log = (...a) => console.log(...a);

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
const idSets = {}; // objectName -> Set(ids), for the reference check of the analysis
const resolver = (on) => idSets[on];

/** Called by the fetch for every resource: field statistics (structure only) for the summary. */
function analyzeResource({ objects, objectName }) {
  const analysis = analyze(objects, resolver);
  if (objectName) idSets[objectName] = new Set(objects.map((o) => String(o.id)));
  return analysis;
}

let summary = null;

async function main() {
  const token = loadToken();
  const result = await fetchExport({
    token,
    outDirectory: OUT,
    fetch: globalThis.fetch,
    allFiles: ALL_FILES,
    scriptVersion: SCRIPT_VERSION,
    failOnMissingEssential: false,
    analyze: analyzeResource,
    log
  });
  summary = result.summary;
  log(`\nmanifest.json written: ${result.manifest.files.length} files sealed.`);
  if (result.unlistedFiles > 0) log(`WARNING: ${result.unlistedFiles} files in the export directory were not written by this run; the import will refuse it. Export into an empty directory.`);
  printSummary();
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
  // only the code of a fetch error: its text never carries the request
  const failed = e instanceof FetchExportError ? e.code : e.message;
  console.error('FAILED:', failed);
  const partial = e instanceof FetchExportError && e.summary ? e.summary : { generatedAt: new Date().toISOString(), allFiles: ALL_FILES };
  partial.failed = failed;
  try { writeFileSync(resolve(OUT, 'summary.json'), JSON.stringify(partial, null, 2)); } catch {}
  process.exit(1);
});
