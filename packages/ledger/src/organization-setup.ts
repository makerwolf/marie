/**
 * The set-up state of an organization that cannot be read from anything else (ADR-0033, sections 1 and 2): the answer to "move from the old system
 * or start new" and whether the set-up list on the overview is dismissed. Both only steer screens and may change any time. The persistence port and
 * an in-memory adapter for unit tests.
 */
import { storeKey } from '@marie/core';

export type SetupOrigin = 'sevdesk' | 'new';

export interface OrganizationSetup {
  /** Null until the person answered the first question. */
  readonly origin: SetupOrigin | null;
  readonly listDismissed: boolean;
}

/** Transaction-scoped; implicitly scoped to the organization of the unit of work. */
export interface OrganizationSetupRepository {
  /** The state; a row that was never written reads as no answer and a list that is not dismissed. */
  get(): Promise<OrganizationSetup>;
  setOrigin(origin: SetupOrigin): Promise<OrganizationSetup>;
  setListDismissed(dismissed: boolean): Promise<OrganizationSetup>;
}

export const ORGANIZATION_SETUP_STORE = storeKey<OrganizationSetupRepository>('organization-setup');

export class InMemoryOrganizationSetupRepository implements OrganizationSetupRepository {
  #state: OrganizationSetup = { origin: null, listDismissed: false };

  async get(): Promise<OrganizationSetup> {
    return this.#state;
  }

  async setOrigin(origin: SetupOrigin): Promise<OrganizationSetup> {
    this.#state = { ...this.#state, origin };
    return this.#state;
  }

  async setListDismissed(dismissed: boolean): Promise<OrganizationSetup> {
    this.#state = { ...this.#state, listDismissed: dismissed };
    return this.#state;
  }
}
