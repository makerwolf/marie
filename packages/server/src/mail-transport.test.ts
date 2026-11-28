/**
 * The nodemailer adapter against a tiny SMTP server in this process (plain, on 127.0.0.1) and against the capture directory.
 * No network beyond the loopback.
 */
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MailMessage } from '@marie/invoicing';
import { afterEach, describe, expect, it } from 'vitest';
import { SecretBoxMailSealer, SmtpMailSender } from './mail.js';
import { SecretBox } from './web/secret-box.js';

const ORG = '00000000-0000-7000-8000-000000000001';

interface Received {
  readonly from: string;
  readonly to: string[];
  readonly auth: string | undefined;
  readonly data: string;
}

/** Accepts one message per connection: EHLO, AUTH PLAIN, MAIL FROM, RCPT TO, DATA, QUIT. `refuse` answers the recipient with this line. */
async function smtpStub(options: { refuse?: string } = {}): Promise<{ server: Server; port: number; received: Received[] }> {
  const received: Received[] = [];
  const server = createServer((socket) => {
    let from = '';
    let to: string[] = [];
    let auth: string | undefined;
    let data: string | undefined;
    let buffer = '';
    socket.write('220 stub ESMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1');
      for (;;) {
        if (data !== undefined) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end < 0) return;
          received.push({ from, to, auth, data: buffer.slice(0, end) });
          buffer = buffer.slice(end + 5);
          data = undefined;
          socket.write('250 2.0.0 queued\r\n');
          continue;
        }
        const eol = buffer.indexOf('\r\n');
        if (eol < 0) return;
        const line = buffer.slice(0, eol);
        buffer = buffer.slice(eol + 2);
        const verb = line.slice(0, 4).toUpperCase();
        if (verb === 'EHLO') socket.write('250-stub\r\n250 AUTH PLAIN\r\n');
        else if (verb === 'AUTH') {
          auth = Buffer.from(line.split(' ')[2] ?? '', 'base64').toString('utf8');
          socket.write('235 2.7.0 ok\r\n');
        } else if (verb === 'MAIL') {
          from = /<([^>]*)>/u.exec(line)?.[1] ?? '';
          socket.write('250 ok\r\n');
        } else if (verb === 'RCPT') {
          if (options.refuse !== undefined) socket.write(`${options.refuse}\r\n`);
          else {
            to.push(/<([^>]*)>/u.exec(line)?.[1] ?? '');
            socket.write('250 ok\r\n');
          }
        } else if (verb === 'DATA') {
          data = '';
          socket.write('354 go\r\n');
        } else if (verb === 'QUIT') {
          socket.end('221 bye\r\n');
        } else socket.write('250 ok\r\n');
      }
    });
    socket.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return { server, port: typeof address === 'object' && address !== null ? address.port : 0, received };
}

describe('the SMTP transport', () => {
  const secrets = new SecretBox(randomBytes(32));
  const sealer = new SecretBoxMailSealer(secrets);
  let stub: Awaited<ReturnType<typeof smtpStub>> | undefined;
  let directory: string | undefined;

  afterEach(async () => {
    await new Promise<void>((resolve) => (stub === undefined ? resolve() : stub.server.close(() => resolve())));
    stub = undefined;
    if (directory !== undefined) await rm(directory, { recursive: true, force: true });
    directory = undefined;
  });

  const message = (port: number, extra: Partial<MailMessage> = {}): MailMessage => ({
    organizationId: ORG,
    connection: { host: '127.0.0.1', port, security: 'none', username: 'office@muster.example', passwordSealed: sealer.seal('pässwort', ORG) },
    messageId: '<abc-123@muster.example>',
    from: { name: 'Muster Fotografie', address: 'office@muster.example' },
    replyTo: 'antwort@muster.example',
    to: ['kunde@example.com'],
    cc: ['chef@example.com'],
    bcc: ['office@muster.example'],
    subject: 'Rechnung RE-2026-0001 über 1.200,00 €',
    text: 'Guten Tag,\n\nanbei die Rechnung.\n',
    attachments: [{ filename: 'invoice-RE-2026-0001.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF-1.7 test') }],
    ...extra,
  });

  it('delivers one UTF-8 plain text message with the attachment, to to, cc and bcc, logging in with the opened password', async () => {
    stub = await smtpStub();
    const sender = new SmtpMailSender(secrets, { timeoutMs: 5000 });
    expect(await sender.send(message(stub.port))).toEqual({ messageId: '<abc-123@muster.example>' });
    const [mail] = stub.received;
    expect(mail?.from).toBe('office@muster.example');
    expect(mail?.to).toEqual(['kunde@example.com', 'chef@example.com', 'office@muster.example']);
    expect(mail?.auth).toBe('\0office@muster.example\0pässwort');
    expect(mail?.data).toContain('Message-ID: <abc-123@muster.example>');
    expect(mail?.data).toContain('From: Muster Fotografie <office@muster.example>');
    expect(mail?.data).toContain('Reply-To: antwort@muster.example');
    expect(mail?.data).toContain('Cc: chef@example.com');
    expect(mail?.data).not.toMatch(/^Bcc:/mu);
    expect(mail?.data).toMatch(/Content-Type: text\/plain; charset=utf-8/iu);
    expect(mail?.data).toContain('filename=invoice-RE-2026-0001.pdf');
  });

  it('fails with the server\'s own words when it refuses a recipient', async () => {
    stub = await smtpStub({ refuse: '550 5.1.1 No such mailbox here' });
    const sender = new SmtpMailSender(secrets, { timeoutMs: 5000 });
    await expect(sender.send(message(stub.port))).rejects.toThrow(/550 5\.1\.1 No such mailbox here/u);
  });

  it('fails when the sealed password belongs to another organization', async () => {
    stub = await smtpStub();
    const sender = new SmtpMailSender(secrets, { timeoutMs: 5000 });
    await expect(sender.send(message(stub.port, { organizationId: '00000000-0000-7000-8000-000000000002' }))).rejects.toThrow(/does not open/u);
    expect(stub.received).toEqual([]);
  });

  it('writes an .eml file into the capture directory and connects nowhere', async () => {
    directory = await mkdtemp(join(tmpdir(), 'marie-mail-'));
    const sender = new SmtpMailSender(secrets, { captureDirectory: join(directory, 'nested') });
    // a port nobody listens on: a real connection would fail
    await sender.send(message(1));
    const files = await readdir(join(directory, 'nested'));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/\.eml$/u);
    const eml = await readFile(join(directory, 'nested', files[0] as string), 'utf8');
    expect(eml).toContain('Subject: =?UTF-8?');
    expect(eml).toContain('To: kunde@example.com');
    expect(eml).toContain('Bcc: office@muster.example');
    expect(eml).toContain('invoice-RE-2026-0001.pdf');
    expect(eml).not.toContain('pässwort');
  });
});
