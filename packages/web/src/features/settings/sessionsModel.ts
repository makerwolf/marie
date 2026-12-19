/** "Chrome on macOS" from a user agent string: enough to recognise a session, not an exact parser. */
export function summarizeAgent(userAgent: string): string {
  const browser = /Edg\//u.test(userAgent) ? 'Edge' : /Firefox\//u.test(userAgent) ? 'Firefox' : /Chrome\//u.test(userAgent) ? 'Chrome' : /Safari\//u.test(userAgent) ? 'Safari' : undefined;
  const system = /Windows/u.test(userAgent) ? 'Windows' : /Android/u.test(userAgent) ? 'Android' : /iPhone|iPad/u.test(userAgent) ? 'iOS' : /Mac OS X/u.test(userAgent) ? 'macOS' : /Linux/u.test(userAgent) ? 'Linux' : undefined;
  if (browser !== undefined && system !== undefined) return `${browser} · ${system}`;
  return browser ?? system ?? (userAgent.slice(0, 40) || '?');
}
