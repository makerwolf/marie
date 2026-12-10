/**
 * A regular invoice deducts advance invoices in parts (ADR-0047, section 6; slice 2a) over the in-memory stores with the real Austrian module: what is left of an
 * advance invoice, the amounts, the holding fast, the final invoice that deducts what is left, cancelling and reopening. The same paths against PostgreSQL, with
 * the guards, are in packages/db/src/advance-part-deduction.db.test.ts.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { PROFILE, austria, refused, run, setup, type Env } from './invoicing-setup.js';

describe('a regular invoice deducts advance invoices in parts (in memory, Austrian module)', () => {
  let env: Env;
  let customerId: string;

  beforeEach(async () => {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
    customerId = ((await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'] as { id: string }).id;
  });

  /** An issued advance invoice of `net` Euro (20 %) of which `paid` (gross, minor units) was received and posted. */
  async function advance(net: number, paid: number): Promise<string> {
    const issued = await run(env, 'invoice.issue', {
      id: (await run(env, 'invoice.draft.create', { contactId: customerId, kind: 'advance', issueDate: '2026-05-10', noSupplyTimeAgreed: true, lines: [{ description: 'Anzahlung', unitPrice: net * 100 }] }))['id'],
    });
    if (paid > 0) await pay(issued['id'], paid);
    return issued['id'];
  }
  async function pay(id: string, amount: number, date = '2026-05-12'): Promise<void> {
    const payment = await run(env, 'invoice.record_payment', { id, paymentDate: date, amount, account: 'bank' });
    await run(env, 'journal.post', { id: payment['entry'].id });
  }
  const regular = (net: number, extra: Record<string, unknown> = {}) =>
    run(env, 'invoice.draft.create', { contactId: customerId, issueDate: '2026-06-10', serviceFrom: '2026-06-01', serviceTo: '2026-06-01', lines: [{ description: 'Leistung', unitPrice: net * 100 }], ...extra });
  const get = async (id: string) => run(env, 'invoice.get', { id });
  const doc = async (id: string) => (await get(id))['document'] as Record<string, any>;

  it('two invoices take parts of one advance invoice and a third beyond what is left is refused; the advance invoice keeps its state and shows what is left', async () => {
    const a = await advance(1000, 1200_00);
    const first = await regular(400, { advanceDeductions: [{ advanceInvoiceId: a, amount: 300_00 }] });
    // the draft shows its plan: the share of the tax of that rate, the net is the rest
    expect((await get(first['id']))['advancePlan']).toMatchObject({ deductedAmount: 300_00, amountDue: 180_00, problems: [], deductions: [{ advanceInvoiceId: a, taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 250_00, tax: 50_00 }] });
    const issued1 = await run(env, 'invoice.issue', { id: first['id'] });
    expect(issued1).toMatchObject({ status: 'issued', deductedAmount: 300_00, openAmount: 180_00, advanceDeductions: [{ advanceInvoiceId: a, amount: 300_00 }] });
    expect(await doc(a)).toMatchObject({ status: 'paid', creditLeft: { gross: 900_00, net: 750_00, tax: 150_00 }, deductedBy: [{ documentId: issued1['id'], gross: 300_00 }] });
    expect((await doc(a))['links']).toEqual(expect.arrayContaining([expect.objectContaining({ fromDocumentId: issued1['id'], toDocumentId: a, relation: 'deducts_from' })]));

    const second = await run(env, 'invoice.issue', { id: (await regular(500, { advanceDeductions: [{ advanceInvoiceId: a, amount: 500_00 }] }))['id'] });
    expect(second).toMatchObject({ deductedAmount: 500_00, openAmount: 100_00 });
    expect((await doc(a))['creditLeft']).toMatchObject({ gross: 400_00 });

    // 400 are left: 600 cannot be taken, and the plan says so before the issue
    const third = await regular(500, { advanceDeductions: [{ advanceInvoiceId: a, amount: 600_00 }] });
    expect((await get(third['id']))['advancePlan']['problems']).toEqual([expect.objectContaining({ code: 'deduction_amount_too_large', params: expect.objectContaining({ advanceInvoiceId: a, net: 600_00, netLeft: 400_00 }) })]);
    expect(await refused(env, 'invoice.issue', { id: third['id'] })).toMatchObject({ code: 'deduction_amount_too_large' });
    // what is left, without an amount, is what is taken
    await run(env, 'invoice.draft.update', { id: third['id'], advanceDeductions: [{ advanceInvoiceId: a }] });
    expect(await run(env, 'invoice.issue', { id: third['id'] })).toMatchObject({ deductedAmount: 400_00, openAmount: 200_00 });
    expect(await doc(a)).toMatchObject({ status: 'paid', creditLeft: { gross: 0, byRate: [] } });
    // nothing is left now: a plan problem of its own
    const fourth = await regular(100, { advanceDeductions: [{ advanceInvoiceId: a }] });
    expect((await get(fourth['id']))['advancePlan']['problems']).toEqual([expect.objectContaining({ code: 'advance_nothing_left' })]);
    expect(await refused(env, 'invoice.issue', { id: fourth['id'] })).toMatchObject({ code: 'advance_nothing_left' });
  });

  it('the issue freezes the block of deductions for the page and carries the e-invoice data of a regular invoice (slice 2b)', async () => {
    const a = await advance(1000, 1200_00);
    const issued = await run(env, 'invoice.issue', { id: (await regular(400, { advanceDeductions: [{ advanceInvoiceId: a, amount: 300_00 }] }))['id'] });
    expect(issued).toMatchObject({ embeddedXml: true, deductedAmount: 300_00, openAmount: 180_00 });
    const stored = await doc(issued['id']);
    expect(stored).toMatchObject({ kind: 'regular' });
    // no warning of the final invoice ("nothing received") for a regular one
    expect(JSON.stringify(stored)).not.toContain('advance_not_paid');
  });

  it('an advance invoice stays payable after a deduction, and what is paid later is left for a later invoice', async () => {
    const a = await advance(1000, 600_00);
    expect(await doc(a)).toMatchObject({ status: 'partly_paid', creditLeft: { gross: 600_00 } });
    const first = await run(env, 'invoice.issue', { id: (await regular(500, { advanceDeductions: [{ advanceInvoiceId: a }] }))['id'] });
    expect(first).toMatchObject({ status: 'paid', deductedAmount: 600_00 });
    expect(await doc(a)).toMatchObject({ status: 'partly_paid', creditLeft: { gross: 0 } });
    await pay(a, 600_00, '2026-06-20');
    expect(await doc(a)).toMatchObject({ status: 'paid', paidAmount: 1200_00, creditLeft: { gross: 600_00 } });
    const later = await run(env, 'invoice.issue', { id: (await regular(800, { advanceDeductions: [{ advanceInvoiceId: a }] }))['id'] });
    expect(later).toMatchObject({ deductedAmount: 600_00, openAmount: 360_00 });
    // candidates: only advance invoices with something left are offered to an invoice that deducts in parts
    const draft = await regular(100);
    expect((await run(env, 'invoice.advance_candidates', { contactId: customerId, finalId: draft['id'] }))['candidates']).toEqual([]);
  });

  it('candidates for an invoice that deducts show what is left per rate', async () => {
    const a = await advance(1000, 1200_00);
    await run(env, 'invoice.issue', { id: (await regular(400, { advanceDeductions: [{ advanceInvoiceId: a, amount: 300_00 }] }))['id'] });
    const draft = await regular(100);
    const list = (await run(env, 'invoice.advance_candidates', { contactId: customerId, finalId: draft['id'] }))['candidates'] as Array<Record<string, any>>;
    expect(list).toEqual([expect.objectContaining({ id: a, receivedGross: 1200_00, leftGross: 900_00, leftByRate: [{ taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 750_00, tax: 150_00 }], namedByThisFinal: false })]);
    // for a final invoice the advance invoice is listed whatever is left
    expect(((await run(env, 'invoice.advance_candidates', { contactId: customerId, for: 'final' }))['candidates'] as unknown[]).length).toBe(1);
  });

  it('a final invoice deducts what is left of each advance invoice and settles it', async () => {
    const a = await advance(1000, 1200_00);
    await run(env, 'invoice.issue', { id: (await regular(400, { advanceDeductions: [{ advanceInvoiceId: a, amount: 300_00 }] }))['id'] });
    const final = await run(env, 'invoice.draft.create', { contactId: customerId, kind: 'final', advanceInvoiceIds: [a], issueDate: '2026-07-01', serviceFrom: '2026-06-01', serviceTo: '2026-06-30', lines: [{ description: 'Gesamtleistung', unitPrice: 2000_00 }] });
    expect((await get(final['id']))['advancePlan']).toMatchObject({ deductedAmount: 900_00, amountDue: 1500_00, problems: [] });
    const issued = await run(env, 'invoice.issue', { id: final['id'] });
    expect(issued).toMatchObject({ deductedAmount: 900_00, openAmount: 1500_00 });
    expect(await doc(a)).toMatchObject({ status: 'settled', settledBy: { id: issued['id'] } });
    // both the invoice and the final invoice stay on the advance invoice as deductions
    expect((await doc(a))['deductedBy']).toHaveLength(2);
  });

  it('a draft names advanceDeductions or advanceInvoiceIds, not both; not with a discount; not on an advance invoice', async () => {
    const a = await advance(1000, 1200_00);
    expect(await refused(env, 'invoice.draft.create', { contactId: customerId, kind: 'final', advanceInvoiceIds: [a], advanceDeductions: [{ advanceInvoiceId: a }], lines: [{ description: 'x', unitPrice: 100_00 }] })).toMatchObject({ code: 'invalid_input' });
    expect(await refused(env, 'invoice.draft.create', { contactId: customerId, advanceInvoiceIds: [a], advanceDeductions: [{ advanceInvoiceId: a }], lines: [{ description: 'x', unitPrice: 100_00 }] })).toMatchObject({ code: 'invalid_input' });
    expect(await refused(env, 'invoice.draft.create', { contactId: customerId, advanceDeductions: [{ advanceInvoiceId: a }], discount: { percentBp: 1000 }, lines: [{ description: 'x', unitPrice: 100_00 }] })).toMatchObject({ code: 'document_discount_not_allowed' });
    const plain = await regular(100, { advanceDeductions: [{ advanceInvoiceId: a }] });
    expect(await refused(env, 'invoice.draft.update', { id: plain['id'], discount: { percentBp: 1000 } })).toMatchObject({ code: 'document_discount_not_allowed' });
    expect(await refused(env, 'invoice.draft.update', { id: plain['id'], advanceInvoiceIds: [a] })).toMatchObject({ code: 'invalid_input' });
    expect(await refused(env, 'invoice.draft.create', { contactId: customerId, kind: 'advance', noSupplyTimeAgreed: true, advanceDeductions: [{ advanceInvoiceId: a }], lines: [{ description: 'x', unitPrice: 100_00 }] })).toMatchObject({ code: 'invalid_input' });
    // another contact's advance invoice is refused
    const other = ((await run(env, 'contact.create', { name: 'Andere GmbH', addressLine1: 'Weg 1', postalCode: '1010', city: 'Wien', country: 'AT' }))['contact'] as { id: string }).id;
    expect(await refused(env, 'invoice.draft.create', { contactId: other, advanceDeductions: [{ advanceInvoiceId: a }], lines: [{ description: 'x', unitPrice: 100_00 }] })).toMatchObject({ code: 'advance_invoice_invalid' });
  });

  it('while an invoice deducts, the advance invoice is neither cancelled nor reopened, and a refund is limited to what is left', async () => {
    const a = await advance(1000, 1200_00);
    const first = await run(env, 'invoice.issue', { id: (await regular(400, { advanceDeductions: [{ advanceInvoiceId: a, amount: 300_00 }] }))['id'] });
    expect(await refused(env, 'invoice.cancel', { id: a })).toMatchObject({ code: 'advance_deducted' });
    expect(await refused(env, 'invoice.reopen', { id: a })).toMatchObject({ code: 'advance_deducted' });
    expect(await refused(env, 'invoice.record_refund', { id: a, refundDate: '2026-06-20', amount: 900_01, account: 'bank' })).toMatchObject({ code: 'advance_credit_held' });
    const refund = await run(env, 'invoice.record_refund', { id: a, refundDate: '2026-06-20', amount: 900_00, account: 'bank' });
    await run(env, 'journal.post', { id: refund['entry'].id });
    expect(await doc(a)).toMatchObject({ status: 'partly_paid', creditLeft: { gross: 0 } });
    // cancelling the invoice that deducts frees the amount: what is left is what is paid and not deducted
    await run(env, 'invoice.cancel', { id: first['id'] });
    expect(await doc(a)).toMatchObject({ deductedBy: [], creditLeft: { gross: 300_00 } });
    expect((await doc(first['id']))['status']).toBe('cancelled');
  });

  it('an invoice that its deductions cover is issued as paid with no entry, and can be cancelled and reopened like a final invoice', async () => {
    const a = await advance(1000, 1200_00);
    const full = await run(env, 'invoice.issue', { id: (await regular(1000, { advanceDeductions: [{ advanceInvoiceId: a }] }))['id'] });
    expect(full).toMatchObject({ status: 'paid', deductedAmount: 1200_00, openAmount: 0, amountDue: 0, payments: [] });
    const reopened = await run(env, 'invoice.reopen', { id: full['id'] });
    expect(reopened['document']).toMatchObject({ reopened: true });
    // reopened, its deductions are released: the advance invoice shows the whole again
    expect(await doc(a)).toMatchObject({ deductedBy: [], creditLeft: { gross: 1200_00 } });
    // taken in part this time, issued again under the same number
    // (the headline changes too: the printed invoice does not show the deductions before slice 2b, and an identical file is not a new revision)
    await run(env, 'invoice.draft.update', { id: full['id'], headerText: 'Korrigiert', advanceDeductions: [{ advanceInvoiceId: a, amount: 700_00 }] });
    const again = await run(env, 'invoice.issue', { id: full['id'] });
    expect(again).toMatchObject({ number: full['number'], status: 'issued', deductedAmount: 700_00, openAmount: 500_00 });
    expect(await doc(a)).toMatchObject({ deductedBy: [{ documentId: full['id'], gross: 700_00 }], creditLeft: { gross: 500_00 } });
    // restoring puts the earlier revision back, with what it deducted
    await run(env, 'invoice.reopen', { id: full['id'] });
    await run(env, 'invoice.reopen.cancel', { id: full['id'] });
    expect(await doc(full['id'])).toMatchObject({ status: 'issued', deductedAmount: 700_00, advanceDeductions: [{ advanceInvoiceId: a, amount: 700_00 }] });
    // cancelled, it frees what it took
    await run(env, 'invoice.cancel', { id: full['id'] });
    expect(await doc(a)).toMatchObject({ deductedBy: [], creditLeft: { gross: 1200_00 } });
  });

  it('a fully covered invoice is cancelled while it is paid by its deductions', async () => {
    const a = await advance(1000, 1200_00);
    const full = await run(env, 'invoice.issue', { id: (await regular(1000, { advanceDeductions: [{ advanceInvoiceId: a }] }))['id'] });
    expect((await doc(full['id']))['status']).toBe('paid');
    await run(env, 'invoice.cancel', { id: full['id'] });
    expect(await doc(a)).toMatchObject({ status: 'paid', deductedBy: [], creditLeft: { gross: 1200_00 } });
  });

  it('only the tax codes and rates the invoice has lines of are taken from when an amount is given', async () => {
    // an advance invoice with two rates: 10 % reduced and 20 % standard, both received in full
    const issued = await run(env, 'invoice.issue', {
      id: (await run(env, 'invoice.draft.create', { contactId: customerId, kind: 'advance', issueDate: '2026-05-10', noSupplyTimeAgreed: true, lines: [{ description: 'Standard', unitPrice: 100_00 }, { description: 'Ermäßigt', unitPrice: 100_00, taxCodeKey: 'AT:vat.reduced_10' }] }))['id'],
    });
    await pay(issued['id'], 120_00 + 110_00);
    // an invoice with a line at 20 % only takes the 20 % share, whichever amount within it
    const only20 = await run(env, 'invoice.issue', { id: (await regular(100, { advanceDeductions: [{ advanceInvoiceId: issued['id'], amount: 50_00 }] }))['id'] });
    expect(only20).toMatchObject({ deductedAmount: 50_00, deductions: [{ rateBp: 2000, net: 41_67, tax: 8_33 }] });
    expect((await doc(issued['id']))['creditLeft']).toMatchObject({ gross: 180_00, byRate: [{ rateBp: 1000, net: 100_00, tax: 10_00 }, { rateBp: 2000, net: 58_33, tax: 11_67 }] });
    // more than the 20 % rate holds cannot be taken by an invoice that has lines at 20 % only
    const toomuch = await regular(100, { advanceDeductions: [{ advanceInvoiceId: issued['id'], amount: 100_00 }] });
    expect((await get(toomuch['id']))['advancePlan']['problems']).toEqual([expect.objectContaining({ code: 'deduction_amount_too_large' })]);
  });
});
