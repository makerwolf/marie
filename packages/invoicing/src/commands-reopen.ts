/**
 * Reopening issued invoices under a policy (ADR-0019, docs/spikes/0026-invoice-reopen-notes.md).
 *
 *   issued --invoice.reopen--> reopened --invoice.issue (same number, revision + 1)--> issued
 *                                 \\--invoice.reopen.cancel (the revision again, unchanged)--> issued
 *
 * A reopened invoice is a document with a number that can be edited again with the draft commands. It cannot be discarded
 * (the number is consumed), paid or cancelled; the only ways forward are the two above. Whether it may be reopened is
 * decided by `decideReopen` from the policy, the payments and whether a file of the revision has left MARIE (the access
 * log); the database enforces the same rules by trigger.
 *
 * Scopes: `invoices:read` (policy, state), `invoices:issue` (reopen, restore, change the policy: the same sensitivity as
 * `number_sequence.set`, so no new scope; risk `irreversible` for reopen and the policy, `book` for restoring, so an
 * agent always needs a human for them).
 */
import { defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import { z } from 'zod';
import { addDays, contactIdOf, requireContact, requireDocument, todayOf, toDocumentOutput } from './engine.js';
import { InvoicingError } from './errors.js';
import { decideReopen, assertReopenAllowed, type ReopenDecision } from './reopen.js';
import { DOCUMENT_STORE, INVOICE_POLICIES, type DocumentDetail, type InvoicePolicy, type ReopenEpisode, type RevisionRecord } from './repository.js';
import { actorOutput, documentOutput, id, isoDate, namedActorOutput } from './schemas.js';

const policy = z.enum(INVOICE_POLICIES);

export const leftMarieOutput = z.object({
  left: z.boolean(),
  /** The first time a file of the revision was downloaded, exported, sent or fetched by an agent. */
  at: z.string().nullable(),
  /** `download`, `export`, `send` or `agent`. */
  kind: z.string().nullable(),
});

export const revisionOutput = z.object({
  revision: z.int(),
  isCurrent: z.boolean(),
  number: z.string(),
  issueDate: isoDate,
  grossTotal: z.int(),
  issuedAt: z.string(),
  issuedBy: namedActorOutput,
  supersededAt: z.string().nullable(),
  supersededBy: namedActorOutput.nullable(),
  supersededByRevision: z.int().nullable(),
  /** Why it was reopened. */
  reason: z.string().nullable(),
  /** The policy in force when it was reopened. */
  policy: policy.nullable(),
  /** For the current revision live from the access log; for a superseded one as it was when it was reopened. */
  leftMarie: leftMarieOutput,
  /** Fetch with GET /api/files/<id> (a view) or `?download=1` (a download); every read is logged. */
  pdfFileId: id,
  structuredFileId: id.nullable(),
  contentHash: z.string(),
});

export const episodeOutput = z.object({
  id,
  revision: z.int(),
  reopenedAt: z.string(),
  reopenedBy: namedActorOutput,
  reason: z.string().nullable(),
  policy,
  leftMarie: leftMarieOutput,
  state: z.enum(['open', 'cancelled', 'reissued']),
  closedAt: z.string().nullable(),
  closedBy: namedActorOutput.nullable(),
});

export const reopenInfoOutput = z.object({
  allowed: z.boolean(),
  /** ok, policy_strict, left_marie, has_payments, cancelled, is_cancellation, not_invoice, imported, not_issued, already_reopened, settled. */
  reasonCode: z.string(),
  requiresReason: z.boolean(),
  /** Shown before the person confirms, by locale; null when there is nothing to warn about. */
  warning: z.record(z.string(), z.string()).nullable(),
});

const leftOf = (left: { at: string; kind: string } | null) => ({ left: left !== null, at: left?.at ?? null, kind: left?.kind ?? null });

export const toRevisionOutput = (revision: RevisionRecord): z.output<typeof revisionOutput> =>
  revisionOutput.parse({
    revision: revision.revision,
    isCurrent: revision.isCurrent,
    number: revision.number,
    issueDate: revision.issueDate,
    grossTotal: revision.grossTotal,
    issuedAt: revision.issuedAt,
    issuedBy: revision.issuedBy,
    supersededAt: revision.supersededAt,
    supersededBy: revision.supersededBy,
    supersededByRevision: revision.supersededByRevision,
    reason: revision.supersedeReason,
    policy: revision.supersedePolicy,
    leftMarie: leftOf(revision.leftMarie),
    pdfFileId: revision.pdfFileId,
    structuredFileId: revision.structuredFileId,
    contentHash: revision.contentHash,
  });

export const toEpisodeOutput = (episode: ReopenEpisode): z.output<typeof episodeOutput> =>
  episodeOutput.parse({
    id: episode.id,
    revision: episode.revision,
    reopenedAt: episode.reopenedAt,
    reopenedBy: episode.reopenedBy,
    reason: episode.reason,
    policy: episode.policy,
    leftMarie: leftOf(episode.leftMarie),
    state: episode.state,
    closedAt: episode.closedAt,
    closedBy: episode.closedBy,
  });

export interface ReopenState {
  readonly policy: InvoicePolicy;
  readonly decision: ReopenDecision;
  readonly revisions: readonly RevisionRecord[];
  readonly episodes: readonly ReopenEpisode[];
  readonly openEpisode: ReopenEpisode | undefined;
  readonly currentRevision: RevisionRecord | undefined;
}

/** Everything the screens and the reopen command need to know about a document's versions, from the server alone. */
export async function reopenState(context: HandlerContext, document: DocumentDetail): Promise<ReopenState> {
  const documents = context.tx.get(DOCUMENT_STORE);
  const [currentPolicy, revisions, episodes] = await Promise.all([documents.currentPolicy(), documents.revisions(document.id), documents.episodes(document.id)]);
  const currentRevision = revisions.find((revision) => revision.isCurrent);
  const decision = decideReopen({
    policy: currentPolicy,
    type: document.type,
    origin: document.origin,
    status: document.status,
    kind: document.kind,
    hasDeductions: document.deductions.length > 0,
    deductedByOthers: document.deductedBy.length > 0,
    hasOpenPayments: document.payments.some((payment) => payment.state !== 'reversed'),
    leftMarie: currentRevision?.leftMarie != null,
  });
  return { policy: currentPolicy, decision, revisions, episodes, openEpisode: episodes.find((episode) => episode.state === 'open'), currentRevision };
}

export function registerReopenCommands(registry: CommandRegistry): void {
  registry.register(
    defineCommand({
      name: 'invoice.history',
      description:
        'The audited events of one invoice, newest first: created, issued, reopened (with reason and policy), issued again, payments, cancelled, and the edits made while it was reopened. ' +
        'Who did it and when. Reads of its files are in the file access log (file_access.list with documentId). Page with beforeSeq.',
      input: z.object({ id, limit: z.int().min(1).max(200).default(100), beforeSeq: z.int().min(1).optional() }),
      output: z.object({
        events: z.array(
          z.object({
            seq: z.int(),
            occurredAt: z.string(),
            command: z.string(),
            channel: z.string(),
            actor: z.object({ type: z.string(), id: z.string(), name: z.string().nullable() }),
            confirmedByUserId: z.string().nullable(),
            revision: z.int().nullable(),
            reason: z.string().nullable(),
            policy: z.string().nullable(),
          }),
        ),
        nextBeforeSeq: z.int().nullable(),
      }),
      scope: 'invoices:read',
      risk: 'read',
      handler: async (input, context) => {
        const document = await requireDocument(context, input.id);
        const events = await context.tx.get(DOCUMENT_STORE).history(document.id, { limit: input.limit, beforeSeq: input.beforeSeq });
        return { events: events.map((event) => ({ ...event })), nextBeforeSeq: events.length === input.limit ? (events.at(-1)?.seq ?? null) : null };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'invoice_policy.get',
      description:
        'How strict this organization is about changing an issued invoice: strict (never; correct by cancellation), until_released (default: reopen while the invoice has not left MARIE), ' +
        'with_warning (reopen also after it left MARIE, with a warning and a reason). `isDefault` is true until the first change. The history lists every change with who made it.',
      input: z.object({ historyLimit: z.int().min(0).max(100).default(20) }),
      output: z.object({
        policy,
        isDefault: z.boolean(),
        history: z.array(z.object({ policy, previousPolicy: policy, changedAt: z.string(), changedBy: namedActorOutput })),
      }),
      scope: 'invoices:read',
      risk: 'read',
      handler: async (input, context) => {
        const documents = context.tx.get(DOCUMENT_STORE);
        const history = await documents.policyHistory(Math.max(input.historyLimit, 1));
        return { policy: await documents.currentPolicy(), isDefault: history.length === 0, history: input.historyLimit === 0 ? [] : history.map((change) => ({ ...change })) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'invoice_policy.set',
      description:
        'Change the invoice policy of the organization. It applies from now on and does not rewrite what happened under the earlier policy. The change is recorded with the old and the new value ' +
        'and who made it. An agent always needs a human\'s approval for this.',
      input: z.object({ policy }),
      output: z.object({ policy, previousPolicy: policy, changedAt: z.string(), changedBy: actorOutput }),
      scope: 'invoices:issue',
      // It decides whether issued invoices can be changed at all.
      risk: 'irreversible',
      handler: async (input, context) => {
        const change = await context.tx.get(DOCUMENT_STORE).setPolicy(input.policy);
        return { ...change };
      },
      preview: async (input, context) => {
        const current = await context.tx.get(DOCUMENT_STORE).currentPolicy();
        return {
          wouldChangePolicy: {
            from: current,
            to: input.policy,
            unchanged: current === input.policy,
            consequence: {
              strict: 'Issued invoices can no longer be reopened; a mistake is corrected by a cancellation and a new invoice.',
              until_released: 'An issued invoice can be reopened as long as it has not left MARIE (downloaded, exported, sent, or fetched by an agent).',
              with_warning: 'An issued invoice can also be reopened after it left MARIE, with a warning and a mandatory reason; the new revision states that it replaces the earlier version.',
            }[input.policy],
          },
        };
      },
    }),
  );

  const reopenOutput = z.object({ document: documentOutput, episode: episodeOutput });

  registry.register(
    defineCommand({
      name: 'invoice.reopen',
      description:
        'Reopen an issued invoice so that it can be corrected: it becomes `reopened`, keeps its number, and the draft commands (invoice.draft.update, invoice.validate, invoice.preview) work on it. ' +
        'Issue it again with invoice.issue (same number, next revision, the earlier revision stays stored) or put it back unchanged with invoice.reopen.cancel. It cannot be discarded. ' +
        'Allowed by the policy (invoice_policy.get): never under strict; under until_released only while no file of the revision left MARIE; under with_warning also afterwards, with a reason. ' +
        'Never with a payment recorded (posted or draft), after cancellation, or for a cancellation document. If the revision had left MARIE, the issue date becomes today (editable).',
      input: z.object({ id, reason: z.string().trim().min(1).max(500).optional() }),
      output: reopenOutput,
      scope: 'invoices:issue',
      risk: 'irreversible',
      approvalReasonField: 'reason',
      handler: async (input, context) => {
        const document = await requireDocument(context, input.id, { forUpdate: true });
        const state = await reopenState(context, document);
        assertReopenAllowed(state.decision);
        if (state.decision.requiresReason && input.reason === undefined) {
          throw new InvoicingError('reason_required', 'This invoice has left MARIE: give the reason for reopening it (reason).');
        }
        const documents = context.tx.get(DOCUMENT_STORE);
        const episode = await documents.reopen(document.id, { reason: input.reason ?? null });
        if (episode.leftMarie !== null) {
          // A version the recipient may hold is being replaced: the new one is dated today unless the person says otherwise.
          const today = todayOf(context);
          if (document.issueDate !== today) {
            const offset = document.dueDate === null ? null : Math.round((Date.parse(document.dueDate) - Date.parse(document.issueDate)) / 86_400_000);
            await documents.updateDraft(document.id, {
              contactId: contactIdOf(document),
              validUntil: null,
              kind: document.kind,
              expectedSupply: document.expectedSupply,
              advanceInvoiceIds: document.advanceInvoiceIds,
              advanceDeductions: document.advanceDeductions,
              issueDate: today,
              serviceFrom: document.serviceFrom,
              serviceTo: document.serviceTo,
              dueDate: offset === null ? null : addDays(today, offset),
              currency: document.currency,
              language: document.language,
              priceMode: document.priceMode,
              headerText: document.headerText,
              footerText: document.footerText,
              paymentTerms: document.paymentTerms,
              totals: document.totals,
            });
          }
        }
        return { document: await toDocumentOutput(context, await requireDocument(context, document.id)), episode: toEpisodeOutput(episode) };
      },
      // What a human sees before releasing an agent's request.
      preview: async (input, context) => {
        const document = await requireDocument(context, input.id);
        const state = await reopenState(context, document);
        const contact = document.contactId === null ? undefined : await requireContact(context, document.contactId, { allowArchived: true });
        return {
          wouldReopen: {
            documentId: document.id,
            number: document.number,
            revision: document.revision,
            issueDate: document.issueDate,
            totals: { net: document.totals.net, tax: document.totals.tax, gross: document.totals.gross },
            recipient: { name: contact?.name ?? document.buyerAddress?.split('\n')[0] ?? '', vatId: contact?.vatId ?? null },
            policy: state.policy,
            leftMarie: leftOf(state.currentRevision?.leftMarie ?? null),
            decision: { ...state.decision },
            reason: input.reason ?? null,
          },
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'invoice.reopen.cancel',
      description:
        'Put a reopened invoice back as the revision it was reopened from, exactly as issued: your edits are dropped, no new revision is made, the same PDF is the invoice again. ' +
        'The reopening is kept in the history (state cancelled) and logged. Use it when the correction is not needed after all.',
      input: z.object({ id }),
      output: reopenOutput,
      scope: 'invoices:issue',
      risk: 'book',
      inverse: 'invoice.reopen',
      handler: async (input, context) => {
        const document = await requireDocument(context, input.id, { forUpdate: true });
        if (document.status !== 'reopened') throw new InvoicingError('not_reopened', `The invoice is ${document.status}, not reopened.`);
        const documents = context.tx.get(DOCUMENT_STORE);
        const restored = await documents.cancelReopen(document.id);
        const episodes = await documents.episodes(document.id);
        const episode = episodes.at(-1) as ReopenEpisode;
        return { document: await toDocumentOutput(context, restored), episode: toEpisodeOutput(episode) };
      },
      preview: async (input, context) => {
        const document = await requireDocument(context, input.id);
        const state = await reopenState(context, document);
        return { wouldRestore: { documentId: document.id, number: document.number, restoresRevision: state.openEpisode?.revision ?? null, reopened: document.status === 'reopened' } };
      },
    }),
  );
}
