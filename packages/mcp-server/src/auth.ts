import type { Actor } from '@marie/core';
import { OAuthError, OAuthErrorCode, type AuthInfo, type OAuthTokenVerifier } from '@modelcontextprotocol/server';

/**
 * What the caller's token store returns for a valid bearer token. The MCP
 * package knows nothing about how tokens are issued or stored; it only needs
 * who is acting, for which organization, and what the token is valid for.
 */
export interface McpAuthInfo {
  /** `type: 'agent'`, with `onBehalfOfUserId`, `grantId`, `scopes` and optional `autoApprove`. */
  readonly actor: Actor;
  readonly organizationId: string;
  /** The OAuth client the token was issued to. */
  readonly clientId: string;
  /** Expiry in seconds since the epoch. The SDK refuses tokens without one. */
  readonly expiresAt: number;
  /**
   * Audience of the token (RFC 8707): the resource URL it was issued for. The
   * specification requires a server to accept only tokens issued for itself.
   */
  readonly audience: string;
}

/** Returns the token's details, or null when the token is unknown, expired or revoked. */
export type Authenticate = (bearerToken: string) => Promise<McpAuthInfo | null>;

const EXTRA_KEY = 'marie';

/** Adapts the caller's `authenticate` to the SDK's verifier hook. */
export function verifierFrom(authenticate: Authenticate): OAuthTokenVerifier {
  return {
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      const info = await authenticate(token);
      if (info === null) {
        throw new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid or expired access token');
      }
      return {
        token,
        clientId: info.clientId,
        scopes: [...info.actor.scopes],
        expiresAt: info.expiresAt,
        resource: new URL(info.audience),
        extra: { [EXTRA_KEY]: info },
      };
    },
  };
}

export function marieAuthOf(authInfo: AuthInfo | undefined): McpAuthInfo | undefined {
  return authInfo?.extra?.[EXTRA_KEY] as McpAuthInfo | undefined;
}

/** The same caller with the name of its program. */
export function withProgram(authInfo: AuthInfo, program: string): AuthInfo {
  const info = marieAuthOf(authInfo);
  return info === undefined ? authInfo : { ...authInfo, extra: { ...authInfo.extra, [EXTRA_KEY]: { ...info, actor: { ...info.actor, program } } } };
}
