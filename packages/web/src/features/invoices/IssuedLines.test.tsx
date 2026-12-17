import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../../i18n';
import { IssuedLines } from './IssuedLines';
import type { DocLine } from './model';

const line = (position: number, over: Partial<DocLine> = {}): DocLine =>
  ({ position, name: `Leistung ${position}`, description: null, quantity: '2', unit: 'hour', unitPrice: 100_00, discountBp: null, discountAmount: null, rateBp: 2000, net: 200_00, tax: 40_00, gross: 240_00, ...over }) as DocLine;

const show = (lines: DocLine[], priceMode: 'net' | 'gross' = 'net') =>
  render(
    <I18nProvider initialLocale="de-AT">
      <IssuedLines doc={{ lines, priceMode, currency: 'EUR' }} />
    </I18nProvider>,
  );
const heads = (): string[] => screen.getAllByRole('columnheader').map((head) => head.textContent ?? '');

describe('the lines of an issued document', () => {
  it('shows quantity with its unit, unit price and total price, and no tax column', () => {
    show([line(1)]);
    expect(heads()).toEqual(['Pos.', 'Bezeichnung', 'Menge', 'Einzelpreis netto', 'Gesamtpreis netto']);
    const cells = within(screen.getAllByRole('row')[1]!).getAllByRole('cell');
    expect(cells[1]).toHaveTextContent('2 Stunde');
    expect(cells[2]).toHaveTextContent('100,00');
    expect(cells[3]).toHaveTextContent('200,00');
    expect(screen.queryByText(/Steuersatz/u)).toBeNull();
  });

  it('shows gross prices as the document states them, the discount, and the rate of a line when there are several', () => {
    show([line(1, { discountBp: 1000 }), line(2, { rateBp: 1000 })], 'gross');
    expect(heads().slice(3)).toEqual(['Einzelpreis brutto', 'Gesamtpreis brutto']);
    const [, first, second] = screen.getAllByRole('row');
    expect(first).toHaveTextContent('240,00');
    expect(first).toHaveTextContent(/Rabatt 10/u);
    expect(first).toHaveTextContent(/Steuersatz 20/u);
    expect(second).toHaveTextContent(/Steuersatz 10/u);
  });
});
