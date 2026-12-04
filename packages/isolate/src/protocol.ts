/** What the parent sends to the child: one task. */
export interface TaskMessage {
  readonly task: string;
  readonly payload: unknown;
  readonly maxResultBytes: number;
}

/** What the child answers: the result serialised with `v8.serialize` (so its size is known before it travels), or a failure. */
export type ReplyMessage =
  | { readonly ok: true; readonly data: Uint8Array }
  | { readonly ok: false; readonly code: 'result_too_large' | 'task_failed'; readonly message: string };
