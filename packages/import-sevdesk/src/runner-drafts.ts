/**
 * The draft vouchers of the old system (status 50) as receipts in review (ADR-0042). Applied after the receipts of the open years, with the same
 * command (`receipt.import_open`, always with `leaveInReview`), the same reference (`voucher`, the id of the voucher) and the same original file.
 * Never booked, never matched, no payments. An issued invoice of the old system that a person chose to bring in (`fromInvoice`) is applied here too, as an income receipt
 * in review with the reference kind `invoice_receipt`; if the same invoice is (or was) an invoice of MARIE the receipt is not made (`open_invoice_receipt_conflict`). Also applies the vouchers a person chose to bring in for review (`as_receipt_for_review`, see `applyDecisions`): they
 * are drafts of the plan from then on. A revenue voucher among them (`direction: 'income'`) comes in as an income receipt: its categories are income categories and
 * its tax codes are those of the output side.
 *
 * Lenient on purpose: the receipt gets whatever the draft holds. What is lenient here is also what keeps the draft apart from the rest of the
 * open part: it asks nothing of the account mapping, and what does not fit is left out of the line, not made a reason to stop:
 *  - a position with a confirmed target of the account mapping comes in with that category and tax code, a position without one comes in
 *    without a category (the person chooses);
 *  - a category that is not an active expense category of the chart is left out of the line, and so is a tax code that is not valid for input tax on the
 *    date of the document, or whose rate does not fit the line.
 *
 * Resumable like the other open receipts: a draft that is there is not made again. A refusal is counted as `rejected:<code>` and the run goes on.
 */
import { encodeBase64 } from '@marie/files';
import { combinationKey, incomeTaxCodeFits, incomeTaxCodesOf, taxCodeFits } from './account-mapping.js';
import type { ImportPlan, PlannedDraftVoucher } from './plan.js';
import { rejectedReason } from './reasons.js';
import type { OpenYearCountry } from './account-mapping.js';
import type { OpenPartContext, OpenPartPorts } from './runner-open.js';
import { Refused } from './runner-open.js';
import type { AppliedDrafts } from './report.js';

/** The ports of the open part; without a country module no tax code is kept on a line (the person chooses them). */
export type DraftPorts = Omit<OpenPartPorts, 'country'> & { readonly country?: OpenYearCountry | undefined };

/** Applies `plan.draftVouchers`. `undefined`: the plan has none. */
/** The reference kind of an income receipt that was made of an issued invoice of the old system (never `invoice`: that is the kind of an invoice MARIE issued from one). */
export const INVOICE_RECEIPT_SOURCE_KIND = 'invoice_receipt';

/** What the drafts runner needs besides the open part's context: the references of the invoice receipts and of the invoices of earlier runs. */
export type DraftContext = OpenPartContext & {
  readonly knownInvoiceReceipts?: ReadonlyMap<string, string>;
  readonly knownInvoices?: ReadonlyMap<string, string>;
};

export async function applyDraftVouchers(plan: ImportPlan, ports: DraftPorts, context: DraftContext): Promise<AppliedDrafts | undefined> {
  const drafts = plan.draftVouchers;
  if (drafts.length === 0) return undefined;
  const { problems } = context;
  const accounts = (await ports.call('account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; active: boolean; kind: string; templateKey: string | null }>;
  const usableOf = (kind: 'expense' | 'income'): Map<string, string> =>
    new Map(accounts.filter((account) => account.templateKey !== null && account.kind === kind && account.active).map((account) => [account.templateKey as string, account.id]));
  const usableByKind = { expense: usableOf('expense'), income: usableOf('income') };
  const codesByDate = new Map<string, ReturnType<OpenYearCountry['taxCodes']>>();
  const codesOn = (date: string, income: boolean): ReturnType<OpenYearCountry['taxCodes']> => {
    const cacheKey = `${income ? 'income' : 'expense'}:${date}`;
    let codes = codesByDate.get(cacheKey);
    if (codes === undefined) {
      try {
        codes = ports.country === undefined ? [] : income ? incomeTaxCodesOf(ports.country, date) : ports.country.taxCodes(date);
      } catch {
        codes = [];
      }
      codesByDate.set(cacheKey, codes);
    }
    return codes;
  };

  const result = { created: 0, existing: 0, refused: {} as Record<string, number> };
  const plannedInvoiceIds = new Set(plan.openInvoices.map((invoice) => invoice.sourceId));
  for (const draft of drafts) {
    const fromInvoice = draft.fromInvoice === true;
    if ((fromInvoice ? context.knownInvoiceReceipts : context.knownVouchers)?.has(draft.sourceId) === true) {
      result.existing += 1;
      continue;
    }
    // the same invoice exists as an invoice of MARIE (planned that way in an earlier run): only one of the two is made
    if (fromInvoice && context.knownInvoices?.has(draft.sourceId) === true) {
      problems.add('open_invoice_receipt_conflict', 'invoice');
      continue;
    }
    // ... or is planned as an invoice now (the invoice mapping applies it): the invoice wins, nothing is made twice
    if (fromInvoice && plannedInvoiceIds.has(draft.sourceId)) {
      problems.add('open_invoice_receipt_conflict', 'invoice');
      continue;
    }
    const file = draft.fileName === null ? undefined : { fileName: draft.fileName, contentBase64: encodeBase64(await ports.readFile(draft.fileName)) };
    let made: Record<string, any>;
    try {
      made = await ports.call('receipt.import_open', {
        runId: context.runId,
        sourceSystem: context.sourceSystem,
        sourceKind: fromInvoice ? INVOICE_RECEIPT_SOURCE_KIND : 'voucher',
        sourceId: draft.sourceId,
        kind: draft.kind,
        supplierName: draft.supplierName,
        supplierVatId: draft.supplierVatId,
        documentNumber: draft.documentNumber,
        issueDate: draft.issueDate,
        dueDate: draft.dueDate,
        currency: draft.currency,
        netTotal: draft.netTotal,
        taxTotal: draft.taxTotal,
        grossTotal: draft.grossTotal,
        paymentHints: draft.iban === null ? {} : { iban: draft.iban },
        lines: linesOf(draft, plan, usableByKind[draft.direction ?? 'expense'], draft.issueDate === null ? [] : codesOn(draft.issueDate, draft.direction === 'income')),
        relatesTo: draft.relatesTo,
        leaveInReview: true,
        ...(draft.direction === 'income' && { direction: 'income' }),
        ...(file !== undefined && { file }),
      });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      const reason = rejectedReason(error.code);
      problems.add(reason, 'receipt');
      result.refused[reason] = (result.refused[reason] ?? 0) + 1;
      continue;
    }
    result[made['created'] === true ? 'created' : 'existing'] += 1;
    if (made['created'] === true) {
      if (made['fileShared'] === true) problems.add('file_content_shared', 'file');
      if (made['retentionBasis'] === 'capture_date') problems.add('retention_capture_date_used', 'file');
      if (made['retentionExpired'] === true) problems.add('retention_already_expired', 'file');
    }
  }
  context.log(`draft vouchers: ${result.created} receipts in review created, ${result.existing} already there`);
  return result;
}

function linesOf(draft: PlannedDraftVoucher, plan: ImportPlan, usable: ReadonlyMap<string, string>, codes: ReturnType<OpenYearCountry['taxCodes']>) {
  const income = draft.direction === 'income';
  return draft.lines.map((line) => {
    // an invoice's line: the confirmed target of the invoice mapping for its combination (nothing is guessed: no mapping, no target); a voucher's line: the account mapping's
    const target =
      draft.fromInvoice === true
        ? line.invoiceKey == null
          ? undefined
          : plan.invoiceTargets?.[line.invoiceKey]
        : line.accountingTypeId === null || line.rateBp === null
          ? undefined
          : plan.accountTargets[combinationKey(line.accountingTypeId, draft.taxType, draft.taxType === 'custom' ? draft.taxSetId : null, line.rateBp, income ? 'income' : 'expense')];
    const accountId = target === undefined ? null : (usable.get(target.category) ?? null);
    const code = target === undefined ? undefined : codes.find((candidate) => candidate.key === target.taxCodeKey);
    const fits = income ? incomeTaxCodeFits : taxCodeFits;
    const taxCodeKey = code !== undefined && code.direction !== (income ? 'input' : 'output') && line.rateBp !== null && fits(code, { rateBp: line.rateBp, taxZero: line.tax === 0 }) ? code.key : null;
    return { description: line.description, accountId, taxCodeKey, net: line.net, tax: line.tax, importedAsset: line.asset };
  });
}
