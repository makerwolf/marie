import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { renderIn } from '../../test/render';
import { AmountBlock } from './AmountBlock';
import type { AssetRules } from './AssetFields';
import { emptyLine, type Derived, type LineForm, type OverrideForm } from './reviewForm';
import type { TaxCodeInfo } from './taxCodes';

const CODES: TaxCodeInfo[] = [
  { key: 'AT:vat.standard', direction: 'input', category: 'taxable', rateBp: 2000, inputDeductible: true, validFrom: '2026-01-01', validUntil: null, labels: { 'de-AT': '20 % Normalsteuersatz', en: '20% standard rate' } },
];
const RULES: AssetRules = { lowValueLimit: 100_000, lowValueCitation: '§ 13 EStG', lowValueCategoryKey: 'AT:ea.low_value_assets', neverAssetCategoryKeys: [], mayDeductInputVat: true, halfYear: { fullYearUpToMonth: 6, fullYearUpToDay: 30, citation: '§ 7 Abs 2 EStG' }, classes: [] };

/** The server's answer for a line typed as a gross amount at 20 %. */
function derive(lines: readonly LineForm[]): Derived {
  const results = lines.map((line) => {
    const gross = Math.round(Number(line.amount.replace('.', '').replace(',', '.')) * 100);
    if (line.amount.trim() === '' || Number.isNaN(gross)) return { blank: true, complete: false, errors: {}, rateBp: null, net: null, tax: null, gross: null, snappedFromBp: null, derived: [], codeRateBp: null };
    const net = Math.round(gross / 1.2);
    return { blank: false, complete: true, errors: {}, rateBp: 2000, net, tax: gross - net, gross, snappedFromBp: null, derived: ['net' as const], codeRateBp: 2000 };
  });
  return { lines: results, sums: null, totals: null, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true };
}

function Harness({ initial = [emptyLine({ amount: '120,00', taxCodeKey: 'AT:vat.standard' })], privateShare = true, disabled = false, descriptions = false, errors = {} }: { initial?: LineForm[]; privateShare?: boolean; disabled?: boolean; descriptions?: boolean; errors?: Record<string, string> }) {
  const [lines, setLines] = useState<readonly LineForm[]>(initial);
  const [override, setOverride] = useState<OverrideForm>({ open: false, net: '', tax: '', gross: '' });
  return (
    <AmountBlock
      lines={lines}
      onLines={setLines}
      override={override}
      onOverride={setOverride}
      derived={derive(lines)}
      pending={false}
      accounts={[]}
      taxCodes={CODES}
      currency="EUR"
      disabled={disabled}
      showMissing={false}
      errors={errors}
      warnings={{}}
      privateShare={privateShare}
      descriptions={descriptions}
      assets={{ rules: RULES, baseCurrency: 'EUR', creditNote: false, defaultInServiceDate: '15.03.2026' }}
    />
  );
}

const line = () => within(screen.getAllByTestId('amount-line')[0] as HTMLElement);
const toggle = () => line().getByRole('checkbox', { name: 'Privatanteil' });

describe('the private share of a line', () => {
  it('is off by default and shows no fields until it is switched on, by keyboard too', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    expect(toggle()).not.toBeChecked();
    expect(line().queryByLabelText('Privatanteil in Prozent')).not.toBeInTheDocument();
    toggle().focus();
    await user.keyboard(' ');
    expect(toggle()).toBeChecked();
    expect(line().getByLabelText('Privatanteil in Prozent')).toBeInTheDocument();
    expect(line().getByLabelText('Wie ermittelt?')).toBeInTheDocument();
    expect(line().queryByTestId('private-share-effect')).not.toBeInTheDocument();
  });

  it('shows the effect in plain figures once a percentage is typed: business net and tax, private gross', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    await user.click(toggle());
    await user.type(line().getByLabelText('Privatanteil in Prozent'), '20');
    const effect = line().getByTestId('private-share-effect');
    expect(effect).toHaveTextContent(/Betrieblich: netto 80,00\s€, Vorsteuer 16,00\s€/u);
    expect(effect).toHaveTextContent(/Privat: 24,00\s€ \(brutto, ohne Vorsteuer\)/u);
  });

  it('rounds the business net and tax each half up, and the private part is the rest', async () => {
    const user = userEvent.setup();
    // gross 1,26: net 1,05 tax 0,21 (the test server), 33 % private: business 0,70 and 0,14, private 0,42
    renderIn(<Harness initial={[emptyLine({ amount: '1,26', taxCodeKey: 'AT:vat.standard' })]} />);
    await user.click(toggle());
    await user.type(line().getByLabelText('Privatanteil in Prozent'), '33');
    const effect = line().getByTestId('private-share-effect');
    expect(effect).toHaveTextContent(/netto 0,70\s€, Vorsteuer 0,14\s€/u);
    expect(effect).toHaveTextContent(/Privat: 0,42\s€/u);
  });

  it('says at 100 percent that nothing is business and the category may stay empty', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    await user.click(toggle());
    await user.type(line().getByLabelText('Privatanteil in Prozent'), '100');
    expect(line().getByTestId('private-share-effect')).toHaveTextContent('Betrieblich: nichts, auch keine Vorsteuer');
    expect(line().getByTestId('private-share-effect')).toHaveTextContent('Privat: 120,00');
    expect(line().getByText('Die Kategorie darf leer bleiben.')).toBeInTheDocument();
  });

  it('names a percentage it cannot read or that is out of range', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    await user.click(toggle());
    const field = line().getByLabelText('Privatanteil in Prozent');
    await user.type(field, 'viel');
    expect(line().getByText('Bitte geben Sie eine Zahl an, zum Beispiel 20 oder 12,5.')).toBeInTheDocument();
    await user.clear(field);
    await user.type(field, '120');
    expect(line().getByText('Der Privatanteil muss größer als 0 und höchstens 100 Prozent sein.')).toBeInTheDocument();
    expect(line().queryByTestId('private-share-effect')).not.toBeInTheDocument();
  });

  it('cannot be switched on while the line is an asset, and says why', () => {
    const asset = { designation: 'Kamera', assetClass: null, inServiceDate: '01.03.2026', life: '3', supplierAddress: '' };
    renderIn(<Harness initial={[emptyLine({ amount: '120,00', asset })]} />);
    expect(toggle()).toBeDisabled();
    expect(line().getByText(/Nicht möglich, solange die Zeile als Anlage aktiviert wird/u)).toBeInTheDocument();
  });

  it('keeps the asset choice off while the line has a private share, and says why', async () => {
    const user = userEvent.setup();
    renderIn(<Harness initial={[emptyLine({ amount: '1.500,00', taxCodeKey: 'AT:vat.standard' })]} />);
    await user.click(toggle());
    expect(line().getByRole('checkbox', { name: 'Als Anlage aktivieren' })).toBeDisabled();
    expect(line().getByText(/Nicht möglich, solange die Zeile einen Privatanteil hat/u)).toBeInTheDocument();
    await user.click(toggle());
    expect(line().getByRole('checkbox', { name: 'Als Anlage aktivieren' })).toBeEnabled();
  });

  it('splits a private part off a line: two lines, the new one wholly private, without a category field', async () => {
    const user = userEvent.setup();
    renderIn(<Harness descriptions initial={[emptyLine({ amount: '76,77', taxCodeKey: 'AT:vat.standard' })]} />);
    await user.click(line().getByRole('button', { name: 'Privaten Teil abspalten' }));
    const field = line().getByLabelText('Betrag (brutto)');
    expect(field).toHaveFocus();
    await user.type(field, '80{Enter}');
    expect(line().getByRole('alert')).toHaveTextContent('Ganz privat');
    await user.clear(field);
    await user.type(field, '1,50{Enter}');
    const [first, second] = screen.getAllByTestId('amount-line').map((element) => within(element));
    expect(first?.getByLabelText('Betrag laut Beleg')).toHaveValue('75,27');
    expect(second?.getByLabelText('Betrag laut Beleg')).toHaveValue('1,50');
    expect(second?.getByLabelText('Privatanteil in Prozent')).toHaveValue('100');
    expect(second?.getByLabelText('Beschreibung (freiwillig)')).toHaveValue('Privat');
    expect(second?.getByLabelText('Beschreibung (freiwillig)')).toHaveFocus();
    expect(second?.getByText('Privat: keine Kategorie nötig')).toBeInTheDocument();
    expect(second?.queryByRole('button', { name: 'Privaten Teil abspalten' })).not.toBeInTheDocument();
    expect(first?.queryByText('Privat: keine Kategorie nötig')).not.toBeInTheDocument();
  });

  it('closes the split fields with Escape and gives the focus back', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    await user.click(line().getByRole('button', { name: 'Privaten Teil abspalten' }));
    await user.keyboard('{Escape}');
    expect(line().queryByLabelText('Betrag (brutto)')).not.toBeInTheDocument();
    expect(line().getByRole('button', { name: 'Privaten Teil abspalten' })).toHaveFocus();
  });

  it('sets the whole line private with "Ganz privat"', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    await user.click(toggle());
    await user.click(line().getByRole('button', { name: 'Ganz privat' }));
    expect(line().getByLabelText('Privatanteil in Prozent')).toHaveValue('100');
    expect(line().getByTestId('private-share-effect')).toHaveTextContent('Betrieblich: nichts');
    expect(line().queryByRole('button', { name: 'Ganz privat' })).not.toBeInTheDocument();
  });

  it('is not offered on an income receipt', () => {
    renderIn(<Harness privateShare={false} />);
    expect(screen.queryByRole('checkbox', { name: 'Privatanteil' })).not.toBeInTheDocument();
  });

  it('shows a refusal in words at the field', () => {
    renderIn(<Harness initial={[emptyLine({ amount: '120,00', privateShare: { percent: '20', note: '' } })]} errors={{ 'line.0.privateShare': 'Mit diesem Steuercode ist kein Privatanteil möglich.' }} />);
    expect(line().getByTestId('private-share-refusal')).toHaveTextContent('Mit diesem Steuercode ist kein Privatanteil möglich.');
  });

  it('shows a stored share as text on a receipt that cannot be changed, and nothing for a line without one', () => {
    const view = renderIn(<Harness disabled initial={[emptyLine({ amount: '120,00', privateShare: { percent: '20', note: 'geschätzt' } })]} />);
    expect(line().getByTestId('private-share-line')).toHaveTextContent('Privatanteil: 20 % · ermittelt: geschätzt');
    expect(line().queryByRole('checkbox', { name: 'Privatanteil' })).not.toBeInTheDocument();
    view.unmount();
    renderIn(<Harness disabled />);
    expect(screen.queryByTestId('private-share-line')).not.toBeInTheDocument();
  });
});
