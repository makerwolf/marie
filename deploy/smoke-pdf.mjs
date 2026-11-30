// Run inside the image by smoke-test.sh: renders the made-up sample invoices of packages/einvoice with the
// fonts and libraries the image ships.
import { renderHybridInvoice } from '/app/packages/einvoice/dist/src/index.js';
import * as samples from '/tmp/samples.ts';

const invoice = Object.values(samples).flat().find((value) => value && typeof value === 'object' && 'lines' in value);
if (!invoice) throw new Error('no sample invoice found');
const bytes = await renderHybridInvoice(invoice, { labels: samples.labelsDeAt, createdAt: new Date(0), producer: 'MARIE smoke test' });
if (Buffer.from(bytes.slice(0, 5)).toString() !== '%PDF-') throw new Error('not a PDF');
console.log(`pdf ok, ${bytes.length} bytes`);
