/**
 * Expected business errors: a rule refused a command. Carries a stable `code`
 * that callers (an agent, a UI) can react to, and a message written for a
 * human. Handlers and repositories throw it; `CommandExecutor` rolls the unit
 * of work back and turns it into a `rejected` result with reason
 * `domain_error`. Anything that is not a `DomainError` is a bug or an outage:
 * it propagates, and adapters must not show its message to a caller.
 *
 * The message must never contain internals (SQL, stack, connection details).
 */
export class DomainError<Code extends string = string> extends Error {
  readonly code: Code;

  constructor(code: Code, message: string) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
  }
}
