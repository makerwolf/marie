/** The check of the credentials a person enters (ADR-0077, section 2). Never throws and never quotes what was sent. */
import { createPrivateKey, randomUUID, X509Certificate } from 'node:crypto';
import type { ErsteConnectCheck, ErsteConnectChecker, ErsteConnectRefusal } from '@marie/bank';
import { apiBase, createClient, createWallet, ErsteFailure } from './client.js';
import { createHttpsTransport, type Transport } from './transport.js';

export interface ErsteCheckerOptions {
  /** Tests and the probe (default: HTTPS with the client certificate of the credentials). */
  transport?: Transport;
  now?: () => number;
}

const refused = (reason: ErsteConnectRefusal): ErsteConnectCheck => ({ kind: 'refused', reason });

export function createErsteChecker(options: ErsteCheckerOptions = {}): ErsteConnectChecker {
  const now = options.now ?? Date.now;
  return async (credentials, wallet, signal) => {
    let certificate: X509Certificate;
    let certificateUntil: string;
    let matches: boolean;
    try {
      if (credentials.privateKey.includes('ENCRYPTED')) return refused('certificate_unreadable');
      certificate = new X509Certificate(credentials.certificate);
      matches = certificate.checkPrivateKey(createPrivateKey(credentials.privateKey));
      certificateUntil = new Date(certificate.validTo).toISOString().slice(0, 10);
    } catch {
      return refused('certificate_unreadable');
    }
    if (!matches) return refused('certificate_mismatch');
    if (Date.parse(certificate.validTo) <= now()) return refused('certificate_expired');
    try {
      const transport = options.transport ?? createHttpsTransport(credentials);
      const own = wallet ?? (await createWallet(transport, credentials, signal));
      signal?.throwIfAborted();
      const client = createClient({ credentials: { ...credentials, ...own }, transport, now, randomId: randomUUID });
      await client.authorize();
      // The wallet and the token are asked for without the API key, so one call that carries it. How a wallet without a bank answers is not documented:
      // only a refusal of the credentials counts here.
      try {
        await client.call({ method: 'GET', url: `${apiBase(credentials.environment, 'aisp')}/v1/identities`, signal });
      } catch (error) {
        if (error instanceof ErsteFailure && error.reason === 'credentials_refused') throw error;
        signal?.throwIfAborted();
      }
      return { kind: 'ok', wallet: { walletId: own.walletId, walletSecret: own.walletSecret }, certificateUntil };
    } catch (error) {
      return refused(error instanceof ErsteFailure && error.reason === 'credentials_refused' ? 'refused' : 'unreachable');
    }
  };
}
