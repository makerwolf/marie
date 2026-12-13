/**
 * Inquiries (ADR-0048 sections 5 and 6): questions between the members of an organization and its tax advisors, and the mail that tells the
 * other side. Every role holds `inquiries:read` and `inquiries:write`.
 *
 * Who writes: a person's post is sent at once. An agent's post is always a draft that belongs to the person the agent acts for (the grant is
 * kept on it); only that person sends or discards it, and no agent ever does (the advisor bills by time). An agent never sets an inquiry done.
 *
 * The audit log holds ids, kinds, states and the length of a text, never a text.
 *
 * Mail: `inquiry.notify_now` (a person) and `inquiry.send_digest` (the daily job of the server, as the system actor) send one mail per member in
 * force who has unread sent posts that no earlier mail covered. The mail names the organization, the number of new posts and the link; no text of a
 * post, no amount, no name of a customer, supplier or member.
 */
import { randomUUID } from 'node:crypto';
import {
  DomainError,
  INQUIRY_STORE,
  INQUIRY_SUBJECT_KINDS,
  INQUIRY_TEXT_MAX,
  OPEN_IN_PERIOD_LIST,
  OPEN_SUBJECTS_CAP,
  MEMBER_STORE,
  NOTIFY_NOW_MINUTES,
  isAdvisorRole,
  sideOfRole,
  subjectKey,
  defineCommand,
  type CommandRegistry,
  type HandlerContext,
  type InquirySide,
  type InquirySummary,
  type MemberRecord,
} from '@marie/core';
import { MAIL_SETTINGS_STORE, type MailSender } from '@marie/invoicing';
import { z } from 'zod';

export interface InquiryCommandOptions {
  /** The address the app is reached at (the mail links to `/inquiries` below it); read per call. */
  readonly baseUrl?: () => string;
  /** The mail transport; without it nothing is mailed (the counter in the application remains). */
  readonly mail?: { readonly sender: MailSender };
  /** How long one command may keep sending, in milliseconds (default 60 s). The rest is left for the next look. */
  readonly sendBudgetMs?: number;
  /** Replaces the wall clock for the budget (tests). */
  readonly clock?: () => number;
}

const SEND_BUDGET_MS = 60_000;

const id = z.uuid();
const text = z.string().trim().min(1).max(INQUIRY_TEXT_MAX);
const kind = z.enum(INQUIRY_SUBJECT_KINDS);
const side = z.enum(['organization', 'advisor']);
const state = z.enum(['open', 'answered', 'done']);
const subjectInput = z.object({ kind, id });

const subjectOutput = z.object({ kind, id, label: z.string().nullable() });
const summaryOutput = z.object({
  id,
  state,
  subject: subjectOutput.nullable(),
  askedBy: z.object({ id: z.string(), name: z.string() }),
  askingSide: side,
  createdAt: z.string(),
  doneAt: z.string().nullable(),
  firstLines: z.string(),
  postCount: z.int().min(0),
  lastPostAt: z.string().nullable(),
  lastPostSide: side.nullable(),
  /** Sent posts of others the caller has not seen. */
  unread: z.int().min(0),
  hasDraft: z.boolean(),
  activityAt: z.string(),
});
const postOutput = z.object({
  id,
  number: z.int().nullable(),
  authorName: z.string(),
  side,
  text: z.string(),
  state: z.enum(['draft', 'sent']),
  createdAt: z.string(),
  sentAt: z.string().nullable(),
  /** True for the caller's own post (always true for a draft). */
  own: z.boolean(),
});
const mailOutput = z.object({
  mailed: z.boolean(),
  /** Why nothing went out: `mail_not_set_up`, `nothing_new`, `send_failed`; null when something did. */
  reason: z.enum(['mail_not_set_up', 'nothing_new', 'send_failed']).nullable(),
  recipients: z.int().min(0),
  posts: z.int().min(0),
});

const FIRST_LINES = 3;
const FIRST_CHARS = 240;
const firstLinesOf = (value: string): string => value.split('\n').filter((line) => line.trim() !== '').slice(0, FIRST_LINES).join('\n').slice(0, FIRST_CHARS);

const summaryOf = (summary: InquirySummary): z.infer<typeof summaryOutput> => ({
  id: summary.id,
  state: summary.state,
  subject: summary.subject,
  askedBy: { id: summary.askedBy, name: summary.askedByName },
  askingSide: summary.askingSide,
  createdAt: summary.createdAt,
  doneAt: summary.doneAt,
  firstLines: firstLinesOf(summary.firstText),
  postCount: summary.postCount,
  lastPostAt: summary.lastPostAt,
  lastPostSide: summary.lastPostSide,
  unread: summary.unread,
  hasDraft: summary.hasDraft,
  activityAt: summary.activityAt,
});

/** The person a call is for: the caller, or the person an agent acts for. */
function personOf(context: HandlerContext): string {
  if (context.actor.type !== 'agent') return context.actor.id;
  if (context.actor.onBehalfOfUserId === undefined) throw new DomainError('no_person', 'The agent acts for nobody.');
  return context.actor.onBehalfOfUserId;
}

const inForce = (member: MemberRecord, now: Date): boolean => member.endedAt === null && (member.expiresAt === null || new Date(member.expiresAt) > now);

/** The caller's membership in force. */
async function membershipOf(context: HandlerContext): Promise<MemberRecord> {
  const userId = personOf(context);
  const member = (await context.tx.get(MEMBER_STORE).list()).find((candidate) => candidate.userId === userId && inForce(candidate, context.now));
  if (member === undefined) throw new DomainError('not_a_member', 'You are not a member of this organization.');
  return member;
}

/** The mail of a notification: the organization, the number of new posts and the link; nothing of the posts. */
export function inquiryMail(input: { organizationName: string; newPosts: number; link: string; locale: string }): { subject: string; text: string } {
  const german = input.locale.toLowerCase().startsWith('de');
  return german
    ? {
        subject: `Neues zu Rückfragen in ${input.organizationName}`,
        text: `In ${input.organizationName} gibt es neue Beiträge zu Rückfragen.\n\nAnzahl der neuen Beiträge: ${input.newPosts}\n\nHier lesen und antworten Sie:\n${input.link}\n`,
      }
    : {
        subject: `News on inquiries in ${input.organizationName}`,
        text: `There are new posts on inquiries in ${input.organizationName}.\n\nNumber of new posts: ${input.newPosts}\n\nRead and answer here:\n${input.link}\n`,
      };
}

export function registerInquiryCommands(registry: CommandRegistry, options: InquiryCommandOptions = {}): void {
  /** An inquiry as the person sees it, or a refusal. */
  const visible = async (inquiryId: string, context: HandlerContext) => {
    const detail = await context.tx.get(INQUIRY_STORE).get(inquiryId, personOf(context));
    if (detail === undefined) throw new DomainError('inquiry_not_found', 'There is no inquiry with this id.');
    return detail;
  };

  /** Sends the mails of one call; `onlySide` limits them to the members of that side. */
  async function sendMails(context: HandlerContext, onlySide: InquirySide | undefined, notifier: InquirySide | undefined): Promise<z.infer<typeof mailOutput>> {
    const store = context.tx.get(INQUIRY_STORE);
    const settings = await context.tx.get(MAIL_SETTINGS_STORE).current();
    if (options.mail === undefined || settings === undefined) return { mailed: false, reason: 'mail_not_set_up', recipients: 0, posts: 0 };
    if (notifier !== undefined) {
      const last = await store.lastNotified(notifier);
      if (last !== undefined && context.now.getTime() - last.getTime() < NOTIFY_NOW_MINUTES * 60_000) {
        throw new DomainError('notify_too_soon', `Notify now works once every ${NOTIFY_NOW_MINUTES} minutes for your side. Try again later.`);
      }
    }
    const pending = await store.pendingMail(context.now, onlySide);
    if (pending.length === 0) return { mailed: false, reason: 'nothing_new', recipients: 0, posts: 0 };
    const about = await store.organizationInfo();
    const link = `${options.baseUrl?.() ?? ''}/inquiries`;
    let recipients = 0;
    let posts = 0;
    // The sends run one after the other inside the transaction of the command, each up to 45 s. Without an overall limit a
    // list of recipients would hold the connection and a slot of the external-call gate for minutes.
    const clock = options.clock ?? Date.now;
    const startedAt = clock();
    for (const person of pending) {
      if (clock() - startedAt >= (options.sendBudgetMs ?? SEND_BUDGET_MS)) break;
      const body = inquiryMail({ organizationName: about.name, newPosts: person.newPosts, link, locale: about.locale });
      try {
        await options.mail.sender.send({
          organizationId: context.organizationId,
          connection: settings,
          messageId: `<${randomUUID()}@${settings.fromAddress.split('@')[1] ?? 'marie.invalid'}>`,
          from: { name: settings.fromName, address: settings.fromAddress },
          replyTo: settings.replyTo,
          to: [person.email],
          cc: [],
          bcc: [],
          subject: body.subject,
          text: body.text,
          attachments: [],
        });
      } catch {
        // The next look tries again: the mark has not moved. The error text is not kept (it could hold an address).
        continue;
      }
      await store.markMailed(person.userId, new Date(person.through), context.now);
      recipients += 1;
      posts += person.newPosts;
    }
    // The attempt counts for the cooldown also when nothing went out: otherwise a person could call again and again and
    // keep the external-call slots busy with a mail server that does not answer.
    if (notifier !== undefined) await store.setNotified(notifier, context.now);
    if (recipients === 0) return { mailed: false, reason: 'send_failed', recipients: 0, posts: 0 };
    return { mailed: true, reason: null, recipients, posts };
  }

  registry.register(
    defineCommand({
      name: 'inquiry.ask',
      description:
        'Ask a question (an inquiry) between the members of the organization and its tax advisors: about one thing of the books (subject: receipt, invoice, estimate, journal_entry, bank_transaction, asset, vat_return) or about none. ' +
        'The question goes to the other side: from the organization to all its advisor members (refused with no_advisor when it has none), from an advisor to the members. A person\'s question is sent at once; ' +
        'an agent\'s is a draft of the person it acts for (state draft) that only that person sends (inquiry.send_draft) or discards. An inquiry holds nothing up. Text: 1 to 5000 characters. ' +
        'A sent post is never changed or removed; it is undone by nothing but a further post.',
      input: z.object({ subject: subjectInput.optional(), text }),
      output: z.object({ inquiryId: id, postId: id, state: z.enum(['draft', 'sent']), number: z.int().nullable() }),
      scope: 'inquiries:write',
      risk: 'draft',
      inverse: 'inquiry.discard_draft',
      auditInput: (input) => ({ subject: input.subject ?? null, length: input.text.length }),
      handler: async (input, context) => {
        const person = await membershipOf(context);
        const mySide = sideOfRole(person.role);
        if (mySide === 'organization') {
          const members = await context.tx.get(MEMBER_STORE).list();
          if (!members.some((member) => isAdvisorRole(member.role) && inForce(member, context.now))) {
            throw new DomainError('no_advisor', 'The organization has no tax advisor yet. Invite one first.');
          }
        }
        const store = context.tx.get(INQUIRY_STORE);
        if (input.subject !== undefined && !(await store.resolveSubjects([input.subject])).has(subjectKey(input.subject))) {
          throw new DomainError('subject_not_found', 'The thing the question is about does not exist in this organization.');
        }
        const inquiry = await store.create({ askedBy: person.userId, askingSide: mySide, subject: input.subject ?? null, now: context.now });
        const agent = context.actor.type === 'agent';
        const post = await store.addPost({ inquiryId: inquiry.id, authorId: person.userId, side: mySide, text: input.text, state: agent ? 'draft' : 'sent', grantId: agent ? (context.actor.grantId ?? null) : null, now: context.now });
        return { inquiryId: inquiry.id, postId: post.id, state: post.state, number: post.number };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'inquiry.post',
      description:
        'Write a further post in an inquiry (an answer, a correction). A person\'s post is sent at once, and on a done inquiry it clears done. An agent\'s post is a draft of the person it acts for that only ' +
        'that person sends (inquiry.send_draft). Text: 1 to 5000 characters. A sent post is never changed or removed.',
      input: z.object({ inquiryId: id, text }),
      output: z.object({ inquiryId: id, postId: id, state: z.enum(['draft', 'sent']), number: z.int().nullable() }),
      scope: 'inquiries:write',
      risk: 'draft',
      inverse: 'inquiry.discard_draft',
      auditInput: (input) => ({ inquiryId: input.inquiryId, length: input.text.length }),
      handler: async (input, context) => {
        await visible(input.inquiryId, context);
        const person = await membershipOf(context);
        const agent = context.actor.type === 'agent';
        const post = await context.tx.get(INQUIRY_STORE).addPost({
          inquiryId: input.inquiryId,
          authorId: person.userId,
          side: sideOfRole(person.role),
          text: input.text,
          state: agent ? 'draft' : 'sent',
          grantId: agent ? (context.actor.grantId ?? null) : null,
          now: context.now,
        });
        return { inquiryId: input.inquiryId, postId: post.id, state: post.state, number: post.number };
      },
    }),
  );

  /** A draft of the caller, or a refusal. */
  const ownDraft = async (postId: string, context: HandlerContext) => {
    const post = await context.tx.get(INQUIRY_STORE).getPost(postId);
    if (post === undefined || post.state !== 'draft') throw new DomainError('draft_not_found', 'There is no draft with this id.');
    if (post.authorId !== context.actor.id) throw new DomainError('not_your_draft', 'A draft is sent or discarded by the person it belongs to.');
    return post;
  };

  registry.register(
    defineCommand({
      name: 'inquiry.send_draft',
      description: 'Send a draft as it is. Only the person the draft belongs to does this, never an agent. The post gets its number and cannot be changed or removed afterwards. People only.',
      input: z.object({ postId: id }),
      output: z.object({ inquiryId: id, postId: id, number: z.int() }),
      scope: 'inquiries:write',
      risk: 'irreversible',
      actors: ['user'],
      handler: async (input, context) => {
        const draft = await ownDraft(input.postId, context);
        const sent = await context.tx.get(INQUIRY_STORE).sendDraft(draft.id, context.now);
        return { inquiryId: sent.inquiryId, postId: sent.id, number: sent.number ?? 0 };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'inquiry.discard_draft',
      description: 'Throw a draft away. Only the person the draft belongs to does this, never an agent; a sent post cannot be discarded. People only.',
      input: z.object({ postId: id }),
      output: z.object({ postId: id, discarded: z.literal(true) }),
      scope: 'inquiries:write',
      risk: 'draft',
      inverse: 'inquiry.post',
      actors: ['user'],
      handler: async (input, context) => {
        const draft = await ownDraft(input.postId, context);
        await context.tx.get(INQUIRY_STORE).discardDraft(draft.id);
        return { postId: draft.id, discarded: true as const };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'inquiry.set_done',
      description:
        'Say an inquiry is done. Only the person who asked, or an owner, does this, never an agent. A new sent post on a done inquiry clears done again. People only.',
      input: z.object({ inquiryId: id }),
      output: z.object({ inquiryId: id, state: z.literal('done') }),
      scope: 'inquiries:write',
      risk: 'draft',
      inverse: 'inquiry.post',
      actors: ['user'],
      handler: async (input, context) => {
        const detail = await visible(input.inquiryId, context);
        const person = await membershipOf(context);
        if (detail.inquiry.askedBy !== person.userId && person.role !== 'owner') {
          throw new DomainError('not_the_asker', 'Only the person who asked, or an owner, says an inquiry is done.');
        }
        if (detail.inquiry.postCount === 0) throw new DomainError('nothing_sent', 'Nothing has been sent in this inquiry yet.');
        if (detail.inquiry.doneAt === null) await context.tx.get(INQUIRY_STORE).setDone(input.inquiryId, person.userId, context.now);
        return { inquiryId: input.inquiryId, state: 'done' as const };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'inquiry.list',
      description:
        'The inquiries of the organization, newest activity first. from/to (ISO datetimes with offset; from inclusive, to exclusive) keep those whose last activity (activityAt) lies in that span. state: open (waits for an answer of the other side), answered (the other side wrote last) or done. subject filters by kind and optionally id; ' +
        'mine keeps those you asked; waitingFor me keeps those that wait for your side (not done, and the newest sent post is the other side\'s). Each has its subject with a short label (the number of an invoice or estimate, supplier and number of a receipt, the description of an entry, the name of a bank transaction\'s counterparty, the designation of an asset, form and period of a VAT return; read now), ' +
        'who asked, the first lines of the first post, the number of sent posts, the time and side of the newest one, and unread (posts of others you have not seen). Page with before = nextBefore and beforeId = nextBeforeId (the id breaks ties between rows with the same time).',
      input: z.object({ state: state.optional(), subject: z.object({ kind, id: id.optional() }).optional(), mine: z.boolean().optional(), waitingFor: z.literal('me').optional(), limit: z.int().min(1).max(200).default(50), from: z.iso.datetime({ offset: true }).optional().describe('Only inquiries whose last activity is at or after this instant.'), to: z.iso.datetime({ offset: true }).optional().describe('Only inquiries whose last activity is before this instant (exclusive).'), before: z.iso.datetime({ offset: true }).optional(), beforeId: id.optional() }),
      output: z.object({ inquiries: z.array(summaryOutput), nextBefore: z.string().nullable(), nextBeforeId: id.nullable() }),
      scope: 'inquiries:read',
      risk: 'read',
      handler: async (input, context) => {
        const { waitingFor, ...rest } = input;
        const filter = waitingFor === undefined ? rest : { ...rest, waitingFor: sideOfRole((await membershipOf(context)).role) };
        const rows = await context.tx.get(INQUIRY_STORE).list(personOf(context), filter);
        return { inquiries: rows.map(summaryOf), nextBefore: rows.length === input.limit ? (rows.at(-1)?.activityAt ?? null) : null, nextBeforeId: rows.length === input.limit ? (rows.at(-1)?.id ?? null) : null };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'inquiry.get',
      description: 'One inquiry with all its sent posts and your own drafts (author name, side, time, text). Reading does not mark it as read (inquiry.mark_read does).',
      input: z.object({ id }),
      output: z.object({ inquiry: summaryOutput, posts: z.array(postOutput) }),
      scope: 'inquiries:read',
      risk: 'read',
      handler: async (input, context) => {
        const detail = await visible(input.id, context);
        const person = personOf(context);
        return {
          inquiry: summaryOf(detail.inquiry),
          posts: detail.posts.map((post) => ({ id: post.id, number: post.number, authorName: post.authorName, side: post.side, text: post.text, state: post.state, createdAt: post.createdAt, sentAt: post.sentAt, own: post.authorId === person })),
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'inquiry.mark_read',
      description: 'Mark the sent posts of an inquiry as read, up to the newest. Your own mark; it never goes down. Only steers what counts as unread. People only.',
      input: z.object({ inquiryId: id }),
      output: z.object({ inquiryId: id, seenNumber: z.int().min(0) }),
      scope: 'inquiries:write',
      risk: 'draft',
      inverse: 'inquiry.mark_read',
      actors: ['user'],
      handler: async (input, context) => {
        await visible(input.inquiryId, context);
        return { inquiryId: input.inquiryId, seenNumber: await context.tx.get(INQUIRY_STORE).markRead(personOf(context), input.inquiryId, context.now) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'inquiry.counts',
      description:
        'The two numbers of the counter: unreadInquiries (inquiries with sent posts of others you have not seen) and waiting (inquiries not done whose last sent post is from the other side than yours, so that they wait for your side).',
      input: z.object({}),
      output: z.object({ unreadInquiries: z.int().min(0), waiting: z.int().min(0) }),
      scope: 'inquiries:read',
      risk: 'read',
      handler: async (_input, context) => {
        const member = await membershipOf(context);
        return context.tx.get(INQUIRY_STORE).counts(member.userId, sideOfRole(member.role));
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'inquiry.for_subjects',
      description: 'For up to 200 things of one kind: how many inquiries about each are not done (for marks in lists). Things without one are left out.',
      input: z.object({ kind, ids: z.array(id).min(1).max(200) }),
      output: z.object({ subjects: z.array(z.object({ id, open: z.int().min(1) })) }),
      scope: 'inquiries:read',
      risk: 'read',
      handler: async (input, context) => {
        const found = await context.tx.get(INQUIRY_STORE).forSubjects(personOf(context), input.kind, input.ids);
        return { subjects: input.ids.filter((candidate, index) => found.has(candidate) && input.ids.indexOf(candidate) === index).map((candidate) => ({ id: candidate, open: found.get(candidate) ?? 1 })) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'inquiry.open_subjects',
      description: `The things of one kind (ids) that have an inquiry that is not done, for the filter "with an open inquiry" in a list. At most ${OPEN_SUBJECTS_CAP} ids; capped is true when there are more.`,
      input: z.object({ kind }),
      output: z.object({ ids: z.array(id), capped: z.boolean() }),
      scope: 'inquiries:read',
      risk: 'read',
      handler: async (input, context) => {
        const found = await context.tx.get(INQUIRY_STORE).openSubjects(personOf(context), input.kind, OPEN_SUBJECTS_CAP);
        return { ids: [...found.ids], capped: found.capped };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'inquiry.open_in_period',
      description:
        'The inquiries that are not done about things that fall into a period (from to to, both days included), for the hint before preparing a VAT return: the count and the newest 20. ' +
        'The date of a thing: a receipt its document date (issue date), an invoice its issue date (not an estimate), a journal entry its entry date, a bank transaction its booking date. ' +
        'Inquiries about nothing, about estimates, assets or VAT returns, and about a receipt without a document date do not count. Nothing is blocked by them.',
      input: z.object({ from: z.iso.date(), to: z.iso.date() }),
      output: z.object({ count: z.int().min(0), inquiries: z.array(summaryOutput) }),
      scope: 'inquiries:read',
      risk: 'read',
      handler: async (input, context) => {
        if (input.to < input.from) throw new DomainError('invalid_period', 'The period ends before it starts.');
        const found = await context.tx.get(INQUIRY_STORE).openInPeriod(personOf(context), input.from, input.to, OPEN_IN_PERIOD_LIST);
        return { count: found.count, inquiries: found.inquiries.map(summaryOf) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'inquiry.notify_now',
      description:
        'Mail the other side at once: every member of the other side who has unread sent posts that no earlier mail covered gets one mail with the number of new posts and a link (no text, no names, no amounts). ' +
        `Works once every ${NOTIFY_NOW_MINUTES} minutes per organization and side (notify_too_soon otherwise). Without mail settings nothing is sent and mailed is false with reason mail_not_set_up. People only.`,
      input: z.object({}),
      output: mailOutput,
      scope: 'inquiries:write',
      risk: 'irreversible',
      actors: ['user'],
      handler: async (_input, context) => {
        const mine = sideOfRole((await membershipOf(context)).role);
        return sendMails(context, mine === 'advisor' ? 'organization' : 'advisor', mine);
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'inquiry.send_digest',
      description: 'The daily mail of the server: every member in force with unread sent posts that no earlier mail covered gets one mail (number of new posts and a link, nothing else). The system only.',
      input: z.object({}),
      output: mailOutput,
      scope: 'inquiries:write',
      risk: 'irreversible',
      actors: ['system'],
      channels: ['job'],
      handler: async (_input, context) => sendMails(context, undefined, undefined),
    }),
  );
}
