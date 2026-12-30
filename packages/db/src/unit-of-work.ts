import { randomUUID } from 'node:crypto';
import { AGENT_DOWNLOAD_STORE, AGENT_GRANT_STORE, AGENT_UPLOAD_STORE, COMMIT_HOOKS, BOOKING_FILE_STORE, HANDOVER_READER, INQUIRY_STORE, MEMBER_STORE, PENDING_ACTION_STORE, CommitHookList, StoreRegistryHandle, type Actor, type CommandContext, type UnitOfWork, type UnitScope } from '@marie/core';
import { ASSET_STORE, AUDIT_VERIFIER, BANK_ACCOUNT_STORE, FILING_STORE, FX_RATE_STORE, IMPORT_DRAFT_STORE, IMPORT_STORE, LEDGER_STORE, ORGANIZATION_SETUP_STORE, ORGANIZATION_STORE, TAX_PROFILE_STORE, VAT_CARRY_OVER_STORE, VEHICLE_STORE } from '@marie/ledger';
import { FILE_ACCESS_LOG, FILE_LOCATOR } from '@marie/files';
import { CALCULATION_STORE, ARCHIVED_INVOICE_STORE, CONTACT_STORE, DOCUMENT_LAYOUT_STORE, DOCUMENT_STORE, FONT_STORE, ITEM_STORE, MAIL_SETTINGS_STORE, ORGANIZATION_PROFILE_STORE } from '@marie/invoicing';
import { EXTRACTION_SETTING_STORE, EXTRACTION_TOKEN_STORE, RECEIPT_STORE } from '@marie/receipts';
import { sql, type Kysely, type Transaction } from 'kysely';
import { PgAgentGrantStore } from './agent-grant-repository.js';
import { PgAgentDownloadStore } from './agent-download-repository.js';
import { PgAgentUploadStore } from './agent-upload-repository.js';
import { PgArchivedInvoiceRepository } from './archived-invoice-repository.js';
import { PgBookingFileRepository } from './booking-file-repository.js';
import { PgHandoverReader } from './handover-repository.js';
import { PgInquiryRepository } from './inquiry-repository.js';
import { PgMemberRepository } from './member-repository.js';
import { PgAuditLog } from './audit-log.js';
import { BANK_CONNECTION_STORE, BANK_ERSTE_CONNECT_STORE, BANK_FETCH_KEY_STORE, BANK_SETTING_STORE, BANK_STATEMENT_STORE, SAVEPOINTS, type Savepoints } from '@marie/bank';
import { PgBankAccountRepository } from './bank-account-repository.js';
import { PgBankConnectionRepository } from './bank-connection-repository.js';
import { PgBankFetchKeyRepository } from './bank-fetch-key-repository.js';
import { PgErsteConnectRepository } from './bank-erste-connect-repository.js';
import { PgCalculationRepository } from './calculation-repository.js';
import { PgExtractionSettingRepository } from './extraction-setting-repository.js';
import { PgExtractionTokenRepository } from './extraction-token-repository.js';
import { PgOrganizationSetupRepository } from './organization-setup-repository.js';
import { PgBankSettingRepository } from './bank-setting-repository.js';
import { PgBankStatementRepository } from './bank-statement-repository.js';
import { PgFileAccessLog } from './file-access-log.js';
import { PgFilingRepository } from './filing-repository.js';
import { PgFxRateRepository } from './fx-rate-repository.js';
import { PgAssetRepository } from './asset-repository.js';
import { PgVatCarryOverRepository } from './vat-carry-over-repository.js';
import { PgVehicleRepository } from './vehicle-repository.js';
import { PgImportDraftRepository } from './import-draft-repository.js';
import { PgImportRepository } from './import-repository.js';
import { PgDocumentLayoutRepository } from './layout-repository.js';
import { PgFontRepository } from './font-repository.js';
import { PgContactRepository, PgDocumentRepository, PgFileLocator, PgItemRepository, PgMailSettingsRepository, PgOrganizationProfileRepository } from './invoicing-repository.js';
import { PgLedgerRepository } from './ledger-repository.js';
import { PgPendingActionStore } from './pending-store.js';
import { PgReceiptRepository } from './receipt-repository.js';
import { PgOrganizationRepository, PgTaxProfileRepository } from './tax-profile-repository.js';
import type { Database } from './schema.js';

/** Binds the transaction to a tenant and an actor. Transaction-local, like SET LOCAL, but parameterised. */
export async function bindTransaction(trx: Transaction<Database> | Kysely<Database>, organizationId: string, actor: Actor): Promise<void> {
  await sql`
    SELECT set_config('app.organization_id', ${organizationId}, true),
           set_config('app.actor_type', ${actor.type}, true),
           set_config('app.actor_id', ${actor.id}, true),
           set_config('app.grant_id', ${actor.grantId ?? ''}, true),
           set_config('app.agent_program', ${actor.program ?? ''}, true),
           set_config('app.agent_model', ${actor.model ?? ''}, true)`.execute(trx);
}

/**
 * One PostgreSQL transaction per command: the handler's writes, the audit
 * event and a pending-action status change commit together or not at all.
 * The connection must use the application role (not the owner, no BYPASSRLS).
 */
export class PgUnitOfWork implements UnitOfWork {
  readonly #db: Kysely<Database>;
  readonly #extraStores: ReadonlyArray<readonly [{ readonly name: string }, unknown]>;

  /**
   * `extraStores`: stores that are not transactional and not database-backed,
   * shared by every unit of work: the file store and the source of fetched exchange rates (adapters the
   * composition root chooses; this package knows no storage and no network).
   */
  constructor(db: Kysely<Database>, extraStores: ReadonlyArray<readonly [{ readonly name: string }, unknown]> = []) {
    this.#db = db;
    this.#extraStores = extraStores;
  }

  async run<T>(context: CommandContext, work: (scope: UnitScope) => Promise<T>): Promise<T> {
    const hooks = new CommitHookList();
    let result: T;
    try {
      result = await this.#runInTransaction(context, work, hooks);
    } catch (error) {
      hooks.rolledBack();
      throw error;
    }
    hooks.committed();
    return result;
  }

  #runInTransaction<T>(context: CommandContext, work: (scope: UnitScope) => Promise<T>, hooks: CommitHookList): Promise<T> {
    return this.#db.transaction().execute(async (trx) => {
      await bindTransaction(trx, context.organizationId, context.actor);
      const audit = new PgAuditLog(trx);
      const scope: UnitScope = {
        audit,
        pending: new PgPendingActionStore(trx),
        tx: new StoreRegistryHandle([
          [LEDGER_STORE, new PgLedgerRepository(trx, context.organizationId)],
          [FILING_STORE, new PgFilingRepository(trx, context.organizationId)],
          [FX_RATE_STORE, new PgFxRateRepository(trx, context.organizationId)],
          [VAT_CARRY_OVER_STORE, new PgVatCarryOverRepository(trx, context.organizationId)],
          [ASSET_STORE, new PgAssetRepository(trx, context.organizationId)],
          [VEHICLE_STORE, new PgVehicleRepository(trx, context.organizationId)],
          [RECEIPT_STORE, new PgReceiptRepository(trx, context.organizationId)],
          [IMPORT_STORE, new PgImportRepository(trx, context.organizationId)],
          [IMPORT_DRAFT_STORE, new PgImportDraftRepository(trx, context.organizationId)],
          [FILE_ACCESS_LOG, new PgFileAccessLog(trx, context.organizationId)],
          [ORGANIZATION_PROFILE_STORE, new PgOrganizationProfileRepository(trx, context.organizationId)],
          [CONTACT_STORE, new PgContactRepository(trx, context.organizationId)],
          [ITEM_STORE, new PgItemRepository(trx, context.organizationId)],
          [DOCUMENT_LAYOUT_STORE, new PgDocumentLayoutRepository(trx, context.organizationId)],
          [FONT_STORE, new PgFontRepository(trx, context.organizationId)],
          [DOCUMENT_STORE, new PgDocumentRepository(trx, context.organizationId)],
          [ARCHIVED_INVOICE_STORE, new PgArchivedInvoiceRepository(trx, context.organizationId)],
          [MAIL_SETTINGS_STORE, new PgMailSettingsRepository(trx, context.organizationId)],
          [FILE_LOCATOR, new PgFileLocator(trx, context.organizationId)],
          [AGENT_GRANT_STORE, new PgAgentGrantStore(trx)],
          [AGENT_UPLOAD_STORE, new PgAgentUploadStore(trx, context.organizationId)],
          [AGENT_DOWNLOAD_STORE, new PgAgentDownloadStore(trx, context.organizationId)],
          [MEMBER_STORE, new PgMemberRepository(trx, context.organizationId)],
          [INQUIRY_STORE, new PgInquiryRepository(trx, context.organizationId)],
          [HANDOVER_READER, new PgHandoverReader(trx, context.organizationId)],
          [BOOKING_FILE_STORE, new PgBookingFileRepository(trx, context.organizationId)],
          [PENDING_ACTION_STORE, new PgPendingActionStore(trx)],
          [AUDIT_VERIFIER, audit],
          [TAX_PROFILE_STORE, new PgTaxProfileRepository(trx, context.organizationId)],
          [BANK_ACCOUNT_STORE, new PgBankAccountRepository(trx, context.organizationId)],
          [BANK_STATEMENT_STORE, new PgBankStatementRepository(trx, context.organizationId)],
          [BANK_CONNECTION_STORE, new PgBankConnectionRepository(trx, context.organizationId)],
          [BANK_FETCH_KEY_STORE, new PgBankFetchKeyRepository(trx, context.organizationId)],
          [BANK_ERSTE_CONNECT_STORE, new PgErsteConnectRepository(trx, context.organizationId)],
          [BANK_SETTING_STORE, new PgBankSettingRepository(trx, context.organizationId)],
          [ORGANIZATION_STORE, new PgOrganizationRepository(trx, context.organizationId)],
          [CALCULATION_STORE, new PgCalculationRepository(trx, context.organizationId)],
          [EXTRACTION_SETTING_STORE, new PgExtractionSettingRepository(trx, context.organizationId)],
          [EXTRACTION_TOKEN_STORE, new PgExtractionTokenRepository(trx, context.organizationId)],
          [ORGANIZATION_SETUP_STORE, new PgOrganizationSetupRepository(trx, context.organizationId)],
          [COMMIT_HOOKS, hooks],
          [SAVEPOINTS, savepointsOf(trx)],
          ...this.#extraStores,
        ]),
        // Pending actions get database-generated UUIDv7 ids.
        newId: async () => {
          const row = (await sql<{ id: string }>`SELECT uuidv7()::text AS id`.execute(trx)).rows[0];
          return row?.id ?? randomUUID();
        },
        actAs: async (actor) => bindTransaction(trx, context.organizationId, actor),
      };
      return work(scope);
    });
  }
}

/**
 * A part of a command that may fail without ending the transaction: a failed statement leaves PostgreSQL's transaction unusable until
 * it is rolled back, so the part runs under a savepoint that is rolled back when it throws (the error is rethrown for the caller).
 */
function savepointsOf(trx: Transaction<Database>): Savepoints {
  let depth = 0;
  return {
    async attempt<T>(work: () => Promise<T>): Promise<T> {
      const name = `marie_sp_${++depth}`;
      await sql.raw(`SAVEPOINT ${name}`).execute(trx);
      try {
        const value = await work();
        await sql.raw(`RELEASE SAVEPOINT ${name}`).execute(trx);
        return value;
      } catch (error) {
        await sql.raw(`ROLLBACK TO SAVEPOINT ${name}`).execute(trx);
        throw error;
      } finally {
        depth -= 1;
      }
    },
    async discard<T>(work: () => Promise<T>): Promise<T> {
      const name = `marie_sp_${++depth}`;
      await sql.raw(`SAVEPOINT ${name}`).execute(trx);
      try {
        return await work();
      } finally {
        await sql.raw(`ROLLBACK TO SAVEPOINT ${name}`).execute(trx);
        depth -= 1;
      }
    },
  };
}
