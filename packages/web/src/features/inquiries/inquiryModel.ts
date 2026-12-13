import type { QueryClient } from '@tanstack/react-query';
import type { Role } from '../../api/auth';
import type { CommandOutput } from '../../api/client';

export type InquirySummary = CommandOutput<'inquiry.list'>['inquiries'][number];
export type InquirySubject = NonNullable<InquirySummary['subject']>;
export type InquirySubjectKind = InquirySubject['kind'];
export type InquirySide = InquirySummary['askingSide'];
export type InquiryState = InquirySummary['state'];

/** The side of a person: the two advisor levels are the tax advisor's, owner and member the organization's (as on the server). */
export const sideOfRole = (role: Role): InquirySide => (role === 'advisor_reads' || role === 'advisor_books' ? 'advisor' : 'organization');

/** An inquiry waits for a side when it is not done and the last sent post is the other side's. */
export const waitsFor = (summary: Pick<InquirySummary, 'state' | 'lastPostSide'>, side: InquirySide): boolean =>
  summary.state !== 'done' && summary.lastPostSide !== null && summary.lastPostSide !== side;

/** The longest text of a post; the server refuses more. */
export const TEXT_MAX = 5000;

/** How often the counter in the navigation is asked again while the window is in front. */
export const INQUIRY_COUNTS_POLL_MS = 60_000;

/** What a send, a read mark or a done changes: the lists, the views and the counter. */
export function invalidateInquiries(client: QueryClient): Promise<unknown> {
  return Promise.all(['inquiry.list', 'inquiry.get', 'inquiry.counts', 'inquiry.for_subjects', 'inquiry.open_subjects', 'inquiry.open_in_period'].map((name) => client.invalidateQueries({ queryKey: ['command', name] })));
}

/** A member whose access is in force now. */
export const inForce = (member: { readonly endedAt: string | null; readonly expiresAt: string | null }, now: Date = new Date()): boolean =>
  member.endedAt === null && (member.expiresAt === null || new Date(member.expiresAt) > now);

/** Inquiries are narrowed by the time of their last activity only (ADR-0053); no amount, no direction. */
export const INQUIRY_FILTER_OPTIONS: import('../filters').ListFilterOptions = {};
