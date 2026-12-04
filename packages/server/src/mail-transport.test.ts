/**
 * The nodemailer adapter against a tiny SMTP server in this process (plain, on 127.0.0.1) and against the capture directory.
 * No network beyond the loopback.
 */
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MailMessage } from '@marie/invoicing';
import { afterEach, describe, expect, it } from 'vitest';
import { ExternalCallGate } from './external-calls.js';
import { createMail, SecretBoxMailSealer, SmtpMailSender, isBlockedSmtpIp } from './mail.js';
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
    const sender = new SmtpMailSender(secrets, { timeoutMs: 5000, allowPrivateAddresses: true });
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

  it('sanitizes server rejections and non-SMTP banners without leaking raw server text or addresses', async () => {
    stub = await smtpStub({ refuse: '550 5.1.1 No such mailbox here (internal-host-10.0.0.5)' });
    const sender = new SmtpMailSender(secrets, { timeoutMs: 5000, allowPrivateAddresses: true });
    const err = await sender.send(message(stub.port)).catch((error: unknown) => error);
    expect(err).toBeInstanceOf(Error);
    const errMsg = (err as Error).message;
    expect(errMsg).toBe('The mail server rejected the message (SMTP 550).');
    expect(errMsg).not.toContain('No such mailbox');
    expect(errMsg).not.toContain('10.0.0.5');

    // Non-SMTP banner (e.g. an SSH service on an internal port) must not leak banner bytes either.
    const bannerServer = createServer((socket) => {
      socket.end('SSH-2.0-OpenSSH_9.6\r\n');
    });
    await new Promise<void>((resolve) => bannerServer.listen(0, '127.0.0.1', resolve));
    const bannerPort = (bannerServer.address() as { port: number }).port;
    try {
      const bannerErr = await sender.send(message(bannerPort)).catch((error: unknown) => error);
      expect(bannerErr).toBeInstanceOf(Error);
      const bannerMsg = (bannerErr as Error).message;
      expect(bannerMsg).not.toContain('SSH-2.0');
      expect(bannerMsg).not.toContain('OpenSSH');
      expect(bannerMsg).not.toContain('127.0.0.1');
    } finally {
      await new Promise<void>((resolve) => bannerServer.close(() => resolve()));
    }
  });

  it('fails when the sealed password belongs to another organization', async () => {
    stub = await smtpStub();
    const sender = new SmtpMailSender(secrets, { timeoutMs: 5000, allowPrivateAddresses: true });
    await expect(sender.send(message(stub.port, { organizationId: '00000000-0000-7000-8000-000000000002' }))).rejects.toThrow(/does not open/u);
    expect(stub.received).toEqual([]);
  });

  it('blocks loopback, private, link-local, metadata, and dual-homed SSRF targets by default', async () => {
    for (const blocked of [
      '127.0.0.1',
      '127.0.0.2',
      '10.0.0.1',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      '::',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:7f00:1',
    ]) {
      expect(isBlockedSmtpIp(blocked), blocked).toBe(true);
    }
    expect(isBlockedSmtpIp('93.184.216.34')).toBe(false);
    expect(isBlockedSmtpIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);

    const sender = new SmtpMailSender(secrets, { timeoutMs: 500 });
    for (const host of ['127.0.0.1', 'localhost', 'sub.localhost', '::1', '[::1]', '10.1.2.3', '169.254.169.254', '192.168.0.1', 'fe80::1']) {
      await expect(sender.send(message(25, { connection: { host, port: 25, security: 'tls', username: null, passwordSealed: null } })), host).rejects.toThrow(/not allowed/u);
    }
    await expect(sender.send(message(0))).rejects.toThrow(/port is invalid/u);
    await expect(sender.send(message(25, { connection: { host: 'bad host/path', port: 25, security: 'tls', username: null, passwordSealed: null } }))).rejects.toThrow(/host is invalid/u);

    // Hostname resolving to a private/metadata IP (even alongside a public IP) is blocked.
    const dnsSender = new SmtpMailSender(secrets, {
      timeoutMs: 500,
      lookup: async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '169.254.169.254', family: 4 },
      ],
    });
    await expect(dnsSender.send(message(587, { connection: { host: 'smtp.rebind.example', port: 587, security: 'starttls', username: null, passwordSealed: null } }))).rejects.toThrow(/not allowed/u);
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

  it('createMail blocks private targets by default and allows them when opted in', async () => {
    stub = await smtpStub();

    const blocked = createMail(secrets, { timeoutMs: 1000 });
    await expect(blocked.sender.send(message(stub.port))).rejects.toThrow(/not allowed/u);
    await expect(blocked.sender.send(message(25, { connection: { host: '100.64.0.1', port: 25, security: 'starttls', username: null, passwordSealed: null } }))).rejects.toThrow(/not allowed/u);

    const allowed = createMail(secrets, { timeoutMs: 5000, allowPrivateAddresses: true });
    await allowed.sender.send(message(stub.port));
    expect(stub.received).toHaveLength(1);
  });

  describe('the overall deadline and the cap', () => {
    /** A server that takes the connection and then says nothing (`trickle`: one byte of a greeting every 30 ms, never a full line). */
    async function slowServer(trickle: boolean): Promise<{ server: Server; port: number; sockets: Socket[] }> {
      const sockets: Socket[] = [];
      const server = createServer((socket) => {
        sockets.push(socket);
        socket.on('error', () => undefined);
        if (trickle) {
          const timer = setInterval(() => socket.write('2'), 30);
          socket.on('close', () => clearInterval(timer));
        }
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      return { server, port: (server.address() as { port: number }).port, sockets };
    }
    const closed = (socket: Socket): Promise<void> => (socket.destroyed ? Promise.resolve() : new Promise<void>((resolve) => socket.once('close', () => resolve())));
    const stop = async (slow: Awaited<ReturnType<typeof slowServer>>): Promise<void> => {
      slow.sockets.forEach((socket) => socket.destroy());
      await new Promise<void>((resolve) => slow.server.close(() => resolve()));
    };

    it.each([false, true])('cuts a server that stays silent or trickles (trickle: %s) at the deadline and closes the socket', async (trickle) => {
      const slow = await slowServer(trickle);
      try {
        // the per-phase timeouts are long, so only the overall deadline can end it
        const sender = new SmtpMailSender(secrets, { timeoutMs: 30_000, deadlineMs: 300, allowPrivateAddresses: true, gate: new ExternalCallGate(3) });
        const started = Date.now();
        const err = await sender.send(message(slow.port)).catch((error: unknown) => error);
        expect((err as Error).message).toMatch(/took too long/u);
        expect(Date.now() - started).toBeLessThan(3000);
        await Promise.race([Promise.all(slow.sockets.map(closed)), new Promise((resolve) => setTimeout(resolve, 2000))]);
        expect(slow.sockets).toHaveLength(1);
        expect(slow.sockets.every((socket) => socket.destroyed)).toBe(true); // the server side saw the connection end
      } finally {
        await stop(slow);
      }
    });

    it('refuses a fourth send at once while three are running, and frees the slots at the deadline', async () => {
      const slow = await slowServer(false);
      try {
        const gate = new ExternalCallGate(3);
        const sender = new SmtpMailSender(secrets, { timeoutMs: 30_000, deadlineMs: 800, allowPrivateAddresses: true, gate });
        const running = [1, 2, 3].map(() => sender.send(message(slow.port)).catch((error: unknown) => error));
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(gate.active).toBe(3);
        const started = Date.now();
        const fourth = await sender.send(message(slow.port)).catch((error: unknown) => error);
        expect((fourth as Error).message).toMatch(/Other e-mails are being sent/u);
        expect(Date.now() - started).toBeLessThan(200);
        const results = await Promise.all(running);
        results.forEach((result) => expect((result as Error).message).toMatch(/took too long/u));
        expect(gate.active).toBe(0);
        stub = await smtpStub();
        expect(await sender.send(message(stub.port))).toEqual({ messageId: '<abc-123@muster.example>' });
      } finally {
        await stop(slow);
      }
    });
  });
});
