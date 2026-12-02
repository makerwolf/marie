import { describe, expect, it } from 'vitest';
import { renderTablePdf, type TablePdfInput } from './table-pdf.js';

const pages = (bytes: Uint8Array): number => Number(/\/Count (\d+)/.exec(Buffer.from(bytes).toString('latin1'))?.[1] ?? 0);

const input = (rowCount: number): TablePdfInput => ({
  language: 'de-AT',
  title: 'Anlageverzeichnis 2026',
  subtitle: 'Muster · Erstellt am 02.12.2026',
  pageLabel: 'Seite',
  columns: [
    { header: 'Bezeichnung', align: 'left', weight: 3 },
    { header: 'Betrag', align: 'right', weight: 1 },
  ],
  rows: Array.from({ length: rowCount }, (_, index) => [`Anlage ${index + 1} mit einer langen Bezeichnung `.repeat(3), '1.234,56']),
  totals: ['Summe', '9,99'],
  footnotes: ['Geplante AfA ist noch nicht gebucht.'],
  createdAt: new Date('2026-12-02T10:00:00Z'),
  author: 'Muster',
  producer: 'MARIE',
});

describe('renderTablePdf', () => {
  it('renders one landscape A4 page for a few rows', async () => {
    const bytes = await renderTablePdf(input(3));
    const text = Buffer.from(bytes).toString('latin1');
    expect(text.startsWith('%PDF-')).toBe(true);
    expect(text).toContain('/MediaBox [0 0 841.89 595.28]');
    expect(pages(bytes)).toBe(1);
  });

  it('breaks many rows over several pages', async () => {
    expect(pages(await renderTablePdf(input(80)))).toBeGreaterThan(2);
  });

  it('cuts a row that is taller than a page instead of running over the edge', async () => {
    const tall: TablePdfInput = { ...input(0), rows: [['Sehr lange Bezeichnung '.repeat(1500), '1,00'], ['Danach', '2,00']] };
    expect(pages(await renderTablePdf(tall))).toBe(2);
  });

  it('is reproducible', async () => {
    const a = await renderTablePdf(input(5));
    const b = await renderTablePdf(input(5));
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });
});
