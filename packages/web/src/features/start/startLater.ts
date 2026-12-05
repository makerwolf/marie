/**
 * "Decide later" on the first question (ADR-0033, section 1): a flag of this browser session only, per organization. The server
 * stores nothing, so the question comes again at the next visit.
 */
const key = (organizationId: string): string => `marie.start.later.${organizationId}`;

export function startLaterIsSet(organizationId: string): boolean {
  try {
    return window.sessionStorage.getItem(key(organizationId)) === '1';
  } catch {
    return false;
  }
}

export function startLaterSet(organizationId: string): void {
  try {
    window.sessionStorage.setItem(key(organizationId), '1');
  } catch {
    // Storage is blocked: the question simply comes again on the next page.
  }
}
