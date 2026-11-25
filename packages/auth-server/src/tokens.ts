/**
 * Bridge from tokens issued by this authorization server to the MCP endpoint's
 * `Authenticate` hook. It knows only the standard shape of an RFC 9068 JWT
 * access token, so an external identity provider can replace the embedded
 * server by passing a remote JWKS (`createRemoteJWKSet`) instead of the local one.
 */
import type { Actor } from '@marie/core';
import type { Authenticate, McpAuthInfo } from '@marie/mcp-server';
import { jwtVerify, type JWTVerifyGetKey } from 'jose';

export interface TokenAuthenticatorOptions {
  /** Exact issuer string; `iss` must equal it. */
  readonly issuer: string;
  /** The MCP endpoint URL; `aud` must contain it. */
  readonly resource: string;
  /** Verification keys: `createLocalJWKSet` here, `createRemoteJWKSet` for an external provider. */
  readonly keys: JWTVerifyGetKey;
  /** Signature algorithms accepted. Never `none`, never HMAC with a public key. */
  readonly algorithms?: readonly string[];
  /** Maps the user to the organization the agent works in. */
  readonly organizationIdFor: (userId: string) => string | undefined;
  /**
   * Optional revocation check by grant id. A JWT stays valid until it expires
   * even when the grant behind it was revoked (e.g. after refresh token reuse);
   * with this hook the endpoint refuses such tokens at once.
   */
  readonly isGrantActive?: (grantId: string) => Promise<boolean>;
  readonly clockToleranceSeconds?: number;
}

function stringClaim(payload: Record<string, unknown>, name: string): string | undefined {
  const value = payload[name];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function createTokenAuthenticator(options: TokenAuthenticatorOptions): Authenticate {
  return async (bearerToken: string): Promise<McpAuthInfo | null> => {
    try {
      const { payload, protectedHeader } = await jwtVerify(bearerToken, options.keys, {
        issuer: options.issuer,
        audience: options.resource,
        algorithms: [...(options.algorithms ?? ['ES256'])],
        // RFC 9068 section 2.1: a JWT access token carries typ "at+jwt". This
        // stops an ID token or another JWT signed by the same key from being
        // accepted as an access token.
        typ: 'at+jwt',
        clockTolerance: options.clockToleranceSeconds ?? 0,
        requiredClaims: ['exp', 'iat', 'sub', 'aud', 'client_id', 'jti'],
      });
      void protectedHeader;
      const claims = payload as Record<string, unknown>;
      const userId = stringClaim(claims, 'sub');
      const clientId = stringClaim(claims, 'client_id');
      const grantId = stringClaim(claims, 'grant_id');
      const scope = stringClaim(claims, 'scope');
      // A token without user, client, grant or scope is not one this server
      // issues for a person's agent (e.g. a client-credentials token).
      if (userId === undefined || clientId === undefined || grantId === undefined || scope === undefined) return null;
      if (typeof payload.exp !== 'number') return null;
      // `sub` of a client_credentials token is the client id; refuse that shape.
      if (userId === clientId) return null;
      if (options.isGrantActive !== undefined && !(await options.isGrantActive(grantId))) return null;
      const organizationId = options.organizationIdFor(userId);
      if (organizationId === undefined) return null;

      const actor: Actor = {
        type: 'agent',
        id: clientId,
        onBehalfOfUserId: userId,
        grantId,
        scopes: new Set(scope.split(' ').filter((item) => item.length > 0)),
      };
      return { actor, organizationId, clientId, expiresAt: payload.exp, audience: options.resource };
    } catch {
      // Expired, wrong audience or issuer, bad signature, malformed: all 401.
      return null;
    }
  };
}
