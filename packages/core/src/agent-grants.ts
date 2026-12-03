import { storeKey } from './unit-of-work.js';

export interface AgentGrantRecord {
  readonly id: string;
  readonly clientId: string;
  readonly clientName: string;
  readonly scopes: readonly string[];
  readonly grantedByUserId: string;
  readonly grantedByName: string | null;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  readonly expiresAt: string | null;
  readonly revokedAt: string | null;
  readonly autoApprove: readonly string[];
}

export interface AgentActivityEntry {
  readonly seq: number;
  readonly occurredAt: string;
  readonly command: string;
  readonly channel: string;
  readonly confirmedByUserId: string | null;
  readonly pendingActionId: string | null;
  /** The record the command worked on, when it is one a screen can open (a journal entry or a receipt). */
  readonly subject: ActivitySubject | null;
}

/** What a command acted on, as far as the audit entry's output tells: enough to link to the entry or the receipt. */
export interface ActivitySubject {
  readonly kind: 'journal_entry' | 'receipt' | 'invoice' | 'contact';
  readonly id: string;
}

/** Transaction-scoped, for the organization of the unit of work. */
export interface AgentGrantStore {
  /** Grants a user gave in this organization, newest first. */
  list(filter: { readonly userId: string; readonly includeRevoked: boolean; readonly now: Date }): Promise<readonly AgentGrantRecord[]>;
  get(id: string): Promise<AgentGrantRecord | undefined>;
  /** Marks the grant revoked and removes its tokens at once. Returns false if it was revoked already or does not exist. */
  revoke(id: string, now: Date): Promise<boolean>;
  /** What the grant's agent did (audited commands), newest first. */
  activity(grantId: string, options: { readonly limit: number; readonly beforeSeq?: number | undefined }): Promise<readonly AgentActivityEntry[]>;
}

export const AGENT_GRANT_STORE = storeKey<AgentGrantStore>('agent-grants');
