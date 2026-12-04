/**
 * The real mail transport: SMTP through nodemailer, built per message from the organization's settings (the password is
 * opened with the secret box just for that message). Certificates are verified, every step times out after about 20 seconds, and the
 * whole send ends after 45 seconds at the latest (the connection to the mail server is closed then). A send runs through the gate of
 * `external-calls.ts`: at most three at once in the process, a fourth fails at once, because the command that sends holds a database
 * connection while it waits for the mail server.
 *
 * For tests and e2e runs: with a capture directory every message is written there as an `.eml` file and nothing connects
 * anywhere (`MARIE_MAIL_CAPTURE_DIR`).
 */
import { randomUUID } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { mkdir, writeFile } from 'node:fs/promises';
import { connect as netConnect, isIP, isIPv4, isIPv6, type Socket } from 'node:net';
import { join } from 'node:path';
import { connect as tlsConnect } from 'node:tls';
import type { MailCommandOptions, MailMessage, MailPasswordSealer, MailSender } from '@marie/invoicing';
import nodemailer from 'nodemailer';
import { ExternalCallError, externalCalls, type ExternalCallGate } from './external-calls.js';
import { mailSettingsAad } from './web/keys.js';
import type { SecretBox } from './web/secret-box.js';

const TIMEOUT_MS = 20_000;
/** The whole send (connect, greeting, login, data, answer) ends after this long, however slowly the server answers byte by byte. */
export const SEND_DEADLINE_MS = 45_000;

export class SecretBoxMailSealer implements MailPasswordSealer {
  readonly #secrets: SecretBox;

  constructor(secrets: SecretBox) {
    this.#secrets = secrets;
  }

  seal(password: string, organizationId: string): Uint8Array {
    return this.#secrets.seal(Buffer.from(password, 'utf8'), mailSettingsAad(organizationId));
  }
}

export interface SmtpMailSenderOptions {
  /** Write each message here as an `.eml` file instead of connecting to the mail server. */
  readonly captureDirectory?: string | undefined;
  /** For tests: a different timeout in milliseconds. */
  readonly timeoutMs?: number | undefined;
  /** For tests: a different overall deadline of one send in milliseconds (default 45 s). */
  readonly deadlineMs?: number | undefined;
  /** For tests: a gate of its own instead of the one of the process. */
  readonly gate?: ExternalCallGate | undefined;
  /** Allow loopback, private (RFC 1918 / ULA), link-local, and CGNAT (100.64.0.0/10) SMTP targets (MARIE_MAIL_ALLOW_PRIVATE_ADDRESSES=1). Off by default to block SSRF. */
  readonly allowPrivateAddresses?: boolean | undefined;
  /** For tests: custom DNS lookup returning resolved addresses. */
  readonly lookup?: ((hostname: string) => Promise<readonly { readonly address: string; readonly family: number }[]>) | undefined;
}

const TLS_ERROR_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'HOSTNAME_MISMATCH',
]);

const CONNECTION_ERROR_CODES = new Set(['ETIMEDOUT', 'ECONNECTION', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'ESOCKET', 'EPIPE']);

function expandIpv6Groups(bare: string): number[] | undefined {
  let addr = bare.toLowerCase();
  const zone = addr.indexOf('%');
  if (zone >= 0) addr = addr.slice(0, zone);
  const lastColon = addr.lastIndexOf(':');
  if (lastColon >= 0 && addr.slice(lastColon + 1).includes('.')) {
    const v4 = addr.slice(lastColon + 1);
    if (!isIPv4(v4)) return undefined;
    const octets = v4.split('.').map(Number);
    const hi = (((octets[0] as number) << 8) | (octets[1] as number)).toString(16);
    const lo = (((octets[2] as number) << 8) | (octets[3] as number)).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = addr.split('::');
  if (halves.length > 2) return undefined;
  const left = halves[0] === '' ? [] : (halves[0] ?? '').split(':');
  const right = halves.length === 1 || halves[1] === '' ? [] : (halves[1] ?? '').split(':');
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 ? left.length !== 8 : missing < 0) return undefined;
  const parts = halves.length === 1 ? left : [...left, ...Array<string>(missing).fill('0'), ...right];
  if (parts.length !== 8 || parts.some((p) => !/^[0-9a-f]{1,4}$/.test(p))) return undefined;
  return parts.map((p) => parseInt(p, 16));
}

function isBlockedIpv4Tuple(a: number, b: number, c: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a >= 224) return true; // 224.0.0.0/4 multicast, 240.0.0.0/4 reserved, 255.255.255.255 broadcast
  return false;
}

/** True for loopback, private, link-local, metadata, multicast, or invalid IP addresses that must not be reached by SMTP. */
export function isBlockedSmtpIp(address: string): boolean {
  const bare = address.trim().replace(/^\[|\]$/g, '');
  if (isIPv4(bare)) {
    const [a, b, c] = bare.split('.').map(Number) as [number, number, number];
    return isBlockedIpv4Tuple(a, b, c);
  }
  if (isIPv6(bare)) {
    const g = expandIpv6Groups(bare);
    if (g === undefined) return true;
    const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [number, number, number, number, number, number, number, number];
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) return true; // :: and ::1
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
      return isBlockedIpv4Tuple(g6 >> 8, g6 & 0xff, g7 >> 8); // ::ffff:0:0/96
    }
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return true; // 64:ff9b::/96 (NAT64)
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001) return true; // 64:ff9b:1::/48
    if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true; // 100::/64 discard
    if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((g0 & 0xffc0) === 0xfec0) return true; // fec0::/10 deprecated site-local
    if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    return false;
  }
  return true;
}

function validateSmtpTarget(host: string, port: number): string {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('The configured mail server port is invalid.');
  }
  const trimmed = host.trim();
  if (trimmed === '' || trimmed.length > 253 || /[\s/\\@\u0000-\u001f\u007f]/u.test(trimmed)) {
    throw new Error('The configured mail server host is invalid.');
  }
  if (trimmed.includes(':')) {
    const bare = trimmed.replace(/^\[|\]$/g, '');
    if (!isIPv6(bare)) throw new Error('The configured mail server host is invalid.');
    return bare;
  }
  return trimmed;
}

function sanitizeSmtpError(error: unknown): Error {
  const err = error as { code?: unknown; responseCode?: unknown } | null;
  const code = typeof err?.code === 'string' ? err.code : undefined;
  const responseCode = typeof err?.responseCode === 'number' && Number.isInteger(err.responseCode) ? err.responseCode : undefined;
  if (code === 'EAUTH') return new Error('SMTP authentication failed.');
  if (code === 'EDNS' || code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new Error('The mail server host could not be resolved.');
  if (code !== undefined && (TLS_ERROR_CODES.has(code) || code.startsWith('ERR_TLS_') || code.startsWith('ERR_SSL_') || code.startsWith('CERT_'))) {
    return new Error('TLS verification with the mail server failed.');
  }
  if (code !== undefined && CONNECTION_ERROR_CODES.has(code)) return new Error('Could not connect to the mail server.');
  if (responseCode !== undefined && responseCode >= 400 && responseCode <= 599) {
    return new Error(`The mail server rejected the message (SMTP ${responseCode}).`);
  }
  return new Error('The mail server request failed.');
}

/** Opens the connection to the mail server (with TLS right away when `implicitTls`) and closes it when `signal` aborts. */
function openSocket(target: { readonly host: string; readonly port: number; readonly implicitTls: boolean; readonly servername: string | undefined; readonly timeoutMs: number }, signal: AbortSignal): Promise<Socket> {
  return new Promise<Socket>((resolve, reject) => {
    const socket: Socket = target.implicitTls
      ? tlsConnect({ host: target.host, port: target.port, rejectUnauthorized: true, ...(target.servername !== undefined && { servername: target.servername }) })
      : netConnect({ host: target.host, port: target.port });
    const timer = setTimeout(() => fail(Object.assign(new Error('Connection timeout'), { code: 'ETIMEDOUT' })), target.timeoutMs);
    const onAbort = (): void => fail(new Error('aborted'));
    const cleanup = (): void => {
      clearTimeout(timer);
      socket.off(target.implicitTls ? 'secureConnect' : 'connect', onConnect);
      socket.off('error', fail);
    };
    const fail = (error: Error): void => {
      cleanup();
      signal.removeEventListener('abort', onAbort);
      socket.destroy();
      reject(error);
    };
    const onConnect = (): void => {
      cleanup();
      socket.setKeepAlive(true);
      resolve(socket);
    };
    socket.once(target.implicitTls ? 'secureConnect' : 'connect', onConnect);
    socket.once('error', fail);
    // after this, nodemailer owns the socket; the deadline still closes it
    signal.addEventListener('abort', onAbort, { once: true });
    socket.once('close', () => signal.removeEventListener('abort', onAbort));
    if (signal.aborted) onAbort();
  }).then((socket) => {
    const close = (): void => void socket.destroy();
    signal.addEventListener('abort', close, { once: true });
    socket.once('close', () => signal.removeEventListener('abort', close));
    if (signal.aborted) close();
    return socket;
  });
}

export class SmtpMailSender implements MailSender {
  readonly #secrets: SecretBox;
  readonly #captureDirectory: string | undefined;
  readonly #timeoutMs: number;
  readonly #deadlineMs: number;
  readonly #gate: ExternalCallGate;
  readonly #allowPrivateAddresses: boolean;
  readonly #lookup: (hostname: string) => Promise<readonly { readonly address: string; readonly family: number }[]>;

  constructor(secrets: SecretBox, options: SmtpMailSenderOptions = {}) {
    this.#secrets = secrets;
    this.#captureDirectory = options.captureDirectory;
    this.#timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
    this.#deadlineMs = options.deadlineMs ?? SEND_DEADLINE_MS;
    this.#gate = options.gate ?? externalCalls;
    this.#allowPrivateAddresses = options.allowPrivateAddresses === true;
    this.#lookup = options.lookup ?? ((hostname) => dnsLookup(hostname, { all: true }));
  }

  async send(message: MailMessage): Promise<{ messageId: string }> {
    const content = {
      messageId: message.messageId,
      from: { name: message.from.name, address: message.from.address },
      ...(message.replyTo !== null && { replyTo: message.replyTo }),
      to: [...message.to],
      cc: [...message.cc],
      bcc: [...message.bcc],
      subject: message.subject,
      text: message.text,
      attachments: message.attachments.map((attachment) => ({ filename: attachment.filename, contentType: attachment.contentType, content: Buffer.from(attachment.content) })),
    };
    if (this.#captureDirectory !== undefined) {
      // The capture file is the raw message, with its Bcc header (a real server does not get that header).
      const transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
      const info = await transport.sendMail(content);
      await mkdir(this.#captureDirectory, { recursive: true });
      await writeFile(join(this.#captureDirectory, `${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}.eml`), info.message);
      return { messageId: message.messageId };
    }
    try {
      return await this.#gate.run(this.#deadlineMs, (signal) => this.#sendOverSmtp(message, content, signal));
    } catch (error) {
      if (error instanceof ExternalCallError) {
        throw new Error(error.code === 'busy' ? 'Other e-mails are being sent at the moment. Try again in a moment.' : 'The mail server took too long to answer. Nothing was recorded; check the mailbox before sending again, the message may have gone out.');
      }
      throw error;
    }
  }

  async #sendOverSmtp(message: MailMessage, content: object, signal: AbortSignal): Promise<{ messageId: string }> {
    const { connection } = message;
    const bareHost = validateSmtpTarget(connection.host, connection.port);
    const isLiteral = isIP(bareHost) !== 0;
    let connectHost = bareHost;
    if (isLiteral) {
      if (!this.#allowPrivateAddresses && isBlockedSmtpIp(bareHost)) {
        throw new Error('The configured mail server address is not allowed.');
      }
    } else {
      const lower = bareHost.toLowerCase();
      if (!this.#allowPrivateAddresses && (lower === 'localhost' || lower.endsWith('.localhost'))) {
        throw new Error('The configured mail server address is not allowed.');
      }
      let resolved: readonly { readonly address: string; readonly family: number }[];
      try {
        resolved = await this.#lookup(bareHost);
      } catch {
        throw new Error('The mail server host could not be resolved.');
      }
      if (resolved.length === 0) throw new Error('The mail server host could not be resolved.');
      if (!this.#allowPrivateAddresses && resolved.some((entry) => isBlockedSmtpIp(entry.address))) {
        throw new Error('The configured mail server address is not allowed.');
      }
      connectHost = (resolved[0] as { readonly address: string }).address;
    }

    const password = connection.passwordSealed === null ? undefined : this.#secrets.open(connection.passwordSealed, mailSettingsAad(message.organizationId)).toString('utf8');
    const implicitTls = connection.security === 'tls';
    const servername = isLiteral ? undefined : bareHost;
    // The connection is opened here, not by nodemailer, so that the deadline can close it.
    let socket: Socket;
    try {
      socket = await openSocket({ host: connectHost, port: connection.port, implicitTls, servername, timeoutMs: this.#timeoutMs }, signal);
    } catch (error) {
      throw sanitizeSmtpError(error);
    }
    const transport = nodemailer.createTransport({
      host: connectHost,
      port: connection.port,
      secure: implicitTls,
      requireTLS: connection.security === 'starttls',
      ignoreTLS: connection.security === 'none',
      ...(servername !== undefined && { servername }),
      tls: { rejectUnauthorized: true, ...(servername !== undefined && { servername }) },
      ...(connection.username !== null && password !== undefined && { auth: { user: connection.username, pass: password } }),
      connectionTimeout: this.#timeoutMs,
      greetingTimeout: this.#timeoutMs,
      socketTimeout: this.#timeoutMs,
      dnsTimeout: this.#timeoutMs,
      getSocket: (_options: unknown, callback: (error: Error | null, socketOptions: { connection: Socket; secured: boolean }) => void) => callback(null, { connection: socket, secured: implicitTls }),
    } as nodemailer.TransportOptions);
    try {
      const info = await transport.sendMail(content);
      return { messageId: info.messageId };
    } catch (error) {
      throw sanitizeSmtpError(error);
    } finally {
      transport.close();
      socket.destroy();
    }
  }
}

/** The mail ports of this installation: SMTP (or the capture directory) and the sealer for the password. */
export function createMail(secrets: SecretBox, options: SmtpMailSenderOptions = {}): MailCommandOptions {
  return { sender: new SmtpMailSender(secrets, options), sealer: new SecretBoxMailSealer(secrets) };
}
