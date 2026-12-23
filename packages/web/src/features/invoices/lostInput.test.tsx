/**
 * Typed input must never get lost in the two draft editors (invoice and estimate): not through a late jump of the focus, not
 * through a save that runs between a change and its rendering, and not through the answer of a save that was started before it.
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes, type Reply } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const SCOPES = ['ledger:read', 'invoices:read', 'invoices:write', 'invoices:issue', 'estimates:read', 'estimates:write', 'estimates:issue', 'contacts:read'];
const SUGGESTION = {
  suggestions: [{ taxCodeKey: 'AT:vat.standard', reason: { 'de-AT': 'Inlandsumsatz: 20 %.', en: 'Domestic supply: 20 %.' }, noteKeys: [], isDefault: true, source: { citation: 'UStG § 10', url: 'https://example.test', checkedOn: '2026-11-26', reviewedByTaxAdvisor: false } }],
  noSuggestionReason: null,
  allowedCodes: [{ key: 'AT:vat.standard', rateBp: 2000, category: 'taxable', labels: { 'de-AT': '20 % Normalsteuersatz', en: '20% standard rate' } }],
};

interface SentLine {
  name: string;
  description?: unknown;
  quantity: string;
  unit: string;
  unitPrice: number;
}
interface Sent {
  lines: SentLine[];
  discount: unknown;
  headerText: string | null;
}

/** The draft as the server would answer: the lines it was sent, their net amounts and the total. */
const documentOf = (type: 'invoice' | 'estimate', sent?: Sent) => {
  const lines = (sent?.lines ?? []).map((line, index) => {
    const net = Math.round(line.unitPrice * Number(line.quantity));
    return {
      position: index + 1, name: line.name, description: line.description ?? null, quantity: line.quantity, quantityMilli: Number(line.quantity) * 1000, unit: line.unit, unitPrice: line.unitPrice, discountBp: null, discountAmount: null,
      accountId: 'a-inc', taxCodeKey: 'AT:vat.standard', rateBp: 2000, unitPriceNet: line.unitPrice, discountNet: 0, documentDiscountNet: 0, net, tax: Math.round(net / 5), gross: net + Math.round(net / 5), itemId: null,
    };
  });
  const net = lines.reduce((sum, line) => sum + line.net, 0);
  const tax = Math.round(net / 5);
  return {
    id: 'doc-1', type, kind: 'regular', expectedSupply: null, advanceInvoiceIds: [], advanceDeductions: [], creditLeft: null, deductedBy: [], settledBy: null, deductions: [], deductedAmount: 0, amountDue: 0, status: 'draft', overdue: false, expired: false, number: null,
    contactId: 'c-1', contactName: 'Muster GmbH', issueDate: '2026-11-26', serviceFrom: '2026-11-26', serviceTo: '2026-11-26', dueDate: '2026-12-26', validUntil: '2026-12-26', currency: 'EUR', language: 'de-AT', priceMode: 'net', title: null,
    headerText: sent?.headerText ?? null, footerText: null, paymentTerms: null, discount: sent?.discount ?? null, totals: { discountNet: 0, net, tax, gross: net + tax, byRate: [] }, paidAmount: 0, openAmount: 0, lines, organizationSnapshot: null, contactSnapshot: null,
    taxProfileSnapshot: null, legalNotes: null, acknowledgedWarnings: null, pdfFileId: null, contentHash: null, embeddedXml: null, xmlSkippedReason: null, issuedAt: null, payments: [], links: [], createdAt: '',
  };
};

describe.each(['invoice', 'estimate'] as const)('typed input in the %s editor', (type) => {
  /** Opens the editor on an empty draft; `hold` keeps back the answers of the saves until `release` is called. */
  async function open(hold = false) {
    const sent: Sent[] = [];
    const waiting: (() => void)[] = [];
    mockApi({
      ...signedInRoutes({ 'GET /api/auth/session': () => ok(sessionView({ scopes: SCOPES })) }),
      [`POST /api/commands/${type}.get`]: () => ok({ document: documentOf(type), issues: [], numberToBe: '2026-0001', deliveries: [] }),
      'POST /api/commands/invoice.tax_suggestion': () => ok(SUGGESTION),
      'POST /api/commands/invoice.validate': () => ok({ issues: [], canIssue: true, requiredNotes: [], simplified: false, numberToBe: '2026-0001', embeddedXml: true, xmlSkippedReason: null }),
      'POST /api/commands/contact.list': () => ok({ contacts: [], next: null }),
      [`POST /api/commands/${type}.draft.update`]: (call): Reply | Promise<Reply> => {
        const body = call.body as Sent;
        sent.push(body);
        const reply = ok(documentOf(type, body));
        return hold ? new Promise<Reply>((resolve) => waiting.push(() => resolve(reply))) : reply;
      },
    });
    renderApp(`/${type}s/doc-1`);
    const add = await screen.findByTestId('add-line');
    // Rows can be saved once the tax suggestion is known.
    await screen.findByTestId('tax-suggestion');
    return { sent, add, release: () => waiting.shift()?.() };
  }
  const field = (id: string): HTMLInputElement => document.getElementById(id) as HTMLInputElement;
  const state = (): string | null => screen.getByTestId('save-state').getAttribute('data-state');
  const pause = (ms: number): Promise<void> => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  it('a new line has the focus at once, and the focus never jumps back from the field the person went to next', async () => {
    const { add } = await open();
    fireEvent.click(add);
    expect(field('line-0-name')).toHaveFocus();
    // The next field before any timer has run: what a quick person, or a browser that is busy, does.
    act(() => field('line-0-price').focus());
    await pause(50);
    expect(field('line-0-price')).toHaveFocus();
  });

  it('the same after moving and after duplicating a line', async () => {
    const { add } = await open();
    fireEvent.click(add);
    fireEvent.change(field('line-0-name'), { target: { value: 'Workshop' } });
    fireEvent.click(add);
    fireEvent.click(screen.getByRole('button', { name: 'Position 1 nach unten' }));
    expect(field('line-1-name')).toHaveFocus();
    expect(field('line-1-name')).toHaveValue('Workshop');
    act(() => field('line-1-price').focus());
    await pause(50);
    expect(field('line-1-price')).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Weitere Aktionen für Position 2' }));
    await pause(20);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Position 2 duplizieren' }));
    expect(field('line-2-name')).toHaveFocus();
    act(() => field('line-2-quantity').focus());
    await pause(50);
    expect(field('line-2-quantity')).toHaveFocus();
  });

  it('a save that starts between a change and its rendering takes the change along', async () => {
    const { add, sent } = await open();
    fireEvent.click(add);
    fireEvent.change(field('line-0-name'), { target: { value: 'Workshop' } });
    fireEvent.change(field('line-0-price'), { target: { value: '100,00' } });
    const box = await screen.findByRole('textbox', { name: 'Beschreibung' });
    const { editor } = box as unknown as { editor: Editor };
    // Within one `act` nothing is rendered: the save (Ctrl+S, as the timer of the autosave) meets the change before React has drawn it.
    act(() => {
      editor.commands.insertContent('Zwei Tage vor Ort');
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
    });
    await waitFor(() => expect(state()).toBe('saved'), { timeout: 4000 });
    expect(JSON.stringify(sent.at(-1)?.lines)).toContain('Zwei Tage vor Ort');
  });

  it('what is typed while a save runs is neither overwritten by its answer nor shown as saved before it is', async () => {
    const user = userEvent.setup();
    const { add, sent, release } = await open(true);
    await user.click(add);
    await user.type(field('line-0-name'), 'Workshop');
    await waitFor(() => expect(sent).toHaveLength(1), { timeout: 4000 });
    expect(sent[0]?.lines).toEqual([{ name: 'Workshop', quantity: '1', unit: 'piece', unitPrice: 0 }]);

    await user.type(field('line-0-price'), '100,00');
    await user.type(field(`${type}-discount-value`), '10');
    act(() => release());
    await waitFor(() => expect(state()).toBe('dirty'));
    expect(field('line-0-price')).toHaveValue('100,00');
    expect(field(`${type}-discount-value`)).toHaveValue('10');
    expect(screen.queryByTestId('total-gross')).not.toBeInTheDocument();
    expect(screen.getByTestId('open-issue')).toBeDisabled();

    await waitFor(() => expect(sent).toHaveLength(2), { timeout: 4000 });
    act(() => release());
    await waitFor(() => expect(state()).toBe('saved'));
    expect(sent[1]?.lines).toEqual([{ name: 'Workshop', quantity: '1', unit: 'piece', unitPrice: 10_000 }]);
    expect(sent[1]?.discount).toEqual({ percentBp: 1000 });
  }, 15_000);
});
