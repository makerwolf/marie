// Every dependency of every workspace package must have a licence that can be combined with EUPL-1.2
// (docs/adr/0003-license-eupl-1-2.md). Unknown licences fail the check and
// need an explicit decision.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const allowed = new Set([
  'MIT', 'MIT-0', 'ISC', '0BSD', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'BlueOak-1.0.0',
  'CC0-1.0', 'CC-BY-4.0', 'Unlicense', 'Python-2.0', 'Zlib',
  'MPL-2.0', 'LGPL-2.1-only', 'LGPL-2.1-or-later', 'LGPL-3.0-only', 'LGPL-3.0-or-later',
  'EUPL-1.1', 'EUPL-1.2',
  // Fonts only: the SIL Open Font License allows embedding in documents.
  'OFL-1.1',
]);

const allowedExceptions = new Set([
  'Autoconf-exception-2.0',
  'Bison-exception-2.2',
  'Classpath-exception-2.0',
  'Font-exception-2.0',
  'GCC-exception-3.1',
  'LLVM-exception',
  'Unicode-3.0',
  'Unicode-DFS-2016',
]);

function tokenize(expression) {
  const tokens = [];
  let i = 0;
  while (i < expression.length) {
    const ch = expression[i];
    if (/\s/.test(ch)) {
      i += 1;
    } else if (ch === '(' || ch === ')') {
      tokens.push({ kind: ch, value: ch });
      i += 1;
    } else {
      let end = i;
      while (end < expression.length && !/[\s()]/.test(expression[end])) end += 1;
      const word = expression.slice(i, end);
      const upper = word.toUpperCase();
      if (upper === 'AND' || upper === 'OR' || upper === 'WITH') {
        tokens.push({ kind: upper, value: word });
      } else {
        tokens.push({ kind: 'ID', value: word });
      }
      i = end;
    }
  }
  return tokens;
}

/** Parses an SPDX licence expression (`OR`, `AND`, `WITH`, parentheses) and evaluates allow-list compatibility. */
export function isAllowed(expression) {
  if (typeof expression !== 'string' || expression.trim() === '') return false;
  const tokens = tokenize(expression);
  if (tokens.length === 0) return false;
  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseOr() {
    let ok = parseAnd();
    while (peek()?.kind === 'OR') {
      consume();
      const right = parseAnd();
      ok = ok || right;
    }
    return ok;
  }

  function parseAnd() {
    let ok = parseAtom();
    while (peek()?.kind === 'AND') {
      consume();
      const right = parseAtom();
      ok = ok && right;
    }
    return ok;
  }

  function parseAtom() {
    const tok = peek();
    if (tok === undefined) throw new Error('Unexpected end of expression');
    if (tok.kind === '(') {
      consume();
      const inner = parseOr();
      if (peek()?.kind !== ')') throw new Error('Unmatched "("');
      consume();
      return inner;
    }
    if (tok.kind !== 'ID') throw new Error(`Expected licence id, got ${tok.value}`);
    consume();
    let ok = allowed.has(tok.value);
    if (peek()?.kind === 'WITH') {
      consume();
      const exc = peek();
      if (exc === undefined || exc.kind !== 'ID') throw new Error('Expected exception id after WITH');
      consume();
      ok = ok && allowedExceptions.has(exc.value);
    }
    return ok;
  }

  try {
    const result = parseOr();
    return pos === tokens.length && result;
  } catch {
    return false;
  }
}

function main() {
  // When started through a package script, npm_execpath is the running pnpm:
  // a script for older versions, a native binary for newer ones.
  const execPath = process.env.npm_execpath;
  const viaNode = execPath !== undefined && /\.[cm]?js$/.test(execPath);
  const command = execPath === undefined ? 'pnpm' : viaNode ? process.execPath : execPath;
  const prefix = viaNode ? [execPath] : [];
  const raw = execFileSync(command, [...prefix, 'licenses', 'list', '--recursive', '--json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const byLicense = JSON.parse(raw);

  const offenders = [];
  let count = 0;
  for (const [license, packages] of Object.entries(byLicense)) {
    count += packages.length;
    if (!isAllowed(license)) {
      for (const pkg of packages) offenders.push(`${pkg.name} (${license})`);
    }
  }

  if (offenders.length > 0) {
    console.error('Dependencies with a licence that is not on the allow list:\n' + offenders.join('\n'));
    process.exit(1);
  }
  console.log(`Licences ok: ${count} packages, all on the allow list.`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main();
}
