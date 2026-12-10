import type { CommandOutput } from '../../api/client';

export type Member = CommandOutput<'member.list'>['members'][number];
export type Invitation = CommandOutput<'member.list'>['invitations'][number];
export type Level = Member['role'];
export type InvitableLevel = Invitation['role'];

export const INVITABLE_LEVELS: readonly InvitableLevel[] = ['member', 'advisor_reads', 'advisor_books'];
export const isAdvisorLevel = (level: Level): boolean => level === 'advisor_reads' || level === 'advisor_books';

const pad = (value: number): string => String(value).padStart(2, '0');

/** The day the person picked, as the instant the server wants: the access runs to the end of that day, in the viewer's time zone. */
export function endOfDayInstant(isoDate: string): string {
  const [year, month, day] = isoDate.split('-').map(Number) as [number, number, number];
  return new Date(year, month - 1, day, 23, 59, 59).toISOString();
}

/** The calendar day of a stored instant in the viewer's time zone (what `endOfDayInstant` was made from). */
export function localIsoDate(instant: string): string {
  const date = new Date(instant);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export type MemberState = 'active' | 'ended' | 'expired';

/** Ended by the owner, run out by its own end date, or in force. */
export function memberState(member: Pick<Member, 'endedAt' | 'expiresAt'>, now: Date): MemberState {
  if (member.endedAt !== null) return 'ended';
  if (member.expiresAt !== null && new Date(member.expiresAt) <= now) return 'expired';
  return 'active';
}
