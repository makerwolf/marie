import type { CommandErrorReport } from '@marie/mcp-server';

/**
 * The operator's log entry for an unexpected command error: reference, command, error name and message, stack (and the
 * stacks of its causes). The caller (a person in the browser, an agent) only gets the reference; this is the one place
 * with detail.
 */
export function formatCommandError({ command, ref, error }: CommandErrorReport): string {
  const parts = [`[error] ref ${ref} command ${command}: ${error.name}: ${error.message}`, error.stack ?? '(no stack trace)'];
  let cause: unknown = error.cause;
  for (let depth = 0; cause !== undefined && depth < 3; depth += 1) {
    parts.push(`Caused by: ${cause instanceof Error ? (cause.stack ?? `${cause.name}: ${cause.message}`) : String(cause)}`);
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return parts.join('\n');
}
