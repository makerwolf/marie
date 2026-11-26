/** TanStack Query on top of `callCommand`: reads are cached by command name and input, writes are mutations. */
import { queryOptions, useMutation, useQuery, useQueryClient, type UseMutationOptions } from '@tanstack/react-query';
import { ApiError, NetworkError } from './errors';
import { authApi, type SessionView } from './auth';
import { callCommand, type CommandInput, type CommandOutput } from './client';
import type { CommandName } from './generated';

export const sessionQuery = queryOptions({
  queryKey: ['session'] as const,
  queryFn: ({ signal }) => authApi.session(signal),
  staleTime: 60_000,
  retry: false,
});

/** Options of a read command. Pass them to `useQuery`, `ensureQueryData` or `prefetchQuery`. */
export function commandQuery<N extends CommandName>(name: N, input: CommandInput<N>, staleTime = 30_000) {
  return queryOptions({
    queryKey: ['command', name, input] as const,
    queryFn: ({ signal }) => callCommand(name, input, { signal }),
    staleTime,
  });
}

export function useCommandQuery<N extends CommandName>(name: N, input: CommandInput<N>, options: { enabled?: boolean; staleTime?: number } = {}) {
  return useQuery({ ...commandQuery(name, input, options.staleTime), enabled: options.enabled ?? true });
}

export function useCommandMutation<N extends CommandName>(name: N, options?: Omit<UseMutationOptions<CommandOutput<N>, Error, CommandInput<N>>, 'mutationFn'>) {
  return useMutation<CommandOutput<N>, Error, CommandInput<N>>({ ...options, mutationFn: (input) => callCommand(name, input) });
}

/** The session view that every screen behind the sign-in can rely on. */
export function useSession(): SessionView {
  const { data } = useQuery(sessionQuery);
  if (data === undefined) throw new Error('useSession is only available behind the sign-in.');
  return data;
}

export function useCan(scope: string): boolean {
  return useSession().scopes.includes(scope);
}

/** Replace the cached session after sign-in, a switch of organization or sign-out. A new organization means new data everywhere. */
export function useSessionUpdater() {
  const client = useQueryClient();
  return {
    set(session: SessionView): void {
      client.removeQueries({ predicate: (query) => query.queryKey[0] !== 'session' });
      client.setQueryData(sessionQuery.queryKey, session);
    },
    clear(): void {
      client.clear();
    },
  };
}

/** Network failures are worth one more try, answers from the server are not. */
export function retryPolicy(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError) return false;
  return error instanceof NetworkError && failureCount < 1;
}
