/**
 * Updates from the web app (ADR-0064): what the page "Aktualisierung" shows and the start of an update. The server looks for a release
 * (`release-checker.ts`) and writes a request file; a service on the host, outside every container, does the update (`update-files.ts`).
 * Only the installation owner may see the details, change the setting or start an update, with a fresh confirmation (password and authenticator code)
 * for the start. What the audit log keeps: the tag and the installed version, never output of a tool.
 */
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import type { UnitOfWork } from '@marie/core';
import type { AuthService, SignedInContext } from '../web/auth-service.js';
import { HttpError } from '../web/http.js';
import type { CheckOutcome, ReleaseChecker, ReleaseInfo } from './release-checker.js';
import { canWriteRequest, isNotPermitted, readHost, readUpdateFiles, writeRequest, type UpdateRequest, type UpdateState } from './update-files.js';
import { compareRelease, isReleaseTag, type Comparison } from './versions.js';

export interface UpdateStore {
  owner(): Promise<string | undefined>;
  checkEnabled(): Promise<boolean>;
  setCheckEnabled(userId: string, value: boolean, now: Date): Promise<void>;
}

export interface UpdateServiceOptions {
  /** `MARIE_UPDATE_DIR`; absent: the page shows the command for the host instead of the button. */
  readonly directory?: string | undefined;
  /** `MARIE_VERSION` of the image. */
  readonly installedVersion?: string | undefined;
  readonly checker: ReleaseChecker;
  readonly store: UpdateStore;
  readonly unitOfWork: UnitOfWork;
  readonly auth: Pick<AuthService, 'reauthenticate'>;
  readonly clock: () => Date;
}

export interface UpdateView {
  readonly isInstallationOwner: boolean;
  readonly installedVersion: string | null;
  readonly checkEnabled: boolean;
  readonly lastCheck: { readonly at: string; readonly error: string | null } | null;
  readonly release: ReleaseInfo | null;
  readonly comparison: Comparison;
  /** `available`: the host service answered in the last three minutes. `installed`: the release name it reports. */
  readonly host: { readonly available: boolean; readonly installed: string | null };
  /** Whether the server may write its request into the folder; if not, the page shows the command for the host instead of the button. */
  readonly folderWritable: boolean;
  readonly request: { readonly id: string; readonly tag: string; readonly requestedAt: string } | null;
  readonly state: UpdateState | null;
  /** A request was never taken by the host and has been removed. */
  readonly requestExpired: boolean;
}

/**
 * The version an available release is compared with. The host service knows the name of the installed release (a tag, or `local-…` for a source
 * copied from a computer, which cannot be compared and which the host updates only with the person's word); where it answers, its name decides, so
 * that the server and the host judge alike. Else `MARIE_VERSION`, which is the version of `package.json` and so lacks the `v` of a tag.
 */
export function installedForComparison(imageVersion: string | undefined, host: { readonly available: boolean; readonly installed: string | null }): string | undefined {
  if (host.available && host.installed !== null) return host.installed;
  if (imageVersion === undefined) return undefined;
  return isReleaseTag(`v${imageVersion}`) ? `v${imageVersion}` : imageVersion;
}

const notOwner = (what: string): HttpError => new HttpError(403, 'not_installation_owner', `Only the person who set up this installation may ${what}.`);

export class UpdateService {
  readonly #o: UpdateServiceOptions;
  #starting = false;

  constructor(options: UpdateServiceOptions) {
    this.#o = options;
  }

  async #isOwner(context: SignedInContext): Promise<boolean> {
    return (await this.#o.store.owner()) === context.userId;
  }

  async #requireOwner(context: SignedInContext, what: string): Promise<void> {
    if (!(await this.#isOwner(context))) throw notOwner(what);
  }

  /** Everybody signed in may ask; only the installation owner gets more than `isInstallationOwner: false`. */
  async view(context: SignedInContext): Promise<UpdateView | { readonly isInstallationOwner: false }> {
    if (!(await this.#isOwner(context))) return { isInstallationOwner: false };
    return this.#view();
  }

  async #view(): Promise<UpdateView> {
    const now = this.#o.clock();
    const dir = this.#o.directory;
    const [checkEnabled, host, folderWritable, files] = await Promise.all([
      this.#o.store.checkEnabled(),
      dir === undefined ? { available: false, installed: null } : readHost(dir, now),
      dir === undefined ? false : canWriteRequest(dir),
      dir === undefined ? { pending: null, state: null, expiredRequest: null, busy: false } : readUpdateFiles(dir, now),
    ]);
    const check = this.#o.checker.state;
    const release = check.release;
    return {
      isInstallationOwner: true,
      installedVersion: this.#o.installedVersion ?? null,
      checkEnabled,
      lastCheck: check.checkedAt === null ? null : { at: check.checkedAt, error: check.error },
      release,
      comparison: compareRelease(installedForComparison(this.#o.installedVersion, host), release?.tag),
      host,
      folderWritable,
      request: files.pending === null ? null : { id: files.pending.id, tag: files.pending.tag, requestedAt: files.pending.requestedAt },
      state: files.state,
      requestExpired: files.expiredRequest !== null,
    };
  }

  async setCheckEnabled(context: SignedInContext, value: boolean): Promise<void> {
    await this.#requireOwner(context, 'change the update settings');
    const now = this.#o.clock();
    try {
      await this.#o.store.setCheckEnabled(context.userId, value, now);
    } catch (error) {
      if ((error instanceof Error && error.name === 'NotInstallationOwnerError')) throw notOwner('change the update settings');
      throw error;
    }
    await this.#audit(context, 'installation.update_settings_set', { checkEnabled: value }, { recorded: true });
  }

  /** A look now (at most once a minute). 409 `update_check_disabled` while the setting is off. */
  async check(context: SignedInContext): Promise<{ outcome: Exclude<CheckOutcome, 'disabled'>; view: UpdateView }> {
    await this.#requireOwner(context, 'look for updates');
    const outcome = await this.#o.checker.checkNow();
    if (outcome === 'disabled') throw new HttpError(409, 'update_check_disabled', 'Looking for updates is switched off.');
    return { outcome, view: await this.#view() };
  }

  /**
   * Asks the host service to install `tag`. 403 `not_installation_owner`; 409 `update_service_unavailable` (no folder), `host_unavailable`,
   * `update_folder_not_writable` (checked before the password is asked for and before the audit event),
   * `release_unknown`, `tag_not_newest`, `not_newer`, `uncomparable_needs_confirmation`, `update_busy`; 403 `reauthentication_failed` for a wrong password or code.
   */
  async start(
    context: SignedInContext,
    input: { tag: string; allowUncomparable: boolean; currentPassword: string; code: string; address: string },
  ): Promise<{ id: string; tag: string; requestedAt: string }> {
    await this.#requireOwner(context, 'update this installation');
    const directory = this.#o.directory;
    if (directory === undefined) throw new HttpError(409, 'update_service_unavailable', 'This installation has no update service.');
    if (this.#starting) throw busy();
    this.#starting = true;
    try {
      const known = this.#o.checker.state.release;
      if (known === null) throw new HttpError(409, 'release_unknown', 'No release is known; look for one first.');
      if (!isReleaseTag(input.tag) || input.tag !== known.tag) throw new HttpError(409, 'tag_not_newest', 'Only the newest release can be installed.');
      const now = this.#o.clock();
      const host = await readHost(directory, now);
      if (!host.available) throw new HttpError(409, 'host_unavailable', 'The update service of the host does not answer.');
      if (!(await canWriteRequest(directory))) throw folderNotWritable();
      const comparison = compareRelease(installedForComparison(this.#o.installedVersion, host), known.tag);
      if (comparison === 'uncomparable') {
        if (!input.allowUncomparable) throw new HttpError(409, 'uncomparable_needs_confirmation', 'The installed version cannot be compared with the release; confirm to go on.');
      } else if (comparison !== 'newer') {
        throw new HttpError(409, 'not_newer', 'The release is not newer than the installed version.');
      }
      if ((await readUpdateFiles(directory, now)).busy) throw busy();
      await this.#o.auth.reauthenticate(context, { currentPassword: input.currentPassword, code: input.code, address: input.address });
      const request: UpdateRequest = { id: randomUUID(), tag: known.tag, requestedAt: this.#o.clock().toISOString(), allowUncomparable: comparison === 'uncomparable' };
      await this.#audit(context, 'installation.update_start', { tag: known.tag, installedVersion: this.#o.installedVersion ?? null }, { requestId: request.id });
      try {
        await mkdir(directory, { recursive: true });
        await writeRequest(directory, request);
      } catch (error) {
        if (isNotPermitted(error)) throw folderNotWritable();
        throw error;
      }
      return { id: request.id, tag: request.tag, requestedAt: request.requestedAt };
    } finally {
      this.#starting = false;
    }
  }

  async #audit(context: SignedInContext, command: string, input: Record<string, unknown>, output: Record<string, unknown>): Promise<void> {
    // To an organization the person owns, like the events of the backup key.
    const organization = context.organization?.role === 'owner' ? context.organization : context.memberships.find((m) => m.role === 'owner');
    if (organization === undefined) throw new HttpError(403, 'no_organization', 'This account belongs to no organization.');
    const now = this.#o.clock();
    await this.#o.unitOfWork.run(
      { actor: { type: 'user', id: context.userId, scopes: new Set() }, channel: 'ui', organizationId: organization.organizationId, now },
      async (scope) => {
        await scope.audit.append({
          organizationId: organization.organizationId,
          occurredAt: now.toISOString(),
          actorType: 'user',
          actorId: context.userId,
          channel: 'ui',
          command,
          input,
          output,
        });
      },
    );
  }
}

const folderNotWritable = (): HttpError => new HttpError(409, 'update_folder_not_writable', 'The server may not write into the folder of the update service.');
const busy = (): HttpError => new HttpError(409, 'update_busy', 'An update is already waiting or running.');
