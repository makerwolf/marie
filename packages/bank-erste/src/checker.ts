/** The check of the credentials a person enters (ADR-0077, section 2). Never throws and never quotes what was sent. */
import { createPrivateKey, randomUUID, X509Certificate } from 'node:crypto';
import type { ErsteConnectCheck, ErsteConnectChecker, ErsteConnectRefusal } from '@marie/bank';
import { createClient, createWallet, ErsteFailure } from './client.js';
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
      await createClient({ credentials: { ...credentials, ...own }, transport, now, randomId: randomUUID }).authorize();
      return { kind: 'ok', wallet: { walletId: own.walletId, walletSecret: own.walletSecret }, certificateUntil };
    } catch (error) {
      return refused(error instanceof ErsteFailure && error.reason === 'credentials_refused' ? 'refused' : 'unreachable');
    }
  };
}
