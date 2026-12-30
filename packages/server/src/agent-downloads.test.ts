/**
 * `receipt.request_download` and `receipt.cancel_download` over in-memory stores (ADR-0073, slice 3). The route, the database and the real
 * `curl` are in web/agent-downloads.db.test.ts.
 */
import type { Actor } from '@marie/core';
import { encodeBase64, sha256Hex } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { describe, expect, it } from 'vitest';
import { agentUploadKeyHash } from './agent-uploads.js';
import { context, run, setup, type Env } from './invoicing-setup.js';

const reader: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes: new Set(['files:read']) };
const other: Actor = { ...reader, grantId: 'g2' };
const NOW = '2026-05-20T10:00:00Z';
const UNKNOWN = '00000000-0000-7000-8000-00000000dead';

const attempt = (env: Env, input: unknown, actor = reader, channel: 'mcp' | 'ui' | 'api' = 'mcp', now = NOW) =>
  env.executor.execute('receipt.request_download', input, context(actor, channel, now));
const request = async (env: Env, receipts: unknown[], actor = reader, now = NOW) => {
  const result = await attempt(env, { receipts }, actor, 'mcp', now);
  if (result.status !== 'executed') throw new Error(JSON.stringify(result));
  return result.output as Record<string, any>;
};
const capture = async (env: Env, seed: string, fileName = `${seed}.pdf`): Promise<string> =>
  ((await run(env, 'receipt.capture', { fileName, contentBase64: encodeBase64(samplePdf(seed)) })) as { receipt: { id: string } }).receipt.id;

describe('receipt.request_download', () => {
  it('answers a key, one address per file of the receipt, the end and an example without the file name', async () => {
    const env = setup();
    const receiptId = await capture(env, 'one', '$(touch x) "Jänner" [1].pdf');
    await run(env, 'receipt.attach_file', { receiptId, file: { fileName: 'two.pdf', contentBase64: encodeBase64(samplePdf('two')) }, role: 'attachment' });
    const out = await request(env, [{ receiptId }]);
    expect(out['key']).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(out['expiresAt']).toBe('2026-05-20T10:15:00.000Z');
    expect(out['files']).toMatchObject([
      { number: 1, receiptId, fileName: '$(touch x) "Jänner" [1].pdf', mimeType: 'application/pdf', sha256: sha256Hex(samplePdf('one')), size: samplePdf('one').length, role: 'page', pageFrom: null, pageTo: null, url: 'https://marie.test/api/agent-downloads/1' },
      { number: 2, receiptId, fileName: 'two.pdf', role: 'attachment', url: 'https://marie.test/api/agent-downloads/2' },
    ]);
    expect(out['example']).toBe(`curl -sS -f -o '/path/to/file' -H 'Authorization: Bearer ${out['key']}' 'https://marie.test/api/agent-downloads/1'`);
    const stored = env.agentDownloads.uploads.get(out['downloadId']);
    expect(Buffer.from(stored?.keyHash as Uint8Array)).toEqual(agentUploadKeyHash(out['key']));
    expect(stored?.files).toEqual(out['files'].map(({ fileId }: { fileId: string }) => ({ receiptId, fileId })));
    // a read: not in the audit log, and the key is nowhere
    const log = JSON.stringify(env.audit.events(context(reader).organizationId));
    expect(log).not.toContain('receipt.request_download');
    expect(log).not.toContain(out['key']);

    // one file only, and a file asked for twice is one download
    const second = out['files'][1].fileId;
    expect((await request(env, [{ receiptId, fileId: second }]))['files']).toMatchObject([{ number: 1, fileId: second }]);
    expect((await request(env, [{ receiptId }, { receiptId, fileId: second }]))['files']).toHaveLength(2);
  });

  it('is for agents on MCP with files:read only', async () => {
    const env = setup();
    const input = { receipts: [{ receiptId: await capture(env, 'a') }] };
    for (const result of [await attempt(env, input, reader, 'ui'), await attempt(env, input, { type: 'user', id: 'u1', scopes: reader.scopes }), await attempt(env, input, { ...reader, scopes: new Set(['receipts:read', 'receipts:write']) })]) {
      expect(result).toMatchObject({ status: 'rejected', reason: 'forbidden' });
    }
  });

  it('refuses what does not exist and too much at once, and stores nothing', async () => {
    const env = setup();
    const receiptId = await capture(env, 'a');
    for (const [receipts, expected] of [
      [[], { reason: 'invalid_input' }],
      [Array.from({ length: 51 }, () => ({ receiptId })), { reason: 'invalid_input' }],
      [[{ receiptId: UNKNOWN }], { code: 'not_found' }],
      [[{ receiptId, fileId: UNKNOWN }], { code: 'file_not_found' }],
      [[{ receiptId }, { receiptId: UNKNOWN }], { code: 'not_found' }],
    ] as const) {
      expect(await attempt(env, { receipts })).toMatchObject({ status: 'rejected', ...expected });
    }
    const many: string[] = [];
    for (let r = 0; r < 3; r += 1) {
      const id = await capture(env, `many-${r}`);
      many.push(id);
      for (let f = 1; f < 20; f += 1) await run(env, 'receipt.attach_file', { receiptId: id, file: { fileName: 'p.pdf', contentBase64: encodeBase64(samplePdf(`many-${r}-${f}`)) } });
    }
    expect(await attempt(env, { receipts: many.map((id) => ({ receiptId: id })) })).toMatchObject({ status: 'rejected', code: 'too_many_files' });
    expect(env.agentDownloads.uploads.size).toBe(0);
  });

  it('allows ten open downloads per grant, and only the grant that asked ends one', async () => {
    const env = setup();
    const receipts = [{ receiptId: await capture(env, 'a') }];
    const first = await request(env, receipts);
    for (let index = 1; index < 10; index += 1) await request(env, receipts);
    expect(await attempt(env, { receipts })).toMatchObject({ status: 'rejected', code: 'too_many_downloads' });
    await request(env, receipts, other);
    const cancel = (actor: Actor) => env.executor.execute('receipt.cancel_download', { downloadId: first['downloadId'] }, context(actor, 'mcp', NOW));
    expect(await cancel(other)).toMatchObject({ status: 'rejected', code: 'unknown_download' });
    expect(await cancel(reader)).toMatchObject({ status: 'executed' });
    await request(env, receipts);
    await request(env, receipts, reader, '2026-05-20T10:16:00Z');
  });
});
