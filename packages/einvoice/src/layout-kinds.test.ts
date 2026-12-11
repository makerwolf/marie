/** Deviations per document kind (ADR-0050 slice 5): the effective layout, the check and the renderer. */
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { printLabelsDe } from '../samples/printable.js';
import { DOCUMENT_KINDS, MARIE_STANDARD_LAYOUT, checkLayout, documentKindOf, layoutForKind, layoutSampleInvoice, renderInvoicePdf, type DocumentKind, type DocumentLayoutV1, type LayoutSampleId } from './index.js';

const seller = { name: 'Beispiel Atelier e.U.', addressLines: ['Atelierweg 3', '1020 Wien'], vatId: 'ATU12345678', email: 'office@example.invalid', bank: { iban: 'AT611904300234573201', bic: 'BKAUATWW' } };
const SLIM: DocumentLayoutV1['table'] = { columns: ['description', 'quantity', 'unitPrice', 'vatRate', 'amount'] };
const withEstimateDeviation: DocumentLayoutV1 = { ...MARIE_STANDARD_LAYOUT, deviations: { estimate: { table: SLIM } } };
const sample = (id: LayoutSampleId, documentKind?: DocumentKind) =>
  layoutSampleInvoice({ sample: id, language: 'de-AT', seller, labels: printLabelsDe, rateBp: 2000, today: '2026-12-11', ...(documentKind !== undefined && { documentKind }) });
const render = (printable: ReturnType<typeof sample>, layout: DocumentLayoutV1 | undefined) =>
  renderInvoicePdf(printable, { createdAt: new Date('2026-12-11T12:00:00Z'), producer: 'MARIE kinds test', ...(layout !== undefined && { layout }) });
async function text(bytes: Uint8Array): Promise<string> {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0, useSystemFonts: false, disableFontFace: true });
  const pdf = await task.promise;
  let out = '';
  for (let number = 1; number <= pdf.numPages; number += 1) {
    const content = await (await pdf.getPage(number)).getTextContent();
    out += content.items.map((item) => ('str' in item ? item.str : '')).join(' ');
  }
  await task.destroy();
  return out;
}
const context = { requiredSellerStatements: ['name', 'address', 'vatId'] as const, hasLogo: true };
const codes = (layout: unknown): string[] => checkLayout(layout, { ...context, requiredSellerStatements: [...context.requiredSellerStatements] }).map((problem) => `${problem.code}:${problem.path}${problem.subject === undefined ? '' : `:${problem.subject}`}`);

describe('layoutForKind', () => {
  it('lays the deviation of a kind over the base and leaves other kinds alone', () => {
    expect(layoutForKind(withEstimateDeviation, 'estimate').table.columns).toEqual(SLIM.columns);
    expect(layoutForKind(withEstimateDeviation, 'estimate').deviations).toBeUndefined();
    expect(layoutForKind(withEstimateDeviation, 'invoice').table.columns).toEqual(MARIE_STANDARD_LAYOUT.table.columns);
    expect(layoutForKind(MARIE_STANDARD_LAYOUT, 'estimate')).toBe(MARIE_STANDARD_LAYOUT);
  });

  it('names the kind of a printable', () => {
    expect(DOCUMENT_KINDS).toEqual(['invoice', 'estimate', 'cancellation', 'advance', 'final']);
    expect(DOCUMENT_KINDS.map((kind) => documentKindOf(sample('short', kind)))).toEqual([...DOCUMENT_KINDS]);
    expect(documentKindOf(sample('discount_advance'))).toBe('invoice');
  });
});

describe('the renderer', () => {
  it('draws the columns of the deviation on an estimate and the base columns on an invoice', async () => {
    const estimate = await text(await render(sample('estimate'), withEstimateDeviation));
    expect(estimate).not.toContain('Pos.');
    expect(estimate).not.toContain('Einheit');
    const invoice = await text(await render(sample('short'), withEstimateDeviation));
    expect(invoice).toContain('Pos.');
    expect(invoice).toContain('Einheit');
  });

  it('gives the same bytes with and without an empty deviation, and for a kind without one', async () => {
    const base = await render(sample('short'), MARIE_STANDARD_LAYOUT);
    expect(await render(sample('short'), { ...MARIE_STANDARD_LAYOUT, deviations: {} })).toEqual(base);
    expect(await render(sample('short'), withEstimateDeviation)).toEqual(base);
  });

  it('applies the deviation of each kind on a sample drawn as that kind', async () => {
    for (const kind of DOCUMENT_KINDS) {
      const layout: DocumentLayoutV1 = { ...MARIE_STANDARD_LAYOUT, deviations: { [kind]: { table: SLIM } } };
      const out = await text(await render(sample('short', kind), layout));
      expect(out, kind).not.toContain('Einheit');
      const other = await text(await render(sample('short', kind), MARIE_STANDARD_LAYOUT));
      expect(other, kind).toContain('Einheit');
    }
  });
});

describe('checkLayout of deviations', () => {
  it('accepts a valid deviation', () => {
    expect(codes(withEstimateDeviation)).toEqual([]);
  });

  it('judges a deviation by the column rules, with its own path', () => {
    const bad = { ...MARIE_STANDARD_LAYOUT, deviations: { estimate: { table: { columns: ['description', 'quantity', 'quantity', 'unitPrice', 'amount', 'bogus'] } } } };
    expect(codes(bad)).toEqual(['column_twice:deviations.estimate.table.columns.2:quantity', 'unknown_value:deviations.estimate.table.columns.5', 'column_missing:deviations.estimate.table.columns:vatRate']);
  });

  it('refuses an unknown kind and a deviation that is no object', () => {
    expect(codes({ ...MARIE_STANDARD_LAYOUT, deviations: { receipt: { table: SLIM } } })).toEqual(['unknown_value:deviations.receipt']);
    expect(codes({ ...MARIE_STANDARD_LAYOUT, deviations: [] })).toEqual(['unknown_value:deviations']);
    expect(codes({ ...MARIE_STANDARD_LAYOUT, deviations: { final: 3 } })).toEqual(['unknown_value:deviations.final']);
    expect(codes({ ...MARIE_STANDARD_LAYOUT, deviations: { final: { table: {} } } })).toEqual(['unknown_value:deviations.final.table.columns']);
  });
});
