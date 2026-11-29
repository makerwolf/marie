/**
 * Bank accounts (ADR-0020, section 1). A bank account is a record beside the chart: it names the asset account its
 * movements are booked on. The first bank account of an organization takes the account with the system role `bank`;
 * every further one gets an ordinary asset account of its own, created with it (key `bank.<n>`, no country prefix: the
 * ledger is country-neutral). The booking commands name a bank account through `bankAccountId`; `resolveBankAccount`
 * turns it into the ledger account for the posting policy.
 *
 * Scopes: `bank:read`, `bank:write`.
 */
import { defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import { z } from 'zod';
import {
  BANK_ACCOUNT_STORE,
  LEDGER_STORE,
  LedgerError,
  type BankAccount,
  type BankAccountRepository,
  type PaymentRoleName,
} from './repository.js';
import { organizationOf } from './tax-profile.js';

const id = z.uuid();
const isoDate = z.iso.date();

export const bankAccountOutput = z.object({
  id,
  name: z.string(),
  iban: z.string().nullable(),
  currency: z.string(),
  ledgerAccountId: id,
  startDate: isoDate,
  seamDate: isoDate.nullable(),
  csvMapping: z.record(z.string(), z.unknown()).nullable(),
  active: z.boolean(),
  createdAt: z.string(),
});

/** Upper case, without spaces. */
export function normalizeIban(value: string): string {
  return value.replace(/\s+/g, '').toUpperCase();
}

/** ISO 13616: layout and the mod-97 check. Says nothing about whether the account exists. */
export function isValidIban(normalized: string): boolean {
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(normalized)) return false;
  const rearranged = normalized.slice(4) + normalized.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const digits = char >= 'A' ? String(char.charCodeAt(0) - 55) : char;
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

function checkedIban(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value.trim() === '') return null;
  const iban = normalizeIban(value);
  if (!isValidIban(iban)) {
    throw new LedgerError('invalid_iban', `"${value}" is not a valid IBAN (country code, two check digits and the account number; spaces do not matter). Leave it out for an account without one.`);
  }
  return iban;
}

/**
 * The ledger account a booking names through `bankAccountId`, with the rules of the booking commands: only together with
 * the payment account `bank`, and the bank account must exist and be active. Reads nothing when no id is given, so a
 * booking without one behaves as before whether or not bank accounts exist.
 */
export async function resolveBankAccount(
  context: HandlerContext,
  paymentRole: PaymentRoleName,
  bankAccountId: string | undefined,
): Promise<string | undefined> {
  if (bankAccountId === undefined) return undefined;
  if (paymentRole !== 'bank') {
    throw new LedgerError(
      'bank_account_needs_bank_role',
      `A bank account can only be named when the money moves on the bank (payment account "bank"), not on "${paymentRole}". Leave bankAccountId out, or change the payment account to "bank".`,
    );
  }
  const account = await context.tx.get(BANK_ACCOUNT_STORE).get(bankAccountId);
  if (account === undefined) throw new LedgerError('unknown_bank_account', `There is no bank account ${bankAccountId}. List the bank accounts with bank_account.list.`);
  if (!account.active) {
    throw new LedgerError('bank_account_inactive', `The bank account "${account.name}" is deactivated. Activate it again with bank_account.update, or book on another bank account.`);
  }
  return account.ledgerAccountId;
}

function repository(context: HandlerContext): BankAccountRepository {
  return context.tx.get(BANK_ACCOUNT_STORE);
}

export function registerBankAccountCommands(registry: CommandRegistry): void {
  registry.register(
    defineCommand({
      name: 'bank_account.create',
      description:
        'Create a bank account (a current account, a card or PayPal account) in the base currency of the organization. ' +
        'The first bank account books to the existing account with the system role bank; every further one gets an asset account of its own (key bank.2, bank.3, ...) named like the bank account. ' +
        'The IBAN is optional (checked for layout and check digits, stored without spaces, unique per organization). ' +
        'startDate: transactions before it are stored by the statement import but are not open. ' +
        'seamDate (optional): the day up to and including which the transactions come from an old system (statement format sevdesk); bank files then count only after it.',
      input: z.object({ name: z.string().min(1).max(200), iban: z.string().max(60).nullable().optional(), startDate: isoDate, seamDate: isoDate.nullable().optional() }),
      output: z.object({ bankAccount: bankAccountOutput }),
      scope: 'bank:write',
      // Reversible in effect: deactivating it hides it again. The ledger account it created stays (accounts are never deleted).
      risk: 'draft',
      inverse: 'bank_account.update',
      handler: async (input, context) => ({ bankAccount: toOutput((await createBankAccountRecord(context, input)).account) }),
    }),
  );

  registry.register(
    defineCommand({
      name: 'bank_account.update',
      description:
        'Change a bank account: name, IBAN (null removes it), start date, seam date (null removes it), active. What is left out stays. ' +
        'The seam date separates the transactions of an old system (up to and including it) from bank files (after it). ' +
        'A change is refused while a stored transaction of a statement that is not discarded would lie on the wrong side of the new seam ' +
        '(an old system transaction after it, a bank file transaction on or before it), and removing it is refused while a statement of the old system exists that is not discarded. ' +
        'Deactivating hides the bank account from new bookings; its ledger account and everything booked on it stay as they are.',
      input: z.object({
        id,
        name: z.string().min(1).max(200).optional(),
        iban: z.string().max(60).nullable().optional(),
        startDate: isoDate.optional(),
        seamDate: isoDate.nullable().optional(),
        active: z.boolean().optional(),
      }),
      output: z.object({ bankAccount: bankAccountOutput }),
      scope: 'bank:write',
      risk: 'draft',
      inverse: 'bank_account.update',
      handler: async (input, context) => {
        const repo = repository(context);
        const current = await repo.get(input.id);
        if (current === undefined) throw new LedgerError('unknown_bank_account', `There is no bank account ${input.id}. List the bank accounts with bank_account.list.`);
        const iban = input.iban === undefined ? current.iban : checkedIban(input.iban);
        if (iban !== null && iban !== current.iban && (await repo.list()).some((account) => account.iban === iban)) {
          throw new LedgerError('duplicate_iban', `Another bank account has the IBAN ${iban}.`);
        }
        const seamDate = input.seamDate === undefined ? current.seamDate : input.seamDate;
        if (seamDate !== current.seamDate) await assertSeamCanMove(repo, current, seamDate);
        const updated = await repo.update(input.id, {
          name: input.name ?? current.name,
          iban,
          startDate: input.startDate ?? current.startDate,
          seamDate,
          active: input.active ?? current.active,
        });
        return { bankAccount: toOutput(updated) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'bank_account.list',
      description: 'All bank accounts of the organization, oldest first (the first one books to the account with the system role bank), deactivated ones included. Read only.',
      input: z.object({}),
      output: z.object({ bankAccounts: z.array(bankAccountOutput) }),
      scope: 'bank:read',
      risk: 'read',
      handler: async (_input, context) => ({ bankAccounts: (await repository(context).list()).map(toOutput) }),
    }),
  );
}

/** What `bank_account.create` does, for the commands that make a bank account as a part of something else (the import). */
export async function createBankAccountRecord(
  context: HandlerContext,
  input: { readonly name: string; readonly iban?: string | null | undefined; readonly startDate: string; readonly seamDate?: string | null | undefined },
): Promise<{ readonly account: BankAccount }> {
  const repo = repository(context);
  const ledger = context.tx.get(LEDGER_STORE);
  const organization = await organizationOf(context);
  const iban = checkedIban(input.iban);
  const existing = await repo.list();
  if (iban !== null && existing.some((account) => account.iban === iban)) {
    throw new LedgerError('duplicate_iban', `Another bank account has the IBAN ${iban}.`);
  }
  const accounts = await ledger.listAccounts({ activeOnly: false });
  let ledgerAccountId: string;
  if (existing.length === 0) {
    const role = accounts.find((account) => account.systemRole === 'bank');
    if (role === undefined) {
      throw new LedgerError('no_bank_ledger_account', 'The chart has no account with the system role "bank" yet. Install the chart of accounts first.');
    }
    ledgerAccountId = role.id;
  } else {
    const taken = new Set(accounts.map((account) => account.key));
    let n = existing.length + 1;
    while (taken.has(`bank.${n}`)) n += 1;
    ledgerAccountId = (await ledger.createAccount({ key: `bank.${n}`, name: input.name, kind: 'asset' })).id;
  }
  const created = await repo.insert({ name: input.name, iban, currency: organization.baseCurrency, ledgerAccountId, startDate: input.startDate, seamDate: input.seamDate ?? null });
  return { account: created };
}

/** The seam rules of ADR-0022, section 5; the database refuses the same cases (migration 0023). */
async function assertSeamCanMove(repo: BankAccountRepository, account: BankAccount, seam: string | null): Promise<void> {
  const found = await repo.seamConflicts(account.id, seam);
  if (seam === null) {
    if (found.oldSystemStatements > 0) {
      throw new LedgerError(
        'seam_in_use',
        `The bank account "${account.name}" holds ${found.oldSystemStatements} statement${found.oldSystemStatements === 1 ? '' : 's'} of the old system that ${found.oldSystemStatements === 1 ? 'is' : 'are'} not discarded; they need the seam. Discard ${found.oldSystemStatements === 1 ? 'it' : 'them'} first (bank_statement.discard), then remove the seam.`,
      );
    }
    return;
  }
  if (found.oldSystemAfter > 0) {
    throw new LedgerError(
      'seam_in_use',
      `${found.oldSystemAfter} transaction${found.oldSystemAfter === 1 ? '' : 's'} of the old system lie${found.oldSystemAfter === 1 ? 's' : ''} after ${seam}. Move the seam to a later day, or discard the statement of the old system and import it again.`,
    );
  }
  if (found.fileOnOrBefore > 0) {
    throw new LedgerError(
      'seam_in_use',
      `${found.fileOnOrBefore} transaction${found.fileOnOrBefore === 1 ? '' : 's'} of bank files lie${found.fileOnOrBefore === 1 ? 's' : ''} on or before ${seam}. Move the seam to an earlier day, or discard the bank statement${found.fileOnOrBefore === 1 ? '' : 's'} and import ${found.fileOnOrBefore === 1 ? 'it' : 'them'} again.`,
    );
  }
}

function toOutput(account: BankAccount): z.output<typeof bankAccountOutput> {
  return bankAccountOutput.parse(account);
}
