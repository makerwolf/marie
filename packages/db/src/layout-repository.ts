import { InvoicingError, type DocumentLayoutRepository, type LayoutFiles, type LayoutRecord, type LayoutVersionRecord } from '@marie/invoicing';
import { withCurrentColumns, type DocumentLayout } from '@marie/einvoice';
import { sql } from 'kysely';
import { type Db, guarded, iso, json } from './invoicing-document-mappers.js';

interface LayoutRow {
  id: string;
  name: string;
  is_standard: boolean;
  deleted_at: Date | null;
  created_at: Date;
}

interface VersionRow {
  version_no: number;
  layout: unknown;
  logo_file_id: string | null;
  letter_paper_file_id: string | null;
  letter_paper_following_file_id: string | null;
  extra_image_file_ids: Record<string, string>;
  created_at: Date;
  created_by_actor_type: string;
  created_by_actor_id: string;
}

interface JoinedRow extends LayoutRow {
  version_no: number;
  layout: unknown;
  logo_file_id: string | null;
  letter_paper_file_id: string | null;
  letter_paper_following_file_id: string | null;
  extra_image_file_ids: Record<string, string>;
  version_created_at: Date;
  created_by_actor_type: string;
  created_by_actor_id: string;
}

const toVersion = (row: VersionRow): LayoutVersionRecord => ({
  versionNo: row.version_no,
  // Written before 2026-12-16: read with the present columns. An issued document froze its own copy and does not come through here.
  layout: withCurrentColumns(row.layout as DocumentLayout),
  logoFileId: row.logo_file_id,
  letterPaperFileId: row.letter_paper_file_id,
  letterPaperFollowingFileId: row.letter_paper_following_file_id,
  extraImageFileIds: row.extra_image_file_ids,
  createdAt: row.created_at.toISOString(),
  createdBy: { type: row.created_by_actor_type, id: row.created_by_actor_id },
});

const toRecord = (row: JoinedRow): LayoutRecord => ({
  id: row.id,
  name: row.name,
  isStandard: row.is_standard,
  deletedAt: iso(row.deleted_at),
  createdAt: row.created_at.toISOString(),
  current: toVersion({ ...row, created_at: row.version_created_at }),
});

/** Layouts of one organization (migration 0078): names and marks change, versions are only added. */
export class PgDocumentLayoutRepository implements DocumentLayoutRepository {
  readonly #db: Db;
  readonly #organizationId: string;

  constructor(db: Db, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  /** A layout with its newest version. */
  #select(where: ReturnType<typeof sql>) {
    return sql<JoinedRow>`
      SELECT l.id, l.name, l.is_standard, l.deleted_at, l.created_at,
             v.version_no, v.layout, v.logo_file_id, v.letter_paper_file_id, v.letter_paper_following_file_id, v.extra_image_file_ids, v.created_at AS version_created_at, v.created_by_actor_type, v.created_by_actor_id
      FROM document_layout l
      JOIN document_layout_version v ON v.layout_id = l.id AND v.version_no = (SELECT max(version_no) FROM document_layout_version WHERE layout_id = l.id)
      WHERE l.organization_id = ${this.#organizationId} AND ${where}
      ORDER BY l.name, l.id`;
  }

  async #rows(where: ReturnType<typeof sql>): Promise<readonly LayoutRecord[]> {
    return (await this.#select(where).execute(this.#db)).rows.map(toRecord);
  }

  async list(options?: { readonly includeDeleted?: boolean }): Promise<readonly LayoutRecord[]> {
    return this.#rows(options?.includeDeleted === true ? sql`true` : sql`l.deleted_at IS NULL`);
  }

  async get(id: string, options?: { readonly includeDeleted?: boolean }): Promise<LayoutRecord | undefined> {
    return (await this.#rows(sql`l.id = ${id}${options?.includeDeleted === true ? sql`` : sql` AND l.deleted_at IS NULL`}`))[0];
  }

  async versions(id: string): Promise<readonly LayoutVersionRecord[]> {
    const rows = (
      await sql<VersionRow>`
        SELECT version_no, layout, logo_file_id, letter_paper_file_id, letter_paper_following_file_id, extra_image_file_ids, created_at, created_by_actor_type, created_by_actor_id
        FROM document_layout_version WHERE organization_id = ${this.#organizationId} AND layout_id = ${id} ORDER BY version_no DESC`.execute(this.#db)
    ).rows;
    return rows.map(toVersion);
  }

  async standard(): Promise<LayoutRecord | undefined> {
    return (await this.#rows(sql`l.is_standard`))[0];
  }

  create(input: { readonly name: string; readonly layout: DocumentLayout } & LayoutFiles): Promise<LayoutRecord> {
    return guarded(async () => {
      const row = (
        await sql<{ id: string }>`INSERT INTO document_layout (organization_id, name) VALUES (${this.#organizationId}, ${input.name}) RETURNING id`.execute(this.#db)
      ).rows[0] as { id: string };
      await this.#insertVersion(row.id, 1, input);
      return (await this.get(row.id)) as LayoutRecord;
    });
  }

  #insertVersion(layoutId: string, versionNo: number, input: { readonly layout: DocumentLayout } & LayoutFiles) {
    return sql`
      INSERT INTO document_layout_version (organization_id, layout_id, version_no, layout, logo_file_id, letter_paper_file_id, letter_paper_following_file_id, extra_image_file_ids)
      VALUES (${this.#organizationId}, ${layoutId}, ${versionNo}, ${json(input.layout)}, ${input.logoFileId}, ${input.letterPaperFileId ?? null}, ${input.letterPaperFollowingFileId ?? null}, ${json(input.extraImageFileIds ?? {})})`.execute(this.#db);
  }

  addVersion(id: string, input: { readonly layout: DocumentLayout } & LayoutFiles, expectedVersion: number): Promise<LayoutRecord> {
    return guarded(async () => {
      // The layout row is locked: two saves of the same layout queue up, and the second one sees the first one's version.
      const locked = (await sql`SELECT 1 FROM document_layout WHERE organization_id = ${this.#organizationId} AND id = ${id} FOR UPDATE`.execute(this.#db)).rows[0];
      if (locked === undefined) throw new InvoicingError('layout_not_found', `No layout ${id}.`);
      const current = (
        await sql<{ latest: number }>`SELECT max(version_no) AS latest FROM document_layout_version WHERE organization_id = ${this.#organizationId} AND layout_id = ${id}`.execute(this.#db)
      ).rows[0]?.latest as number;
      if (current !== expectedVersion) {
        throw new InvoicingError('layout_version_conflict', `The layout is at version ${current}, not ${expectedVersion}. Read it again (layout.get) and repeat the change.`);
      }
      await this.#insertVersion(id, current + 1, input);
      return (await this.get(id, { includeDeleted: true })) as LayoutRecord;
    });
  }

  rename(id: string, name: string): Promise<LayoutRecord> {
    return guarded(async () => {
      const done = (await sql`UPDATE document_layout SET name = ${name} WHERE organization_id = ${this.#organizationId} AND id = ${id} RETURNING id`.execute(this.#db)).rows[0];
      if (done === undefined) throw new InvoicingError('layout_not_found', `No layout ${id}.`);
      return (await this.get(id, { includeDeleted: true })) as LayoutRecord;
    });
  }

  setStandard(id: string | null): Promise<void> {
    return guarded(async () => {
      // The old mark goes first: the database allows one standard layout, and checks it at each statement.
      await sql`UPDATE document_layout SET is_standard = false WHERE organization_id = ${this.#organizationId} AND is_standard`.execute(this.#db);
      if (id === null) return;
      const done = (await sql`UPDATE document_layout SET is_standard = true WHERE organization_id = ${this.#organizationId} AND id = ${id} AND deleted_at IS NULL RETURNING id`.execute(this.#db)).rows[0];
      if (done === undefined) throw new InvoicingError('layout_not_found', `No layout ${id}.`);
    });
  }

  setDeleted(id: string, deleted: boolean): Promise<LayoutRecord> {
    return guarded(async () => {
      // Locked first, so a second delete or restore of the same layout waits for this one and reads its result.
      await sql`SELECT 1 FROM document_layout WHERE organization_id = ${this.#organizationId} AND id = ${id} FOR UPDATE`.execute(this.#db);
      const existing = await this.get(id, { includeDeleted: true });
      if (existing === undefined) throw new InvoicingError('layout_not_found', `No layout ${id}.`);
      if (deleted && existing.isStandard) throw new InvoicingError('layout_is_standard', 'The standard layout cannot be deleted: choose another standard first.');
      if (deleted !== (existing.deletedAt !== null)) {
        await sql`UPDATE document_layout SET deleted_at = ${deleted ? sql`now()` : sql`NULL`} WHERE organization_id = ${this.#organizationId} AND id = ${id}`.execute(this.#db);
      }
      return (await this.get(id, { includeDeleted: true })) as LayoutRecord;
    });
  }

  async isLogo(fileId: string): Promise<boolean> {
    // Only a file in the logo marker table counts, like the profile's own check: a layout version cannot make an arbitrary stored file public as a logo, a letter paper or a further image.
    const row = (
      await sql`
        SELECT 1 FROM document_layout_version v
        WHERE v.organization_id = ${this.#organizationId} AND (v.logo_file_id = ${fileId} OR v.letter_paper_file_id = ${fileId} OR v.letter_paper_following_file_id = ${fileId} OR EXISTS (SELECT 1 FROM jsonb_each_text(v.extra_image_file_ids) AS entry WHERE entry.value = ${fileId}::text))
          AND EXISTS (SELECT 1 FROM organization_logo_file l WHERE l.organization_id = v.organization_id AND l.file_id = ${fileId})
        LIMIT 1`.execute(this.#db)
    ).rows[0];
    return row !== undefined;
  }
}
