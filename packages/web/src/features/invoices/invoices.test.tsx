import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, fail, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp, renderIn } from '../../test/render';
import { contactOptions } from '../contacts/ContactPicker';
import { LineEditor } from './LineEditor';
import { blankRow, issueTarget, readRow, type DocLine, type Row, type Suggestion, type Validation } from './model';
import { ValidationPanel } from './ValidationPanel';

afterEach(() => {
  vi.unstubAllGlobals();
  // Unfinished rows and the preview choice are kept in the browser: not from one test to the next.
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const LINE = (overrides: Partial<DocLine> = {}): DocLine => ({
  position: 1, name: 'Beratung', description: null, quantity: '1.5', quantityMilli: 1500, unit: 'hour', unitName: null, unitPrice: 12_000, discountBp: 1000, discountAmount: null, accountId: 'a-inc', taxCodeKey: 'AT:vat.standard', rateBp: 2000,
  unitPriceNet: 12_000, discountNet: 1800, documentDiscountNet: 0, net: 16_200, tax: 3240, gross: 19_440, itemId: null, ...overrides,
});

const SUGGESTION = (overrides: Partial<Suggestion> = {}): Suggestion => ({
  suggestions: [{ taxCodeKey: 'AT:vat.standard', reason: { 'de-AT': 'Inlandsumsatz: 20 %.', en: 'Domestic supply: 20 %.' }, noteKeys: [], isDefault: true, source: { citation: 'UStG § 10', url: 'https://example.test', checkedOn: '2026-11-26', reviewedByTaxAdvisor: false } }],
  noSuggestionReason: null,
  allowedCodes: [
    { key: 'AT:vat.standard', rateBp: 2000, category: 'taxable', labels: { 'de-AT': '20 % Normalsteuersatz', en: '20% standard rate' } },
    { key: 'AT:vat.reduced_10', rateBp: 1000, category: 'taxable', labels: { 'de-AT': '10 % ermäßigt', en: '10% reduced' } },
  ],
  ...overrides,
});

const ROW: Row = { ...blankRow(), name: 'Beratung', quantity: '1,5', unit: 'hour', price: '120,00', discountMode: 'percent', discount: '10' };

function lineEditor(props: Partial<Parameters<typeof LineEditor>[0]> = {}) {
  const calls: Record<string, unknown[]> = { change: [], move: [], duplicate: [], remove: [] };
  const view = renderIn(
    <table>
      <tbody>
        <LineEditor
      row={ROW}
      index={0}
      count={2}
      computed={LINE()}
      problems={[]}
      unsaved={false}
      currency="EUR"
      priceMode="net"
      suggestion={SUGGESTION()}
      accounts={[{ id: 'a-inc', name: 'Erlöse Beratung' }]}
      disabled={false}
      dragging={false}
      onChange={(patch) => calls['change']?.push(patch)}
      onMove={(delta) => calls['move']?.push(delta)}
      onDuplicate={() => calls['duplicate']?.push(true)}
      onRemove={() => calls['remove']?.push(true)}
      onDragStart={() => undefined}
      onDrop={() => undefined}
      {...props}
    />
      </tbody>
    </table>,
  );
  return { ...view, calls };
}

describe('the line editor', () => {
  it('shows what the server computed for the line as text, and nothing it would have to calculate itself', () => {
    lineEditor();
    expect(screen.getByTestId('line-result-0')).toHaveTextContent(/162,00 €.*USt 32,40 € · brutto 194,40 €/);
    // Edits the server has not seen yet: no stale amounts.
    lineEditor({ unsaved: true });
    expect(screen.getAllByTestId('line-result-0')[1]).toHaveTextContent('Erscheint nach dem Speichern');
  });

  it('labels the price by the price mode and offers the tax codes with the suggestion first', () => {
    lineEditor({ priceMode: 'gross' });
    expect(screen.getByLabelText('Einzelpreis brutto')).toBeInTheDocument();
    const select = screen.getByLabelText('Steuer');
    // The collapsed select shows the rate only; the list has the full labels, and a dot marks the suggestion.
    expect(within(select).getByRole('option', { name: /^20\s%$/ })).toBeInTheDocument();
    expect(within(select).getByRole('option', { name: '10 % ermäßigt' })).toBeInTheDocument();
    expect(screen.getByTitle('Vorschlag von MARIE')).toBeInTheDocument();
  });

  it('where the country module has no verified rule it asks the person to choose, in the line itself', () => {
    lineEditor({ suggestion: SUGGESTION({ suggestions: [], noSuggestionReason: { 'de-AT': 'Keine Regel.', en: 'No rule.' } }), problems: ['taxCode'] });
    expect(within(screen.getByLabelText('Steuer')).getByRole('option', { name: 'Wählen' })).toBeInTheDocument();
    expect(screen.getByText(/MARIE kennt dafür keine verifizierte Regel/)).toBeInTheDocument();
    expect(screen.getByLabelText('Steuer')).toHaveAttribute('aria-invalid', 'true');
  });

  it('marks unreadable fields and says why', () => {
    lineEditor({ problems: ['name', 'priceAmbiguous', 'quantity'] });
    expect(screen.getByText('Art und Umfang der Leistung fehlen.')).toBeInTheDocument();
    expect(screen.getByText(/Tausender oder Nachkommastellen/)).toBeInTheDocument();
    expect(screen.getByLabelText('Bezeichnung')).toHaveAttribute('aria-invalid', 'true');
  });

  it('reports edits, and moves, duplicates and removes by buttons and by Alt+arrows', async () => {
    const user = userEvent.setup();
    const { calls } = lineEditor();
    await user.type(screen.getByLabelText('Einzelpreis netto'), '5');
    expect(calls['change']?.[0]).toEqual({ price: '120,005' });
    await user.click(screen.getByRole('button', { name: 'Position 1 nach unten' }));
    expect(screen.getByRole('button', { name: 'Position 1 nach oben' })).toBeDisabled();
    // Duplicate and remove are in the "…" menu, a menu button that the keyboard opens too.
    const menuButton = screen.getByRole('button', { name: 'Weitere Aktionen für Position 1' });
    expect(menuButton).toHaveAttribute('aria-expanded', 'false');
    await user.click(menuButton);
    await user.click(screen.getByRole('menuitem', { name: 'Position 1 duplizieren' }));
    menuButton.focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Position 1 duplizieren' })).toHaveFocus();
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Position 1 entfernen' })).toHaveFocus();
    await user.keyboard('{Enter}');
    fireEvent.keyDown(screen.getByLabelText('Bezeichnung'), { key: 'ArrowDown', altKey: true });
    expect(calls['move']).toEqual([1, 1]);
    expect(calls['duplicate']).toHaveLength(1);
    expect(calls['remove']).toHaveLength(1);
  });
});

describe('reading a row', () => {
  it('turns the typed texts into the command line, and names what cannot be read', () => {
    expect(readRow(ROW, 'AT:vat.standard').input).toEqual({ name: 'Beratung', quantity: '1.5', unit: 'hour', unitPrice: 12_000, discountBp: 1000 });
    expect(readRow({ ...ROW, discountMode: 'amount', discount: '5,50', taxCodeKey: 'AT:vat.reduced_10', accountId: 'a-x' }, undefined).input).toMatchObject({ discountAmount: 550, taxCodeKey: 'AT:vat.reduced_10', accountId: 'a-x' });
    expect(readRow({ ...ROW, price: '1.234' }, 'AT:vat.standard').problems).toEqual(['priceAmbiguous']);
    expect(readRow({ ...ROW, name: ' ' }, 'AT:vat.standard').problems).toEqual(['name']);
    // No suggestion and no choice: not saveable yet.
    // a unit of one's own needs its name; the name is not sent with any other unit
    expect(readRow({ ...ROW, unit: 'own', unitName: ' ' }, 'AT:vat.standard').problems).toEqual(['unitName']);
    expect(readRow({ ...ROW, unit: 'own', unitName: ' Nacht ' }, 'AT:vat.standard').input).toMatchObject({ unit: 'own', unitName: 'Nacht' });
    expect(readRow({ ...ROW, unit: 'm2', unitName: 'Nacht' }, 'AT:vat.standard').input).not.toHaveProperty('unitName');
    expect(readRow(ROW, undefined)).toMatchObject({ input: undefined, problems: ['taxCode'] });
    expect(readRow(blankRow(), 'AT:vat.standard').blank).toBe(true);
  });

  it('maps a validation path to the place it belongs to', () => {
    expect(issueTarget('issueDate')).toEqual({ kind: 'field', id: 'invoice-issueDate' });
    expect(issueTarget('lines[2].description')).toEqual({ kind: 'line', index: 2, field: 'name' });
    expect(issueTarget('lines[0].tax')).toEqual({ kind: 'line', index: 0, field: 'taxCode' });
    expect(issueTarget('buyer.vatId')).toEqual({ kind: 'contact' });
    expect(issueTarget('seller.address')).toEqual({ kind: 'company' });
  });
});

const VALIDATION = (overrides: Partial<Validation> = {}): Validation => ({
  issues: [
    { id: 'tax_code_without_verified_rule@taxCode:AT:x', severity: 'warning', path: 'taxCode:AT:x', messageKey: 'tax_code_without_verified_rule', message: { 'de-AT': 'Keine verifizierte Regel.', en: 'No verified rule.' }, source: null },
    { id: 'AT:invoice.description_missing@lines[0].description', severity: 'error', path: 'lines[0].description', messageKey: 'AT:invoice.description_missing', message: { 'de-AT': 'Art und Umfang der Leistung fehlen.', en: 'The kind and scope of the supply are missing.' }, source: { citation: '§ 11 Abs 1 Z 3 lit c UStG: "die Menge und die handelsübliche Bezeichnung"', url: 'https://www.ris.bka.gv.at/x', checkedOn: '2026-11-26', reviewedByTaxAdvisor: false } },
  ],
  canIssue: false,
  requiredNotes: [{ key: 'AT:invoice_note.recipient_liable', texts: { 'de-AT': 'Steuerschuldnerschaft des Leistungsempfängers.', en: 'Reverse charge.' }, wordingNeedsReview: true }],
  simplified: false,
  numberToBe: '2026-0001',
  embeddedXml: true,
  xmlSkippedReason: null,
  ...overrides,
});

describe('the validation panel', () => {
  it('lists errors before warnings, each with its legal reference on demand, and lets warnings be acknowledged one by one', async () => {
    const user = userEvent.setup();
    const toggled: string[] = [];
    const goto: unknown[] = [];
    renderIn(<ValidationPanel validation={VALIDATION()} stale={false} acknowledged={new Set()} onToggle={(id) => toggled.push(id)} onGo={(target) => goto.push(target)} contactId="c-1" language="de-AT" />);
    const items = screen.getAllByRole('listitem').filter((item) => item.hasAttribute('data-issue-id'));
    expect(items.map((item) => item.getAttribute('data-severity'))).toEqual(['error', 'warning']);
    expect(screen.getByTestId('validation-summary')).toHaveTextContent('1 Fehler und 1 Hinweis');
    // The provision is behind a disclosure; a technical check says so instead.
    const error = items[0] as HTMLElement;
    expect(within(error).getByText(/die Menge und die handelsübliche Bezeichnung/)).not.toBeVisible();
    await user.click(within(error).getByText('Rechtsgrundlage'));
    expect(within(error).getByText(/die Menge und die handelsübliche Bezeichnung/)).toBeVisible();
    expect(within(error).getByRole('link', { name: 'https://www.ris.bka.gv.at/x' })).toHaveAttribute('href', 'https://www.ris.bka.gv.at/x');
    expect(within(error).getByText(/Nicht von einer Steuerberatung geprüft/)).toBeInTheDocument();
    await user.click(within(error).getByRole('button', { name: 'Zur Stelle' }));
    expect(goto).toEqual([{ kind: 'line', index: 0, field: 'name' }]);
    // Only a warning can be acknowledged.
    expect(within(error).queryByRole('checkbox')).not.toBeInTheDocument();
    await user.click(within(items[1] as HTMLElement).getByRole('checkbox', { name: 'Zur Kenntnis genommen' }));
    expect(toggled).toEqual(['tax_code_without_verified_rule@taxCode:AT:x']);
  });

  it('shows the notes as they will be printed, in the language of the invoice, marked where the wording needs review', () => {
    renderIn(<ValidationPanel validation={VALIDATION({ issues: [] })} stale={false} acknowledged={new Set()} onToggle={() => undefined} onGo={() => undefined} contactId="c-1" language="en" />);
    const notes = screen.getByTestId('invoice-notes');
    expect(within(notes).getByText('Reverse charge.')).toBeInTheDocument();
    expect(within(notes).getByText('Textvorschlag von MARIE, steuerlich nicht geprüft.')).toBeInTheDocument();
    expect(screen.getByText(/Die Prüfung hat nichts gefunden/)).toBeInTheDocument();
  });
});

describe('the contact picker', () => {
  const contact = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    id, kind: 'company', isBusiness: true, name, addressLine1: null, addressLine2: null, postalCode: null, city: null, country: 'AT', email: null, phone: null, vatId: null, isCustomer: true, isSupplier: false,
    defaultPaymentDays: null, defaultLanguage: null, eInvoiceConsent: false, eInvoiceConsentDate: null, notes: null, archivedAt: null, createdAt: '', updatedAt: '', ...extra,
  });

  it('builds options with the VAT ID and city as hints and keeps the contact of the draft even when it is archived', () => {
    const options = contactOptions([contact('c-1', 'Muster GmbH', { vatId: 'ATU12345678', city: 'Wien' }) as never], { id: 'c-9', name: 'Alt GmbH' });
    expect(options.map((option) => option.label)).toEqual(['Alt GmbH', 'Muster GmbH']);
    expect(options[1]?.hint).toBe('ATU12345678 · Wien');
  });

  it('is used in the new-invoice screen: type to narrow, choose, and the draft is created for that contact', async () => {
    const created: unknown[] = [];
    mockApi(
      signedInRoutes({
        'POST /api/commands/contact.list': () => ok({ contacts: [contact('c-1', 'Muster GmbH', { vatId: 'ATU12345678' }), contact('c-2', 'Beispiel KG')], next: null }),
        'POST /api/commands/invoice.draft.create': (call) => {
          created.push(call.body);
          return fail(422, 'domain_error', 'stop here', { code: 'profile_missing' });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/invoices/new');
    const field = await screen.findByRole('combobox', { name: 'Kunde' });
    await user.type(field, 'beisp');
    const list = await screen.findByRole('listbox');
    expect(within(list).getAllByRole('option')).toHaveLength(1);
    await user.click(within(list).getByRole('option', { name: /Beispiel KG/ }));
    await waitFor(() => expect(created).toEqual([{ contactId: 'c-2' }]));
    expect(await screen.findByText('Die Firmendaten oder die Steuereinstellungen fehlen.')).toBeInTheDocument();
  });
});

const LAYOUT_LIST = (own: boolean) => ({
  layouts: [
    { builtIn: true, key: 'marie_standard', id: null, name: 'MARIE Standard', versionNo: null, isStandard: !own, logoFileId: null },
    ...(own ? [{ builtIn: false, key: null, id: 'l-1', name: 'Briefpapier', versionNo: 2, isStandard: true, logoFileId: null }, { builtIn: false, key: null, id: 'l-2', name: 'Schlicht', versionNo: 1, isStandard: false, logoFileId: null }] : []),
  ],
});

describe('the draft editor', () => {
  const DRAFT = (overrides: Record<string, unknown> = {}) => ({
    id: 'inv-1', type: 'invoice', kind: 'regular', expectedSupply: null, advanceInvoiceIds: [], advanceDeductions: [], creditLeft: null, deductedBy: [], settledBy: null, deductions: [], deductedAmount: 0, amountDue: 0, status: 'draft', overdue: false, number: null, contactId: 'c-1', contactName: 'Muster GmbH', issueDate: '2026-11-26', serviceFrom: '2026-11-26', serviceTo: '2026-11-26', dueDate: '2026-12-26', currency: 'EUR',
    language: 'de-AT', priceMode: 'net', headerText: null, footerText: null, paymentTerms: null, discount: null, totals: { discountNet: 0, net: 0, tax: 0, gross: 0, byRate: [] }, paidAmount: 0, openAmount: 0, lines: [], organizationSnapshot: null, contactSnapshot: null,
    taxProfileSnapshot: null, legalNotes: null, acknowledgedWarnings: null, pdfFileId: null, contentHash: null, embeddedXml: null, xmlSkippedReason: null, issuedAt: null, payments: [], links: [], createdAt: '', ...overrides,
  });
  const routes = (overrides: Record<string, Handler> = {}) =>
    signedInRoutes({
      'POST /api/commands/invoice.get': () => ok({ document: DRAFT(), issues: [], numberToBe: '2026-0001' }),
      'POST /api/commands/invoice.tax_suggestion': () => ok(SUGGESTION()),
      'POST /api/commands/invoice.validate': () => ok(VALIDATION({ issues: [], canIssue: true })),
      'POST /api/commands/contact.list': () => ok({ contacts: [], next: null }),
      'GET /api/invoices/inv-1/preview.pdf': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no pdf in tests' } } }),
      ...overrides,
    });

  it('shows the number the invoice would get as a read-only field', async () => {
    mockApi(routes());
    renderApp('/invoices/inv-1');
    const field = await screen.findByLabelText('Rechnungsnummer');
    expect(field).toHaveValue('2026-0001');
    expect(field).toHaveAttribute('readonly');
    const hint = screen.getByText('wird beim Ausstellen vergeben');
    expect(field).toHaveAccessibleDescription('wird beim Ausstellen vergeben');
    expect(hint).toHaveAttribute('id', 'invoice-number-hint');
  });

  it('saves by itself after typing, sends only readable rows, and shows the totals the server returned', async () => {
    const saved: any[] = [];
    mockApi(
      routes({
        'POST /api/commands/invoice.draft.update': (call) => {
          saved.push(call.body);
          return ok(DRAFT({ lines: [LINE({ name: 'Beratung', unitPrice: 5000, discountBp: null, unitPriceNet: 5000, discountNet: 0, net: 5000, tax: 1000, gross: 6000, quantity: '1', quantityMilli: 1000, unit: 'piece' })], totals: { discountNet: 0, net: 5000, tax: 1000, gross: 6000, byRate: [{ taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 5000, tax: 1000 }] } }));
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/invoices/inv-1');
    await user.click(await screen.findByRole('button', { name: 'Position hinzufügen' }));
    await user.type(screen.getByLabelText('Bezeichnung'), 'Beratung');
    await user.type(screen.getByLabelText('Einzelpreis netto'), '50,00');
    // A second row that is not complete yet stays out of the save.
    await user.click(screen.getByRole('button', { name: 'Position hinzufügen' }));
    await user.type(screen.getAllByLabelText('Einzelpreis netto')[1] as HTMLElement, '7');
    await waitFor(() => expect(saved.length).toBeGreaterThan(0), { timeout: 4000 });
    const last = saved[saved.length - 1];
    expect(last.lines).toEqual([{ name: 'Beratung', quantity: '1', unit: 'piece', unitPrice: 5000 }]);
    expect(last).toMatchObject({ id: 'inv-1', contactId: 'c-1', issueDate: '2026-11-26', language: 'de-AT', priceMode: 'net' });
    expect(await screen.findByTestId('save-state')).toHaveTextContent('Gespeichert');
    // Arithmetic is the server's: its totals appear, in words and per rate.
    expect((await screen.findByTestId('total-gross')).textContent).toMatch(/60,00/);
    expect(screen.getByText('Netto 50,00 €, Steuer 10,00 €')).toBeInTheDocument();
    expect(screen.getByText('Steuersatz 20 % (20 % Normalsteuersatz)')).toBeInTheDocument();
  }, 15_000);

  it('says that a customer outside any verified rule needs a manual choice, and never picks a tax for the person', async () => {
    mockApi(
      routes({
        'POST /api/commands/invoice.tax_suggestion': () => ok(SUGGESTION({ suggestions: [], noSuggestionReason: { 'de-AT': 'Für Kunden außerhalb der EU gibt es keine verifizierte Regel.', en: 'No verified rule for customers outside the EU.' } })),
      }),
    );
    const user = userEvent.setup();
    renderApp('/invoices/inv-1');
    const note = await screen.findByTestId('tax-none');
    expect(note).toHaveTextContent('Für Kunden außerhalb der EU gibt es keine verifizierte Regel.');
    expect(note).toHaveTextContent('Steuerberater');
    await user.click(screen.getByRole('button', { name: 'Position hinzufügen' }));
    await user.type(screen.getByLabelText('Bezeichnung'), 'Beratung');
    await user.type(screen.getByLabelText('Einzelpreis netto'), '10');
    expect(screen.getByLabelText('Steuer')).toHaveValue('');
    expect(await screen.findByText(/Wählen Sie die Steuer für diese Position/)).toBeInTheDocument();
  });

  it('explains the resolver suggestion with its reason', async () => {
    mockApi(routes());
    renderApp('/invoices/inv-1');
    const note = await screen.findByTestId('tax-suggestion');
    expect(note).toHaveTextContent('20 % Normalsteuersatz vorgeschlagen · Inlandsumsatz');
    expect(note).toHaveTextContent('Inlandsumsatz: 20 %.');
    expect(within(note).getByText('Warum?')).toBeInTheDocument();
  });

  it('keeps issuing closed while there are errors or unacknowledged warnings, and says why', async () => {
    const user = userEvent.setup();
    mockApi(routes({ 'POST /api/commands/invoice.validate': () => ok(VALIDATION()) }));
    renderApp('/invoices/inv-1');
    const button = await screen.findByTestId('open-issue');
    await waitFor(() => expect(screen.getByTestId('issue-reason')).toHaveTextContent(/Fehler verhindert/));
    expect(button).toBeDisabled();
    void user;
  });

  it('opens the issue dialog with the number the server announces, the recipient, the totals and what becomes unchangeable', async () => {
    const issued: unknown[] = [];
    const user = userEvent.setup();
    mockApi(
      routes({
        'POST /api/commands/invoice.get': () => ok({ document: DRAFT({ lines: [LINE()], totals: { discountNet: 0, net: 16_200, tax: 3240, gross: 19_440, byRate: [{ taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 16_200, tax: 3240 }] } }), issues: [], numberToBe: '2026-0001' }),
        'POST /api/commands/invoice.validate': () => ok(VALIDATION({ issues: [{ id: 'w@x', severity: 'warning', path: 'issueDate', messageKey: 'w', message: { 'de-AT': 'Spät ausgestellt.', en: 'Late.' }, source: null }], canIssue: true })),
        'POST /api/commands/contact.get': () => ok({ contact: { id: 'c-1', kind: 'company', isBusiness: true, name: 'Muster GmbH', addressLine1: 'Hauptstraße 1', addressLine2: null, postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU12345678' }, inUse: false }),
        'POST /api/commands/invoice.issue': (call) => {
          issued.push(call.body);
          return ok(DRAFT({ status: 'issued', number: '2026-0001' }));
        },
      }),
    );
    renderApp('/invoices/inv-1');
    const open = await screen.findByTestId('open-issue');
    await waitFor(() => expect(open).toBeDisabled());
    await user.click(await screen.findByRole('checkbox', { name: 'Zur Kenntnis genommen' }));
    await waitFor(() => expect(screen.getByTestId('open-issue')).toBeEnabled());
    await user.click(screen.getByTestId('open-issue'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('issue-number')).toHaveTextContent('2026-0001');
    expect(within(dialog).getByText('Danach lässt sich nichts mehr ändern')).toBeInTheDocument();
    expect(await within(dialog).findByText('Hauptstraße 1')).toBeInTheDocument();
    expect(within(dialog).getByText(/194,40/)).toBeInTheDocument();
    expect(within(dialog).getByTestId('issue-acknowledged')).toHaveTextContent('Spät ausgestellt.');
    await user.click(within(dialog).getByRole('button', { name: 'Ausstellen als 2026-0001' }));
    await waitFor(() => expect(issued).toEqual([{ id: 'inv-1', acknowledgedWarnings: ['w@x'] }]));
  });

  it('asks to acknowledge a text that does not fit a frame of the layout, and sends the warning with the next try', async () => {
    const issued: { acknowledgedWarnings: string[] }[] = [];
    const user = userEvent.setup();
    mockApi(
      routes({
        'POST /api/commands/invoice.get': () => ok({ document: DRAFT({ lines: [LINE()], totals: { discountNet: 0, net: 16_200, tax: 3240, gross: 19_440, byRate: [{ taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 16_200, tax: 3240 }] } }), issues: [], numberToBe: '2026-0001' }),
        'POST /api/commands/invoice.validate': () => ok(VALIDATION({ issues: [], canIssue: true })),
        'POST /api/commands/contact.get': () => ok({ contact: { id: 'c-1', kind: 'company', isBusiness: true, name: 'Muster GmbH', addressLine1: 'Hauptstraße 1', addressLine2: null, postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU12345678' }, inUse: false }),
        'POST /api/commands/invoice.issue': (call) => {
          issued.push(call.body as { acknowledgedWarnings: string[] });
          if (!(call.body as { acknowledgedWarnings: string[] }).acknowledgedWarnings.includes('layout_content_overflows@layout')) {
            return fail(422, 'domain_error', 'Warnings need to be acknowledged (acknowledgedWarnings): layout_content_overflows@layout (the text does not fit the frame of contact in the layout: lines are cut off)', { code: 'warnings_not_acknowledged' });
          }
          return ok(DRAFT({ status: 'issued', number: '2026-0001' }));
        },
      }),
    );
    renderApp('/invoices/inv-1');
    await waitFor(() => expect(screen.getByTestId('open-issue')).toBeEnabled());
    await user.click(screen.getByTestId('open-issue'));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Ausstellen als 2026-0001' }));
    expect(await within(dialog).findByTestId('layout-overflow-notice')).toHaveTextContent('was nicht passt, wird nicht gedruckt');
    // The server's own English sentence is not shown next to the explanation.
    expect(within(dialog).queryByText(/Warnings need to be acknowledged/u)).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Zur Kenntnis nehmen und ausstellen' }));
    await waitFor(() => expect(issued).toHaveLength(2));
    expect(issued[1]).toEqual({ id: 'inv-1', acknowledgedWarnings: ['layout_content_overflows@layout'] });
  });

  it('stops autosave retrying on server failure until manual retry or a new edit', async () => {
    let attempts = 0;
    let shouldFail = true;
    const api = mockApi(
      routes({
        'POST /api/commands/invoice.draft.update': () => {
          attempts += 1;
          if (shouldFail) return fail(500, 'internal', 'boom');
          return ok(DRAFT({ headerText: 'Kopf 2' }));
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/invoices/inv-1');
    const headField = await screen.findByLabelText('Einleitungstext');
    await user.type(headField, 'Kopf 1');
    await waitFor(() => expect(attempts).toBe(1), { timeout: 4000 });
    expect(await screen.findByTestId('save-state')).toHaveAttribute('data-state', 'error');
    const retry = screen.getByTestId('save-retry');
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(api.callsTo('POST /api/commands/invoice.draft.update')).toHaveLength(1);

    shouldFail = false;
    await user.click(retry);
    await waitFor(() => expect(attempts).toBe(2), { timeout: 2000 });
    await waitFor(() => expect(screen.getByTestId('save-state')).toHaveAttribute('data-state', 'saved'));

    // Next error can also be cleared by a new edit after failure.
    shouldFail = true;
    await user.type(headField, '!');
    await waitFor(() => expect(attempts).toBe(3), { timeout: 4000 });
    expect(await screen.findByTestId('save-state')).toHaveAttribute('data-state', 'error');
    shouldFail = false;
    await user.type(headField, '!');
    await waitFor(() => expect(attempts).toBe(4), { timeout: 4000 });
    await waitFor(() => expect(screen.getByTestId('save-state')).toHaveAttribute('data-state', 'saved'));
  }, 15_000);

  describe('the layout choice', () => {
    const LAYOUT = (own: boolean) => ({ 'POST /api/commands/layout.list': () => ok(LAYOUT_LIST(own)) });
    const withStored = (own: boolean, stored: () => string | null, saved: any[]) =>
      routes({
        ...LAYOUT(own),
        'POST /api/commands/invoice.get': () => ok({ document: DRAFT({ layoutRef: stored(), effectiveLayout: { ref: null, name: 'Briefpapier', versionNo: 2 } }), issues: [], numberToBe: '2026-0001' }),
        'POST /api/commands/invoice.draft.update': (call) => {
          saved.push(call.body);
          return ok(DRAFT({ layoutRef: call.body.layoutRef ?? null, effectiveLayout: { ref: null, name: 'Briefpapier', versionNo: 2 } }));
        },
      });

    it('is not shown while the organization has no own layout', async () => {
      mockApi(withStored(false, () => null, []));
      renderApp('/invoices/inv-1');
      await screen.findByRole('button', { name: 'Position hinzufügen' });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(screen.queryByTestId('layout-choice')).toBeNull();
    });

    it('offers the standard, MARIE Standard and the own layouts, and sends the choice with the draft', async () => {
      const saved: any[] = [];
      mockApi(withStored(true, () => null, saved));
      const user = userEvent.setup();
      renderApp('/invoices/inv-1');
      const select = await screen.findByLabelText('Layout');
      expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(['Standard (Briefpapier)', 'MARIE Standard', 'Briefpapier', 'Schlicht']);
      expect(select).toHaveValue('');
      await user.selectOptions(select, 'l-2');
      await waitFor(() => expect(saved.at(-1)).toMatchObject({ layoutRef: 'l-2' }), { timeout: 4000 });
      await user.selectOptions(screen.getByLabelText('Layout'), 'marie_standard');
      await waitFor(() => expect(saved.at(-1)).toMatchObject({ layoutRef: 'marie_standard' }), { timeout: 4000 });
      await user.selectOptions(screen.getByLabelText('Layout'), '');
      await waitFor(() => expect(saved.at(-1)).toMatchObject({ layoutRef: null }), { timeout: 4000 });
    }, 15_000);

    it('shows the stored choice; a layout that was deleted shows the standard with a hint and is not sent again', async () => {
      const saved: any[] = [];
      mockApi(withStored(true, () => 'l-2', saved));
      const first = renderApp('/invoices/inv-1');
      expect(await screen.findByLabelText('Layout')).toHaveValue('l-2');
      expect(screen.queryByTestId('layout-choice-gone')).toBeNull();
      first.unmount();
      mockApi(withStored(true, () => 'l-gone', saved));
      renderApp('/invoices/inv-1');
      expect(await screen.findByLabelText('Layout')).toHaveValue('');
      expect(screen.getByTestId('layout-choice-gone')).toHaveTextContent('Das gewählte Layout wurde gelöscht');
      const user = userEvent.setup();
      await user.type(await screen.findByLabelText('Einleitungstext'), 'x');
      await waitFor(() => expect(saved.length).toBeGreaterThan(0), { timeout: 4000 });
      expect('layoutRef' in (saved.at(-1) ?? {})).toBe(false);
    }, 15_000);

    it('names the contact as the source of the first option when the contact\'s layout is in use', async () => {
      mockApi(
        routes({
          'POST /api/commands/layout.list': () => ok(LAYOUT_LIST(true)),
          'POST /api/commands/invoice.get': () => ok({ document: DRAFT({ layoutRef: null, effectiveLayout: { ref: 'l-2', name: 'Schlicht', versionNo: 1, source: 'contact' } }), issues: [], numberToBe: '2026-0001' }),
        }),
      );
      renderApp('/invoices/inv-1');
      const select = await screen.findByLabelText('Layout');
      expect(within(select).getAllByRole('option')[0]).toHaveTextContent('Vom Kontakt (Schlicht)');
      expect(select).toHaveValue('');
    });

    it('names the layout a reopened invoice was issued with', async () => {
      const saved: any[] = [];
      mockApi(
        routes({
          'POST /api/commands/layout.list': () => ok(LAYOUT_LIST(true)),
          'POST /api/commands/invoice.get': () => ok({ document: DRAFT({ reopened: true, status: 'issued', number: '2026-0001', revision: 1, layoutRef: null, effectiveLayout: { ref: 'l-2', name: 'Schlicht', versionNo: 1 } }), issues: [], numberToBe: null }),
        }),
      );
      renderApp('/invoices/inv-1');
      const select = await screen.findByLabelText('Layout');
      expect(within(select).getAllByRole('option')[0]).toHaveTextContent('Wie ausgestellt (Schlicht)');
      expect(saved).toEqual([]);
    });
  });
});

describe('the invoice list search', () => {
  it('asks the server, which also searches the text of the lines, after a short pause', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    mockApi(
      signedInRoutes({
        'POST /api/commands/invoice.list': (call) => {
          bodies.push(call.body as Record<string, unknown>);
          return ok({ documents: [], nextAfterId: null });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/invoices');
    const field = await screen.findByRole('searchbox', { name: 'Suchen' });
    await waitFor(() => expect(bodies.length).toBeGreaterThan(0));
    expect(bodies[0]).not.toHaveProperty('search');
    await user.type(field, 'Rahmen');
    await waitFor(() => expect(bodies.at(-1)).toMatchObject({ search: 'Rahmen', type: 'invoice' }));
  });
});
