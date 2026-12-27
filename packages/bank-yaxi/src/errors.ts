/** Maps what the YAXI client throws to a failure reason of the bank connection port. Matches by class name, so no import of the library. */
import type { BankConnectionFailure } from '@marie/bank';
import { ResultVerificationError } from './ticket.js';

export interface ClassifiedFailure {
  reason: BankConnectionFailure;
  /** The `userMessage` of the exception (text of the bank or provider for the person), else null. */
  message: string | null;
}

const MAX_MESSAGE = 300;

function userMessage(error: unknown): string | null {
  const value = (error as { userMessage?: unknown } | null)?.userMessage;
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim();
  return text === '' ? null : text.slice(0, MAX_MESSAGE);
}

/** The kind of an error for the log: the class name and its fixed code. Never a message, which may quote the bank or what was sent. */
export function describeError(error: unknown): { error: string; code: string | null } {
  const name = (error as { constructor?: { name?: unknown } } | null)?.constructor?.name;
  const code = (error as { code?: unknown } | null)?.code;
  return {
    error: typeof name === 'string' && /^\w{1,60}$/u.test(name) ? name : 'unknown',
    code: typeof code === 'string' && /^\w{1,60}$/u.test(code) ? code : null,
  };
}

export function classifyError(error: unknown): ClassifiedFailure {
  if (error instanceof ResultVerificationError) return { reason: 'provider_error', message: null };
  const name = (error as { constructor?: { name?: unknown } } | null)?.constructor?.name;
  const message = userMessage(error);
  switch (name) {
    case 'CanceledException':
      return { reason: 'canceled', message };
    // The consent ended or the bank wants the person again; a blocked service asks for an action in the online banking.
    case 'UnauthorizedException':
    case 'InterruptErrorException':
    case 'InvalidCredentialsException':
    case 'ServiceBlockedException':
      return { reason: 'needs_person', message };
    case 'AccessExceededException':
      return { reason: 'limit_reached', message };
    case 'PeriodOutOfBoundsException':
      return { reason: 'period_out_of_bounds', message };
    case 'UnsupportedProductException':
      return { reason: 'unsupported_bank', message };
    default:
      return { reason: 'provider_error', message };
  }
}
