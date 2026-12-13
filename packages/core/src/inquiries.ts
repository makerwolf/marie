/**
 * Inquiries (ADR-0048 sections 5 and 6): the port the `inquiry.*` commands work through, and its in-memory twin.
 *
 * An inquiry is asked from one of two sides, the organization (owner and members) or its tax advisors, about at most one thing of the books or
 * about none, and consists of posts. A sent post is never changed or removed. A draft (what an agent writes) belongs to one person, is seen by
 * that person only, and is sent or discarded by them. A post gets its running number within the inquiry when it is sent.
 *
 * The state is derived, never stored: `done` when the asker (or an owner) said so; otherwise `answered` when the newest sent post is from the
 * other side than the asking one; otherwise `open`. A new sent post on a done inquiry clears done.
 */
import { isAdvisorRole, type MemberRecord, type MemberRole } from './members.js';
import { storeKey } from './unit-of-work.js';

export const INQUIRY_SUBJECT_KINDS = ['receipt', 'invoice', 'estimate', 'journal_entry', 'bank_transaction', 'asset', 'vat_return'] as const;
export type InquirySubjectKind = (typeof INQUIRY_SUBJECT_KINDS)[number];
export type InquirySide = 'organization' | 'advisor';
export type InquiryState = 'open' | 'answered' | 'done';

/** A post holds 1 to this many characters. */
export const INQUIRY_TEXT_MAX = 5000;
/** "Notify now" works once per this many minutes per organization and side. */
export const NOTIFY_NOW_MINUTES = 10;

/** The side of a person: the two advisor roles are the advisor side, owner and member the organization's. */
export const sideOfRole = (role: MemberRole): InquirySide => (isAdvisorRole(role) ? 'advisor' : 'organization');

export interface InquirySubject {
  readonly kind: InquirySubjectKind;
  readonly id: string;
}

export const subjectKey = (subject: InquirySubject): string => `${subject.kind}:${subject.id}`;

export interface InquiryPost {
  readonly id: string;
  readonly inquiryId: string;
  /** Null while a draft: the number is given when the post is sent. */
  readonly number: number | null;
  readonly authorId: string;
  readonly authorName: string;
  readonly side: InquirySide;
  readonly text: string;
  readonly state: 'draft' | 'sent';
  readonly createdAt: string;
  readonly sentAt: string | null;
  /** The grant of the agent that wrote a draft. */
  readonly grantId: string | null;
}

export interface InquiryRecord {
  readonly id: string;
  readonly askedBy: string;
  readonly askedByName: string;
  readonly askingSide: InquirySide;
  readonly subject: (InquirySubject & { readonly label: string | null }) | null;
  readonly createdAt: string;
  readonly doneAt: string | null;
  readonly doneBy: string | null;
}

export interface InquirySummary extends InquiryRecord {
  readonly state: InquiryState;
  /** Sent posts. */
  readonly postCount: number;
  /** The first lines of the first sent post (of the viewer's own draft when nothing is sent yet). */
  readonly firstText: string;
  readonly lastPostAt: string | null;
  readonly lastPostSide: InquirySide | null;
  /** Sent posts of others that the viewer has not seen. */
  readonly unread: number;
  /** The viewer has a draft in this inquiry. */
  readonly hasDraft: boolean;
  /** What the list sorts and pages by: the newest sent post, or the viewer's newest draft when nothing is sent. */
  readonly activityAt: string;
}

export interface InquiryDetail {
  readonly inquiry: InquirySummary;
  /** Sent posts by number, then the viewer's own drafts. */
  readonly posts: readonly InquiryPost[];
}

export interface InquiryListFilter {
  readonly state?: InquiryState | undefined;
  readonly subject?: { readonly kind: InquirySubjectKind; readonly id?: string | undefined } | undefined;
  readonly mine?: boolean | undefined;
  /** Keeps what waits for this side: not done, something sent, and the newest sent post is the other side's. */
  readonly waitingFor?: InquirySide | undefined;
  /** Only inquiries whose last activity lies at or after / before this instant (ISO datetime with offset; `to` exclusive). */
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly limit: number;
  /** An `activityAt` of an earlier page. */
  readonly before?: string | undefined;
  /** With `before`: the id of the last row of the page before, so rows with the same activity time are not skipped. */
  readonly beforeId?: string | undefined;
}

/** The most things `openSubjects` gives back. */
export const OPEN_SUBJECTS_CAP = 500;
/** The most inquiries `openInPeriod` lists (the count is complete). */
export const OPEN_IN_PERIOD_LIST = 20;
/** Kinds whose date `openInPeriod` knows; the others (estimate, asset, VAT return) and inquiries about nothing do not count. */
export const PERIOD_SUBJECT_KINDS = ['receipt', 'invoice', 'journal_entry', 'bank_transaction'] as const;

export interface PendingMail {
  readonly userId: string;
  readonly email: string;
  /** Sent posts of others, unread by the person and not covered by an earlier mail. */
  readonly newPosts: number;
  /** The newest `sentAt` among them (what the mark moves to). */
  readonly through: string;
}

/** The derived state. `newestSentSide` is null while nothing is sent. */
export function inquiryState(inquiry: { readonly askingSide: InquirySide; readonly doneAt: string | null }, newestSentSide: InquirySide | null): InquiryState {
  if (inquiry.doneAt !== null) return 'done';
  return newestSentSide !== null && newestSentSide !== inquiry.askingSide ? 'answered' : 'open';
}

/** Whether the inquiry waits for a side: not done, something sent, and the last word was the other side's. */
export const waitsFor = (summary: Pick<InquirySummary, 'state' | 'lastPostSide'>, side: InquirySide): boolean =>
  summary.state !== 'done' && summary.lastPostSide !== null && summary.lastPostSide !== side;

/** Transaction-scoped, for the organization of the unit of work. */
export interface InquiryStore {
  /** For each subject that exists in the organization, its short label (null when it has none yet); a subject that does not exist is not in the map. */
  resolveSubjects(subjects: readonly InquirySubject[]): Promise<ReadonlyMap<string, string | null>>;
  create(input: { readonly askedBy: string; readonly askingSide: InquirySide; readonly subject: InquirySubject | null; readonly now: Date }): Promise<InquiryRecord>;
  /** The inquiry as the viewer sees it: undefined when there is none, or when it has no sent post and no draft of the viewer. */
  get(id: string, viewerUserId: string): Promise<InquiryDetail | undefined>;
  addPost(input: { readonly inquiryId: string; readonly authorId: string; readonly side: InquirySide; readonly text: string; readonly state: 'draft' | 'sent'; readonly grantId: string | null; readonly now: Date }): Promise<InquiryPost>;
  getPost(id: string): Promise<InquiryPost | undefined>;
  /** Sends a draft as it is: gives it its number and clears done on the inquiry. */
  sendDraft(postId: string, now: Date): Promise<InquiryPost>;
  discardDraft(postId: string): Promise<void>;
  setDone(inquiryId: string, userId: string, now: Date): Promise<void>;
  list(viewerUserId: string, filter: InquiryListFilter): Promise<readonly InquirySummary[]>;
  /** Raises the viewer's mark to the newest sent post; returns the mark. */
  markRead(viewerUserId: string, inquiryId: string, now: Date): Promise<number>;
  counts(viewerUserId: string, viewerSide: InquirySide): Promise<{ readonly unreadInquiries: number; readonly waiting: number }>;
  /** Per id the number of inquiries about it that are not done (and visible to the viewer); ids without one are absent. */
  forSubjects(viewerUserId: string, kind: InquirySubjectKind, ids: readonly string[]): Promise<ReadonlyMap<string, number>>;
  /** The ids of the things of one kind with an inquiry that is not done (visible to the viewer), at most `cap`; `capped` when there are more. */
  openSubjects(viewerUserId: string, kind: InquirySubjectKind, cap: number): Promise<{ readonly ids: readonly string[]; readonly capped: boolean }>;
  /**
   * Inquiries not done about a receipt (its document date `issue_date`), an invoice (`issue_date`; not an estimate), a journal entry (`entry_date`) or a bank
   * transaction (`booking_date`) whose date lies in from..to (inclusive, ISO dates): the count and the newest `limit` of them by activity.
   */
  openInPeriod(viewerUserId: string, from: string, to: string, limit: number): Promise<{ readonly count: number; readonly inquiries: readonly InquirySummary[] }>;
  /** The members in force (of one side, when given) with new posts that no mail covered yet. */
  pendingMail(now: Date, side?: InquirySide): Promise<readonly PendingMail[]>;
  markMailed(userId: string, through: Date, now: Date): Promise<void>;
  lastNotified(side: InquirySide): Promise<Date | undefined>;
  setNotified(side: InquirySide, now: Date): Promise<void>;
  /** What a mail names: the organization and its language. */
  organizationInfo(): Promise<{ readonly name: string; readonly locale: string }>;
}

export const INQUIRY_STORE = storeKey<InquiryStore>('inquiries');

interface StoredInquiry {
  readonly id: string;
  readonly askedBy: string;
  readonly askingSide: InquirySide;
  readonly subject: InquirySubject | null;
  readonly createdAt: string;
  doneAt: string | null;
  doneBy: string | null;
}

interface StoredPost {
  readonly id: string;
  readonly inquiryId: string;
  number: number | null;
  readonly authorId: string;
  readonly side: InquirySide;
  readonly text: string;
  state: 'draft' | 'sent';
  readonly createdAt: string;
  sentAt: string | null;
  readonly grantId: string | null;
}

/** The in-memory twin. Subjects it knows are put in with `addSubject`; the members come from the member store's list. */
export class InMemoryInquiryStore implements InquiryStore {
  readonly #inquiries: StoredInquiry[] = [];
  readonly #posts: StoredPost[] = [];
  readonly #subjects = new Map<string, string | null>();
  readonly #dates = new Map<string, string>();
  readonly #readMarks = new Map<string, number>();
  readonly #mailMarks = new Map<string, string>();
  readonly #notified = new Map<InquirySide, Date>();
  readonly #members: () => readonly MemberRecord[];
  readonly #organizationName: string;
  readonly #locale: string;
  #sequence = 0;

  constructor(options: { readonly members: () => readonly MemberRecord[]; readonly organizationName?: string; readonly locale?: string }) {
    this.#members = options.members;
    this.#organizationName = options.organizationName ?? 'Test organization';
    this.#locale = options.locale ?? 'de-AT';
  }

  /** Makes a subject exist for `resolveSubjects`. */
  addSubject(subject: InquirySubject, label: string | null = null, date?: string): void {
    this.#subjects.set(subjectKey(subject), label);
    if (date !== undefined) this.#dates.set(subjectKey(subject), date);
  }

  #id(): string {
    this.#sequence += 1;
    return `00000000-0000-7000-8000-${String(0x100000 + this.#sequence).padStart(12, '0')}`;
  }

  #name(userId: string): string {
    return this.#members().find((member) => member.userId === userId)?.name ?? '';
  }

  #postOf(post: StoredPost): InquiryPost {
    return { ...post, authorName: this.#name(post.authorId) };
  }

  #sent(inquiryId: string): StoredPost[] {
    return this.#posts.filter((post) => post.inquiryId === inquiryId && post.state === 'sent').sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
  }

  #drafts(inquiryId: string, userId: string): StoredPost[] {
    return this.#posts.filter((post) => post.inquiryId === inquiryId && post.state === 'draft' && post.authorId === userId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  #recordOf(inquiry: StoredInquiry): InquiryRecord {
    return {
      id: inquiry.id,
      askedBy: inquiry.askedBy,
      askedByName: this.#name(inquiry.askedBy),
      askingSide: inquiry.askingSide,
      subject: inquiry.subject === null ? null : { ...inquiry.subject, label: this.#subjects.get(subjectKey(inquiry.subject)) ?? null },
      createdAt: inquiry.createdAt,
      doneAt: inquiry.doneAt,
      doneBy: inquiry.doneBy,
    };
  }

  /** Posts count as unread and for mail only when sent since the membership began (see the database repository). */
  #since(userId: string): string {
    return this.#members().find((member) => member.userId === userId)?.createdAt ?? '';
  }

  #seen(userId: string, inquiryId: string): number {
    return this.#readMarks.get(`${userId}/${inquiryId}`) ?? 0;
  }

  /** The summary for a viewer, or undefined when the viewer does not see the inquiry. */
  #summary(inquiry: StoredInquiry, viewerUserId: string): InquirySummary | undefined {
    const sent = this.#sent(inquiry.id);
    const drafts = this.#drafts(inquiry.id, viewerUserId);
    if (sent.length === 0 && drafts.length === 0) return undefined;
    const last = sent.at(-1);
    const record = this.#recordOf(inquiry);
    const seen = this.#seen(viewerUserId, inquiry.id);
    return {
      ...record,
      state: inquiryState(inquiry, last?.side ?? null),
      postCount: sent.length,
      firstText: (sent[0] ?? drafts[0])?.text ?? '',
      lastPostAt: last?.sentAt ?? null,
      lastPostSide: last?.side ?? null,
      unread: sent.filter((post) => post.authorId !== viewerUserId && (post.number ?? 0) > seen && (post.sentAt ?? '') >= this.#since(viewerUserId)).length,
      hasDraft: drafts.length > 0,
      activityAt: last?.sentAt ?? drafts.at(-1)?.createdAt ?? inquiry.createdAt,
    };
  }

  async resolveSubjects(subjects: readonly InquirySubject[]): Promise<ReadonlyMap<string, string | null>> {
    const found = new Map<string, string | null>();
    for (const subject of subjects) {
      const key = subjectKey(subject);
      if (this.#subjects.has(key)) found.set(key, this.#subjects.get(key) ?? null);
    }
    return found;
  }

  async create(input: { readonly askedBy: string; readonly askingSide: InquirySide; readonly subject: InquirySubject | null; readonly now: Date }): Promise<InquiryRecord> {
    const inquiry: StoredInquiry = { id: this.#id(), askedBy: input.askedBy, askingSide: input.askingSide, subject: input.subject, createdAt: input.now.toISOString(), doneAt: null, doneBy: null };
    this.#inquiries.push(inquiry);
    return this.#recordOf(inquiry);
  }

  async get(id: string, viewerUserId: string): Promise<InquiryDetail | undefined> {
    const inquiry = this.#inquiries.find((candidate) => candidate.id === id);
    const summary = inquiry === undefined ? undefined : this.#summary(inquiry, viewerUserId);
    if (inquiry === undefined || summary === undefined) return undefined;
    return { inquiry: summary, posts: [...this.#sent(id), ...this.#drafts(id, viewerUserId)].map((post) => this.#postOf(post)) };
  }

  async addPost(input: { readonly inquiryId: string; readonly authorId: string; readonly side: InquirySide; readonly text: string; readonly state: 'draft' | 'sent'; readonly grantId: string | null; readonly now: Date }): Promise<InquiryPost> {
    const post: StoredPost = { id: this.#id(), inquiryId: input.inquiryId, number: null, authorId: input.authorId, side: input.side, text: input.text, state: 'draft', createdAt: input.now.toISOString(), sentAt: null, grantId: input.grantId };
    this.#posts.push(post);
    if (input.state === 'sent') this.#send(post, input.now);
    return this.#postOf(post);
  }

  #send(post: StoredPost, now: Date): void {
    post.number = this.#sent(post.inquiryId).length + 1;
    post.state = 'sent';
    post.sentAt = now.toISOString();
    const inquiry = this.#inquiries.find((candidate) => candidate.id === post.inquiryId);
    if (inquiry !== undefined) {
      inquiry.doneAt = null;
      inquiry.doneBy = null;
    }
  }

  async getPost(id: string): Promise<InquiryPost | undefined> {
    const post = this.#posts.find((candidate) => candidate.id === id);
    return post === undefined ? undefined : this.#postOf(post);
  }

  async sendDraft(postId: string, now: Date): Promise<InquiryPost> {
    const post = this.#posts.find((candidate) => candidate.id === postId);
    if (post === undefined || post.state !== 'draft') throw new Error('Only a draft can be sent.');
    this.#send(post, now);
    return this.#postOf(post);
  }

  async discardDraft(postId: string): Promise<void> {
    const index = this.#posts.findIndex((candidate) => candidate.id === postId);
    if (index < 0 || this.#posts[index]?.state !== 'draft') throw new Error('Only a draft can be discarded.');
    this.#posts.splice(index, 1);
  }

  async setDone(inquiryId: string, userId: string, now: Date): Promise<void> {
    const inquiry = this.#inquiries.find((candidate) => candidate.id === inquiryId);
    if (inquiry === undefined) return;
    inquiry.doneAt = now.toISOString();
    inquiry.doneBy = userId;
  }

  async list(viewerUserId: string, filter: InquiryListFilter): Promise<readonly InquirySummary[]> {
    return this.#inquiries
      .map((inquiry) => this.#summary(inquiry, viewerUserId))
      .filter((summary): summary is InquirySummary => summary !== undefined)
      .filter((summary) => filter.state === undefined || summary.state === filter.state)
      .filter((summary) => filter.mine !== true || summary.askedBy === viewerUserId)
      .filter((summary) => filter.waitingFor === undefined || waitsFor(summary, filter.waitingFor))
      .filter((summary) => filter.subject === undefined || (summary.subject?.kind === filter.subject.kind && (filter.subject.id === undefined || summary.subject.id === filter.subject.id)))
      .filter((summary) => filter.from === undefined || Date.parse(summary.activityAt) >= Date.parse(filter.from))
      .filter((summary) => filter.to === undefined || Date.parse(summary.activityAt) < Date.parse(filter.to))
      .filter((summary) => filter.before === undefined || summary.activityAt < filter.before || (summary.activityAt === filter.before && filter.beforeId !== undefined && summary.id < filter.beforeId))
      .sort((a, b) => b.activityAt.localeCompare(a.activityAt) || b.id.localeCompare(a.id))
      .slice(0, filter.limit);
  }

  async markRead(viewerUserId: string, inquiryId: string, _now: Date): Promise<number> {
    const newest = this.#sent(inquiryId).at(-1)?.number ?? 0;
    const key = `${viewerUserId}/${inquiryId}`;
    const next = Math.max(this.#readMarks.get(key) ?? 0, newest);
    this.#readMarks.set(key, next);
    return next;
  }

  async counts(viewerUserId: string, viewerSide: InquirySide): Promise<{ readonly unreadInquiries: number; readonly waiting: number }> {
    const summaries = this.#inquiries.map((inquiry) => this.#summary(inquiry, viewerUserId)).filter((summary): summary is InquirySummary => summary !== undefined);
    return { unreadInquiries: summaries.filter((summary) => summary.unread > 0).length, waiting: summaries.filter((summary) => waitsFor(summary, viewerSide)).length };
  }

  async forSubjects(viewerUserId: string, kind: InquirySubjectKind, ids: readonly string[]): Promise<ReadonlyMap<string, number>> {
    const counts = new Map<string, number>();
    for (const inquiry of this.#inquiries) {
      if (inquiry.subject?.kind !== kind || !ids.includes(inquiry.subject.id) || inquiry.doneAt !== null) continue;
      if (this.#summary(inquiry, viewerUserId) === undefined) continue;
      counts.set(inquiry.subject.id, (counts.get(inquiry.subject.id) ?? 0) + 1);
    }
    return counts;
  }

  #openInquiries(viewerUserId: string): StoredInquiry[] {
    return this.#inquiries.filter((inquiry) => inquiry.doneAt === null && inquiry.subject !== null && this.#summary(inquiry, viewerUserId) !== undefined);
  }

  async openSubjects(viewerUserId: string, kind: InquirySubjectKind, cap: number): Promise<{ readonly ids: readonly string[]; readonly capped: boolean }> {
    const ids = [...new Set(this.#openInquiries(viewerUserId).filter((inquiry) => inquiry.subject?.kind === kind).map((inquiry) => (inquiry.subject as InquirySubject).id))].sort();
    return { ids: ids.slice(0, cap), capped: ids.length > cap };
  }

  async openInPeriod(viewerUserId: string, from: string, to: string, limit: number): Promise<{ readonly count: number; readonly inquiries: readonly InquirySummary[] }> {
    const hits = this.#openInquiries(viewerUserId)
      .filter((inquiry) => {
        const subject = inquiry.subject as InquirySubject;
        if (!(PERIOD_SUBJECT_KINDS as readonly string[]).includes(subject.kind)) return false;
        const date = this.#dates.get(subjectKey(subject));
        return date !== undefined && date >= from && date <= to;
      })
      .map((inquiry) => this.#summary(inquiry, viewerUserId))
      .filter((summary): summary is InquirySummary => summary !== undefined)
      .sort((a, b) => b.activityAt.localeCompare(a.activityAt) || b.id.localeCompare(a.id));
    return { count: hits.length, inquiries: hits.slice(0, limit) };
  }

  async pendingMail(now: Date, side?: InquirySide): Promise<readonly PendingMail[]> {
    const result: PendingMail[] = [];
    for (const member of this.#members()) {
      if (member.endedAt !== null || (member.expiresAt !== null && new Date(member.expiresAt) <= now)) continue;
      if (side !== undefined && sideOfRole(member.role) !== side) continue;
      const mailed = this.#mailMarks.get(member.userId);
      const fresh = this.#posts.filter(
        (post) => post.state === 'sent' && post.authorId !== member.userId && (post.number ?? 0) > this.#seen(member.userId, post.inquiryId) && (post.sentAt ?? '') >= member.createdAt && (mailed === undefined || (post.sentAt ?? '') > mailed),
      );
      if (fresh.length === 0) continue;
      result.push({ userId: member.userId, email: member.email, newPosts: fresh.length, through: fresh.map((post) => post.sentAt ?? '').sort().at(-1) ?? '' });
    }
    return result;
  }

  async markMailed(userId: string, through: Date, _now: Date): Promise<void> {
    const current = this.#mailMarks.get(userId);
    if (current === undefined || current < through.toISOString()) this.#mailMarks.set(userId, through.toISOString());
  }

  async lastNotified(side: InquirySide): Promise<Date | undefined> {
    return this.#notified.get(side);
  }

  async setNotified(side: InquirySide, now: Date): Promise<void> {
    this.#notified.set(side, now);
  }

  async organizationInfo(): Promise<{ readonly name: string; readonly locale: string }> {
    return { name: this.#organizationName, locale: this.#locale };
  }
}
