/**
 * The backup key of the installation for the web app (ADR-0034): the status the page shows, and the creation of a key with the data of the
 * recovery sheet. The keys belong to the installation, not to an organization: only the installation owner may create one, after a fresh
 * confirmation (password and authenticator code), and the sheet data is returned once. The server never gives a key out at any other time:
 * no command, no other route.
 *
 * What the audit log keeps: that a key was created, by whom and its fingerprint (the first 8 hex characters of its SHA-256), never a value.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { UnitOfWork } from '@marie/core';
import { NotInstallationOwnerError, PgBackupKeyStore } from '@marie/db';
import type { AuthService, SignedInContext } from './auth-service.js';
import { HttpError } from './http.js';
import { backupKeyAad } from './keys.js';
import type { SecretBox } from './secret-box.js';

export interface BackupStatusView {
  readonly isInstallationOwner: boolean;
  readonly keySet: boolean;
  readonly keySetAt: string | null;
  readonly keyFingerprint: string | null;
  readonly keyCount: number;
  readonly lastBackup: { readonly finishedAt: string; readonly encrypted: boolean } | null;
  /**
   * For the installation owner only (false for everybody else): a restore changed MARIE_SECRET_KEY (it came from another installation) and the current
   * backup key was set before that restore finished, so the recovery sheet in the owner's hands names a secret key this installation does not use. A new
   * backup key makes a new sheet.
   */
  readonly sheetOutdated: boolean;
  /** For the installation owner only (false for everybody else): the nightly backup of a server set up with the Proxmox files takes the exports of the old system along (default false). */
  readonly nightlyIncludeImport: boolean;
  /** For the installation owner only (null for everybody else): after how many days old backups are removed; null while nobody chose, 0 = never. */
  readonly keepDays: number | null;
}

/** What the recovery sheet shows. Returned once, when the key is created. */
export interface RecoverySheet {
  readonly createdAt: string;
  /** Where the installation is reached; null if neither a public origin is configured nor the request names a host. */
  readonly origin: string | null;
  /** MARIE_SECRET_KEY as the environment writes it (base64). */
  readonly secretKey: string;
  /** Every stored backup key, newest first; the first one is the current one. */
  readonly backupKeys: ReadonlyArray<{ readonly key: string; readonly fingerprint: string; readonly createdAt: string; readonly current: boolean }>;
}

export const BACKUP_KEY_BYTES = 32;

/** First 8 hex characters of the SHA-256 of the key bytes: what the page and the script show to tell keys apart. */
export const backupKeyFingerprint = (key: Uint8Array): string => createHash('sha256').update(key).digest('hex').slice(0, 8);

export interface BackupKeyServiceOptions {
  readonly store: PgBackupKeyStore;
  readonly secrets: SecretBox;
  readonly auth: AuthService;
  /** For the audit entry of the creation. */
  readonly unitOfWork: UnitOfWork;
}

export class BackupKeyService {
  readonly #store: PgBackupKeyStore;
  readonly #secrets: SecretBox;
  readonly #auth: AuthService;
  readonly #unitOfWork: UnitOfWork;

  constructor(options: BackupKeyServiceOptions) {
    this.#store = options.store;
    this.#secrets = options.secrets;
    this.#auth = options.auth;
    this.#unitOfWork = options.unitOfWork;
  }

  /** No secrets. Any signed-in person. */
  async status(context: SignedInContext): Promise<BackupStatusView> {
    const [owner, status] = await Promise.all([this.#store.owner(), this.#store.status()]);
    const isInstallationOwner = owner !== undefined && owner === context.userId;
    const restore = isInstallationOwner ? await this.#store.lastRestore() : null;
    const nightlyIncludeImport = isInstallationOwner ? await this.#store.nightlyIncludeImport() : false;
    const keepDays = isInstallationOwner ? await this.#store.keepDays() : null;
    return {
      isInstallationOwner,
      nightlyIncludeImport,
      keepDays,
      sheetOutdated: restore !== null && restore.secretKeyChangedAt !== null && status.keySetAt !== null && status.keySetAt.getTime() < restore.secretKeyChangedAt.getTime(),
      keySet: status.keyCount > 0,
      keySetAt: status.keySetAt?.toISOString() ?? null,
      keyFingerprint: status.keyFingerprint,
      keyCount: status.keyCount,
      lastBackup: status.lastBackup === null ? null : { finishedAt: status.lastBackup.finishedAt.toISOString(), encrypted: status.lastBackup.encrypted },
    };
  }

  /**
   * Sets whether the nightly backup takes the exports of the old system along. No fresh confirmation: it changes what a later archive holds, not who can read one.
   * 403 `not_installation_owner` for anybody but the installation owner. The audit log keeps the new value.
   */
  async setNightlyIncludeImport(context: SignedInContext, value: boolean): Promise<void> {
    await this.#set(context, { nightlyIncludeImport: value }, (now) => this.#store.setNightlyIncludeImport(context.userId, value, now));
  }

  /**
   * Sets after how many days old backups are removed (1 to 3650; 0 = never). No fresh confirmation: the same person deletes archives on the page without one.
   * The server removes nothing itself: the backup worker and the script of the host read the setting.
   */
  async setKeepDays(context: SignedInContext, value: number): Promise<void> {
    await this.#set(context, { keepDays: value }, (now) => this.#store.setKeepDays(context.userId, value, now));
  }

  async #set(context: SignedInContext, input: Record<string, unknown>, write: (now: Date) => Promise<void>): Promise<void> {
    if ((await this.#store.owner()) !== context.userId) throw notOwner('change the backup settings');
    const organization = context.organization?.role === 'owner' ? context.organization : context.memberships.find((m) => m.role === 'owner');
    if (organization === undefined) throw new HttpError(403, 'no_organization', 'This account belongs to no organization.');
    const now = this.#auth.now();
    try {
      await write(now);
    } catch (error) {
      if (error instanceof NotInstallationOwnerError) throw notOwner('change the backup settings');
      throw error;
    }
    await this.#unitOfWork.run(
      { actor: { type: 'user', id: context.userId, scopes: new Set() }, channel: 'ui', organizationId: organization.organizationId, now },
      async (scope) => {
        await scope.audit.append({
          organizationId: organization.organizationId,
          occurredAt: now.toISOString(),
          actorType: 'user',
          actorId: context.userId,
          channel: 'ui',
          command: 'installation.backup_settings_set',
          input,
          output: { recorded: true },
        });
      },
    );
  }

  /**
   * Creates a new backup key (the first one or a replacement) and returns the data of the recovery sheet, with every key stored. 403 `not_installation_owner`
   * for anybody but the installation owner, 403 `reauthentication_failed` (throttled like a sign-in) for a wrong password or code.
   */
  async create(
    context: SignedInContext,
    input: { currentPassword: string; code: string; address: string; origin: string | null },
  ): Promise<RecoverySheet> {
    if ((await this.#store.owner()) !== context.userId) throw notOwner('set the backup key');
    // The event goes to an organization the person owns, not to one where they are a guest (an owner of the other
    // organization would otherwise read it there); the active one if it is theirs.
    const organization = context.organization?.role === 'owner' ? context.organization : context.memberships.find((m) => m.role === 'owner');
    if (organization === undefined) throw new HttpError(403, 'no_organization', 'This account belongs to no organization.');
    await this.#auth.reauthenticate(context, input);

    const now = this.#auth.now();
    const id = randomUUID();
    const key = randomBytes(BACKUP_KEY_BYTES);
    const fingerprint = backupKeyFingerprint(key);
    try {
      await this.#store.addKey(context.userId, { id, keySealed: this.#secrets.seal(key, backupKeyAad(id)), fingerprint }, now);
    } catch (error) {
      if (error instanceof NotInstallationOwnerError) throw notOwner('set the backup key');
      throw error;
    } finally {
      key.fill(0);
    }

    const stored = await this.#readKeys(context.userId);
    await this.#unitOfWork.run(
      { actor: { type: 'user', id: context.userId, scopes: new Set() }, channel: 'ui', organizationId: organization.organizationId, now },
      async (scope) => {
        await scope.audit.append({
          organizationId: organization.organizationId,
          occurredAt: now.toISOString(),
          actorType: 'user',
          actorId: context.userId,
          channel: 'ui',
          command: 'installation.backup_key_create',
          input: {},
          output: { fingerprint, keyCount: stored.length },
        });
      },
    );
    const sheet = {
      createdAt: now.toISOString(),
      origin: input.origin,
      secretKey: this.#secrets.currentKeyForRecoverySheet(),
      backupKeys: stored.map((entry, index) => ({ key: entry.key.toString('base64'), fingerprint: entry.fingerprint, createdAt: entry.createdAt.toISOString(), current: index === 0 })),
    };
    for (const entry of stored) entry.key.fill(0);
    return sheet;
  }

  async #readKeys(userId: string): Promise<Array<{ key: Buffer; fingerprint: string; createdAt: Date }>> {
    const rows = await this.#store.keysForOwner(userId);
    return rows.map((row) => ({ key: this.#secrets.open(row.keySealed, backupKeyAad(row.id)), fingerprint: row.fingerprint, createdAt: row.createdAt }));
  }
}

const notOwner = (what: string): HttpError => new HttpError(403, 'not_installation_owner', `Only the person who set up this installation may ${what}.`);
