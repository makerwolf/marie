import { sql, type Kysely } from 'kysely';
import type { Database } from './schema.js';

/** A series that can make receipts: it has a kind, a first period and at least one template version. */
export interface ReceiptSeriesScheduleEntry {
  readonly organizationId: string;
  readonly seriesId: string;
}

/**
 * The series of all organizations that the job of the server looks at (`receipt_series_schedule`, migration 0069). The application role reads one
 * organization at a time, so the job finds them through this narrow function; it returns two ids and nothing else. The receipts themselves are made
 * by an ordinary command inside the organization.
 */
export async function listReceiptSeriesSchedule(db: Kysely<Database>): Promise<ReceiptSeriesScheduleEntry[]> {
  const rows = (await sql<{ organization_id: string; series_id: string }>`SELECT * FROM receipt_series_schedule()`.execute(db)).rows;
  return rows.map((row) => ({ organizationId: row.organization_id, seriesId: row.series_id }));
}
