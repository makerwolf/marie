import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { renderIn } from '../../test/render';
import { AmountBlock } from './AmountBlock';
import { emptyLine, type Derived, type LineForm, type OverrideForm } from './reviewForm';
import type { TaxCodeInfo } from './taxCodes';

const CODES: TaxCodeInfo[] = [
  { key: 'AT:vat.standard', direction: 'input', category: 'taxable', rateBp: 2000, inputDeductible: true, validFrom: '2026-01-01', validUntil: null, labels: { 'de-AT': '20 % Normalsteuersatz', en: '20% standard rate' } },
  { key: 'AT:vat.acquisition', direction: 'input', category: 'intra_community', rateBp: 2000, inputDeductible: true, validFrom: '2026-01-01', validUntil: null, labels: { 'de-AT': 'Innergemeinschaftlicher Erwerb', en: 'Intra-Community acquisition' } },
  { key: 'AT:vat.reduced_10', direction: 'input', category: 'taxable', rateBp: 1000, inputDeductible: true, validFrom: '2026-01-01', validUntil: null, labels: { 'de-AT': '10 % ermäßigter Satz', en: '10% reduced rate' } },
];
const ACCOUNTS = [
  { id: 'a-office', key: 'at:ea.office', name: 'Büromaterial', defaultTaxCode: 'AT:vat.standard' },
  { id: 'a-goods', key: 'at:ea.goods', name: 'Waren', defaultTaxCode: 'AT:vat.acquisition' },
  { id: 'a-food', key: 'at:ea.food', name: 'Bewirtung', defaultTaxCode: null },
];

/**
 * A stand-in for the server's `receipt.derive_amounts`: the tests drive the block with the answers the real command gives
 * (the arithmetic itself is tested on the server); what is tested here is what the block does with them.
 */
function fakeServer(lines: readonly LineForm[], override: OverrideForm): Derived {
  const results = lines.map((line) => {
    const amount = Number(line.amount.replace(',', '.')) * 100;
    const rate = line.rateTyped ? Number(line.rate.replace(',', '.')) * 100 : line.taxTyped ? 2000 : null;
    if (line.amount.trim() === '') return { blank: true, complete: false, errors: {}, rateBp: null, net: null, tax: null, gross: null, snappedFromBp: null, derived: [], codeRateBp: null };
    if (line.amount === '1.234') return { blank: false, complete: false, errors: { amount: 'ambiguousAmount' }, rateBp: null, net: null, tax: null, gross: null, snappedFromBp: null, derived: [], codeRateBp: null };
    if (rate === null || Number.isNaN(rate)) return { blank: false, complete: false, errors: { rate: 'rateOrTax' }, rateBp: null, net: null, tax: null, gross: null, snappedFromBp: null, derived: [], codeRateBp: null };
    const net = Math.round(amount / (1 + rate / 10_000));
    const code = CODES.find((candidate) => candidate.key === line.taxCodeKey);
    return { blank: false, complete: true, errors: {}, rateBp: rate, net, tax: amount - net, gross: amount, snappedFromBp: null, derived: ['net' as const], codeRateBp: code?.rateBp ?? null };
  });
  const complete = results.filter((result) => result.complete);
  const sum = (pick: (result: (typeof results)[number]) => number | null): number => complete.reduce((total, result) => total + (pick(result) ?? 0), 0);
  const sums = complete.length === 0 ? null : { net: sum((result) => result.net), tax: sum((result) => result.tax), gross: sum((result) => result.gross) };
  const printed = override.gross.trim() === '' ? null : Number(override.gross.replace(',', '.')) * 100;
  return {
    lines: results,
    sums,
    totals: sums === null ? null : { ...sums, ...(printed !== null && { gross: printed }) },
    overrideDiff: { net: 0, tax: 0, gross: sums !== null && printed !== null ? printed - sums.gross : 0 },
    overrideErrors: {},
    warnings: [
      ...results.flatMap((result, index): Derived['warnings'] => {
        if (!result.complete || result.codeRateBp === null) return [];
        const owes = ['reverse_charge', 'intra_community'].includes(CODES.find((candidate) => candidate.key === lines[index]?.taxCodeKey)?.category ?? '');
        if (owes) return result.rateBp !== 0 ? [{ code: 'tax_shown_reverse_charge' as const, line: index }] : [];
        return result.codeRateBp !== result.rateBp ? [{ code: 'rate_differs_from_code' as const, line: index }] : [];
      }),
      ...(sums !== null && printed !== null && Math.abs(printed - sums.gross) > 1 ? [{ code: 'total_differs' as const, field: 'gross' as const }] : []),
    ],
    ok: complete.length === lines.length,
  };
}

function Harness({ initial = [emptyLine()], disabled = false, codes = CODES, descriptions = false, errors = {}, onChanged }: { initial?: LineForm[]; disabled?: boolean; codes?: TaxCodeInfo[]; descriptions?: boolean; errors?: Record<string, string>; onChanged?: (lines: readonly LineForm[]) => void }) {
  const [lines, setLines] = useState<readonly LineForm[]>(initial);
  const [override, setOverride] = useState<OverrideForm>({ open: false, net: '', tax: '', gross: '' });
  return (
    <AmountBlock
      lines={lines}
      onLines={(next) => {
        setLines(next);
        onChanged?.(next);
      }}
      override={override}
      onOverride={setOverride}
      derived={fakeServer(lines, override)}
      pending={false}
      accounts={ACCOUNTS}
      taxCodes={codes}
      currency="EUR"
      disabled={disabled}
      showMissing={false}
      errors={errors}
      warnings={{}}
      descriptions={descriptions}
    />
  );
}

const firstLine = () => within(screen.getAllByTestId('amount-line')[0] as HTMLElement);

describe('the amount block', () => {
  it('shows the server’s figures per line and as totals, and the totals are text, never inputs', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    await user.type(firstLine().getByLabelText('Betrag laut Beleg'), '12,00');
    await user.click(firstLine().getByRole('button', { name: /^20\s%$/u }));
    expect(firstLine().getByTestId('line-result')).toHaveTextContent(/Netto 10,00\s€ · Steuer 2,00\s€ · Brutto 12,00\s€/u);
    expect(screen.getByTestId('total-gross')).toHaveTextContent(/12,00\s€/u);
    expect(screen.getByTestId('totals').querySelectorAll('input')).toHaveLength(0);
  });

  it('a rate chip sets the rate and the matching tax code', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    await user.type(firstLine().getByLabelText('Betrag laut Beleg'), '5,50');
    await user.click(firstLine().getByRole('button', { name: /^10\s%$/u }));
    expect(firstLine().getByLabelText('Steuersatz in %')).toHaveValue('10');
    expect(firstLine().getByLabelText('Steuercode')).toHaveValue('AT:vat.reduced_10');
    expect(firstLine().getByRole('button', { name: /^10\s%$/u })).toHaveAttribute('aria-pressed', 'true');
  });

  it('the 0 % chip picks the purchase code without tax when the country offers one, and only sets the rate when it does not', async () => {
    const none: TaxCodeInfo = { key: 'AT:vat.input.none', direction: 'input', category: 'exempt', rateBp: 0, inputDeductible: true, validFrom: '2026-01-01', validUntil: null, labels: { 'de-AT': 'Ohne Vorsteuer', en: 'No input tax' } };
    const smallBusiness: TaxCodeInfo = { key: 'AT:vat.exempt.small_business', direction: 'output', category: 'small_business', rateBp: 0, inputDeductible: true, validFrom: '2026-01-01', validUntil: null, labels: { 'de-AT': 'Kleinunternehmer', en: 'Small business' } };
    const user = userEvent.setup();
    const offered = renderIn(<Harness codes={[...CODES, smallBusiness, none]} />);
    await user.type(firstLine().getByLabelText('Betrag laut Beleg'), '3,50');
    await user.click(firstLine().getByRole('button', { name: /^0\s%$/u }));
    expect(firstLine().getByLabelText('Steuersatz in %')).toHaveValue('0');
    expect(firstLine().getByLabelText('Steuercode')).toHaveValue('AT:vat.input.none');
    offered.unmount();

    renderIn(<Harness />);
    await user.type(firstLine().getByLabelText('Betrag laut Beleg'), '3,50');
    await user.click(firstLine().getByRole('button', { name: /^0\s%$/u }));
    expect(firstLine().getByLabelText('Steuersatz in %')).toHaveValue('0');
    expect(firstLine().getByLabelText('Steuercode')).toHaveValue('');
  });

  it('shows the input tax hint when an exempt code without input tax deduction is chosen, and not for other codes (ADR-0046)', async () => {
    const exempt: TaxCodeInfo = { key: 'AT:vat.exempt.no_deduction_counted', direction: 'output', category: 'exempt', rateBp: 0, inputDeductible: true, noInputDeduction: true, validFrom: '2026-01-01', validUntil: null, labels: { 'de-AT': 'Steuerfrei ohne Vorsteuerabzug', en: 'Exempt without deduction' } };
    const user = userEvent.setup();
    renderIn(<Harness codes={[...CODES, exempt]} />);
    expect(screen.queryByText(/steht kein Vorsteuerabzug zu/u)).not.toBeInTheDocument();
    await user.selectOptions(firstLine().getByLabelText('Steuercode'), 'AT:vat.exempt.no_deduction_counted');
    expect(screen.getByText(/steht kein Vorsteuerabzug zu\. Wählen Sie dort „Vorsteuer nicht abziehbar“; gemischte Ausgaben teilt MARIE nicht auf\./u)).toBeInTheDocument();
    await user.selectOptions(firstLine().getByLabelText('Steuercode'), 'AT:vat.standard');
    expect(screen.queryByText(/steht kein Vorsteuerabzug zu/u)).not.toBeInTheDocument();
  });

  it('the linked pair: typing the tax makes the rate calculated, typing the rate makes the tax calculated', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    await user.type(firstLine().getByLabelText('Betrag laut Beleg'), '12,00');
    const taxInput = firstLine().getByLabelText(/^Steuer(?!satz|code)/u);
    await user.type(taxInput, '2');
    // The rate is not typed now: it is shown from the calculation and marked as such.
    expect(firstLine().getByLabelText(/Steuersatz in %/u)).toHaveClass(/derived/u);
    expect(firstLine().getByText('berechnet')).toBeInTheDocument();
    const rateInput = firstLine().getByLabelText(/Steuersatz in %/u);
    await user.clear(rateInput);
    await user.type(rateInput, '20');
    expect(firstLine().getByLabelText(/^Steuer(?!satz|code)/u)).toHaveClass(/derived/u);
    expect(firstLine().getByLabelText(/^Steuer(?!satz|code)/u)).toHaveValue('2,00');
  });

  it('choosing a category brings its usual tax code (and rate), unless a code was chosen', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    await user.type(firstLine().getByLabelText('Betrag laut Beleg'), '12,00');
    await user.click(firstLine().getByRole('combobox', { name: 'Kategorie' }));
    await user.type(firstLine().getByRole('combobox', { name: 'Kategorie' }), 'büro');
    await user.keyboard('{ArrowDown}{Enter}');
    expect(firstLine().getByRole('combobox', { name: 'Kategorie' })).toHaveValue('Büromaterial');
    expect(firstLine().getByLabelText('Steuercode')).toHaveValue('AT:vat.standard');
    expect(firstLine().getByLabelText('Steuersatz in %')).toHaveValue('20');
  });

  describe('a tax code on a line loaded from the stored receipt', () => {
    const none: TaxCodeInfo = { key: 'AT:vat.input.none', direction: 'input', category: 'exempt', rateBp: 0, inputDeductible: true, validFrom: '2026-01-01', validUntil: null, labels: { 'de-AT': 'Ohne Vorsteuer', en: 'No input tax' } };
    const other20: TaxCodeInfo = { ...(CODES[0] as TaxCodeInfo), key: 'AT:vat.other20', labels: { 'de-AT': 'Anderer 20-%-Code', en: 'Other 20% code' } };
    const stored = (overrides: Partial<LineForm> = {}): LineForm =>
      emptyLine({ amount: '12,00', tax: '2,00', taxTyped: true, taxStored: true, taxCodeKey: 'AT:vat.standard', ...overrides });

    it('a code with another rate sets that rate and drops the stored tax', async () => {
      const user = userEvent.setup();
      let last: readonly LineForm[] = [];
      renderIn(<Harness codes={[...CODES, none]} initial={[stored()]} onChanged={(lines) => (last = lines)} />);
      await user.selectOptions(firstLine().getByLabelText('Steuercode'), 'AT:vat.input.none');
      expect(last[0]).toMatchObject({ taxCodeKey: 'AT:vat.input.none', rate: '0', rateTyped: true, taxTyped: false, tax: '' });
    });

    it('a code whose rate fits keeps the stored tax', async () => {
      const user = userEvent.setup();
      let last: readonly LineForm[] = [];
      renderIn(<Harness codes={[...CODES, other20]} initial={[stored()]} onChanged={(lines) => (last = lines)} />);
      await user.selectOptions(firstLine().getByLabelText('Steuercode'), 'AT:vat.other20');
      expect(last[0]).toMatchObject({ taxCodeKey: 'AT:vat.other20', tax: '2,00', taxTyped: true, rate: '', rateTyped: false });
    });

    it('a tax typed by the person stays when the code changes', async () => {
      const user = userEvent.setup();
      let last: readonly LineForm[] = [];
      renderIn(<Harness codes={[...CODES, none]} initial={[stored({ taxStored: false })]} onChanged={(lines) => (last = lines)} />);
      await user.selectOptions(firstLine().getByLabelText('Steuercode'), 'AT:vat.input.none');
      expect(last[0]).toMatchObject({ taxCodeKey: 'AT:vat.input.none', tax: '2,00', taxTyped: true, rate: '' });
    });
  });

  it('a bare 1.234 is refused with a hint', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    await user.type(firstLine().getByLabelText('Betrag laut Beleg'), '1.234');
    expect(firstLine().getByText(/Nicht eindeutig/u)).toBeInTheDocument();
    expect(firstLine().getByLabelText('Betrag laut Beleg')).toHaveAttribute('aria-invalid', 'true');
  });

  it('lines can be added and removed; the last one stays', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    expect(screen.queryByRole('button', { name: /Zeile 1 entfernen/u })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Zeile hinzufügen/u }));
    expect(screen.getAllByTestId('amount-line')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Zeile 2 entfernen' }));
    expect(screen.getAllByTestId('amount-line')).toHaveLength(1);
  });

  it('gross or net: the switch is a radio group', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    const group = firstLine().getByRole('group', { name: 'Zeile 1: Betrag ist' });
    expect(within(group).getByRole('radio', { name: 'Brutto' })).toBeChecked();
    await user.click(within(group).getByRole('radio', { name: 'Netto' }));
    expect(within(group).getByRole('radio', { name: 'Netto' })).toBeChecked();
  });

  it('a printed total that differs is a hint with the difference, never a block', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    await user.type(firstLine().getByLabelText('Betrag laut Beleg'), '12,00');
    await user.click(firstLine().getByRole('button', { name: /^20\s%$/u }));
    await user.click(screen.getByRole('button', { name: 'Gedruckte Summe weicht ab' }));
    const brutto = within(screen.getByRole('button', { name: 'Gedruckte Summe weicht ab' }).parentElement as HTMLElement).getAllByLabelText('Brutto').find((element) => element.tagName === 'INPUT') as HTMLElement;
    await user.type(brutto, '12,10');
    expect(await screen.findByText(/Weicht um 0,10\s€ von der Summe der Zeilen ab/u)).toBeInTheDocument();
    // The totals show the printed value; the lines are what they were.
    expect(screen.getByTestId('total-gross')).toHaveTextContent(/12,10\s€/u);
  });

  it('a rate that differs from the tax code’s is a hint', async () => {
    const user = userEvent.setup();
    renderIn(<Harness />);
    await user.type(firstLine().getByLabelText('Betrag laut Beleg'), '12,00');
    await user.click(firstLine().getByRole('button', { name: /^20\s%$/u }));
    await user.selectOptions(firstLine().getByLabelText('Steuercode'), 'AT:vat.reduced_10');
    // The rate followed the code, so no hint; typing another rate makes one.
    const rate = firstLine().getByLabelText('Steuersatz in %');
    await user.clear(rate);
    await user.type(rate, '13');
    expect(await screen.findByTestId('amount-hints')).toHaveTextContent(/Zeile 1: Der Satz 13\s%.*\(10\s%\)/u);
  });

  it('read-only: no editing, no chips, no add button', () => {
    renderIn(<Harness disabled initial={[emptyLine({ amount: '12,00', rate: '20', rateTyped: true })]} />);
    expect(firstLine().getByLabelText('Betrag laut Beleg')).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Zeile hinzufügen/u })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^20\s%$/u })).not.toBeInTheDocument();
  });

  it('English', () => {
    renderIn(<Harness />, { locale: 'en' });
    expect(screen.getByRole('heading', { name: 'Amounts' })).toBeInTheDocument();
    expect(firstLine().getByLabelText('Amount as printed')).toBeInTheDocument();
    expect(firstLine().getByRole('radio', { name: 'Gross' })).toBeInTheDocument();
  });
  describe('the description of a line', () => {
    const pickCategory = async (user: ReturnType<typeof userEvent.setup>, text: string) => {
      await user.click(firstLine().getByRole('combobox', { name: 'Kategorie' }));
      await user.clear(firstLine().getByRole('combobox', { name: 'Kategorie' }));
      await user.type(firstLine().getByRole('combobox', { name: 'Kategorie' }), text);
      await user.keyboard('{ArrowDown}{Enter}');
    };

    it('is absent unless the block asks for it', () => {
      renderIn(<Harness />);
      expect(firstLine().queryByLabelText('Beschreibung (freiwillig)')).not.toBeInTheDocument();
    });

    it('is a labelled field with a hint, a limit and the name of the category as placeholder, and it is edited', async () => {
      const user = userEvent.setup();
      let last: readonly LineForm[] = [];
      renderIn(<Harness descriptions onChanged={(next) => (last = next)} />);
      const field = firstLine().getByLabelText('Beschreibung (freiwillig)');
      expect(field).toHaveAttribute('maxlength', '300');
      expect(field).toHaveAccessibleDescription('Ohne Eingabe gilt der Name der Kategorie.');
      expect(field).toHaveAttribute('placeholder', '');
      await pickCategory(user, 'büro');
      expect(firstLine().getByLabelText('Beschreibung (freiwillig)')).toHaveAttribute('placeholder', 'Büromaterial');
      await user.type(firstLine().getByLabelText('Beschreibung (freiwillig)'), 'Diesel');
      expect(last[0]?.description).toBe('Diesel');
      expect(firstLine().getByLabelText('Beschreibung (freiwillig)')).toHaveValue('Diesel');
    });

    it('follows the category while it is the name of the category before, and keeps any other text', async () => {
      const user = userEvent.setup();
      renderIn(<Harness descriptions initial={[emptyLine({ accountId: 'a-office', description: 'Büromaterial', amount: '12,00' }), emptyLine({ accountId: 'a-office', description: 'Diesel', amount: '5,00' })]} />);
      const second = within(screen.getAllByTestId('amount-line')[1] as HTMLElement);
      await pickCategory(user, 'bew');
      expect(firstLine().getByLabelText('Beschreibung (freiwillig)')).toHaveValue('');
      expect(firstLine().getByLabelText('Beschreibung (freiwillig)')).toHaveAttribute('placeholder', 'Bewirtung');
      await user.click(second.getByRole('combobox', { name: 'Kategorie' }));
      await user.clear(second.getByRole('combobox', { name: 'Kategorie' }));
      await user.type(second.getByRole('combobox', { name: 'Kategorie' }), 'bew');
      await user.keyboard('{ArrowDown}{Enter}');
      expect(second.getByLabelText('Beschreibung (freiwillig)')).toHaveValue('Diesel');
    });

    it('is read-only with the block and shows the error of its key', () => {
      renderIn(<Harness descriptions disabled errors={{ 'line.0.description': 'Zu lang.' }} />);
      const field = firstLine().getByLabelText('Beschreibung (freiwillig)');
      expect(field).toBeDisabled();
      expect(field).toBeInvalid();
      expect(field).toHaveAccessibleDescription(/Zu lang\./u);
    });
  });
});

describe('a code whose tax the recipient owes', () => {
  const stored = (over: Partial<LineForm> = {}): LineForm => emptyLine({ accountId: 'a-office', taxCodeKey: 'AT:vat.acquisition', amount: '120,00', tax: '20,00', taxTyped: true, taxStored: true, ...over });
  const chosen = (lines: readonly LineForm[][]) => lines.at(-1)?.[0];
  const watch = (initial: LineForm) => {
    const changes: LineForm[][] = [];
    renderIn(<Harness initial={[initial]} onChanged={(lines) => changes.push([...lines])} />);
    return changes;
  };

  it('chosen by the person: tax 0 even over a typed tax, a sentence instead of rate, tax and chips', async () => {
    const user = userEvent.setup();
    const changes = watch(emptyLine({ amount: '100,00', taxCodeKey: 'AT:vat.standard', tax: '16,67', taxTyped: true }));
    await user.selectOptions(firstLine().getByLabelText('Steuercode'), 'AT:vat.acquisition');
    expect(chosen(changes)).toMatchObject({ rate: '0', rateTyped: true, tax: '', taxTyped: false, amount: '100,00', mode: 'gross' });
    expect(firstLine().getByTestId('owed-tax')).toHaveTextContent(/Die Rechnung enthält keine Umsatzsteuer\. MARIE rechnet 20\s% \(20,00\s€\) für die UVA\./u);
    expect(firstLine().queryByLabelText('Steuersatz in %')).not.toBeInTheDocument();
    expect(firstLine().queryByRole('button', { name: /^20\s%$/u })).not.toBeInTheDocument();
    // back to a code of the document's own tax: its rate returns
    await user.selectOptions(firstLine().getByLabelText('Steuercode'), 'AT:vat.standard');
    expect(firstLine().getByLabelText('Steuersatz in %')).toHaveValue('20');
  });

  it('as a category default: applied to a line without tax, never over a tax', async () => {
    const user = userEvent.setup();
    const changes = watch(emptyLine({ amount: '100,00' }));
    await user.type(firstLine().getByRole('combobox', { name: 'Kategorie' }), 'Waren');
    await user.click(await screen.findByRole('option', { name: 'Waren' }));
    expect(chosen(changes)).toMatchObject({ taxCodeKey: 'AT:vat.acquisition', rate: '0' });
  });

  it('as a category default: a line with tax keeps it and gets no code, also after a proposed code', async () => {
    const user = userEvent.setup();
    const changes = watch(emptyLine({ accountId: 'a-office', amount: '120,00', tax: '20,00', taxTyped: true }));
    await user.clear(firstLine().getByRole('combobox', { name: 'Kategorie' }));
    await user.type(firstLine().getByRole('combobox', { name: 'Kategorie' }), 'Waren');
    await user.click(await screen.findByRole('option', { name: 'Waren' }));
    expect(chosen(changes)).toMatchObject({ accountId: 'a-goods', taxCodeKey: null, tax: '20,00' });
  });

  it('a line saved with tax is left alone and names both ways out; the button sets the tax to 0 and keeps the invoice amount', async () => {
    const user = userEvent.setup();
    const changes = watch(stored());
    expect(firstLine().getByTestId('owed-tax')).toHaveTextContent(/In dieser Zeile steht noch Steuer: 20,00\./u);
    expect(firstLine().getByTestId('owed-tax')).not.toHaveTextContent(/enthält keine Umsatzsteuer/u);
    expect(firstLine().getByText(/Weist sie keine Umsatzsteuer aus, setzen Sie die Steuer auf 0\. Weist sie Umsatzsteuer aus, wählen Sie einen anderen Steuercode\./u)).toBeInTheDocument();
    expect(screen.queryByTestId('amount-hints')).not.toBeInTheDocument();
    expect(changes).toHaveLength(0);
    await user.click(firstLine().getByRole('button', { name: 'Steuer auf 0 setzen' }));
    expect(chosen(changes)).toMatchObject({ rate: '0', tax: '', amount: '120,00', mode: 'gross' });
    expect(firstLine().queryByRole('button', { name: 'Steuer auf 0 setzen' })).not.toBeInTheDocument();
    expect(firstLine().getByTestId('owed-tax')).toHaveFocus();
    expect(screen.getByTestId('total-net')).toHaveTextContent(/120,00\s€/u);
  });
});

describe('a proposed owed code follows the category to the side of the deduction (ADR-0070)', () => {
  const base = { validFrom: '2026-01-01', validUntil: null } as const;
  const codes: TaxCodeInfo[] = [
    ...CODES,
    { ...base, key: 'AT:vat.acquisition_non_deductible', direction: 'input', category: 'intra_community', rateBp: 2000, inputDeductible: false, labels: { 'de-AT': 'Erwerb, nicht abziehbar' } },
    { ...base, key: 'AT:vat.input.non_deductible', direction: 'input', category: 'taxable', rateBp: 2000, inputDeductible: false, labels: { 'de-AT': 'Vorsteuer nicht abziehbar' } },
  ];
  const accounts = [...ACCOUNTS, { id: 'a-car', key: 'at:ea.car', name: 'Kfz-Kosten', defaultTaxCode: 'AT:vat.input.non_deductible' }];
  const owedLine = (): LineForm => ({ ...emptyLine(), amount: '100,00', accountId: 'a-office', taxCodeKey: 'AT:vat.acquisition', rate: '0', rateTyped: true });

  function Proposed({ mark }: { mark?: 'document' }) {
    const [lines, setLines] = useState<readonly LineForm[]>(() => [owedLine()]);
    const [stored] = useState(() => lines[0] as LineForm);
    return (
      <AmountBlock
        lines={lines}
        onLines={setLines}
        override={{ open: false, net: '', tax: '', gross: '' }}
        onOverride={() => undefined}
        derived={fakeServer(lines, { open: false, net: '', tax: '', gross: '' })}
        pending={false}
        accounts={accounts}
        taxCodes={codes}
        currency="EUR"
        disabled={false}
        showMissing={false}
        errors={{}}
        warnings={{}}
        owed={{ baseCurrency: 'EUR', mayDeductInputVat: true }}
        {...(mark !== undefined && lines[0]?.taxCodeKey === stored.taxCodeKey && { lineMarks: new Map([[stored.key, { code: mark }]]) })}
      />
    );
  }

  const pickCategory = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    const box = firstLine().getByRole('combobox', { name: 'Kategorie' });
    await user.clear(box);
    await user.type(box, name);
    await user.click(await screen.findByRole('option', { name: new RegExp(name, 'u') }));
  };

  it('takes the sibling without deduction and comes back with a deductible category', async () => {
    const user = userEvent.setup();
    renderIn(<Proposed mark="document" />);
    expect(firstLine().getByText(/20\s% angenommen/u)).toBeInTheDocument();
    await pickCategory(user, 'Kfz-Kosten');
    expect(firstLine().getByLabelText('Steuercode')).toHaveValue('AT:vat.acquisition_non_deductible');
    expect(firstLine().getByTestId('owed-tax')).toHaveTextContent(/nicht abgezogen, sie zählt als Kosten/u);
    await pickCategory(user, 'Büromaterial');
    expect(firstLine().getByLabelText('Steuercode')).toHaveValue('AT:vat.acquisition');
    expect(firstLine().getByTestId('owed-tax')).toHaveTextContent(/zieht sie als Vorsteuer wieder ab/u);
  });

  it('never changes a code the person chose', async () => {
    const user = userEvent.setup();
    renderIn(<Proposed mark="document" />);
    await user.selectOptions(firstLine().getByLabelText('Steuercode'), 'AT:vat.acquisition');
    await pickCategory(user, 'Kfz-Kosten');
    expect(firstLine().getByLabelText('Steuercode')).toHaveValue('AT:vat.acquisition');
  });

  it('leaves a stored code alone that nothing proposed', async () => {
    const user = userEvent.setup();
    renderIn(<Proposed />);
    await pickCategory(user, 'Kfz-Kosten');
    expect(firstLine().getByLabelText('Steuercode')).toHaveValue('AT:vat.acquisition');
  });
});
