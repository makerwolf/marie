/**
 * The terminal side of `--fill-account-mapping` (docs/spikes/0017-import-sevdesk-notes.md, "Account mapping"): reads the template,
 * runs the dialogue of `@marie/import-sevdesk` and writes the file after every decided row (a temporary file in the same directory,
 * mode 0600, then a rename, so that a quit or a Ctrl-C loses nothing). The lines of the dialogue hold names of booking accounts and
 * go to the terminal only; what this returns holds counts and codes.
 */
import { randomBytes } from 'node:crypto';
import { chmod, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { accountCombinations, fillAccountMapping, formatAccountMappingProblems, formatFillResult, type ImportPlan, type OpenYearCountry } from '@marie/import-sevdesk';

export interface Terminal {
  /** `null`: the input has ended (end of input or Ctrl-C). */
  readonly ask: (prompt: string) => Promise<string | null>;
  readonly print: (line: string) => void;
  readonly close: () => void;
}

/** The real terminal, or `null` when stdin or stdout is not one. The line reader is made on the first question. */
export function processTerminal(): Terminal | null {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return null;
  let reader: ReturnType<typeof createInterface> | undefined;
  let ended = false;
  let pending: ((answer: string | null) => void) | undefined;
  return {
    ask: (prompt) => {
      if (ended) return Promise.resolve(null);
      return new Promise((resolveAnswer) => {
        pending = resolveAnswer;
        if (reader === undefined) {
          reader = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
          reader.on('close', () => {
            ended = true;
            pending?.(null);
          });
          // Ctrl-C ends the dialogue; every decided row is saved already
          reader.on('SIGINT', () => reader?.close());
        }
        reader.question(prompt, (answer) => {
          pending = undefined;
          resolveAnswer(answer);
        });
      });
    },
    print: (line) => void process.stdout.write(`${line}\n`),
    close: () => {
      ended = true;
      reader?.close();
    },
  };
}

async function writeAtomically(path: string, content: string): Promise<void> {
  const target = resolve(path);
  const temporary = join(dirname(target), `.${basename(target)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(temporary, content, { mode: 0o600, flag: 'wx' });
    await chmod(temporary, 0o600);
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export interface FillAccountMappingFileInput {
  readonly path: string;
  readonly plan: ImportPlan;
  readonly country: OpenYearCountry;
  readonly until: string;
  readonly closedThrough: number | null;
  readonly terminal: Terminal;
}

/** Exit code and one message of counts: 0 everything decided and valid, 3 rows left, 1 refused or failed. */
export async function fillAccountMappingFile(input: FillAccountMappingFileInput): Promise<{ readonly code: number; readonly message: string }> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(input.path, 'utf8'));
  } catch {
    return { code: 1, message: 'Refusing the account mapping: account_mapping_unreadable: 1 (the file cannot be read or is not JSON).' };
  }
  try {
    const result = await fillAccountMapping(raw, accountCombinations(input.plan, input.country), input.country, { until: input.until, closedThroughYear: input.closedThrough }, {
      ask: input.terminal.ask,
      print: input.terminal.print,
      save: (file) => writeAtomically(input.path, `${JSON.stringify(file, null, 2)}\n`),
    });
    if (result.status === 'refused') return { code: 1, message: `Refusing the account mapping (${formatAccountMappingProblems(result.problems)}). Nothing was changed; fix the file and run again.` };
    return { code: result.valid && result.undecided === 0 ? 0 : 3, message: formatFillResult(result) };
  } catch (error) {
    return { code: 1, message: `The account mapping could not be filled in (${error instanceof Error ? error.name : 'unknown error'}). Every row decided so far is saved.` };
  }
}
