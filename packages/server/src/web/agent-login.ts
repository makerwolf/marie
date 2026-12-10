/**
 * What lets the authorization server use MARIE's own sign-in: the session behind a request, the password and second-factor
 * steps (the same `AuthService` as the API, so the same rate limits), the storage of a grant, and the lookup of a grant
 * for every token that is presented.
 */
import { HUMAN_ONLY_SCOPES } from '@marie/core';
import type { GrantResolver, LoginResult, SessionLogin, SessionUser } from '@marie/auth-server';
import { recordAgentGrant, resolveAgentGrant, type MembershipRole, type createDatabase } from '@marie/db';
import type { IncomingMessage } from 'node:http';
import type { AuthService } from './auth-service.js';
import { HttpError } from './http.js';
import type { RoleScopes } from './catalog.js';
import { clientAddress, isSecureRequest, sessionCookie, sessionTokenOf, type TransportOptions } from './security.js';

type Db = ReturnType<typeof createDatabase>;

export interface AgentLoginOptions {
  readonly db: Db;
  readonly auth: AuthService;
  readonly roles: RoleScopes;
  readonly transport: TransportOptions;
  /** How long a grant lives from consent (the longest an agent stays connected without a new consent). */
  readonly grantTtlSeconds: number;
}

/** The scopes a role may hand on to an agent: its own, without the ones only a person holds. */
export function offerableScopes(roles: RoleScopes, role: string): ReadonlySet<string> {
  const own = roles.scopes.get(role as MembershipRole) ?? new Set<string>();
  return new Set([...own].filter((scope) => !HUMAN_ONLY_SCOPES.has(scope)));
}

function failure<T>(error: unknown): LoginResult<T> {
  if (error instanceof HttpError) {
    const restart = error.reason === 'invalid_pending_token' || (error.reason === 'invalid_code' && error.extra['attemptsLeft'] === 0);
    const seconds = error.extra['retryAfterSeconds'];
    return {
      ok: false,
      status: error.status,
      message: error.message,
      reason: error.reason,
      ...(typeof seconds === 'number' && { retryAfterSeconds: seconds }),
      ...(restart && { restart: true }),
    };
  }
  throw error;
}

export function createAgentLogin(options: AgentLoginOptions): { login: SessionLogin; resolveGrant: GrantResolver } {
  const { db, auth, roles } = options;

  const login: SessionLogin = {
    async current(req: IncomingMessage): Promise<SessionUser | undefined> {
      const token = sessionTokenOf(req.headers.cookie);
      const context = token === undefined ? undefined : await auth.resolve(token);
      const organization = context?.organization;
      if (context === undefined || organization === undefined) return undefined;
      return {
        userId: context.userId,
        displayName: context.displayName,
        organizationId: organization.organizationId,
        organizationName: organization.organizationName,
        role: organization.role,
        agentsAllowed: organization.agentsAllowed,
        offerableScopes: organization.agentsAllowed ? offerableScopes(roles, organization.role) : new Set<string>(),
      };
    },

    async password({ email, password, req }) {
      try {
        const result = await auth.signIn({ email, password, address: clientAddress(req, options.transport.trustedProxies) });
        return { ok: true, value: { pendingToken: result.pendingToken } };
      } catch (error) {
        return failure(error);
      }
    },

    async secondFactor({ pendingToken, code, req }) {
      try {
        const { token } = await auth.secondFactor({
          pendingToken,
          code,
          address: clientAddress(req, options.transport.trustedProxies),
          userAgent: req.headers['user-agent'] ?? null,
        });
        const secure = isSecureRequest(req, options.transport);
        return { ok: true, value: { setCookie: sessionCookie(token, { secure, maxAgeSeconds: auth.config.absoluteSeconds }) } };
      } catch (error) {
        return failure(error);
      }
    },

    async recordGrant(input) {
      await recordAgentGrant(db, { ...input, expiresAt: new Date(auth.now().getTime() + options.grantTtlSeconds * 1000) });
    },
  };

  const resolveGrant: GrantResolver = async (oidcGrantId, userId) => {
    const grant = await resolveAgentGrant(db, oidcGrantId, auth.now());
    if (grant === undefined || grant.userId !== userId) return undefined;
    // What the user may do today caps what the grant says: a removed membership ends the grant's use at once, a
    // downgraded role takes the write scopes away.
    const membership = (await auth.store.memberships(userId, auth.now())).find((candidate) => candidate.organizationId === grant.organizationId);
    // An ended or expired membership is no membership; a person who may not have agents (ADR-0048) has none that work.
    if (membership === undefined || !membership.agentsAllowed) return undefined;
    const ceiling = offerableScopes(roles, membership.role);
    return {
      organizationId: grant.organizationId,
      grantId: grant.id,
      allowedScopes: new Set(grant.scopes.filter((scope) => ceiling.has(scope))),
      autoApprove: grant.autoApprove,
    };
  };

  return { login, resolveGrant };
}
