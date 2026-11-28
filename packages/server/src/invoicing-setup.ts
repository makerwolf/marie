/** Shared setup of the in-memory invoicing tests: stores, the real Austrian module, the real renderer. */
import {
  CommandExecutor,
  CommandRegistry,
  CountryRegistry,
  InMemoryAuditLog,
  InMemoryPendingActionStore,
  StoreRegistryHandle,
  type Actor,
  type CommandContext,
  type UnitOfWork,
} from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_ACCESS_LOG, FILE_LOCATOR, FILE_STORE, InMemoryFileAccessLog, InMemoryFileStore, decodeBase64, sha256Hex } from '@marie/files';
import { CONTACT_STORE, DOCUMENT_STORE, MAIL_SETTINGS_STORE, ORGANIZATION_PROFILE_STORE, createInMemoryInvoicing, registerInvoicingCommands, type MailMessage, type PaymentState } from '@marie/invoicing';
import {
  BANK_ACCOUNT_STORE,
  FILING_STORE,
  InMemoryBankAccountRepository,
  InMemoryFilingRepository,
  InMemoryLedgerRepository,
  InMemoryOrganizationRepository,
  InMemoryTaxProfileRepository,
  LEDGER_STORE,
  ORGANIZATION_STORE,
  TAX_PROFILE_STORE,
  registerBankAccountCommands,
  registerLedgerCommands,
  registerTaxProfileCommands,
  registerBookingCommands,
  type Account,
} from '@marie/ledger';
import { einvoiceRenderer } from './commands.js';

export { austria };

export const ORG = '00000000-0000-7000-8000-000000000001';
export const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'estimates:read', 'estimates:write', 'estimates:issue', 'bank:read', 'bank:write', 'files:read', 'documents:send', 'mail_settings:read', 'mail_settings:write']);
export const user: Actor = { type: 'user', id: 'u1', scopes: SCOPES };
export const agent: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes: new Set(['contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'estimates:read', 'estimates:write', 'estimates:issue', 'ledger:write', 'files:read', 'documents:send']) };
export const context = (actor: Actor, channel: CommandContext['channel'] = 'api', now = '2026-05-20T10:00:00Z'): CommandContext => ({ actor, channel, organizationId: ORG, now: new Date(now) });

export function setup(options: { failRender?: boolean; failMail?: string } = {}) {
  const ledger = new InMemoryLedgerRepository();
  const filings = new InMemoryFilingRepository();
  const files = new InMemoryFileStore();
  const accessLog = new InMemoryFileAccessLog(ORG);
  const audit = new InMemoryAuditLog();
  const pending = new InMemoryPendingActionStore();
  const countries = new CountryRegistry();
  countries.register(austria);
  const entryState = async (entryId: string): Promise<PaymentState | 'gone'> => {
    const entry = await ledger.getEntry(entryId);
    if (entry === undefined) return 'gone';
    if (entry.status === 'draft') return 'draft';
    const all = await ledger.listEntries({ limit: 1000 });
    return all.some((candidate) => candidate.reversesEntryId === entryId && candidate.status === 'posted') ? 'reversed' : 'posted';
  };
  // A file has left MARIE when it was downloaded, exported, sent or fetched by an agent (a view does not count).
  const leftMarie = async (fileId: string) => {
    const hit = accessLog.entries.find((entry) => entry.fileId === fileId && (entry.kind !== 'view' || entry.actorType === 'agent'));
    return hit === undefined ? null : { at: hit.occurredAt, kind: hit.actorType === 'agent' ? 'agent' : hit.kind };
  };
  const stores = createInMemoryInvoicing({ entryState, constraints: austria.invoiceRules.numbering(), leftMarie });
  const tx = new StoreRegistryHandle([
    [LEDGER_STORE, ledger],
    [FILING_STORE, filings],
    [TAX_PROFILE_STORE, new InMemoryTaxProfileRepository()],
    [BANK_ACCOUNT_STORE, new InMemoryBankAccountRepository()],
    [ORGANIZATION_STORE, new InMemoryOrganizationRepository({ id: ORG, country: 'AT', baseCurrency: 'EUR' })],
    [ORGANIZATION_PROFILE_STORE, stores.profiles],
    [CONTACT_STORE, stores.contacts],
    [DOCUMENT_STORE, stores.documents],
    [MAIL_SETTINGS_STORE, stores.mailSettings],
    [FILE_STORE, files],
    [FILE_ACCESS_LOG, accessLog],
    [
      FILE_LOCATOR,
      {
        locate: async (fileId: string) => {
          for (const document of await stores.documents.list({ limit: 100 })) {
            for (const revision of await stores.documents.revisions(document.id)) {
              const file = await stores.documents.getFile(document.id, revision.revision);
              if (file?.id === fileId) return { ...file, owner: { kind: 'document' as const, id: document.id } };
            }
          }
          return undefined;
        },
      },
    ],
  ]);
  const unitOfWork: UnitOfWork = {
    run: (_context, work) => work({ audit, pending, tx, newId: () => crypto.randomUUID(), actAs: () => undefined }),
  };
  const registry = new CommandRegistry();
  registerLedgerCommands(registry);
  registerTaxProfileCommands(registry, countries);
  registerBankAccountCommands(registry);
  registerBookingCommands(registry, countries);
  // Mail: what would have been sent is kept here; the password is "sealed" by a stand-in that is plainly not the password.
  const mailbox: MailMessage[] = [];
  registerInvoicingCommands(registry, countries, {
    renderer: options.failRender === true ? { render: async () => Promise.reject(new Error('the renderer broke')) } : einvoiceRenderer,
    mail: {
      sender: {
        send: async (message) => {
          if (options.failMail !== undefined) throw new Error(options.failMail);
          mailbox.push(message);
          return { messageId: message.messageId };
        },
      },
      sealer: { seal: (password, organizationId) => Buffer.from(`sealed:${organizationId}:${Buffer.from(password).toString('hex')}`) },
    },
  });
  return { ledger, files, accessLog, audit, mailbox, registry, stores, executor: new CommandExecutor({ registry, unitOfWork }) };
}
export type Env = ReturnType<typeof setup>;

export const run = async (env: Env, name: string, input: unknown, actor: Actor = user, now?: string) => {
  const result = await env.executor.execute(name, input, context(actor, 'api', now));
  if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result.output as Record<string, any>;
};
export const refused = async (env: Env, name: string, input: unknown, actor: Actor = user) => {
  const result = await env.executor.execute(name, input, context(actor));
  if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
  return result;
};

export const PROFILE = {
  legalName: 'Muster Fotografie e.U.',
  addressLine1: 'Beispielgasse 1',
  postalCode: '5020',
  city: 'Salzburg',
  country: 'AT',
  vatId: 'ATU12345678',
  taxNumber: '91 123/4567',
  email: 'office@muster.example',
  iban: 'AT611904300234573201',
  bic: 'BKAUATWW',
  bankAccountHolder: 'Muster Fotografie e.U.',
  defaultPaymentDays: 14,
};

