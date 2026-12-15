import { InvoicingError, type FontRecord, type FontRepository } from '@marie/invoicing';
import { sql } from 'kysely';
import { type Db, guarded, iso } from './invoicing-document-mappers.js';

interface FontRow {
  id: string;
  name: string;
  regular_file_id: string;
  bold_file_id: string | null;
  italic_file_id: string | null;
  bold_italic_file_id: string | null;
  scripts: string[];
  tabular_figures: boolean;
  fs_type: number;
  licence_confirmed_by_actor_type: string;
  licence_confirmed_by_actor_id: string;
  licence_confirmed_at: Date;
  deleted_at: Date | null;
  created_at: Date;
}

const toRecord = (row: FontRow): FontRecord => ({
  id: row.id,
  name: row.name,
  files: {
    regular: row.regular_file_id,
    ...(row.bold_file_id !== null && { bold: row.bold_file_id }),
    ...(row.italic_file_id !== null && { italic: row.italic_file_id }),
    ...(row.bold_italic_file_id !== null && { boldItalic: row.bold_italic_file_id }),
  },
  scripts: row.scripts,
  tabularFigures: row.tabular_figures,
  fsType: row.fs_type,
  licenceConfirmedBy: { type: row.licence_confirmed_by_actor_type, id: row.licence_confirmed_by_actor_id },
  licenceConfirmedAt: row.licence_confirmed_at.toISOString(),
  deletedAt: iso(row.deleted_at),
  createdAt: row.created_at.toISOString(),
});

/** The own fonts of one organization (migration 0096): written once, only the deletion mark is set. */
export class PgFontRepository implements FontRepository {
  readonly #db: Db;
  readonly #organizationId: string;

  constructor(db: Db, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async #rows(where: ReturnType<typeof sql>): Promise<readonly FontRecord[]> {
    return (await sql<FontRow>`SELECT * FROM layout_font WHERE organization_id = ${this.#organizationId} AND ${where} ORDER BY name, id`.execute(this.#db)).rows.map(toRecord);
  }

  list(options?: { readonly includeDeleted?: boolean }): Promise<readonly FontRecord[]> {
    return this.#rows(options?.includeDeleted === true ? sql`true` : sql`deleted_at IS NULL`);
  }

  async get(id: string, options?: { readonly includeDeleted?: boolean }): Promise<FontRecord | undefined> {
    return (await this.#rows(sql`id = ${id}${options?.includeDeleted === true ? sql`` : sql` AND deleted_at IS NULL`}`))[0];
  }

  create(input: Pick<FontRecord, 'name' | 'files' | 'scripts' | 'tabularFigures' | 'fsType'>): Promise<FontRecord> {
    return guarded(async () => {
      const row = (
        await sql<FontRow>`
          INSERT INTO layout_font (organization_id, name, regular_file_id, bold_file_id, italic_file_id, bold_italic_file_id, scripts, tabular_figures, fs_type)
          VALUES (${this.#organizationId}, ${input.name}, ${input.files.regular}, ${input.files.bold ?? null}, ${input.files.italic ?? null}, ${input.files.boldItalic ?? null},
                  ${[...input.scripts]}::text[], ${input.tabularFigures}, ${input.fsType})
          RETURNING *`.execute(this.#db)
      ).rows[0] as FontRow;
      return toRecord(row);
    });
  }

  setDeleted(id: string): Promise<FontRecord> {
    return guarded(async () => {
      const existing = await this.get(id, { includeDeleted: true });
      if (existing === undefined) throw new InvoicingError('font_not_found', `No font ${id}.`);
      if (existing.deletedAt !== null) return existing;
      await sql`UPDATE layout_font SET deleted_at = now() WHERE organization_id = ${this.#organizationId} AND id = ${id}`.execute(this.#db);
      return (await this.get(id, { includeDeleted: true })) as FontRecord;
    });
  }
}
