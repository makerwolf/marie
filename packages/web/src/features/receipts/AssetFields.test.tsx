import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { renderIn } from '../../test/render';
import { AmountBlock } from './AmountBlock';
import type { AssetRules } from './assetChoice';
import { emptyLine, type Derived, type LineForm, type OverrideForm } from './reviewForm';
import type { TaxCodeInfo } from './taxCodes';

const CODES: TaxCodeInfo[] = [
  { key: 'AT:vat.standard', direction: 'input', category: 'taxable', rateBp: 2000, inputDeductible: true, validFrom: '2026-01-01', validUntil: null, labels: { 'de-AT': '20 % Normalsteuersatz', en: '20% standard rate' } },
];
const RULES: AssetRules = {
  lowValueLimit: 100_000,
  lowValueCitation: '§ 13 EStG',
  lowValueCategoryKey: 'AT:ea.low_value_assets',
  neverAssetCategoryKeys: ['AT:ea.rent_leasing'],
  mayDeductInputVat: true,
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

type Accounts = NonNullable<Parameters<typeof AmountBlock>[0]>['accounts'];
const ACCOUNTS: Accounts = [
  { id: 'a-office', key: 'office', templateKey: 'AT:ea.office_supplies', name: 'Büromaterial', defaultTaxCode: null },
  { id: 'a-low', key: 'low', templateKey: 'AT:ea.low_value_assets', name: 'Geringwertige Wirtschaftsgüter', defaultTaxCode: null },
  { id: 'a-rent', key: 'rent', templateKey: 'AT:ea.rent_leasing', name: 'Miete', defaultTaxCode: null },
];
const fixed = (amount: string, change: Partial<LineForm> = {}) => emptyLine({ amount, taxCodeKey: 'AT:vat.standard', accountId: 'a-office', ...change });

function Harness({
  creditNote = false,
  assets = true,
  initial = [emptyLine()],
  currency = 'EUR',
  disabled = false,
  onLines,
}: {
  creditNote?: boolean;
  assets?: boolean;
  initial?: LineForm[];
  currency?: string;
  disabled?: boolean;
  onLines?: (lines: readonly LineForm[]) => void;
}) {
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
      accounts={ACCOUNTS}
      taxCodes={CODES}
      currency={currency}
      disabled={disabled}
      showMissing={false}
      errors={{}}
      warnings={{}}
      assets={assets ? { rules: RULES, baseCurrency: 'EUR', creditNote, defaultInServiceDate: '15.03.2026' } : undefined}
    />
  );
}

const line = () => within(screen.getAllByTestId('amount-line')[0] as HTMLElement);
const SWITCH = { name: 'Als Anlage aktivieren' };
const FOLD = 'Trotzdem als Anlage aktivieren?';

describe('the asset choice of a line', () => {
  it('is shown above the limit with the switch off, and shows no fields until it is on', async () => {
    const user = userEvent.setup();
    renderIn(<Harness initial={[fixed('1.500,00')]} />);
    const toggle = line().getByRole('checkbox', SWITCH);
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
    renderIn(<Harness initial={[fixed('1.500,00', { description: 'Kamera Z8' })]} />);
    await user.click(line().getByRole('checkbox', SWITCH));
    expect(line().getByLabelText('Bezeichnung')).toHaveValue('Kamera Z8');
  });

  it('is not there without an amount, and not for a category that buys no asset', () => {
    const none = renderIn(<Harness />);
    expect(screen.queryByTestId('asset-line')).not.toBeInTheDocument();
    none.unmount();
    renderIn(<Harness initial={[fixed('1.500,00', { accountId: 'a-rent' })]} />);
    expect(screen.queryByTestId('asset-line')).not.toBeInTheDocument();
  });

  it('says beside the switch that the old system marked the position as an asset, and does not switch it on', () => {
    renderIn(<Harness initial={[emptyLine({ importedAsset: true })]} />);
    expect(line().getByTestId('asset-imported')).toHaveTextContent('Im alten System als Anlage markiert');
    expect(line().getByRole('checkbox', SWITCH)).not.toBeChecked();
  });

  it('is not offered on a credit note, also where the old system marked the position', () => {
    renderIn(<Harness creditNote initial={[emptyLine({ importedAsset: true })]} />);
    expect(line().queryByTestId('asset-line')).not.toBeInTheDocument();
  });

  it('shows no such hint for an ordinary line', () => {
    renderIn(<Harness initial={[fixed('1.500,00')]} />);
    expect(line().queryByTestId('asset-imported')).not.toBeInTheDocument();
  });

  it('choosing a class fills the proposed life; the car names its minimum and the reason', async () => {
    const user = userEvent.setup();
    renderIn(<Harness initial={[fixed('1.500,00')]} />);
    await user.click(line().getByRole('checkbox', SWITCH));
    await user.selectOptions(line().getByLabelText('Anlagenklasse'), 'AT:asset.camera');
    expect(line().getByLabelText('Nutzungsdauer in Jahren')).toHaveValue('5');
    await user.selectOptions(line().getByLabelText('Anlagenklasse'), 'AT:asset.passenger_car');
    expect(line().getByLabelText('Nutzungsdauer in Jahren')).toHaveValue('8');
    expect(line().getByText('Mindestens 8 Jahre (§ 8 Abs 6 Z 1 EStG).')).toBeInTheDocument();
  });

  it('is not offered where the country has no asset rules, and not on a credit note unless it was on', () => {
    const none = renderIn(<Harness assets={false} initial={[fixed('1.500,00')]} />);
    expect(screen.queryByRole('checkbox', SWITCH)).not.toBeInTheDocument();
    none.unmount();
    const credit = renderIn(<Harness creditNote initial={[fixed('1.500,00')]} />);
    expect(screen.queryByRole('checkbox', SWITCH)).not.toBeInTheDocument();
    credit.unmount();
    const was = fixed('1.500,00', { asset: { designation: 'X', assetClass: 'AT:asset.computer', inServiceDate: '01.03.2026', life: '3', supplierAddress: '' } });
    renderIn(<Harness creditNote initial={[was]} />);
    expect(line().getByRole('checkbox', SWITCH)).toBeChecked();
    expect(line().getByText(/Eine Gutschrift kann nicht als Anlage aktiviert werden\. Schalten/u)).toBeInTheDocument();
  });

  it('keeps the switch disabled on a receipt that cannot be changed only where it is stored', () => {
    const stored = fixed('1.500,00', { asset: { designation: 'X', assetClass: 'AT:asset.computer', inServiceDate: '01.03.2026', life: '3', supplierAddress: '' } });
    renderIn(<Harness disabled initial={[stored]} />);
    expect(line().getByRole('checkbox', SWITCH)).toBeDisabled();
    expect(line().getByRole('checkbox', SWITCH)).toBeChecked();
  });

  it('above the limit the sentence says what must be capitalised and what not; the exact cost decides, not the range', async () => {
    renderIn(<Harness initial={[fixed('1.500,00')]} />);
    expect(line().getByTestId('asset-limit')).toHaveAttribute('data-limit', 'above');
    expect(line().getByTestId('asset-limit')).toHaveTextContent(/Über 1\.000,00\s€: Einen Gegenstand, den Sie länger als ein Jahr nutzen, müssen Sie als Anlage aktivieren\. Für Dienstleistungen und Verbrauchsmaterial gilt das nicht\./u);
  });

  it('1.100 gross at 20 % with deductible input tax is within the limit: folded, not shown', () => {
    renderIn(<Harness initial={[fixed('1.100,00')]} />);
    expect(screen.getByTestId('asset-fold')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', SWITCH)).not.toBeInTheDocument();
  });

  it('shows the switch without a hint in another currency', () => {
    renderIn(<Harness currency="USD" initial={[fixed('600,00')]} />);
    expect(line().getByRole('checkbox', SWITCH)).toBeInTheDocument();
    expect(line().queryByTestId('asset-limit')).not.toBeInTheDocument();
    expect(screen.queryByTestId('asset-fold')).not.toBeInTheDocument();
  });

  describe('up to the limit', () => {
    it('is a closed fold with one quiet line and no switch', () => {
      renderIn(<Harness initial={[fixed('600,00')]} />);
      const fold = screen.getByTestId('asset-fold') as HTMLDetailsElement;
      expect(fold.open).toBe(false);
      expect(within(fold).getByText(FOLD)).toBeInTheDocument();
      expect(screen.queryByRole('checkbox', SWITCH)).not.toBeInTheDocument();
      expect(screen.queryByTestId('asset-limit')).not.toBeInTheDocument();
    });

    it('opens to the explanation and the usual switch', async () => {
      const user = userEvent.setup();
      renderIn(<Harness initial={[fixed('600,00')]} />);
      await user.click(screen.getByText(FOLD));
      expect((screen.getByTestId('asset-fold') as HTMLDetailsElement).open).toBe(true);
      expect(screen.getByTestId('asset-limit')).toHaveAttribute('data-limit', 'within');
      expect(screen.getByTestId('asset-limit')).toHaveTextContent(/Bis 1\.000,00\s€ setzen Sie eine Anschaffung in der Regel sofort ab, hier ist nichts zu tun\./u);
      expect(line().getByRole('checkbox', SWITCH)).not.toBeChecked();
      await user.click(screen.getByText(FOLD));
      expect((screen.getByTestId('asset-fold') as HTMLDetailsElement).open).toBe(false);
    });

    it('switching it on inside the fold keeps the same switch element, with the focus on it, and the fold open', async () => {
      const user = userEvent.setup();
      renderIn(<Harness initial={[fixed('600,00')]} />);
      await user.click(screen.getByText(FOLD));
      const toggle = line().getByRole('checkbox', SWITCH);
      toggle.focus();
      await user.keyboard(' ');
      expect(toggle).toBeChecked();
      expect(toggle).toBeInTheDocument();
      expect(toggle).toHaveFocus();
      expect(line().getByLabelText('Bezeichnung')).toBeInTheDocument();
      const fold = screen.getByTestId('asset-fold') as HTMLDetailsElement;
      expect(fold.open).toBe(true);
      // while the switch is on the fold cannot be closed over it
      await user.click(screen.getByText(FOLD));
      expect(fold.open).toBe(true);
      await user.click(toggle);
      expect(toggle).not.toBeChecked();
      expect(toggle).toBeInTheDocument();
      expect(fold.open).toBe(true);
    });

    it('turning off a stored choice leaves the fold open and the focus on the same switch', async () => {
      const user = userEvent.setup();
      const stored = { designation: 'Monitor', assetClass: 'AT:asset.computer', inServiceDate: '01.03.2026', life: '3', supplierAddress: '' };
      renderIn(<Harness initial={[fixed('600,00', { asset: stored })]} />);
      const toggle = line().getByRole('checkbox', { name: 'Als Anlage aktivieren' });
      await user.click(toggle);
      expect(toggle).not.toBeChecked();
      expect(toggle).toBeInTheDocument();
      expect(toggle).toHaveFocus();
    });

    it('is gone on the low-value category (the choice there is made already) and for a line with a private share', () => {
      const low = renderIn(<Harness initial={[fixed('600,00', { accountId: 'a-low' })]} />);
      expect(screen.queryByTestId('asset-line')).not.toBeInTheDocument();
      low.unmount();
      renderIn(<Harness initial={[fixed('600,00', { privateShare: { percent: '20', note: '' } })]} />);
      expect(screen.queryByTestId('asset-line')).not.toBeInTheDocument();
    });

    it('stays shown with the sentence about the low-value category when the amount is above the limit', () => {
      renderIn(<Harness initial={[fixed('1.500,00', { accountId: 'a-low' })]} />);
      expect(line().getByRole('checkbox', SWITCH)).toBeInTheDocument();
      expect(line().getByTestId('asset-limit')).toHaveAttribute('data-limit', 'above');
    });

    it('keeps an opened fold open while the amount changes inside the limit', async () => {
      const user = userEvent.setup();
      renderIn(<Harness initial={[fixed('600,00')]} />);
      await user.click(screen.getByText(FOLD));
      await user.clear(line().getByLabelText('Betrag laut Beleg'));
      await user.type(line().getByLabelText('Betrag laut Beleg'), '700,00');
      expect((screen.getByTestId('asset-fold') as HTMLDetailsElement).open).toBe(true);
    });

    it('is not folded when the old system marked the position as an asset: the mark and the switch are there', () => {
      renderIn(<Harness initial={[fixed('600,00', { importedAsset: true })]} />);
      expect(line().getByTestId('asset-imported')).toBeInTheDocument();
      expect(line().getByRole('checkbox', SWITCH)).toBeInTheDocument();
    });
  });
});
