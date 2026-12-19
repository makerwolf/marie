/** The endpoints that are not commands: sign-in, session, setup. Shapes as in docs/spikes/0018-http-api-sign-in-notes.md. */
import { apiRequest } from './client';

export type Role = 'owner' | 'member' | 'advisor_reads' | 'advisor_books';

export interface OrganizationView {
  readonly id: string;
  readonly name: string;
  readonly country: string;
  readonly baseCurrency: string;
  readonly role: Role;
  /** False: this person may not connect agents here and has no approvals (ADR-0048). */
  readonly agentsAllowed: boolean;
}

export interface SessionView {
  readonly user: { readonly id: string; readonly email: string; readonly displayName: string };
  readonly organization: OrganizationView;
  readonly organizations: readonly OrganizationView[];
  readonly scopes: readonly string[];
  readonly session: { readonly id: string; readonly expiresAt: string; readonly idleTimeoutSeconds: number; readonly remembered: boolean };
  readonly commandsVersion: string;
  /** Days a new "stay signed in" session of this person lives, and the most the installation allows. */
  readonly rememberDays: number;
  readonly rememberMaxDays: number;
}

export interface SessionListItem {
  readonly id: string;
  readonly current: boolean;
  readonly createdAt: string;
  readonly lastSeenAt: string;
  readonly expiresAt: string;
  readonly clientAddress: string | null;
  readonly userAgent: string | null;
  readonly remembered: boolean;
}

export interface TotpEnrolment {
  readonly secret: string;
  readonly otpauthUri: string;
}

export type SetupStage = 'none' | 'enrolment_pending' | 'complete';

/** Can the first-run setup start from a backup? `starting`: the backup service is not ready yet. Missing on an older server: none. */
export type SetupRestoreState = 'none' | 'starting' | 'available';

const quiet = { redirectOnUnauthenticated: false } as const;

export const authApi = {
  /** 401 is an answer here, not a reason to redirect: nobody is signed in yet. */
  session: (signal?: AbortSignal) => apiRequest<SessionView>('GET', '/api/auth/session', undefined, { ...quiet, ...(signal !== undefined && { signal }) }),
  signIn: (body: { email: string; password: string }) =>
    apiRequest<{ status: 'second_factor_required'; pendingToken: string; expiresInSeconds: number; methods: readonly string[] }>('POST', '/api/auth/sign-in', body, quiet),
  secondFactor: (body: { pendingToken: string; code: string; remember?: boolean }) => apiRequest<SessionView>('POST', '/api/auth/second-factor', body, quiet),
  signOut: () => apiRequest<void>('POST', '/api/auth/sign-out', {}, quiet),
  switchOrganization: (organizationId: string) => apiRequest<SessionView>('POST', '/api/auth/organization', { organizationId }),
  sessions: () => apiRequest<{ sessions: readonly SessionListItem[] }>('GET', '/api/auth/sessions'),
  setRememberDays: (days: number) => apiRequest<{ rememberDays: number; rememberMaxDays: number }>('PUT', '/api/auth/remember-days', { days }),
  endSession: (id: string) => apiRequest<{ ended: number }>('DELETE', `/api/auth/sessions/${encodeURIComponent(id)}`),
  endOtherSessions: () => apiRequest<{ ended: number }>('DELETE', '/api/auth/sessions'),
  changePassword: (body: { currentPassword: string; newPassword: string; code: string }) =>
    apiRequest<{ endedSessions: number }>('POST', '/api/auth/password', body),
  beginTotp: (body: { currentPassword: string; code: string }) => apiRequest<TotpEnrolment>('POST', '/api/auth/totp/begin', body),
  confirmTotp: (body: { code: string }) => apiRequest<{ recoveryCodes: readonly string[] }>('POST', '/api/auth/totp/confirm', body),
  newRecoveryCodes: (body: { currentPassword: string; code: string }) =>
    apiRequest<{ recoveryCodes: readonly string[] }>('POST', '/api/auth/recovery-codes', body),
};

export interface InvitationView {
  readonly organizationName: string;
  readonly email: string;
  readonly displayName: string;
  readonly role: 'member' | 'advisor_reads' | 'advisor_books';
  readonly expiresAt: string;
  readonly hasLogin: boolean;
}

/** The token names the invitation; none of these routes needs a session (ADR-0048), so a 401 is an answer here. */
export const invitationApi = {
  view: (token: string) => apiRequest<InvitationView>('GET', `/api/invitations/${encodeURIComponent(token)}`, undefined, quiet),
  /** A new person: the password starts the second-factor enrolment. */
  begin: (token: string, password: string) => apiRequest<{ totp: TotpEnrolment; email: string }>('POST', `/api/invitations/${encodeURIComponent(token)}/accept`, { password }, quiet),
  confirm: (token: string, code: string) => apiRequest<{ recoveryCodes: readonly string[]; organizationName: string }>('POST', `/api/invitations/${encodeURIComponent(token)}/confirm`, { code }, quiet),
  /** A person who is signed in: the session decides who accepts. */
  acceptExisting: (token: string) => apiRequest<{ organizationId: string; organizationName: string; role: string }>('POST', `/api/invitations/${encodeURIComponent(token)}/accept`, {}, quiet),
};

export const setupApi = {
  status: () => apiRequest<{ needed: boolean; stage: SetupStage; restore?: SetupRestoreState }>('GET', '/api/setup', undefined, quiet),
  start: (body: { setupToken: string; email: string; displayName: string; password: string; organizationName: string; country: string }) =>
    apiRequest<{ totp: TotpEnrolment; baseCurrency: string }>('POST', '/api/setup', body, quiet),
  confirm: (body: { setupToken: string; code: string }) => apiRequest<{ recoveryCodes: readonly string[] }>('POST', '/api/setup/confirm', body, quiet),
};
