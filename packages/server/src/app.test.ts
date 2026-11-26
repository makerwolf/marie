import { describe, expect, it } from 'vitest';
import { formatCommandError } from './app.js';

describe('formatCommandError', () => {
  it('puts reference, command, error name, message and stack into the operator log entry', () => {
    const error = new TypeError('relation "filing" does not exist', { cause: new Error('connection reset') });
    const line = formatCommandError({ command: 'vat_return.compute', ref: '7f3a9c21', error });
    expect(line).toContain('[error] ref 7f3a9c21 command vat_return.compute: TypeError: relation "filing" does not exist');
    expect(line).toMatch(/\n\s+at /);
    expect(line).toContain('Caused by: Error: connection reset');
  });

  it('copes with an error without a stack', () => {
    const error = new Error('x');
    delete error.stack;
    expect(formatCommandError({ command: 'a.b', ref: '00000000', error })).toContain('(no stack trace)');
  });
});
