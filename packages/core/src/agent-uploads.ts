/**
 * Upload addresses for agents (ADR-0073): what a command needs to make and to end one. The upload itself has no organization before its
 * key is looked up, so it does not go through this store.
 */
import { storeKey } from './unit-of-work.js';

export interface NewAgentUpload {
  readonly id: string;
  readonly grantId: string;
  /** SHA-256 of the key. */
  readonly keyHash: Uint8Array;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  /** What each file is, in the order of its number (1, 2, ...). Plain JSON. */
  readonly files: readonly unknown[];
}

/** Transaction-scoped, for the organization of the unit of work. */
export interface AgentUploadStore {
  /** Uploads of the grant that can still take a file. Also holds back a second request of the grant until the unit of work ends. */
  countOpen(grantId: string, now: Date): Promise<number>;
  create(upload: NewAgentUpload): Promise<void>;
  /** Ends an upload of this grant (again is fine). False when the grant has no such upload. */
  cancel(id: string, grantId: string, now: Date): Promise<boolean>;
}

export const AGENT_UPLOAD_STORE = storeKey<AgentUploadStore>('agent-uploads');

/** Download addresses (ADR-0073, slice 3) are made and ended the same way; their keys lie in tables of their own, so neither kind of key does the other's work. */
export const AGENT_DOWNLOAD_STORE = storeKey<AgentUploadStore>('agent-downloads');

export class InMemoryAgentUploadStore implements AgentUploadStore {
  readonly uploads = new Map<string, NewAgentUpload & { cancelledAt: Date | null }>();

  async countOpen(grantId: string, now: Date): Promise<number> {
    return [...this.uploads.values()].filter((upload) => upload.grantId === grantId && upload.cancelledAt === null && upload.expiresAt > now).length;
  }

  async create(upload: NewAgentUpload): Promise<void> {
    this.uploads.set(upload.id, { ...upload, cancelledAt: null });
  }

  async cancel(id: string, grantId: string, now: Date): Promise<boolean> {
    const upload = this.uploads.get(id);
    if (upload === undefined || upload.grantId !== grantId) return false;
    upload.cancelledAt ??= now;
    return true;
  }
}
