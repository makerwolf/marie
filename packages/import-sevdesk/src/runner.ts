/**
 * Applies a plan through MARIE's command layer, as the human actor the caller supplies: every account, receipt and
 * entry is made by a command (validated, audited, one transaction each, external reference written with the record).
 * The runner knows no database and no file system path: it talks to an `execute` function and a file reader.
 *
 * Order: accounts, bank accounts with their seam and the old transactions (only with a bank mapping; a check account mapped to the
 * cash box makes none and is looked up as the cash account of the organization), receipts (with their
 * files), entries, the links of payments to the old transactions, then the accounts are archived and the years closed, then
 * the contacts (every real run; ordinary contacts, which decide nothing about a year), then the receipts of open years
 * (only with an account mapping; `runner-open.ts`), which are ordinary receipts, and last the issued invoices of open years
 * (only with an invoice mapping; `runner-invoices.ts`): issued documents with their original PDF, paid the ordinary way, and the
 * number series of MARIE moved past the old numbers. A run
 * that stops half-way leaves consistent records (each command is atomic) and no closed year; running again skips
 * what exists (the plan is matched to the external references) and continues. A year is closed only when nothing
 * in it failed.
 */
import type { ExecutionResult } from '@marie/core';
import { encodeBase64 } from '@marie/files';
import { Problems, rejectedReason, type RecordKind } from './reasons.js';
import { applyInvoiceArchive, entryRefKey } from './runner-archive.js';
import { fillAssetDetails } from './runner-assets.js';
import { addContactDetailsInBatches, contactDetailTargets } from './runner-contact-persons.js';
import { fillTitles } from './runner-titles.js';
import { SOURCE_SYSTEM, refKey, type ImportPlan, type PlannedEntry, type PlannedReceipt } from './plan.js';
import { applyDraftVouchers } from './runner-drafts.js';
import { Refused, beginOpenReceipts } from './runner-open.js';
import { applyEstimateLinks } from './runner-estimate-links.js';
import { applyEstimates } from './runner-estimates.js';
import { applyReceiptSeries } from './runner-series.js';
import { beginOpenInvoices } from './runner-invoices.js';
import { applySettlements } from './runner-settlements.js';
import { applyTaxOfficePayments } from './runner-tax-office.js';
import type { AppliedBank, AppliedSummary } from './report.js';
import type { OpenYearCountry } from './account-mapping.js';
import type { TreatmentSpan } from './vat-payment.js';
import { TAX_PROFILE_MISSING, taxProfileGapMessage, taxProfileGapsOf, type TaxProfileSpan } from './tax-profile-coverage.js';

export interface RunnerPorts {
  /** Runs one command as the importing user. */
  execute(name: string, input: unknown): Promise<ExecutionResult>;
  /** The bytes of a voucher file of the export, by the name the plan holds. */
  readFile(fileName: string): Promise<Uint8Array>;
  /** The transaction file of the export (`checkAccountTransactions.json`); only asked for when the plan has bank accounts. */
  readTransactionFile?(): Promise<Uint8Array>;
  /** The country of the plan for open years (a port, as in the plan); needed when the plan has receipts of open years. */
  readonly openYearCountry?: OpenYearCountry;
  /** The organization's base currency (ISO 4217); falls back to `plan.baseCurrency` when omitted. */
  readonly baseCurrency?: string;
}

export interface RunnerOptions {
  /** Progress, counts only. */
  readonly log?: (line: string) => void;
  /** SHA-256 of the manifest that sealed the export; recorded on the run. Omitted for an unsealed export. */
  readonly manifestSha256?: string | undefined;
  /** Counts the caller adds to what is recorded on the run (for example how many decisions of each choice the plan carried). Counts only, never values of the source. */
  readonly runCounts?: Readonly<Record<string, unknown>> | undefined;
}

export class RunnerError extends Error {
  /** A stable code for a refusal that has one (`import_tax_profile_missing`); undefined otherwise. */
  readonly code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
    this.name = 'RunnerError';
  }
}

type Output = Record<string, any>;

export async function applyPlan(plan: ImportPlan, ports: RunnerPorts, options: RunnerOptions = {}): Promise<AppliedSummary> {
  const log = options.log ?? (() => undefined);
  if (plan.blockingResources.length > 0) {
    throw new RunnerError(`The export lacks essential resources (${plan.blockingResources.join(', ')}); refusing to import a plan built without them.`);
  }
  if ((plan.openReceipts.length > 0 || plan.openInvoices.length > 0 || plan.estimates.length > 0) && ports.openYearCountry === undefined) {
    throw new RunnerError('The plan has receipts or invoices of open years but the runner has no country to check their tax codes against.');
  }
  const problems = new Problems();
  const counts = { accounts: { created: 0, existing: 0 }, receipts: { created: 0, existing: 0 }, entries: { created: 0, existing: 0 }, contacts: { created: 0, existing: 0 }, items: { created: 0, existing: 0 } };
  let filesStored = 0;
  let archived = 0;
  const failedYears = new Set<number>();
  const yearsClosed: number[] = [];

  const call = async (name: string, input: unknown): Promise<Output> => {
    const result = await ports.execute(name, input);
    if (result.status === 'executed') return result.output as Output;
    if (result.status === 'rejected') throw new Refused(result.code ?? result.reason);
    throw new RunnerError(`${name} was held for confirmation; the import must run as a person.`);
  };

  // before the first write: every year the run books into needs a tax profile, or the bookings fail one by one
  // (the periods are read also when closed years hold VAT payments: the report compares them with the treatment of the profile)
  let taxTreatments: TreatmentSpan[] = [];
  if (taxProfileGapsOf(plan, []).length > 0 || plan.closedVatPayments.length > 0) {
    const { periods } = (await call('tax_profile.list', {})) as { periods: Array<TaxProfileSpan & { profitVatTreatment?: 'net' | 'gross' }> };
    const missing = taxProfileGapsOf(plan, periods);
    if (missing.length > 0) throw new RunnerError(taxProfileGapMessage(missing, periods), TAX_PROFILE_MISSING);
    taxTreatments = periods.flatMap((period) => (period.profitVatTreatment === undefined ? [] : [{ validFrom: period.validFrom, validTo: period.validTo, profitVatTreatment: period.profitVatTreatment }]));
  }

  const run = await call('import.start_run', { sourceSystem: SOURCE_SYSTEM, cutoverDate: plan.cutover, closedThroughYear: plan.closedThroughYear, ...(options.manifestSha256 !== undefined && { manifestSha256: options.manifestSha256 }) });
  const runId = run['id'] as string;

  try {
    // what an earlier run made
    const known = new Map<string, Map<string, string>>();
    /** The fingerprint of the source row that a reference was written with, by kind and source id (only the kinds that keep one; ids of two kinds may be equal). */
    const fingerprints = new Map<string, string | null>();
    const refsOf = async (kind: string): Promise<Map<string, string>> => {
      const found = new Map<string, string>();
      let afterId: string | undefined;
      for (;;) {
        const page = await call('import.list_refs', { sourceSystem: SOURCE_SYSTEM, sourceKind: kind, limit: 1000, ...(afterId !== undefined && { afterId }) });
        for (const reference of page['references'] as Array<{ sourceId: string; targetId: string; sourceFingerprint: string | null }>) {
          found.set(reference.sourceId, reference.targetId);
          if (kind === 'contact' || kind === 'part') fingerprints.set(`${kind}:${reference.sourceId}`, reference.sourceFingerprint);
        }
        afterId = (page['nextAfterId'] as string | null) ?? undefined;
        if (afterId === undefined) return found;
      }
    };
    for (const kind of ['booking_account', 'check_account', 'technical_account', 'voucher', 'payment_link', 'unlinked_payment', 'contact', 'part', 'invoice', 'invoice_receipt', 'estimate']) known.set(kind, await refsOf(kind));

    // accounts
    const accountIds = new Map<string, string>();
    /** The system account `private`, the parent of the private accounts of closed years (ADR-0040); looked up when the first one is made. */
    let privateParentId: string | null | undefined;
    for (const account of plan.accounts) {
      const existing = known.get(account.ref.kind)?.get(account.ref.id);
      if (existing !== undefined) {
        accountIds.set(refKey(account.ref), existing);
        counts.accounts.existing += 1;
        continue;
      }
      try {
        if (account.privateKind !== undefined && privateParentId === undefined) {
          const listed = (await call('account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; systemRole: string | null }>;
          privateParentId = listed.find((candidate) => candidate.systemRole === 'private')?.id ?? null;
        }
        const output = await call('import.account', {
          runId,
          sourceSystem: SOURCE_SYSTEM,
          sourceKind: account.ref.kind,
          sourceId: account.ref.id,
          ...(account.sourceNumber !== null && { sourceNumber: account.sourceNumber }),
          key: account.key,
          name: account.name,
          kind: account.accountKind,
          ...(account.privateKind !== undefined && privateParentId !== null && privateParentId !== undefined && { parentId: privateParentId }),
        });
        accountIds.set(refKey(account.ref), output['id'] as string);
        counts.accounts[output['created'] === true ? 'created' : 'existing'] += 1;
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        problems.add(rejectedReason(error.code), 'account');
      }
    }
    log(`accounts: ${counts.accounts.created} created, ${counts.accounts.existing} already there`);

    // bank accounts and the transactions of the old system (only for the check accounts the person mapped)
    const bankOf = new Map<string, { readonly bankAccountId: string }>();
    const bank = {
      accounts: { created: 0, existing: 0 },
      statements: { created: 0, existing: 0 },
      transactions: { added: 0, duplicates: 0, skippedAfterSeam: 0, skippedZero: 0, unreadable: {} as Record<string, number> },
      matches: { created: 0, existing: 0 },
    };
    if (plan.bankAccounts.length > 0) {
      let transactionFile: string | undefined;
      for (const planned of plan.bankAccounts) {
        let bankAccountId: string;
        let currentSeam: string | null;
        try {
          const output = await call('import.bank_account', {
            runId,
            sourceSystem: SOURCE_SYSTEM,
            sourceKind: 'bank_account',
            sourceId: planned.checkAccountId,
            name: planned.name,
            iban: planned.iban,
            startDate: planned.startDate,
          });
          const account = output['bankAccount'] as { id: string; ledgerAccountId: string; seamDate: string | null };
          bankAccountId = account.id;
          currentSeam = account.seamDate;
          accountIds.set(refKey({ kind: 'bank_ledger', id: planned.checkAccountId }), account.ledgerAccountId);
          bank.accounts[output['created'] === true ? 'created' : 'existing'] += 1;
          bankOf.set(planned.checkAccountId, { bankAccountId });
        } catch (error) {
          if (!(error instanceof Refused)) throw error;
          problems.add(rejectedReason(error.code), 'account');
          continue;
        }
        try {
          if (currentSeam !== planned.seamDate) await call('bank_account.update', { id: bankAccountId, seamDate: planned.seamDate });
          if (ports.readTransactionFile === undefined) throw new RunnerError('The plan has bank accounts but the runner has no way to read the transaction file.');
          transactionFile ??= encodeBase64(await ports.readTransactionFile());
          const uploaded = await call('bank_statement.upload', {
            fileName: 'checkAccountTransactions.json',
            contentBase64: transactionFile,
            bankAccountId,
            format: 'sevdesk',
            checkAccountId: planned.checkAccountId,
          });
          const statement = uploaded['statement'] as { id: string; status: string };
          if (statement.status === 'uploaded') {
            const imported = await call('bank_statement.import', { id: statement.id });
            const result = imported['counts'] as { added: number; duplicates: number; skippedAfterSeam: number; skippedZero: number; unreadable: Record<string, number> };
            bank.statements.created += 1;
            bank.transactions.added += result.added;
            bank.transactions.duplicates += result.duplicates;
            bank.transactions.skippedAfterSeam += result.skippedAfterSeam;
            bank.transactions.skippedZero += result.skippedZero;
            for (const [reason, count] of Object.entries(result.unreadable)) bank.transactions.unreadable[reason] = (bank.transactions.unreadable[reason] ?? 0) + count;
          } else {
            bank.statements.existing += 1;
          }
        } catch (error) {
          if (!(error instanceof Refused)) throw error;
          // The bank account stays; its entries are booked on it, without links, and a later run stores the transactions.
          problems.add(rejectedReason(error.code), 'account');
          problems.add('bank_transactions_not_stored', 'account');
        }
      }
      log(`bank: ${bank.accounts.created} accounts created, ${bank.accounts.existing} already there; ${bank.transactions.added} transactions added`);
    }

    // the cash box: a check account mapped to it makes no bank account; its entries move the cash account of the organization
    const cash = { checkAccountIds: new Set(plan.cashAccounts), ledgerAccountId: undefined as string | undefined };
    if (plan.cashAccounts.length > 0) {
      const cashAccount = ((await call('account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; systemRole: string | null }>).find((account) => account.systemRole === 'cash');
      cash.ledgerAccountId = cashAccount?.id;
      if (cashAccount !== undefined) for (const checkAccountId of plan.cashAccounts) accountIds.set(refKey({ kind: 'cash_ledger', id: checkAccountId }), cashAccount.id);
      log(`cash box: ${plan.cashAccounts.length} check accounts${cashAccount === undefined ? ' (the organization has no cash account: their entries cannot be imported)' : ''}`);
    }

    // receipts
    const receiptIds = new Map<string, string>();
    const receiptsKnown = known.get('voucher') as Map<string, string>;
    const yearOfReceipt = (receipt: PlannedReceipt): number => Number(receipt.issueDate.slice(0, 4));
    let done = 0;
    for (const receipt of plan.receipts) {
      done += 1;
      if (done % 500 === 0) log(`receipts: ${done} of ${plan.receipts.length}`);
      const existing = receiptsKnown.get(receipt.sourceId);
      if (existing !== undefined) {
        receiptIds.set(receipt.sourceId, existing);
        counts.receipts.existing += 1;
        continue;
      }
      const lineAccounts = receipt.lines.map((line) => accountIds.get(refKey(line.accountRef)));
      if (lineAccounts.some((id) => id === undefined)) {
        problems.add('dependency_failed', 'receipt');
        failedYears.add(yearOfReceipt(receipt));
        continue;
      }
      try {
        const file = receipt.fileName === null ? undefined : { fileName: receipt.fileName, contentBase64: encodeBase64(await ports.readFile(receipt.fileName)) };
        const output = await call('receipt.import', {
          runId,
          sourceSystem: SOURCE_SYSTEM,
          sourceKind: 'voucher',
          sourceId: receipt.sourceId,
          kind: receipt.kind,
          direction: receipt.direction,
          supplierName: receipt.supplierName,
          supplierVatId: receipt.supplierVatId,
          documentNumber: receipt.documentNumber,
          issueDate: receipt.issueDate,
          dueDate: receipt.dueDate,
          currency: receipt.currency,
          netTotal: receipt.netTotal,
          taxTotal: receipt.taxTotal,
          grossTotal: receipt.grossTotal,
          paymentHints: receipt.iban === null ? {} : { iban: receipt.iban },
          lines: receipt.lines.map((line, index) => ({
            description: line.description,
            accountId: lineAccounts[index] as string,
            net: line.net,
            tax: line.tax,
            rateBp: line.rateBp,
            ...(line.asset && { isAsset: true }),
          })),
          relatesTo: receipt.relatesTo,
          ...(file !== undefined && { file }),
        });
        receiptIds.set(receipt.sourceId, output['id'] as string);
        counts.receipts[output['created'] === true ? 'created' : 'existing'] += 1;
        if (output['fileStored'] === true) filesStored += 1;
        if (output['fileShared'] === true) problems.add('file_content_shared', 'file');
        if (output['retentionBasis'] === 'capture_date') problems.add('retention_capture_date_used', 'file');
        if (output['retentionExpired'] === true) problems.add('retention_already_expired', 'file');
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        problems.add(rejectedReason(error.code), 'receipt');
        failedYears.add(yearOfReceipt(receipt));
      }
    }
    log(`receipts: ${counts.receipts.created} created, ${counts.receipts.existing} already there`);
    // what the old asset register says about the positions marked as assets, for the proposals (ADR-0028 slice 4)
    const assetDetails = await fillAssetDetails(plan, call, receiptIds);

    // entries; accounts that an earlier run archived are reopened for the entries that need them
    const closed = new Set(((await call('fiscal_year.list', {}))['years'] as Array<{ year: number; status: string }>).filter((year) => year.status === 'closed').map((year) => year.year));
    const allAccounts = (await call('account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; active: boolean; imported: boolean }>;
    const accountState = new Map(allAccounts.map((account) => [account.id, account.active] as const));
    /** Only an account of the import is reopened for its entries; a bank's ledger account is the person's and is left as it is. */
    const reopenable = new Set(allAccounts.filter((account) => account.imported).map((account) => account.id));
    /** The entry of each payment of the plan that exists now (made by this run or an earlier one), by its source record. */
    const entryIds = new Map<PlannedEntry, string>();
    const entriesKnown = new Map<string, Map<string, string>>([
      ['payment_link', known.get('payment_link') as Map<string, string>],
      ['unlinked_payment', known.get('unlinked_payment') as Map<string, string>],
    ]);
    const kindOfEntry = (_entry: PlannedEntry): RecordKind => 'entry';
    const entryCurrency = ports.baseCurrency ?? plan.baseCurrency;
    /** Accounts of the plan that hold income tax: their lines carry the purpose `income_tax` (ADR-0040). */
    const incomeTaxAccounts = new Set(plan.accounts.filter((account) => account.privateKind === 'income_tax').map((account) => refKey(account.ref)));
    done = 0;
    for (const entry of plan.entries) {
      done += 1;
      if (done % 500 === 0) log(`entries: ${done} of ${plan.entries.length}`);
      const year = Number(entry.entryDate.slice(0, 4));
      const knownEntry = entriesKnown.get(entry.sourceKind)?.get(entry.sourceId);
      if (knownEntry !== undefined) {
        entryIds.set(entry, knownEntry);
        counts.entries.existing += 1;
        continue;
      }
      if (closed.has(year)) {
        problems.add('year_already_closed', kindOfEntry(entry));
        continue;
      }
      const lines = entry.lines.map((line) => ({ line, accountId: accountIds.get(refKey(line.accountRef)) }));
      const receiptId = entry.receiptSourceId === null ? undefined : receiptIds.get(entry.receiptSourceId);
      if (lines.some(({ accountId }) => accountId === undefined) || (entry.receiptSourceId !== null && receiptId === undefined)) {
        problems.add('dependency_failed', kindOfEntry(entry));
        failedYears.add(year);
        continue;
      }
      try {
        for (const { accountId } of lines) {
          if (accountState.get(accountId as string) === false && reopenable.has(accountId as string)) {
            await call('account.set_active', { id: accountId, active: true });
            accountState.set(accountId as string, true);
          }
        }
        const output = await call('import.entry', {
          runId,
          sourceSystem: SOURCE_SYSTEM,
          sourceKind: entry.sourceKind,
          sourceId: entry.sourceId,
          entryDate: entry.entryDate,
          description: entry.description,
          lines: lines.map(({ line, accountId }) => ({
            accountId,
            amount: line.amount,
            currency: entryCurrency,
            ...(line.tax !== undefined && { tax: line.tax }),
            ...(receiptId !== undefined && { receiptId }),
            ...(incomeTaxAccounts.has(refKey(line.accountRef)) && { purpose: 'income_tax' as const }),
          })),
        });
        entryIds.set(entry, output['id'] as string);
        counts.entries[output['created'] === true ? 'created' : 'existing'] += 1;
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        problems.add(rejectedReason(error.code), kindOfEntry(entry));
        failedYears.add(year);
      }
    }
    log(`entries: ${counts.entries.created} created, ${counts.entries.existing} already there`);

    // the links between the payments and the stored transactions of the old system; an entry is in, whatever happens here
    if (bankOf.size > 0) {
      for (const entry of plan.entries) {
        const entryId = entryIds.get(entry);
        const bankLine = entry.lines.find((line) => line.accountRef.kind === 'bank_ledger');
        const target = entry.payment === null ? undefined : bankOf.get(entry.payment.checkAccountId);
        if (entryId === undefined || bankLine === undefined || entry.payment === null || target === undefined) continue;
        try {
          const output = await call('import.bank_match', { bankAccountId: target.bankAccountId, transactionKey: `sevdesk:${entry.payment.transactionId}`, entryId, amount: bankLine.amount });
          if (output['result'] === 'transaction_missing') problems.add('bank_match_transaction_missing', 'payment');
          else bank.matches[output['result'] === 'created' ? 'created' : 'existing'] += 1;
        } catch (error) {
          if (!(error instanceof Refused)) throw error;
          problems.add(rejectedReason(error.code), 'payment');
        }
      }
      log(`bank matches: ${bank.matches.created} created, ${bank.matches.existing} already there`);
    }

    // nobody books on imported accounts
    const accounts = (await call('account.list', { activeOnly: true }))['accounts'] as Array<{ id: string; imported: boolean }>;
    for (const account of accounts) {
      if (!account.imported) continue;
      await call('account.set_active', { id: account.id, active: false });
      archived += 1;
    }

    // the imported years are closed, and no filings are computed for them
    for (const year of plan.closeYears) {
      if (closed.has(year)) continue;
      if (failedYears.has(year)) {
        problems.add('year_left_open', 'year');
        continue;
      }
      try {
        await call('fiscal_year.close', { year, imported: true });
        yearsClosed.push(year);
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        problems.add(rejectedReason(error.code), 'year');
      }
    }
    const left = plan.closeYears.filter((year) => !closed.has(year) && !yearsClosed.includes(year));

    // the contacts of the export: ordinary contacts, whatever the years; their failure leaves no year open. A contact that an earlier
    // run made is never touched again (a person may have edited it), a changed source row is only counted.
    const knownContacts = known.get('contact') as Map<string, string>;
    /** The contact of MARIE per source id, for the invoices (those an earlier run made and those this run makes). */
    const contactIds = new Map<string, string>(knownContacts);
    const importContact = async (contact: ImportPlan['contacts'][number]): Promise<void> => {
      if (knownContacts.has(contact.sourceId)) {
        counts.contacts.existing += 1;
        const earlier = fingerprints.get(`contact:${contact.sourceId}`);
        if (earlier !== null && earlier !== undefined && earlier !== contact.fingerprint) problems.add('contact_source_changed', 'contact');
        return;
      }
      try {
        const output = await call('contact.import', {
          runId,
          sourceSystem: SOURCE_SYSTEM,
          sourceKind: 'contact',
          sourceId: contact.sourceId,
          ...(contact.customerNumber !== null && { sourceNumber: contact.customerNumber }),
          sourceFingerprint: contact.fingerprint,
          kind: contact.kind,
          name: contact.name,
          addressLine1: contact.addressLine1,
          addressLine2: contact.addressLine2,
          postalCode: contact.postalCode,
          city: contact.city,
          email: contact.email,
          phone: contact.phone,
          vatId: contact.vatId,
          defaultPaymentDays: contact.defaultPaymentDays,
          eInvoiceAddress: contact.eInvoiceAddress,
          buyerReference: contact.buyerReference,
          // a person of an organisation that stays a contact: remembered, so that no later run makes it a contact person too
          ...(contact.organisationSourceId !== null && !contact.becomesPerson && { personKept: true }),
        });
        counts.contacts[output['created'] === true ? 'created' : 'existing'] += 1;
        contactIds.set(contact.sourceId, (output['contact'] as { id: string }).id);
        if (output['matchesExisting'] === true) problems.add('contact_matches_existing', 'contact');
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        problems.add(rejectedReason(error.code), 'contact');
      }
    };
    for (const contact of plan.contacts) if (!contact.becomesPerson) await importContact(contact);
    // a person whose organisation did not come in (its import was refused) is a contact of its own after all
    for (const contact of plan.contacts) {
      if (!contact.becomesPerson || (contact.organisationSourceId !== null && contactIds.has(contact.organisationSourceId))) continue;
      if (!knownContacts.has(contact.sourceId)) problems.add('contact_person_kept_no_organisation', 'contact');
      await importContact(contact);
    }
    // persons of organisations and further addresses; what is there already is left out (a second run adds nothing)
    const contactDetails = await addContactDetailsInBatches(contactDetailTargets(plan, contactIds, { fields: false }), call, (code) => problems.add(rejectedReason(code), 'contact'));
    log(`contacts: ${counts.contacts.created} created, ${counts.contacts.existing} already there`);

    // the items (the parts of the export), whatever the years: ordinary items, before the invoices, whose lines point at them. Like the contacts:
    // an item that an earlier run made is never touched again, a changed source row is only counted.
    const knownItems = known.get('part') as Map<string, string>;
    /** The item of MARIE per part id, for the lines of the invoices (those an earlier run made and those this run makes). */
    const itemIds = new Map<string, string>(knownItems);
    for (const item of plan.items) {
      if (knownItems.has(item.sourceId)) {
        counts.items.existing += 1;
        const earlier = fingerprints.get(`part:${item.sourceId}`);
        if (earlier !== null && earlier !== undefined && earlier !== item.fingerprint) problems.add('item_source_changed', 'item');
        continue;
      }
      try {
        const output = await call('item.import', {
          runId,
          sourceSystem: SOURCE_SYSTEM,
          sourceKind: 'part',
          sourceId: item.sourceId,
          ...(item.number !== null && { sourceNumber: item.number }),
          sourceFingerprint: item.fingerprint,
          number: item.number,
          name: item.name,
          description: item.description,
          unit: item.unit,
          ...(item.unitName !== undefined && { unitName: item.unitName }),
          unitPriceNet: item.unitPriceNet,
          archived: item.archived,
        });
        counts.items[output['created'] === true ? 'created' : 'existing'] += 1;
        itemIds.set(item.sourceId, (output['item'] as { id: string }).id);
        if (output['numberDropped'] === true) problems.add('item_number_taken', 'item');
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        problems.add(rejectedReason(error.code), 'item');
      }
    }
    log(`items: ${counts.items.created} created, ${counts.items.existing} already there`);

    // the receipts of open years: ordinary receipts, after the closed part, which they do not change
    const openReceiptsStage = await beginOpenReceipts(
      plan,
      { call, readFile: (name) => ports.readFile(name), country: ports.openYearCountry as OpenYearCountry },
      {
        runId,
        sourceSystem: SOURCE_SYSTEM,
        problems,
        bankAccountOf: new Map([...bankOf].map(([checkAccountId, target]) => [checkAccountId, target.bankAccountId])),
        cash,
        knownVouchers: receiptsKnown,
        log,
      },
    );

    // the draft vouchers of the old system: receipts in review with their original file, whatever their date (ADR-0042)
    const drafts = await applyDraftVouchers(
      plan,
      { call, readFile: (name) => ports.readFile(name), country: ports.openYearCountry },
      { runId, sourceSystem: SOURCE_SYSTEM, problems, bankAccountOf: new Map(), knownVouchers: receiptsKnown, knownInvoiceReceipts: known.get('invoice_receipt') as Map<string, string>, knownInvoices: known.get('invoice') as Map<string, string>, log },
    );

    // the issued invoices of open years: issued with their original PDF, paid the ordinary way, after the receipts
    const bankAccountOf = new Map([...bankOf].map(([checkAccountId, target]) => [checkAccountId, target.bankAccountId]));
    const openInvoicesStage = await beginOpenInvoices(
      plan,
      { call, readFile: (name) => ports.readFile(name), country: ports.openYearCountry as OpenYearCountry },
      { runId, sourceSystem: SOURCE_SYSTEM, problems, bankAccountOf, cash, contactIds, itemIds, knownInvoices: known.get('invoice') as Map<string, string>, knownInvoiceReceipts: known.get('invoice_receipt') as Map<string, string>, log },
    );

    // the estimates of the old system: issued with their original PDF, whatever year they are in (nothing is booked)
    const appliedEstimates = await applyEstimates(
      plan,
      { call, readFile: (name) => ports.readFile(name), country: ports.openYearCountry as OpenYearCountry },
      { runId, sourceSystem: SOURCE_SYSTEM, problems, contactIds, itemIds, knownEstimates: known.get('estimate') as Map<string, string>, log },
    );
    // each estimate is linked to the invoices made from it (both are documents of the old system now)
    const estimateLinks =
      appliedEstimates === undefined || appliedEstimates.stopped
        ? undefined
        : await applyEstimateLinks(plan, { call }, { runId, problems, estimateIds: await refsOf('estimate'), invoiceIds: await refsOf('invoice'), log });
    const estimates = appliedEstimates === undefined ? undefined : estimateLinks === undefined ? appliedEstimates : { ...appliedEstimates, links: estimateLinks };

    // the templates of recurring vouchers become receipt series, and the receipts made from them join (every receipt exists now, in any status)
    const receiptSeries = await applyReceiptSeries(plan, { call, readFile: (name) => ports.readFile(name), country: ports.openYearCountry }, { runId, problems, receiptIds: await refsOf('voucher'), knownSeries: await refsOf('receipt_series'), log });

    // the settlements of open years (ADR-0025): after the receipts and the invoices exist, before they are counted
    const settlements = await applySettlements(
      plan,
      { call, readFile: (name) => ports.readFile(name), country: ports.openYearCountry as OpenYearCountry },
      { problems, bankAccountOf, receiptIds: await refsOf('voucher'), invoiceIds: await refsOf('invoice'), log },
    );
    // the payments to and from the tax office of open years (vouchers on VAT payment accounts): booked on their transactions, no receipt
    const taxOffice = await applyTaxOfficePayments(plan, { call, readFile: (name) => ports.readFile(name), country: ports.openYearCountry as OpenYearCountry }, { problems, bankAccountOf, log });
    const open = await openReceiptsStage.finish();
    const openInvoices = await openInvoicesStage.finish();

    // the invoices of closed years that are no documents (ADR-0067): last, so that every document and receipt above has its file first
    const archivedIds = await refsOf('archived_invoice');
    // records an earlier run made get the titles they lack (ADR-0068); what this run made has its title already
    const titles = await fillTitles(plan, call, { invoices: known.get('invoice') as Map<string, string>, estimates: known.get('estimate') as Map<string, string>, archived: archivedIds });
    const invoiceArchive = await applyInvoiceArchive(
      plan,
      { call, readFile: (name) => ports.readFile(name) },
      {
        runId,
        problems,
        contactIds,
        entryIds: new Map([...entryIds].map(([entry, id]) => [entryRefKey(entry), id])),
        documentSourceIds: new Set((await refsOf('invoice')).keys()),
        archivedIds,
        log,
      },
    );

    const summary: AppliedSummary = {
      status: 'completed',
      accounts: counts.accounts,
      receipts: counts.receipts,
      entries: counts.entries,
      contacts: counts.contacts,
      ...(contactDetails !== undefined && { contactDetails }),
      items: counts.items,
      receiptsWithFileStored: filesStored,
      accountsArchived: archived,
      yearsClosed,
      yearsLeftOpen: left,
      ...(plan.bankMapping && { bank: bank satisfies AppliedBank }),
      ...(open !== undefined && { open }),
      ...(drafts !== undefined && { drafts }),
      ...(openInvoices !== undefined && { openInvoices }),
      ...(estimates !== undefined && { estimates }),
      ...(receiptSeries !== undefined && { receiptSeries }),
      ...(settlements !== undefined && { settlements }),
      ...(taxOffice !== undefined && { taxOffice }),
      ...(invoiceArchive !== undefined && { invoiceArchive }),
      ...(titles !== undefined && { titles }),
      ...(assetDetails !== undefined && { assetDetails }),
      ...(taxTreatments.length > 0 && { taxTreatments }),
      problems: problems.list(),
    };
    await call('import.finish_run', { id: runId, status: 'completed', counts: { ...summaryCounts(summary), ...options.runCounts } });
    return summary;
  } catch (error) {
    // best effort: the run is recorded as failed; a second run continues where this one stopped
    await call('import.finish_run', {
      id: runId,
      status: 'failed',
      counts: { ...counts, filesStored, accountsArchived: archived, yearsClosed, problems: summaryProblems(problems), ...options.runCounts },
    }).catch(() => undefined);
    throw error;
  }
}

function summaryProblems(problems: Problems): Record<string, number> {
  return Object.fromEntries(problems.list().map((problem) => [`${problem.reason}:${problem.kind}`, problem.count]));
}

function summaryCounts(summary: AppliedSummary): Record<string, unknown> {
  return {
    accounts: summary.accounts,
    receipts: summary.receipts,
    entries: summary.entries,
    contacts: summary.contacts,
    ...(summary.contactDetails !== undefined && { contactDetails: summary.contactDetails }),
    items: summary.items,
    filesStored: summary.receiptsWithFileStored,
    accountsArchived: summary.accountsArchived,
    yearsClosed: summary.yearsClosed,
    yearsLeftOpen: summary.yearsLeftOpen,
    ...(summary.bank !== undefined && { bank: summary.bank }),
    ...(summary.open !== undefined && { open: summary.open }),
    ...(summary.drafts !== undefined && { drafts: summary.drafts }),
    ...(summary.openInvoices !== undefined && { openInvoices: summary.openInvoices }),
    ...(summary.estimates !== undefined && { estimates: summary.estimates }),
    ...(summary.receiptSeries !== undefined && { receiptSeries: summary.receiptSeries }),
    ...(summary.settlements !== undefined && { settlements: summary.settlements }),
    ...(summary.taxOffice !== undefined && { taxOffice: summary.taxOffice }),
    ...(summary.invoiceArchive !== undefined && { invoiceArchive: summary.invoiceArchive }),
    ...(summary.titles !== undefined && { titles: summary.titles }),
    ...(summary.assetDetails !== undefined && { assetDetails: summary.assetDetails }),
    problems: Object.fromEntries(summary.problems.map((problem) => [`${problem.reason}:${problem.kind}`, problem.count])),
  };
}
