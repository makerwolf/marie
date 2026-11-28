/**
 * The real mail transport: SMTP through nodemailer, built per message from the organization's settings (the password is
 * opened with the secret box just for that message). Certificates are verified, every step times out after about 20 seconds.
 *
 * For tests and e2e runs: with a capture directory every message is written there as an `.eml` file and nothing connects
 * anywhere (`MARIE_MAIL_CAPTURE_DIR`).
 */
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { MailCommandOptions, MailMessage, MailPasswordSealer, MailSender } from '@marie/invoicing';
import nodemailer from 'nodemailer';
import type { SecretBox } from './web/secret-box.js';

const TIMEOUT_MS = 20_000;

/** What the password of an organization's mail server is sealed against: moved to another organization it does not open. */
const associatedData = (organizationId: string): string => `mail_settings:${organizationId}`;

export class SecretBoxMailSealer implements MailPasswordSealer {
  readonly #secrets: SecretBox;

  constructor(secrets: SecretBox) {
    this.#secrets = secrets;
  }

  seal(password: string, organizationId: string): Uint8Array {
    return this.#secrets.seal(Buffer.from(password, 'utf8'), associatedData(organizationId));
  }
}

export interface SmtpMailSenderOptions {
  /** Write each message here as an `.eml` file instead of connecting to the mail server. */
  readonly captureDirectory?: string | undefined;
  /** For tests: a different timeout in milliseconds. */
  readonly timeoutMs?: number | undefined;
}

export class SmtpMailSender implements MailSender {
  readonly #secrets: SecretBox;
  readonly #captureDirectory: string | undefined;
  readonly #timeoutMs: number;

  constructor(secrets: SecretBox, options: SmtpMailSenderOptions = {}) {
    this.#secrets = secrets;
    this.#captureDirectory = options.captureDirectory;
    this.#timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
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
    const { connection } = message;
    const password = connection.passwordSealed === null ? undefined : this.#secrets.open(connection.passwordSealed, associatedData(message.organizationId)).toString('utf8');
    const transport = nodemailer.createTransport({
      host: connection.host,
      port: connection.port,
      secure: connection.security === 'tls',
      requireTLS: connection.security === 'starttls',
      ignoreTLS: connection.security === 'none',
      tls: { rejectUnauthorized: true },
      ...(connection.username !== null && password !== undefined && { auth: { user: connection.username, pass: password } }),
      connectionTimeout: this.#timeoutMs,
      greetingTimeout: this.#timeoutMs,
      socketTimeout: this.#timeoutMs,
      dnsTimeout: this.#timeoutMs,
    });
    try {
      const info = await transport.sendMail(content);
      return { messageId: info.messageId };
    } finally {
      transport.close();
    }
  }
}

/** The mail ports of this installation: SMTP (or the capture directory) and the sealer for the password. */
export function createMail(secrets: SecretBox, options: SmtpMailSenderOptions = {}): MailCommandOptions {
  return { sender: new SmtpMailSender(secrets, options), sealer: new SecretBoxMailSealer(secrets) };
}
