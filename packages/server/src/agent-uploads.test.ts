/**
 * `receipt.request_upload` and `receipt.cancel_upload` over in-memory stores (ADR-0073). The route, the database and the real `curl` are in
 * web/agent-uploads.db.test.ts.
 */
import type { Actor } from '@marie/core';
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { describe, expect, it } from 'vitest';
import { agentUploadKeyHash } from './agent-uploads.js';
import { context, run, setup, type Env } from './invoicing-setup.js';

const uploader: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes: new Set(['receipts:write']) };
const other: Actor = { ...uploader, grantId: 'g2' };
const NOW = '2026-05-20T10:00:00Z';

const request = async (env: Env, files: unknown[], actor = uploader, now = NOW) => {
  const result = await env.executor.execute('receipt.request_upload', { files }, context(actor, 'mcp', now));
  if (result.status !== 'executed') throw new Error(JSON.stringify(result));
  return result.output as Record<string, any>;
};
const attempt = (env: Env, input: unknown, actor = uploader, channel: 'mcp' | 'ui' | 'api' = 'mcp') => env.executor.execute('receipt.request_upload', input, context(actor, channel, NOW));

describe('receipt.request_upload', () => {
  it('answers a key, one address per file, the end and an example without the file name', async () => {
    const env = setup();
    const out = await request(env, [{ fileName: '$(touch x) "Jänner" [1].pdf', direction: 'expense' }, { fileName: 'payout.pdf', direction: 'income' }]);
    expect(out['key']).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(out['expiresAt']).toBe('2026-05-20T10:15:00.000Z');
    expect(out['files']).toEqual([
      { number: 1, fileName: '$(touch x) "Jänner" [1].pdf', url: 'https://marie.test/api/agent-uploads/1' },
      { number: 2, fileName: 'payout.pdf', url: 'https://marie.test/api/agent-uploads/2' },
    ]);
    expect(out['example']).toBe(`curl -sS -g -T '/path/to/file' -H 'Authorization: Bearer ${out['key']}' -H 'X-Marie-Request: 1' 'https://marie.test/api/agent-uploads/1'`);
    const stored = env.agentUploads.uploads.get(out['uploadId']);
    expect(Buffer.from(stored?.keyHash as Uint8Array)).toEqual(agentUploadKeyHash(out['key']));
    const log = JSON.stringify(env.audit.events(context(uploader).organizationId));
    expect(log).toContain('payout.pdf');
    expect(log).not.toContain(out['key']);
    expect(log).not.toContain('curl');
  });

  it('is for agents on MCP with receipts:write only', async () => {
    const env = setup();
    const input = { files: [{ fileName: 'a.pdf', direction: 'expense' }] };
    for (const result of [await attempt(env, input, uploader, 'ui'), await attempt(env, input, { type: 'user', id: 'u1', scopes: uploader.scopes }), await attempt(env, input, { ...uploader, scopes: new Set(['receipts:read']) })]) {
      expect(result).toMatchObject({ status: 'rejected', reason: 'forbidden' });
    }
  });

  it('refuses a bad entry at once and stores nothing', async () => {
    const env = setup();
    const unknown = '00000000-0000-7000-8000-00000000dead';
    for (const [files, expected] of [
      [[], { reason: 'invalid_input' }],
      [Array.from({ length: 51 }, () => ({ fileName: 'a.pdf', direction: 'expense' })), { reason: 'invalid_input' }],
      [[{ fileName: 'a.pdf' }], { reason: 'invalid_input' }],
      [[{ fileName: 'a.pdf', direction: 'expense', receiptId: unknown }], { reason: 'invalid_input' }],
      [[{ fileName: 'a.pdf', receiptId: unknown, direction: 'expense', contentBase64: 'eA==' }], { reason: 'invalid_input' }],
      [[{ fileName: 'a.pdf', direction: 'income', kind: 'invoice' }], { code: 'kind_not_for_direction' }],
      [[{ fileName: 'a.pdf', receiptId: unknown }], { code: 'not_found' }],
    ] as const) {
      expect(await attempt(env, { files })).toMatchObject({ status: 'rejected', ...expected });
    }
    expect(env.agentUploads.uploads.size).toBe(0);
  });

  it('takes a further file of a receipt that may still change', async () => {
    const env = setup();
    const captured = (await run(env, 'receipt.capture', { fileName: 'a.pdf', contentBase64: encodeBase64(samplePdf('a')) })) as { receipt: { id: string } };
    const receiptId = captured.receipt.id;
    expect((await request(env, [{ fileName: 'b.pdf', receiptId, role: 'attachment' }]))['files']).toHaveLength(1);
    expect(await attempt(env, { files: Array.from({ length: 20 }, () => ({ fileName: 'b.pdf', receiptId })) })).toMatchObject({ code: 'too_many_files' });
    await run(env, 'receipt.reject', { id: receiptId, reason: 'not ours' });
    expect(await attempt(env, { files: [{ fileName: 'b.pdf', receiptId }] })).toMatchObject({ status: 'rejected', reason: 'domain_error' });
  });

  it('allows ten open uploads per grant; an ended or cancelled one makes room', async () => {
    const env = setup();
    const files = [{ fileName: 'a.pdf', direction: 'expense' }];
    const first = await request(env, files);
    for (let index = 1; index < 10; index += 1) await request(env, files);
    expect(await attempt(env, { files })).toMatchObject({ status: 'rejected', code: 'too_many_uploads' });
    await request(env, files, other);
    await env.executor.execute('receipt.cancel_upload', { uploadId: first['uploadId'] }, context(uploader, 'mcp', NOW));
    await request(env, files);
    await request(env, files, uploader, '2026-05-20T10:16:00Z');
  });

  it('is cancelled by the grant that asked, not by another', async () => {
    const env = setup();
    const { uploadId } = await request(env, [{ fileName: 'a.pdf', direction: 'expense' }]);
    const cancel = (actor: Actor) => env.executor.execute('receipt.cancel_upload', { uploadId }, context(actor, 'mcp', NOW));
    expect(await cancel(other)).toMatchObject({ status: 'rejected', code: 'unknown_upload' });
    expect(env.agentUploads.uploads.get(uploadId)?.cancelledAt).toBeNull();
    expect(await cancel(uploader)).toMatchObject({ status: 'executed' });
    expect(env.agentUploads.uploads.get(uploadId)?.cancelledAt).not.toBeNull();
  });
});
