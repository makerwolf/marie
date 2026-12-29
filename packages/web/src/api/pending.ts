/** The endpoints for what agents ask for and how they connect: not commands, so not in the generated client. Shapes as in `packages/server/src/web/api.ts`. */
import { queryOptions } from '@tanstack/react-query';
import { apiRequest } from './client';

export type PendingStatus = 'pending' | 'approved' | 'rejected';

export interface PendingActionView {
  readonly id: string;
  readonly command: string;
  /** What the agent sent, as stored; it cannot change afterwards. */
  readonly input: unknown;
  /** What the command would do, computed by MARIE from the stored input; null when the command has no preview. */
  readonly preview: unknown;
  /** The agent's words on why it asks, for a command without a field of its own for them; null without any, and for actions queued before. */
  readonly reason: string | null;
  /** The person's words on why they declined; only on a rejected action. */
  readonly declineNote: string | null;
  readonly status: PendingStatus;
  readonly requestedAt: string;
  readonly decidedAt: string | null;
  readonly decidedByUserId: string | null;
  readonly channel: string;
  /** `program` and `model` as the agent named them; null when it did not. */
  readonly requestedBy: { readonly type: string; readonly id: string; readonly grantId: string | null; readonly program: string | null; readonly model: string | null };
  /** `draft`: the agent did not ask; the card stands for a draft entry and its id is the entry's. */
  readonly origin: 'request' | 'draft';
  /** Declining also discards the draft of the booking; only said for waiting ones. */
  readonly discardsDraft: boolean;
}

export interface PendingPage {
  readonly pendingActions: readonly PendingActionView[];
  /** Pass as `before` for the next older page of the history; null at the end. */
  readonly nextBefore: string | null;
}

export interface AgentConnection {
  readonly mcpUrl: string;
  readonly issuer: string;
  readonly clientId: string;
}

export interface PendingSearch {
  readonly text: string;
  /** By command; `draft` for a draft nobody asked to post. */
  readonly titles: Readonly<Record<string, string>>;
}

type Decidable = Pick<PendingActionView, 'id' | 'origin'>;
const decisionPath = ({ id, origin }: Decidable): string => `/api/${origin === 'draft' ? 'agent-drafts' : 'pending-actions'}/${encodeURIComponent(id)}`;

export const pendingApi = {
  list: (status: PendingStatus | 'decided', options: { readonly limit?: number; readonly before?: string; readonly signal?: AbortSignal } = {}) => {
    const params = new URLSearchParams({ status });
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    if (options.before !== undefined) params.set('before', options.before);
    return apiRequest<PendingPage>('GET', `/api/pending-actions?${params.toString()}`, undefined, options.signal === undefined ? {} : { signal: options.signal });
  },
  /** Like `list`, but only the actions in which every word occurs; `titles` are the words of the page for the commands. */
  search: (status: 'pending' | 'decided', search: PendingSearch, options: { readonly limit?: number; readonly before?: string; readonly signal?: AbortSignal } = {}) =>
    apiRequest<PendingPage>(
      'POST',
      '/api/pending-actions/search',
      { status, ...search, ...(options.limit !== undefined && { limit: options.limit }), ...(options.before !== undefined && { before: options.before }) },
      options.signal === undefined ? {} : { signal: options.signal },
    ),
  /** Runs the agent's command, or posts its draft, as the signed-in person. Resolves with the command's own output. */
  approve: (action: Decidable) => apiRequest<unknown>('POST', `${decisionPath(action)}/approve`, {}),
  /** The note is for the agent, which can read it; at most 500 characters. */
  decline: (action: Decidable, note?: string) => apiRequest<{ status: 'declined'; pendingActionId: string }>('POST', `${decisionPath(action)}/decline`, note === undefined ? {} : { note }),
};

export const agentConnectionApi = {
  get: (signal?: AbortSignal) => apiRequest<AgentConnection>('GET', '/api/agent-connection', undefined, signal === undefined ? {} : { signal }),
};

/** How often the count of open approvals is asked again while the window is in front (it is also asked when the window gets focus). */
export const PENDING_POLL_MS = 30_000;

export const pendingListQuery = queryOptions({
  queryKey: ['pending-actions', 'pending'] as const,
  queryFn: ({ signal }) => pendingApi.list('pending', { signal }),
  staleTime: 10_000,
  refetchInterval: PENDING_POLL_MS,
  refetchOnWindowFocus: true,
});

/** The open approvals a search finds; read again as often as the whole list. */
export const pendingSearchQuery = (search: PendingSearch) =>
  queryOptions({
    queryKey: ['pending-actions', 'pending', 'search', search] as const,
    queryFn: ({ signal }) => pendingApi.search('pending', search, { signal }),
    staleTime: 10_000,
    refetchInterval: PENDING_POLL_MS,
    refetchOnWindowFocus: true,
  });

export const agentConnectionQuery = queryOptions({
  queryKey: ['agent-connection'] as const,
  queryFn: ({ signal }) => agentConnectionApi.get(signal),
  staleTime: 5 * 60_000,
  retry: false,
});
