import type { Actor, PendingAction, PendingActionFilter, PendingActionStore, PendingStatus } from '@marie/core';
import { sql, type Kysely } from 'kysely';
import type { Database } from './schema.js';

interface StoredActor {
  type: Actor['type'];
  id: string;
  onBehalfOfUserId?: string;
  grantId?: string;
  scopes: string[];
  autoApprove?: string[];
  program?: string;
  model?: string;
}

function toStored(actor: Actor): StoredActor {
  return {
    type: actor.type,
    id: actor.id,
    ...(actor.onBehalfOfUserId !== undefined && { onBehalfOfUserId: actor.onBehalfOfUserId }),
    ...(actor.grantId !== undefined && { grantId: actor.grantId }),
    scopes: [...actor.scopes].sort(),
    ...(actor.autoApprove !== undefined && { autoApprove: [...actor.autoApprove].sort() }),
    ...(actor.program !== undefined && { program: actor.program }),
    ...(actor.model !== undefined && { model: actor.model }),
  };
}

function fromStored(stored: StoredActor): Actor {
  return {
    type: stored.type,
    id: stored.id,
    ...(stored.onBehalfOfUserId !== undefined && { onBehalfOfUserId: stored.onBehalfOfUserId }),
    ...(stored.grantId !== undefined && { grantId: stored.grantId }),
    scopes: new Set(stored.scopes),
    ...(stored.autoApprove !== undefined && { autoApprove: new Set(stored.autoApprove) }),
    ...(stored.program !== undefined && { program: stored.program }),
    ...(stored.model !== undefined && { model: stored.model }),
  };
}

/** Pending actions in the current transaction. The database trigger lets only the decision change, once. */
export class PgPendingActionStore implements PendingActionStore {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async save(action: PendingAction): Promise<void> {
    if (action.status === 'pending') {
      await this.#db
        .insertInto('pending_action')
        .values({
          id: action.id,
          organization_id: action.organizationId,
          command: action.command,
          input: JSON.stringify(action.input),
          preview: action.preview === undefined ? null : JSON.stringify(action.preview),
          reason: action.reason ?? null,
          decline_note: null,
          requested_by: JSON.stringify(toStored(action.requestedBy)),
          channel: action.channel,
          requested_at: new Date(action.requestedAt),
          status: 'pending',
          origin: action.origin ?? 'request',
          decided_by_user_id: null,
          decided_at: null,
        })
        .execute();
      return;
    }
    const result = await this.#db
      .updateTable('pending_action')
      .set({ status: action.status, decline_note: action.declineNote ?? null, decided_by_user_id: action.decidedByUserId ?? null, decided_at: action.decidedAt === undefined ? sql`now()` : new Date(action.decidedAt) })
      .where('id', '=', action.id)
      .where('status', '=', 'pending')
      .executeTakeFirst();
    if (result.numUpdatedRows !== 1n) throw new Error(`Pending action ${action.id} is not pending any more.`);
  }

  async get(id: string, options: { forUpdate?: boolean } = {}): Promise<PendingAction | undefined> {
    let query = this.#db.selectFrom('pending_action').selectAll().where('id', '=', id);
    if (options.forUpdate === true) query = query.forUpdate();
    const row = await query.executeTakeFirst();
    return row === undefined ? undefined : toAction(row);
  }

  async list(organizationId: string, filter: PendingActionFilter = {}): Promise<readonly PendingAction[]> {
    let query = this.#db.selectFrom('pending_action').selectAll().where('organization_id', '=', organizationId);
    if (filter.status !== undefined) query = query.where('status', '=', filter.status);
    if (filter.grantId !== undefined) query = query.where('requested_by_grant_id', '=', filter.grantId);
    const rows = await query.orderBy('requested_at').orderBy('id').execute();
    return rows.map(toAction);
  }
}

function toAction(row: {
  id: string;
  organization_id: string;
  command: string;
  input: unknown;
  preview: unknown;
  requested_by: unknown;
  channel: PendingAction['channel'];
  requested_at: Date;
  status: PendingStatus;
  decided_by_user_id: string | null;
  decided_at: Date | null;
  reason: string | null;
  decline_note: string | null;
  origin: 'request' | 'draft';
}): PendingAction {
  return {
    id: row.id,
    organizationId: row.organization_id,
    command: row.command,
    input: row.input,
    requestedBy: fromStored(row.requested_by as StoredActor),
    requestedAt: row.requested_at.toISOString(),
    channel: row.channel,
    status: row.status,
    ...(row.decided_by_user_id !== null && { decidedByUserId: row.decided_by_user_id }),
    ...(row.decided_at !== null && { decidedAt: row.decided_at.toISOString() }),
    ...(row.preview !== null && { preview: row.preview }),
    ...(row.reason !== null && { reason: row.reason }),
    ...(row.decline_note !== null && { declineNote: row.decline_note }),
    ...(row.origin === 'draft' && { origin: row.origin }),
  };
}
