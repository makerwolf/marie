import {
  inquiryState,
  subjectKey,
  type InquiryDetail,
  type InquiryListFilter,
  type InquiryPost,
  type InquiryRecord,
  type InquirySide,
  type InquiryState,
  type InquiryStore,
  type InquirySubject,
  type InquirySubjectKind,
  type InquirySummary,
  type PendingMail,
} from '@marie/core';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from './schema.js';

interface InquiryRow {
  id: string;
  asked_by: string;
  asked_by_name: string;
  asking_side: InquirySide;
  subject_kind: InquirySubjectKind | null;
  subject_id: string | null;
  created_at: Date;
  done_at: Date | null;
  done_by: string | null;
}

interface SummaryRow extends InquiryRow {
  post_count: number;
  first_text: string | null;
  last_at: Date | null;
  last_side: InquirySide | null;
  draft_count: number;
  first_draft_text: string | null;
  last_draft_at: Date | null;
  unread: number;
}

interface PostRow {
  id: string;
  inquiry_id: string;
  number: number | null;
  author_id: string;
  author_name: string;
  side: InquirySide;
  body: string;
  state: 'draft' | 'sent';
  created_at: Date;
  sent_at: Date | null;
  grant_id: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());

const postOf = (row: PostRow): InquiryPost => ({
  id: row.id,
  inquiryId: row.inquiry_id,
  number: row.number,
  authorId: row.author_id,
  authorName: row.author_name,
  side: row.side,
  text: row.body,
  state: row.state,
  createdAt: row.created_at.toISOString(),
  sentAt: iso(row.sent_at),
  grantId: row.grant_id,
});

/** Inquiries of one organization, in the transaction of the unit of work (row-level security binds the tenant). */
export class PgInquiryRepository implements InquiryStore {
  readonly #db: Transaction<Database> | Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Transaction<Database> | Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  /** The label of each subject that exists, read at the time of asking: the number of an invoice or estimate, supplier and number of a receipt, the description of an entry, and so on. */
  async resolveSubjects(subjects: readonly InquirySubject[]): Promise<ReadonlyMap<string, string | null>> {
    const found = new Map<string, string | null>();
    const idsOf = (kind: InquirySubjectKind): string[] => [...new Set(subjects.filter((subject) => subject.kind === kind && UUID.test(subject.id)).map((subject) => subject.id))];
    const org = this.#organizationId;
    const run = async (kind: InquirySubjectKind, build: (ids: string[]) => Promise<{ rows: Array<{ id: string; label: string | null }> }>): Promise<void> => {
      const ids = idsOf(kind);
      if (ids.length === 0) return;
      for (const row of (await build(ids)).rows) found.set(subjectKey({ kind, id: row.id }), row.label === null || row.label.trim() === '' ? null : row.label.trim());
    };
    await run('receipt', (ids) => sql<{ id: string; label: string | null }>`SELECT id, concat_ws(' ', supplier_name, document_number) AS label FROM receipt WHERE organization_id = ${org} AND id = ANY(${ids}::uuid[])`.execute(this.#db));
    await run('invoice', (ids) => sql<{ id: string; label: string | null }>`SELECT id, number AS label FROM document WHERE organization_id = ${org} AND type <> 'estimate' AND id = ANY(${ids}::uuid[])`.execute(this.#db));
    await run('estimate', (ids) => sql<{ id: string; label: string | null }>`SELECT id, number AS label FROM document WHERE organization_id = ${org} AND type = 'estimate' AND id = ANY(${ids}::uuid[])`.execute(this.#db));
    await run('journal_entry', (ids) => sql<{ id: string; label: string | null }>`SELECT id, description AS label FROM journal_entry WHERE organization_id = ${org} AND id = ANY(${ids}::uuid[])`.execute(this.#db));
    await run('bank_transaction', (ids) => sql<{ id: string; label: string | null }>`SELECT id, counterparty_name AS label FROM bank_transaction WHERE organization_id = ${org} AND id = ANY(${ids}::uuid[])`.execute(this.#db));
    await run('asset', (ids) => sql<{ id: string; label: string | null }>`SELECT id, designation AS label FROM fixed_asset WHERE organization_id = ${org} AND id = ANY(${ids}::uuid[])`.execute(this.#db));
    await run('vat_return', (ids) => sql<{ id: string; label: string | null }>`SELECT id, concat_ws(' ', form_key, period_start::text || ' - ' || period_end::text) AS label FROM filing WHERE organization_id = ${org} AND id = ANY(${ids}::uuid[])`.execute(this.#db));
    return found;
  }

  async #labels(rows: readonly InquiryRow[]): Promise<ReadonlyMap<string, string | null>> {
    const subjects = rows.flatMap((row) => (row.subject_kind === null || row.subject_id === null ? [] : [{ kind: row.subject_kind, id: row.subject_id }]));
    return subjects.length === 0 ? new Map() : this.resolveSubjects(subjects);
  }

  #recordOf(row: InquiryRow, labels: ReadonlyMap<string, string | null>): InquiryRecord {
    return {
      id: row.id,
      askedBy: row.asked_by,
      askedByName: row.asked_by_name,
      askingSide: row.asking_side,
      subject: row.subject_kind === null || row.subject_id === null ? null : { kind: row.subject_kind, id: row.subject_id, label: labels.get(subjectKey({ kind: row.subject_kind, id: row.subject_id })) ?? null },
      createdAt: row.created_at.toISOString(),
      doneAt: iso(row.done_at),
      doneBy: row.done_by,
    };
  }

  async create(input: { readonly askedBy: string; readonly askingSide: InquirySide; readonly subject: InquirySubject | null; readonly now: Date }): Promise<InquiryRecord> {
    const row = (
      await sql<InquiryRow>`
        WITH made AS (
          INSERT INTO inquiry (organization_id, asked_by, asking_side, subject_kind, subject_id, created_at)
          VALUES (${this.#organizationId}, ${input.askedBy}, ${input.askingSide}, ${input.subject?.kind ?? null}, ${input.subject?.id ?? null}, ${input.now})
          RETURNING *)
        SELECT made.*, u.display_name AS asked_by_name FROM made JOIN app_user u ON u.id = made.asked_by`.execute(this.#db)
    ).rows[0] as InquiryRow;
    return this.#recordOf(row, await this.#labels([row]));
  }

  /**
   * Unread and mail count only posts sent since the viewer's membership began (`membership.created_at`; a newly invited advisor gets no count of old
   * posts). A reactivated membership keeps its row and so its first date: good enough, the person may have seen those posts before.
   */
  /** The summaries a viewer sees, with the filter fragments given; one row per inquiry that has a sent post or a draft of the viewer. */
  async #summaries(viewer: string, where: ReturnType<typeof sql>, tail: ReturnType<typeof sql>): Promise<InquirySummary[]> {
    const org = this.#organizationId;
    const rows = (
      await sql<SummaryRow>`
        SELECT i.id, i.asked_by, u.display_name AS asked_by_name, i.asking_side, i.subject_kind, i.subject_id, i.created_at, i.done_at, i.done_by,
               s.post_count, s.first_text, s.last_at, s.last_side, d.draft_count, d.first_draft_text, d.last_draft_at,
               (SELECT count(*)::int FROM inquiry_post p
                 WHERE p.inquiry_id = i.id AND p.state = 'sent' AND p.author_id <> ${viewer} AND p.number > COALESCE(rm.seen_number, 0)
                   AND p.sent_at >= COALESCE((SELECT m.created_at FROM membership m WHERE m.organization_id = ${org} AND m.user_id = ${viewer}), '-infinity'::timestamptz)) AS unread
        FROM inquiry i
        JOIN app_user u ON u.id = i.asked_by
        LEFT JOIN LATERAL (
          SELECT count(*)::int AS post_count, (SELECT f.body FROM inquiry_post f WHERE f.inquiry_id = i.id AND f.state = 'sent' ORDER BY f.number LIMIT 1) AS first_text, max(p.sent_at) AS last_at, (array_agg(p.side ORDER BY p.number DESC))[1] AS last_side
          FROM inquiry_post p WHERE p.inquiry_id = i.id AND p.state = 'sent') s ON true
        LEFT JOIN LATERAL (
          SELECT count(*)::int AS draft_count, (SELECT f.body FROM inquiry_post f WHERE f.inquiry_id = i.id AND f.state = 'draft' AND f.author_id = ${viewer} ORDER BY f.created_at LIMIT 1) AS first_draft_text, max(p.created_at) AS last_draft_at
          FROM inquiry_post p WHERE p.inquiry_id = i.id AND p.state = 'draft' AND p.author_id = ${viewer}) d ON true
        LEFT JOIN inquiry_read_mark rm ON rm.inquiry_id = i.id AND rm.user_id = ${viewer}
        WHERE i.organization_id = ${org} AND (s.post_count > 0 OR d.draft_count > 0) ${where}
        ${tail}`.execute(this.#db)
    ).rows;
    const labels = await this.#labels(rows);
    return rows.map((row): InquirySummary => {
      const record = this.#recordOf(row, labels);
      return {
        ...record,
        state: inquiryState(record, row.last_side),
        postCount: row.post_count,
        firstText: row.first_text ?? row.first_draft_text ?? '',
        lastPostAt: iso(row.last_at),
        lastPostSide: row.last_side,
        unread: row.unread,
        hasDraft: row.draft_count > 0,
        activityAt: (row.last_at ?? row.last_draft_at ?? row.created_at).toISOString(),
      };
    });
  }

  async get(id: string, viewerUserId: string): Promise<InquiryDetail | undefined> {
    if (!UUID.test(id) || !UUID.test(viewerUserId)) return undefined;
    const inquiry = (await this.#summaries(viewerUserId, sql`AND i.id = ${id}`, sql``))[0];
    if (inquiry === undefined) return undefined;
    const rows = (
      await sql<PostRow>`
        SELECT p.id, p.inquiry_id, p.number, p.author_id, u.display_name AS author_name, p.side, p.body, p.state, p.created_at, p.sent_at, p.grant_id
        FROM inquiry_post p JOIN app_user u ON u.id = p.author_id
        WHERE p.organization_id = ${this.#organizationId} AND p.inquiry_id = ${id} AND (p.state = 'sent' OR p.author_id = ${viewerUserId})
        ORDER BY (p.state = 'draft'), p.number, p.created_at, p.id`.execute(this.#db)
    ).rows;
    return { inquiry, posts: rows.map(postOf) };
  }

  async #post(id: string): Promise<InquiryPost> {
    const row = (
      await sql<PostRow>`
        SELECT p.id, p.inquiry_id, p.number, p.author_id, u.display_name AS author_name, p.side, p.body, p.state, p.created_at, p.sent_at, p.grant_id
        FROM inquiry_post p JOIN app_user u ON u.id = p.author_id WHERE p.organization_id = ${this.#organizationId} AND p.id = ${id}`.execute(this.#db)
    ).rows[0] as PostRow;
    return postOf(row);
  }

  async addPost(input: { readonly inquiryId: string; readonly authorId: string; readonly side: InquirySide; readonly text: string; readonly state: 'draft' | 'sent'; readonly grantId: string | null; readonly now: Date }): Promise<InquiryPost> {
    const id = (
      await sql<{ id: string }>`
        INSERT INTO inquiry_post (organization_id, inquiry_id, author_id, side, body, state, created_at, grant_id)
        VALUES (${this.#organizationId}, ${input.inquiryId}, ${input.authorId}, ${input.side}, ${input.text}, 'draft', ${input.now}, ${input.grantId})
        RETURNING id`.execute(this.#db)
    ).rows[0]?.id as string;
    return input.state === 'sent' ? this.sendDraft(id, input.now) : this.#post(id);
  }

  async getPost(id: string): Promise<InquiryPost | undefined> {
    if (!UUID.test(id)) return undefined;
    const exists = (await sql<{ id: string }>`SELECT id FROM inquiry_post WHERE organization_id = ${this.#organizationId} AND id = ${id}`.execute(this.#db)).rows[0];
    return exists === undefined ? undefined : this.#post(id);
  }

  async sendDraft(postId: string, now: Date): Promise<InquiryPost> {
    // The inquiry row is locked, so two posts sent at once get two numbers.
    const inquiryId = (
      await sql<{ inquiry_id: string }>`
        SELECT i.id AS inquiry_id FROM inquiry_post p JOIN inquiry i ON i.id = p.inquiry_id AND i.organization_id = p.organization_id
        WHERE p.organization_id = ${this.#organizationId} AND p.id = ${postId} FOR UPDATE OF i`.execute(this.#db)
    ).rows[0]?.inquiry_id;
    // The post is gone (discarded meanwhile): say so instead of sending an undefined inquiry id into the queries below.
    if (inquiryId === undefined) throw new Error(`There is no post ${postId} in this organization.`);
    await sql`
      UPDATE inquiry_post SET state = 'sent', sent_at = ${now},
        number = (SELECT COALESCE(max(number), 0) + 1 FROM inquiry_post WHERE inquiry_id = ${inquiryId} AND state = 'sent')
      WHERE organization_id = ${this.#organizationId} AND id = ${postId}`.execute(this.#db);
    await sql`UPDATE inquiry SET done_at = NULL, done_by = NULL WHERE organization_id = ${this.#organizationId} AND id = ${inquiryId} AND done_at IS NOT NULL`.execute(this.#db);
    return this.#post(postId);
  }

  async discardDraft(postId: string): Promise<void> {
    await sql`DELETE FROM inquiry_post WHERE organization_id = ${this.#organizationId} AND id = ${postId}`.execute(this.#db);
  }

  async setDone(inquiryId: string, userId: string, now: Date): Promise<void> {
    await sql`UPDATE inquiry SET done_at = ${now}, done_by = ${userId} WHERE organization_id = ${this.#organizationId} AND id = ${inquiryId}`.execute(this.#db);
  }

  async list(viewerUserId: string, filter: InquiryListFilter): Promise<readonly InquirySummary[]> {
    if (!UUID.test(viewerUserId)) return [];
    const parts = [
      filter.state === undefined
        ? sql``
        : filter.state === 'done'
          ? sql`AND i.done_at IS NOT NULL`
          : filter.state === 'answered'
            ? sql`AND i.done_at IS NULL AND s.last_side IS NOT NULL AND s.last_side <> i.asking_side`
            : sql`AND i.done_at IS NULL AND (s.last_side IS NULL OR s.last_side = i.asking_side)`,
      filter.mine === true ? sql`AND i.asked_by = ${viewerUserId}` : sql``,
      filter.waitingFor === undefined ? sql`` : sql`AND i.done_at IS NULL AND s.last_side IS NOT NULL AND s.last_side <> ${filter.waitingFor}`,
      filter.subject === undefined ? sql`` : sql`AND i.subject_kind = ${filter.subject.kind}`,
      filter.subject?.id === undefined ? sql`` : sql`AND i.subject_id = ${filter.subject.id}`,
      filter.from === undefined ? sql`` : sql`AND COALESCE(s.last_at, d.last_draft_at, i.created_at) >= ${new Date(filter.from)}`,
      filter.to === undefined ? sql`` : sql`AND COALESCE(s.last_at, d.last_draft_at, i.created_at) < ${new Date(filter.to)}`,
      filter.before === undefined
        ? sql``
        : filter.beforeId === undefined
          ? sql`AND COALESCE(s.last_at, d.last_draft_at, i.created_at) < ${new Date(filter.before)}`
          : sql`AND (COALESCE(s.last_at, d.last_draft_at, i.created_at), i.id) < (${new Date(filter.before)}::timestamptz, ${filter.beforeId}::uuid)`,
    ];
    return this.#summaries(viewerUserId, sql.join(parts, sql` `), sql`ORDER BY COALESCE(s.last_at, d.last_draft_at, i.created_at) DESC, i.id DESC LIMIT ${filter.limit}`);
  }

  async markRead(viewerUserId: string, inquiryId: string, now: Date): Promise<number> {
    const row = (
      await sql<{ seen_number: number }>`
        INSERT INTO inquiry_read_mark (organization_id, user_id, inquiry_id, seen_number, updated_at)
        VALUES (${this.#organizationId}, ${viewerUserId}, ${inquiryId},
                (SELECT COALESCE(max(number), 0) FROM inquiry_post WHERE inquiry_id = ${inquiryId} AND state = 'sent'), ${now})
        ON CONFLICT (organization_id, user_id, inquiry_id) DO UPDATE
          SET seen_number = GREATEST(inquiry_read_mark.seen_number, EXCLUDED.seen_number), updated_at = EXCLUDED.updated_at
        RETURNING seen_number`.execute(this.#db)
    ).rows[0];
    return row?.seen_number ?? 0;
  }

  async counts(viewerUserId: string, viewerSide: InquirySide): Promise<{ readonly unreadInquiries: number; readonly waiting: number }> {
    if (!UUID.test(viewerUserId)) return { unreadInquiries: 0, waiting: 0 };
    // Counted in the database: no post text and no subject label is read for a number. Same rules as the summaries: an inquiry counts
    // as unread when a sent post of someone else lies above the viewer's mark and was sent since the membership began; it waits for
    // the viewer's side when it is not done and the newest sent post is of the other side.
    const org = this.#organizationId;
    const row = (
      await sql<{ unread: number; waiting: number }>`
        SELECT count(*) FILTER (WHERE EXISTS (
                 SELECT FROM inquiry_post p
                 WHERE p.inquiry_id = i.id AND p.state = 'sent' AND p.author_id <> ${viewerUserId} AND p.number > COALESCE(rm.seen_number, 0)
                   AND p.sent_at >= COALESCE((SELECT m.created_at FROM membership m WHERE m.organization_id = ${org} AND m.user_id = ${viewerUserId}), '-infinity'::timestamptz)))::int AS unread,
               count(*) FILTER (WHERE i.done_at IS NULL AND ls.side IS NOT NULL AND ls.side <> ${viewerSide})::int AS waiting
        FROM inquiry i
        LEFT JOIN LATERAL (SELECT p.side FROM inquiry_post p WHERE p.inquiry_id = i.id AND p.state = 'sent' ORDER BY p.number DESC LIMIT 1) ls ON true
        LEFT JOIN inquiry_read_mark rm ON rm.inquiry_id = i.id AND rm.user_id = ${viewerUserId}
        WHERE i.organization_id = ${org}
          AND EXISTS (SELECT FROM inquiry_post p WHERE p.inquiry_id = i.id AND (p.state = 'sent' OR (p.state = 'draft' AND p.author_id = ${viewerUserId})))`.execute(this.#db)
    ).rows[0];
    return { unreadInquiries: row?.unread ?? 0, waiting: row?.waiting ?? 0 };
  }

  async forSubjects(viewerUserId: string, kind: InquirySubjectKind, ids: readonly string[]): Promise<ReadonlyMap<string, number>> {
    const valid = ids.filter((id) => UUID.test(id));
    if (valid.length === 0 || !UUID.test(viewerUserId)) return new Map();
    const rows = (
      await sql<{ subject_id: string; n: number }>`
        SELECT i.subject_id, count(*)::int AS n
        FROM inquiry i
        WHERE i.organization_id = ${this.#organizationId} AND i.subject_kind = ${kind} AND i.subject_id = ANY(${valid}::uuid[]) AND i.done_at IS NULL
          AND EXISTS (SELECT FROM inquiry_post p WHERE p.inquiry_id = i.id AND (p.state = 'sent' OR p.author_id = ${viewerUserId}))
        GROUP BY i.subject_id`.execute(this.#db)
    ).rows;
    return new Map(rows.map((row) => [row.subject_id, row.n]));
  }

  async openSubjects(viewerUserId: string, kind: InquirySubjectKind, cap: number): Promise<{ readonly ids: readonly string[]; readonly capped: boolean }> {
    if (!UUID.test(viewerUserId)) return { ids: [], capped: false };
    const rows = (
      await sql<{ subject_id: string }>`
        SELECT DISTINCT i.subject_id
        FROM inquiry i
        WHERE i.organization_id = ${this.#organizationId} AND i.subject_kind = ${kind} AND i.subject_id IS NOT NULL AND i.done_at IS NULL
          AND EXISTS (SELECT FROM inquiry_post p WHERE p.inquiry_id = i.id AND (p.state = 'sent' OR p.author_id = ${viewerUserId}))
        ORDER BY i.subject_id
        LIMIT ${cap + 1}`.execute(this.#db)
    ).rows;
    return { ids: rows.slice(0, cap).map((row) => row.subject_id), capped: rows.length > cap };
  }

  async openInPeriod(viewerUserId: string, from: string, to: string, limit: number): Promise<{ readonly count: number; readonly inquiries: readonly InquirySummary[] }> {
    if (!UUID.test(viewerUserId)) return { count: 0, inquiries: [] };
    const org = this.#organizationId;
    // The date per kind: receipt issue_date, invoice (not estimate) issue_date, entry entry_date, bank transaction booking_date.
    const inPeriod = sql`
      AND i.done_at IS NULL AND i.subject_id IS NOT NULL AND (
        (i.subject_kind = 'receipt' AND EXISTS (SELECT FROM receipt r WHERE r.organization_id = ${org} AND r.id = i.subject_id AND r.issue_date BETWEEN ${from}::date AND ${to}::date))
        OR (i.subject_kind = 'invoice' AND EXISTS (SELECT FROM document d WHERE d.organization_id = ${org} AND d.id = i.subject_id AND d.type <> 'estimate' AND d.issue_date BETWEEN ${from}::date AND ${to}::date))
        OR (i.subject_kind = 'journal_entry' AND EXISTS (SELECT FROM journal_entry e WHERE e.organization_id = ${org} AND e.id = i.subject_id AND e.entry_date BETWEEN ${from}::date AND ${to}::date))
        OR (i.subject_kind = 'bank_transaction' AND EXISTS (SELECT FROM bank_transaction b WHERE b.organization_id = ${org} AND b.id = i.subject_id AND b.booking_date BETWEEN ${from}::date AND ${to}::date)))`;
    // The count is its own query and the labels are resolved for the shown rows only.
    const count = (
      await sql<{ n: number }>`
        SELECT count(*)::int AS n FROM inquiry i
        WHERE i.organization_id = ${org} AND EXISTS (SELECT FROM inquiry_post p WHERE p.inquiry_id = i.id AND (p.state = 'sent' OR (p.state = 'draft' AND p.author_id = ${viewerUserId}))) ${inPeriod}`.execute(this.#db)
    ).rows[0]?.n ?? 0;
    const inquiries = await this.#summaries(viewerUserId, inPeriod, sql`ORDER BY COALESCE(s.last_at, d.last_draft_at, i.created_at) DESC, i.id DESC LIMIT ${limit}`);
    return { count, inquiries };
  }

  async pendingMail(now: Date, side?: InquirySide): Promise<readonly PendingMail[]> {
    const sideFilter = side === undefined ? sql`` : side === 'advisor' ? sql`AND m.role IN ('advisor_reads', 'advisor_books')` : sql`AND m.role IN ('owner', 'member')`;
    const rows = (
      await sql<{ user_id: string; email: string; n: number; through: Date }>`
        SELECT m.user_id, u.email, count(*)::int AS n, max(p.sent_at) AS through
        FROM membership m
        JOIN app_user u ON u.id = m.user_id
        JOIN inquiry_post p ON p.organization_id = m.organization_id AND p.state = 'sent' AND p.author_id <> m.user_id
        LEFT JOIN inquiry_read_mark rm ON rm.organization_id = m.organization_id AND rm.user_id = m.user_id AND rm.inquiry_id = p.inquiry_id
        LEFT JOIN inquiry_mail_mark mm ON mm.organization_id = m.organization_id AND mm.user_id = m.user_id
        WHERE m.organization_id = ${this.#organizationId} AND m.ended_at IS NULL AND (m.expires_at IS NULL OR m.expires_at > ${now})
          AND p.sent_at >= m.created_at
          AND p.number > COALESCE(rm.seen_number, 0) AND (mm.mailed_through IS NULL OR p.sent_at > mm.mailed_through) ${sideFilter}
        GROUP BY m.user_id, u.email
        ORDER BY u.email`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({ userId: row.user_id, email: row.email, newPosts: row.n, through: row.through.toISOString() }));
  }

  async markMailed(userId: string, through: Date, now: Date): Promise<void> {
    await sql`
      INSERT INTO inquiry_mail_mark (organization_id, user_id, mailed_through, updated_at) VALUES (${this.#organizationId}, ${userId}, ${through}, ${now})
      ON CONFLICT (organization_id, user_id) DO UPDATE SET mailed_through = GREATEST(inquiry_mail_mark.mailed_through, EXCLUDED.mailed_through), updated_at = EXCLUDED.updated_at`.execute(this.#db);
  }

  async lastNotified(side: InquirySide): Promise<Date | undefined> {
    return (await sql<{ notified_at: Date }>`SELECT notified_at FROM inquiry_notify WHERE organization_id = ${this.#organizationId} AND side = ${side}`.execute(this.#db)).rows[0]?.notified_at;
  }

  async setNotified(side: InquirySide, now: Date): Promise<void> {
    await sql`
      INSERT INTO inquiry_notify (organization_id, side, notified_at) VALUES (${this.#organizationId}, ${side}, ${now})
      ON CONFLICT (organization_id, side) DO UPDATE SET notified_at = EXCLUDED.notified_at`.execute(this.#db);
  }

  async organizationInfo(): Promise<{ readonly name: string; readonly locale: string }> {
    const row = (await sql<{ name: string; locale: string }>`SELECT name, locale FROM organization WHERE id = ${this.#organizationId}`.execute(this.#db)).rows[0];
    return { name: row?.name ?? '', locale: row?.locale ?? 'de-AT' };
  }
}

/** The organizations with sent posts and mail set up (`inquiry_mail_schedule`, migration 0077): what the daily mail job looks at. Ids only. */
export async function listInquiryMailOrganizations(db: Kysely<Database>): Promise<string[]> {
  return (await sql<{ organization_id: string }>`SELECT * FROM inquiry_mail_schedule()`.execute(db)).rows.map((row) => row.organization_id);
}

export type { InquiryState };
