/**
 * The credentials of an organization for Erste Connect (ADR-0077, section 2). Types only: `@marie/bank-erste` talks to the bank, the commands
 * keep the credentials sealed as one JSON value. Never log any of it.
 */
export interface ErsteConnectCredentials {
  readonly environment: 'sandbox' | 'production';
  readonly clientId: string;
  readonly clientSecret: string;
  /** The value of the header `web-api-key`. */
  readonly apiKey: string;
  /** PEM text of the client certificate. */
  readonly certificate: string;
  /** PEM text of its private key, not encrypted. */
  readonly privateKey: string;
}

/** The wallet at Erste Connect that holds the accounts of the organization; created once by the application. */
export interface ErsteConnectWallet {
  readonly walletId: string;
  readonly walletSecret: string;
}

/** What is sealed and stored. */
export type StoredErsteConnect = ErsteConnectCredentials & ErsteConnectWallet;

/** Why credentials cannot be used. */
export type ErsteConnectRefusal =
  /** The certificate or the private key is no readable PEM, or the key is encrypted. */
  | 'certificate_unreadable'
  /** Certificate and private key do not belong together. */
  | 'certificate_mismatch'
  | 'certificate_expired'
  /** The bank refused the credentials. */
  | 'refused'
  /** The bank could not be reached or gave an answer that could not be read. */
  | 'unreachable';

export type ErsteConnectCheck =
  | { readonly kind: 'ok'; readonly wallet: ErsteConnectWallet; /** ISO date the certificate ends. */ readonly certificateUntil: string }
  | { readonly kind: 'refused'; readonly reason: ErsteConnectRefusal };

/**
 * Checks credentials at the bank: reads the certificate, creates a wallet unless one is given, and asks for a token with it. Never throws for a
 * refusal and never quotes what was sent.
 */
export type ErsteConnectChecker = (credentials: ErsteConnectCredentials, wallet: ErsteConnectWallet | undefined, signal?: AbortSignal) => Promise<ErsteConnectCheck>;
