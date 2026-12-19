/** A fake OpenAI-compatible server on a loopback port for tests. Records every request (with its headers); answers as scripted. */
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/** A scripted answer. Without `text` and `json` a 200 carries a chat completion with `content`. */
export interface MockReply {
  readonly status?: number;
  readonly headers?: Record<string, string>;
  /** Plain body (an error text). */
  readonly text?: string;
  /** JSON body. */
  readonly json?: unknown;
  /** The model's answer (a chat completion is built around it). */
  readonly content?: string | null;
  readonly finishReason?: string;
  readonly usage?: Record<string, unknown>;
}

export interface MockOpenAiOptions {
  /** Ids in `GET /models`, or an answer. Default: one model, `vision-test`. */
  models?: readonly string[] | MockReply;
  /** Replies to `POST /chat/completions` in order; the last one repeats. A function answers by itself. */
  chat?: MockReply | readonly MockReply[] | ((body: Record<string, any>, res: ServerResponse, request: MockRequest) => void);
}

export interface MockRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: Record<string, any> | undefined;
}

export interface MockOpenAi {
  /** `http://127.0.0.1:<port>/v1` */
  readonly url: string;
  readonly requests: MockRequest[];
  close(): Promise<void>;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

const completion = (reply: MockReply): unknown => ({
  id: 'chatcmpl-mock',
  object: 'chat.completion',
  choices: [{ index: 0, message: { role: 'assistant', content: reply.content === undefined ? '{}' : reply.content }, finish_reason: reply.finishReason ?? 'stop' }],
  usage: reply.usage ?? { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
});

function send(res: ServerResponse, reply: MockReply): void {
  const status = reply.status ?? 200;
  if (reply.text !== undefined) {
    res.writeHead(status, { 'Content-Type': 'text/plain', ...reply.headers });
    return void res.end(reply.text);
  }
  res.writeHead(status, { 'Content-Type': 'application/json', ...reply.headers });
  res.end(JSON.stringify(reply.json !== undefined ? reply.json : completion(reply)));
}

export async function startMockOpenAi(options: MockOpenAiOptions = {}): Promise<MockOpenAi> {
  const requests: MockRequest[] = [];
  let chatCalls = 0;
  const server: Server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const request: MockRequest = { method: req.method ?? '', path: req.url ?? '', headers: req.headers, body: raw === '' ? undefined : (JSON.parse(raw) as Record<string, any>) };
    requests.push(request);
    if (request.method === 'GET' && request.path === '/v1/models') {
      const models = options.models ?? ['vision-test'];
      if (!Array.isArray(models) && !(models instanceof Array)) return send(res, models as MockReply);
      return send(res, { json: { object: 'list', data: (models as readonly string[]).map((id) => ({ id, object: 'model' })) } });
    }
    if (request.method === 'POST' && request.path === '/v1/chat/completions') {
      const chat = options.chat ?? { content: '{}' };
      if (typeof chat === 'function') return chat(request.body ?? {}, res, request);
      const replies = Array.isArray(chat) ? (chat as readonly MockReply[]) : [chat as MockReply];
      return send(res, replies[Math.min(chatCalls++, replies.length - 1)] as MockReply);
    }
    return send(res, { status: 404, json: { error: { message: 'unexpected endpoint' } } });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
