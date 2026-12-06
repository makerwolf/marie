/**
 * Renders the sample invoices and checks them with the Mustang validator
 * (PDF/A-3 through veraPDF, XML against the EN 16931 rules).
 *
 * Needs Java and the Mustang CLI jar in `.tools/` at the repository root; see
 * docs/spikes/0001-hybrid-invoice.md. Not part of `pnpm check`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { labelsDeAt, samples } from '../samples/invoices.js';
import type { Invoice } from '../src/index.js';
import { renderHybridInvoice, renderInvoicePdf, writeCii } from '../src/index.js';
import { longInvoice, toPrintable } from '../samples/printable.js';
import { advanceDated, advanceNoTime, advancePrintable, finalCovered, finalLong, finalPrintable, finalTwoAdvances } from '../samples/advance-final.js';
import type { PrintableInvoice } from '../src/index.js';
import { discountAmountGrossMode, discountCancellation, discountPercentTwoRates, discountPrintable } from '../samples/discount.js';

const root = join(import.meta.dirname, '..', '..', '..', '..');
// MARIE_TOOLS_DIR points at a directory with the Mustang CLI jar (default: .tools at the repository root).
const tools = process.env['MARIE_TOOLS_DIR'] ?? join(root, '.tools');
const jar = existsSync(tools) ? readdirSync(tools).find((name) => /^Mustang-CLI-.*\.jar$/.test(name)) : undefined;
if (jar === undefined) {
  console.error(`No Mustang-CLI jar found in ${tools}.`);
  process.exit(2);
}

const out = process.env['MARIE_VALIDATE_OUT'] ?? join(tools, 'out');
mkdirSync(out, { recursive: true });

// The spike's plain layout, and the invoice layout of the product (window envelope, page breaks, footer) for the same data.
// Advance and final invoices (ADR-0023): the page of the product only.
const advanceFinalCases: Array<[string, Invoice, PrintableInvoice]> = [
  ['advance-dated', advanceDated, advancePrintable(advanceDated, 'dated')],
  ['advance-no-time', advanceNoTime, advancePrintable(advanceNoTime, 'none_agreed')],
  ['final-two-advances', finalTwoAdvances.invoice, finalPrintable(finalTwoAdvances)],
  ['final-covered', finalCovered.invoice, finalPrintable(finalCovered, { locale: 'en' })],
  ['final-long', finalLong().invoice, finalPrintable(finalLong(), { lines: finalLong().lines })],
];

// A discount on the whole document (ADR-0037): BG-20 per rate, a percentage and an amount, and the credit note of the first.
const discountCases: Array<[string, Invoice, PrintableInvoice]> = [
  ['discount-percent-two-rates', discountPercentTwoRates, discountPrintable(discountPercentTwoRates, { percentBp: 1000 })],
  ['discount-amount-gross-mode', discountAmountGrossMode, discountPrintable(discountAmountGrossMode, { locale: 'en' })],
  ['discount-cancellation', discountCancellation, discountPrintable(discountCancellation, { percentBp: 1000 })],
];

const cases: Array<[string, Invoice, 'spike' | 'layout' | PrintableInvoice]> = [
  ...Object.entries(samples).map(([name, invoice]): [string, Invoice, 'spike' | 'layout'] => [name, invoice, 'spike']),
  ...Object.entries(samples).map(([name, invoice]): [string, Invoice, 'spike' | 'layout'] => [`layout-${name}`, invoice, 'layout']),
  ['layout-long', longInvoice(64), 'layout'],
];

let failed = false;
for (const [name, invoice, kind] of [...cases, ...advanceFinalCases, ...discountCases]) {
  const pdfPath = join(out, `${name}.pdf`);
  const xmlPath = join(out, `${name}.xml`);
  writeFileSync(xmlPath, writeCii(invoice));
  const createdAt = new Date('2026-11-25T12:00:00Z');
  writeFileSync(
    pdfPath,
    kind === 'spike'
      ? await renderHybridInvoice(invoice, { labels: labelsDeAt, createdAt, producer: 'MARIE (spike)' })
      : await renderInvoicePdf(typeof kind === 'string' ? toPrintable(invoice) : kind, { createdAt, producer: 'MARIE', embeddedXml: writeCii(invoice) }),
  );

  let report: string;
  try {
    report = execFileSync('java', ['-jar', join(tools, jar), '--action', 'validate', '--source', pdfPath, '--disable-file-logging'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    report = String((error as { stdout?: string }).stdout ?? error);
  }
  writeFileSync(join(out, `${name}.report.xml`), report);

  const valid = /<summary status="valid"\s*\/>\s*<\/validation>/.test(report);
  failed ||= !valid;
  console.log(`${valid ? 'valid  ' : 'INVALID'} ${name}`);
  if (!valid) {
    for (const match of report.matchAll(/<(error|exception)[^>]*>([\s\S]*?)<\/\1>/g)) {
      console.log(`  ${match[0].replace(/\s+/g, ' ').slice(0, 400)}`);
    }
  }
}
process.exit(failed ? 1 : 0);
