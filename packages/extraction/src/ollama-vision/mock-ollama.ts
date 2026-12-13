/** A fake Ollama on a loopback port for tests. Records every request; answers what the test configures. */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockOptions {
  version?: string;
  tags?: Record<string, unknown>[];
  show?: Record<string, unknown> | 404;
  /** Content of the streamed chat answer, or a function for full control. */
  chat?: string | ((body: Record<string, unknown>, res: ServerResponse) => void);
  /** What the text-only chat call (no image in any message: the assigning step) answers; falls back to `chat` when absent. */
  assign?: MockOptions['chat'];
  doneReason?: string;
}

export interface MockOllama {
  readonly url: string;
  readonly requests: { method: string; path: string; body: Record<string, unknown> | undefined }[];
  close(): Promise<void>;
}

export const VISION_MODEL = {
  tags: [{ name: 'vision-test:8b', model: 'vision-test:8b', digest: 'sha256:abc123' }],
  show: { capabilities: ['completion', 'vision'] },
};

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

export async function startMockOllama(options: MockOptions = {}): Promise<MockOllama> {
  const requests: MockOllama['requests'] = [];
  const server: Server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const body = raw === '' ? undefined : (JSON.parse(raw) as Record<string, unknown>);
    requests.push({ method: req.method ?? '', path: req.url ?? '', body });
    const json = (status: number, value: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    switch (req.url) {
      case '/api/version':
        return json(200, { version: options.version ?? '0.0.0-mock' });
      case '/api/tags':
        return json(200, { models: options.tags ?? VISION_MODEL.tags });
      case '/api/show':
        return options.show === 404 ? json(404, { error: 'model not found' }) : json(200, options.show ?? VISION_MODEL.show);
      case '/api/chat': {
        const messages = Array.isArray(body?.['messages']) ? (body['messages'] as { images?: unknown }[]) : [];
        const textOnly = messages.length > 0 && messages.every((message) => message.images === undefined);
        const chat = (textOnly ? options.assign : undefined) ?? options.chat ?? '{}';
        if (typeof chat === 'function') return chat(body ?? {}, res);
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        const half = Math.floor(chat.length / 2);
        res.write(JSON.stringify({ message: { role: 'assistant', content: chat.slice(0, half) }, done: false }) + '\n');
        res.write(JSON.stringify({ message: { role: 'assistant', content: chat.slice(half) }, done: true, done_reason: options.doneReason ?? 'stop', prompt_eval_count: 10, eval_count: 20, total_duration: 1 }) + '\n');
        return res.end();
      }
      default:
        // pull / create / delete must never be reached
        return json(404, { error: 'unexpected endpoint' });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
