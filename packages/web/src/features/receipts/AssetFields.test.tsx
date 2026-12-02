import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { renderIn } from '../../test/render';
import { AmountBlock } from './AmountBlock';
import { limitHint, type AssetRules } from './AssetFields';
import { emptyLine, type Derived, type LineForm, type OverrideForm } from './reviewForm';
import type { TaxCodeInfo } from './taxCodes';

const CODES: TaxCodeInfo[] = [
  { key: 'AT:vat.standard', direction: 'input', category: 'taxable', rateBp: 2000, inputDeductible: true, validFrom: '2026-01-01', validUntil: null, labels: { 'de-AT': '20 % Normalsteuersatz', en: '20% standard rate' } },
];
const RULES: AssetRules = {
  lowValueLimit: 100_000,
  lowValueCitation: '§ 13 EStG',
  lowValueCategoryKey: 'AT:ea.low_value_assets',
  halfYear: { fullYearUpToMonth: 6, fullYearUpToDay: 30, citation: '§ 7 Abs 2 EStG' },
  classes: [
    { key: 'AT:asset.computer', labels: { 'de-AT': 'Computer und Zubehör', en: 'Computer and accessories' }, proposedLifeYears: 3, minLifeYears: null, citation: null },
    { key: 'AT:asset.camera', labels: { 'de-AT': 'Kamera und Objektive', en: 'Camera and lenses' }, proposedLifeYears: 5, minLifeYears: null, citation: null },
    { key: 'AT:asset.passenger_car', labels: { 'de-AT': 'Pkw und Kombi', en: 'Passenger car' }, proposedLifeYears: 8, minLifeYears: 8, citation: '§ 8 Abs 6 Z 1 EStG' },
  ],
};

/** The server's answer for a line typed as a gross amount at 20 %, as the tests need it. */
function derive(lines: readonly LineForm[]): Derived {
  const results = lines.map((line) => {
    const gross = Math.round(Number(line.amount.replace('.', '').replace(',', '.')) * 100);
    if (line.amount.trim() === '' || Number.isNaN(gross)) return { blank: true, complete: false, errors: {}, rateBp: null, net: null, tax: null, gross: null, snappedFromBp: null, derived: [], codeRateBp: null };
    const net = Math.round(gross / 1.2);
    return { blank: false, complete: true, errors: {}, rateBp: 2000, net, tax: gross - net, gross, snappedFromBp: null, derived: ['net' as const], codeRateBp: 2000 };
  });
  return { lines: results, sums: null, totals: null, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true };
}

function Harness({ creditNote = false, assets = true, initial = [emptyLine()], onLines }: { creditNote?: boolean; assets?: boolean; initial?: LineForm[]; onLines?: (lines: readonly LineForm[]) => void }) {
  const [lines, setLines] = useState<readonly LineForm[]>(initial);
  const [override, setOverride] = useState<OverrideForm>({ open: false, net: '', tax: '', gross: '' });
  return (
    <AmountBlock
      lines={lines}
      onLines={(next) => {
        setLines(next);
        onLines?.(next);
      }}
      override={override}
      onOverride={setOverride}
      derived={derive(lines)}
      pending={false}
      accounts={[]}
      taxCodes={CODES}
      currency="EUR"
      disabled={false}
      showMissing={false}
      errors={{}}
      warnings={{}}
      assets={assets ? { rules: RULES, baseCurrency: 'EUR', creditNote, defaultInServiceDate: '15.03.2026' } : undefined}
    />
  );
}

const line = () => within(screen.getAllByTestId('amount-line')[0] as HTMLElement);

describe('limitHint', () => {
  it('above the limit net, it is above either way; within it gross, it is within either way; in between it depends on the input tax', () => {
    expect(limitHint(100_000, 100_001, 120_001)).toBe('above');
    expect(limitHint(100_000, 80_000, 96_000)).toBe('within');
    expect(limitHint(100_000, 100_000, 100_000)).toBe('within');
    expect(limitHint(100_000, 90_000, 108_000)).toBe('depends');
    expect(limitHint(100_000, null, null)).toBeUndefined();
    expect(limitHint(100_000, 0, 0)).toBeUndefined();
  });
});

describe('the asset choice of a line', () => {
  it('is offered with the switch off, and shows no fields until it is on', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    const toggle = line().getByRole('checkbox', { name: 'Als Anlage aktivieren' });
    expect(toggle).not.toBeChecked();
    expect(line().queryByLabelText('Bezeichnung')).not.toBeInTheDocument();
    await user.click(toggle);
    expect(line().getByLabelText('Bezeichnung')).toBeInTheDocument();
    expect(line().getByLabelText('Anlagenklasse')).toBeInTheDocument();
    expect(line().getByLabelText('In Betrieb genommen am')).toHaveValue('15.03.2026');
    expect(line().getByLabelText('Nutzungsdauer in Jahren')).toHaveValue('');
    expect(line().getByLabelText('Anschrift des Lieferanten')).toBeInTheDocument();
    await user.click(toggle);
    expect(line().queryByLabelText('Bezeichnung')).not.toBeInTheDocument();
  });

  it('starts with the description of the line as its designation', async () => {
    const user = userEvent.setup();
    renderIn(<Harness initial={[emptyLine({ description: 'Kamera Z8' })]} />);
    await user.click(line().getByRole('checkbox', { name: 'Als Anlage aktivieren' }));
    expect(line().getByLabelText('Bezeichnung')).toHaveValue('Kamera Z8');
  });

  it('says beside the switch that the old system marked the position as an asset, and does not switch it on', () => {
    renderIn(<Harness initial={[emptyLine({ importedAsset: true })]} />);
    expect(line().getByTestId('asset-imported')).toHaveTextContent('Im alten System als Anlage markiert');
    expect(line().getByRole('checkbox', { name: 'Als Anlage aktivieren' })).not.toBeChecked();
  });

  it('shows no such hint for an ordinary line', () => {
    renderIn(<Harness />);
    expect(line().queryByTestId('asset-imported')).not.toBeInTheDocument();
  });

  it('choosing a class fills the proposed life; the car names its minimum and the reason', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    await user.click(line().getByRole('checkbox', { name: 'Als Anlage aktivieren' }));
    await user.selectOptions(line().getByLabelText('Anlagenklasse'), 'AT:asset.camera');
    expect(line().getByLabelText('Nutzungsdauer in Jahren')).toHaveValue('5');
    await user.selectOptions(line().getByLabelText('Anlagenklasse'), 'AT:asset.passenger_car');
    expect(line().getByLabelText('Nutzungsdauer in Jahren')).toHaveValue('8');
    expect(line().getByText('Mindestens 8 Jahre (§ 8 Abs 6 Z 1 EStG).')).toBeInTheDocument();
  });

  it('is not offered where the country has no asset rules, and not on a credit note unless it was on', async () => {
    const none = renderIn(<Harness assets={false} />);
    expect(screen.queryByRole('checkbox', { name: 'Als Anlage aktivieren' })).not.toBeInTheDocument();
    none.unmount();
    const credit = renderIn(<Harness creditNote />);
    expect(screen.queryByRole('checkbox', { name: 'Als Anlage aktivieren' })).not.toBeInTheDocument();
    credit.unmount();
    const was = emptyLine({ asset: { designation: 'X', assetClass: 'AT:asset.computer', inServiceDate: '01.03.2026', life: '3', supplierAddress: '' } });
    renderIn(<Harness creditNote initial={[was]} />);
    expect(line().getByRole('checkbox', { name: 'Als Anlage aktivieren' })).toBeChecked();
    expect(line().getByText(/Eine Gutschrift kann nicht als Anlage aktiviert werden\. Schalten/u)).toBeInTheDocument();
  });

  it('says what the low-value limit means for the line: above it must be capitalised, up to it the choice is free', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    await user.type(line().getByLabelText('Betrag laut Beleg'), '1.500,00');
    expect(line().getByTestId('asset-limit')).toHaveAttribute('data-limit', 'above');
    expect(line().getByTestId('asset-limit')).toHaveTextContent(/Über 1\.000,00\s€: muss als Anlage aktiviert werden\./u);
    await user.clear(line().getByLabelText('Betrag laut Beleg'));
    await user.type(line().getByLabelText('Betrag laut Beleg'), '600,00');
    expect(line().getByTestId('asset-limit')).toHaveAttribute('data-limit', 'within');
    expect(line().getByTestId('asset-limit')).toHaveTextContent(/Bis 1\.000,00\s€: sofort absetzen \(GWG\) oder aktivieren, Sie entscheiden\./u);
    await user.clear(line().getByLabelText('Betrag laut Beleg'));
    await user.type(line().getByLabelText('Betrag laut Beleg'), '1.100,00');
    expect(line().getByTestId('asset-limit')).toHaveAttribute('data-limit', 'depends');
  });
});
