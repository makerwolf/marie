import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderIn } from '../../test/render';
import { FxBlock } from './FxBlock';

const receipt = {
  currency: 'USD',
  grossTotal: 10_850,
  fx: { vatRate: '1.08000000', vatRateDate: '2026-03-10', vatRateSource: 'ecb' as const, paidBase: 10_000 },
};

describe('FxBlock', () => {
  it('shows the document total, the rate with day and source, the amount paid and the derived rate', () => {
    renderIn(<FxBlock receipt={receipt} baseCurrency="EUR" />);
    expect(screen.getByTestId('fx-document')).toHaveTextContent('108,50');
    expect(screen.getByTestId('fx-vat-rate')).toHaveTextContent('1 EUR = 1,0800 USD');
    expect(screen.getByTestId('fx-vat-rate')).toHaveTextContent('EZB-Referenzkurs');
    expect(screen.getByTestId('fx-paid')).toHaveTextContent('100,00');
    expect(screen.getByTestId('fx-implied-rate')).toHaveTextContent('1 EUR = 1,0850 USD');
    expect(screen.getByText(/Darum weichen die beiden Beträge in EUR voneinander ab/u)).toBeInTheDocument();
  });

  it('names a rate typed by hand, in English too', () => {
    renderIn(<FxBlock receipt={{ ...receipt, fx: { ...receipt.fx, vatRateSource: 'manual' } }} baseCurrency="EUR" />, { locale: 'en' });
    expect(screen.getByTestId('fx-vat-rate')).toHaveTextContent('entered by hand');
    expect(screen.getByTestId('fx-vat-rate')).toHaveTextContent('1 EUR = 1.0800 USD');
  });

  it('shows nothing for a receipt without a conversion', () => {
    renderIn(<FxBlock receipt={{ ...receipt, fx: null }} baseCurrency="EUR" />);
    expect(screen.queryByTestId('fx-block')).not.toBeInTheDocument();
  });
});
