/**
 * Sending issued documents by e-mail: the settings of an organization's outgoing mail server, the record of what was
 * sent, and the port the commands send through. The real transport is an adapter of the composition root; nothing here
 * knows SMTP, a driver or a country.
 */
import { storeKey } from '@marie/core';
import type { ActorRef } from './repository.js';

export const MAIL_SECURITY = ['tls', 'starttls', 'none'] as const;
export type MailSecurity = (typeof MAIL_SECURITY)[number];

/** Hosts for which `none` (no encryption) is allowed: a mail server on this machine, for development. */
export const LOCAL_MAIL_HOSTS: readonly string[] = ['localhost', '127.0.0.1'];

export interface MailSettingsFields {
  readonly host: string;
  readonly port: number;
  readonly security: MailSecurity;
  readonly username: string | null;
  readonly fromName: string;
  readonly fromAddress: string;
  readonly replyTo: string | null;
  readonly bccSelf: boolean;
}

/** What is stored: the password only sealed (never plain), opened by the transport adapter. */
export interface MailSettingsRecord extends MailSettingsFields {
  readonly passwordSealed: Uint8Array | null;
  readonly updatedAt: string;
}

export interface MailSettingsRepository {
  /** The one current row of the organization; undefined until it was set. */
  current(): Promise<MailSettingsRecord | undefined>;
  /** Replaces the row. `passwordSealed`: the sealed password to store, or null for none. */
  save(fields: MailSettingsFields, passwordSealed: Uint8Array | null): Promise<MailSettingsRecord>;
}

export const MAIL_SETTINGS_STORE = storeKey<MailSettingsRepository>('mail-settings');

/** Seals the password of the mail server for storage; the associated data names the organization. */
export interface MailPasswordSealer {
  seal(password: string, organizationId: string): Uint8Array;
}

export interface MailMessage {
  readonly organizationId: string;
  /** The server to send through; the adapter opens `passwordSealed`. */
  readonly connection: Pick<MailSettingsRecord, 'host' | 'port' | 'security' | 'username' | 'passwordSealed'>;
  /** The Message-ID, chosen by the caller so it can be recorded before the message goes out. */
  readonly messageId: string;
  readonly from: { readonly name: string; readonly address: string };
  readonly replyTo: string | null;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly subject: string;
  /** Plain text, UTF-8. */
  readonly text: string;
  readonly attachments: ReadonlyArray<{ readonly filename: string; readonly contentType: string; readonly content: Uint8Array }>;
}

/** Hands a message to a mail server. Rejects with an `Error` whose message is the server's answer. */
export interface MailSender {
  send(message: MailMessage): Promise<{ readonly messageId: string }>;
}

export interface MailCommandOptions {
  readonly sender: MailSender;
  readonly sealer: MailPasswordSealer;
}

/** A sender and sealer for a composition that has no mail: every use fails clearly. */
export const noMail: MailCommandOptions = {
  sender: { send: async () => Promise.reject(new Error('No mail transport is configured in this installation.')) },
  sealer: {
    seal: () => {
      throw new Error('No mail transport is configured in this installation.');
    },
  },
};

/** One e-mail sent with an issued document: append-only. */
export interface DocumentDeliveryRecord {
  readonly id: string;
  readonly documentId: string;
  readonly revision: number;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly subject: string;
  readonly body: string;
  readonly attachmentFileId: string;
  readonly messageId: string;
  readonly sentAt: string;
  readonly sentBy: ActorRef;
}

export type NewDocumentDelivery = Omit<DocumentDeliveryRecord, 'id' | 'sentAt' | 'sentBy'>;
