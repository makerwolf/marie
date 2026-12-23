/** The contact person and "Ihre Referenz" in the draft editors (ADR-0071). */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const person = (id: string, name: string | null, extra: Record<string, unknown> = {}) => ({ id, contactId: 'c-1', name, department: null, function: null, email: null, phone: null, forInvoices: false, forEstimates: false, notes: null, archivedAt: null, createdAt: '', updatedAt: '', ...extra });

describe.each([
  ['invoice', '/invoices/d-1'],
  ['estimate', '/estimates/d-1'],
])('the contact person of an %s draft', (kind, path) => {
  it('is chosen from the persons of the customer or added there, and saved', async () => {
    const draft = {
      id: 'd-1', type: kind, status: 'draft', origin: 'marie', kind: 'regular', expectedSupply: null, advanceInvoiceIds: [], advanceDeductions: [], creditLeft: null, deductedBy: [], settledBy: null, deductions: [], deductedAmount: 0, amountDue: 0, reopened: false, overdue: false, expired: false,
      number: null, revision: 0, contactId: 'c-1', contactName: 'Muster GmbH', contactPersonId: null, contactPersonName: null, buyerReference: kind === 'invoice' ? 'KST 1' : null, buyerAddress: null, issueDate: '2026-12-01', serviceFrom: '2026-12-01', serviceTo: '2026-12-01', dueDate: '2026-12-15', validUntil: null, currency: 'EUR', language: 'de-AT', priceMode: 'net',
      title: null, printedTitle: null, headerText: null, footerText: null, paymentTerms: null, discount: null, totals: { discountNet: 0, net: 0, tax: 0, gross: 0, byRate: [] }, paidAmount: 0, openAmount: 0, lines: [],
      organizationSnapshot: null, contactSnapshot: null, taxProfileSnapshot: null, legalNotes: null, acknowledgedWarnings: null, pdfFileId: null, contentHash: null, embeddedXml: null, xmlSkippedReason: null, issuedAt: null, payments: [], links: [], createdAt: '',
    };
    let persons = [person('p-1', 'Anna Berger'), person('p-2', 'Alt', { archivedAt: '2026-01-01' })];
    const api = mockApi(
      signedInRoutes({
        'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read', 'invoices:read', 'invoices:write', 'estimates:read', 'estimates:write', 'contacts:read', 'contacts:write'] })),
        [`POST /api/commands/${kind}.get`]: () => ok({ document: draft, issues: [], numberToBe: '2026-0001' }),
        'POST /api/commands/invoice.tax_suggestion': () => ok({ suggestions: [], noSuggestionReason: null, allowedCodes: [] }),
        'POST /api/commands/invoice.validate': () => ok({ issues: [], canIssue: false, requiredNotes: [], simplified: false, numberToBe: '2026-0001', embeddedXml: true, xmlSkippedReason: null }),
        'POST /api/commands/contact.get': () => ok({ contact: { id: 'c-1', name: 'Muster GmbH', kind: 'company', addressLine1: null, addressLine2: null, postalCode: null, city: null, country: 'AT', vatId: null, buyerReference: 'KST 1' }, persons: [], inUse: true }),
        'POST /api/commands/contact.list': () => ok({ contacts: [], next: null }),
        'POST /api/commands/contact_person.list': () => ok({ persons }),
        'POST /api/commands/contact_person.create': (call) => {
          const created = person('p-3', call.body.name as string);
          persons = [...persons, created];
          return ok({ person: created });
        },
        [`POST /api/commands/${kind}.draft.update`]: (call) => ok({ ...draft, contactPersonId: call.body.contactPersonId }),
        [`GET /api/${kind}s/d-1/preview.pdf`]: () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no pdf in tests' } } }),
      }),
    );
    const saved = () => api.callsTo(`POST /api/commands/${kind}.draft.update`).at(-1)?.body;
    const user = userEvent.setup();
    renderApp(path);
    const choice = await screen.findByLabelText('Ansprechperson');
    await screen.findByRole('option', { name: 'Anna Berger' });
    expect([...choice.querySelectorAll('option')].map((option) => option.textContent)).toEqual(['Keine', 'Anna Berger']);
    await user.selectOptions(choice, 'p-1');
    await waitFor(() => expect(saved()).toMatchObject({ contactPersonId: 'p-1' }), { timeout: 4000 });

    await user.click(screen.getByRole('button', { name: 'Neue Ansprechperson' }));
    await user.type(screen.getByLabelText('Name'), 'Bert Neu');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(saved()).toMatchObject({ contactPersonId: 'p-3' }), { timeout: 4000 });
    expect(choice).toHaveValue('p-3');
    if (kind === 'invoice') {
      expect(screen.getByLabelText('Ihre Referenz')).toHaveValue('KST 1');
      expect(saved()).toMatchObject({ buyerReference: 'KST 1' });
    }
  });
});
