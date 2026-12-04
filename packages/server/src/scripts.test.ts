import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const importScript = <T>(name: string) => import(pathToFileURL(join(REPO_ROOT, 'scripts', name)).href) as Promise<T>;

describe('governance scripts', () => {
  it('check-licenses parses SPDX expressions with nested groups, WITH exceptions, and precedence', async () => {
    const { isAllowed } = await importScript<{ isAllowed: (expr: string) => boolean }>('check-licenses.mjs');
    expect(isAllowed('MIT')).toBe(true);
    expect(isAllowed('(MIT OR GPL-3.0-only)')).toBe(true);
    expect(isAllowed('(MIT AND (ISC OR BSD-3-Clause))')).toBe(true);
    expect(isAllowed('Apache-2.0 WITH LLVM-exception')).toBe(true);
    expect(isAllowed('(Apache-2.0 AND MIT) OR GPL-3.0-only')).toBe(true);
    expect(isAllowed('(MIT AND GPL-3.0-only)')).toBe(false);
    expect(isAllowed('(GPL-3.0-only AND MIT) OR Apache-2.0')).toBe(true);
    expect(isAllowed('GPL-3.0-only WITH Classpath-exception-2.0')).toBe(false);
    expect(isAllowed('MIT WITH Unknown-exception')).toBe(false);
    expect(isAllowed('(MIT')).toBe(false);
    expect(isAllowed('MIT OR')).toBe(false);
    expect(isAllowed('')).toBe(false);
  });

  it('generate-api-client parenthesizes unions/intersections at top level even when starting with braces or parens', async () => {
    const { parenthesize, typeOf } = await importScript<{
      parenthesize: (t: string) => string;
      typeOf: (schema: unknown, indent?: number) => string;
    }>('generate-api-client.mjs');

    expect(parenthesize('{ a?: string } | null')).toBe('({ a?: string } | null)');
    expect(parenthesize('(string | number) & { ok: boolean }')).toBe('((string | number) & { ok: boolean })');
    expect(parenthesize('{\n  a: string | number;\n}')).toBe('{\n  a: string | number;\n}');
    expect(parenthesize('(string | number)')).toBe('(string | number)');

    const arrayOfUnionObject = typeOf({
      type: 'array',
      items: {
        anyOf: [
          { type: 'object', properties: { a: { type: 'string' } }, additionalProperties: false },
          { type: 'null' },
        ],
      },
    });
    expect(arrayOfUnionObject.startsWith('(')).toBe(true);
    expect(arrayOfUnionObject.endsWith(')[]')).toBe(true);
  });

  it('check-boundaries catches multiline, dynamic, bare Node, and country-api / isolated utility violations', async () => {
    const { checkSource } = await importScript<{ checkSource: (relFile: string, source: string) => string[] }>('check-boundaries.mjs');

    expect(checkSource('packages/core/src/a.ts', "import {\n  x\n} from '@marie/country-at';")).toHaveLength(1);
    expect(checkSource('packages/core/src/a.ts', "const mod = await import('@marie/storage-disk');")).toHaveLength(1);
    expect(checkSource('packages/core/src/a.ts', "const fs = require('fs');")).toHaveLength(1);
    expect(checkSource('packages/core/src/a.ts', "import { readFile } from 'node:fs/promises';")).toHaveLength(1);
    expect(checkSource('packages/country-api/src/a.ts', "const code = 'AT';")).toHaveLength(1);
    expect(checkSource('packages/einvoice/src/a.ts', "import { pool } from '@marie/db';")).toHaveLength(1);
    expect(checkSource('packages/einvoice/src/a.ts', "import { inflateRawSync } from 'node:zlib';")).toEqual([]);
    expect(checkSource('packages/import-sevdesk/src/a.ts', "import { createWebServer } from '@marie/server';")).toHaveLength(1);
    expect(checkSource('packages/import-sevdesk/src/a.test.ts', "import { pool } from '@marie/db';")).toEqual([]);
  });

  it('check-boundaries lets only packages/bank-yaxi import the YAXI libraries', async () => {
    const { checkRoutexImports } = await importScript<{ checkRoutexImports: (relFile: string, source: string) => string[] }>('check-boundaries.mjs');
    // Built from parts: the check scans this file too.
    const lib = ['routex', 'client'].join('-');
    const models = ['routex', 'models'].join('-');

    expect(checkRoutexImports('packages/server/src/a.ts', `import { RoutexClient } from '${lib}';`)).toHaveLength(1);
    expect(checkRoutexImports('packages/bank/src/a.ts', `const mod = await import('${models}');`)).toHaveLength(1);
    expect(checkRoutexImports('packages/web/src/a.tsx', `import {\n  x\n} from '${lib}/models';`)).toHaveLength(1);
    expect(checkRoutexImports('packages/bank-yaxi/src/api.ts', `import { RoutexClient } from '${lib}';`)).toEqual([]);
    expect(checkRoutexImports('packages/server/src/a.ts', "import { x } from './routex-notes.js';")).toEqual([]);
  });

  it('check-files flags xml/csv outside allowed folders and any file under private/ or bench-private/', async () => {
    const { findOffenders } = await importScript<{ findOffenders: (files: string[]) => string[] }>('check-files.mjs');

    expect(
      findOffenders([
        'packages/bench/fixtures/synthetic/sample.pdf',
        'docs/assets/logo.png',
        'packages/server/leak.xml',
        'packages/bank/sample.csv',
        'private/secret.txt',
        'bench-private/real.json',
      ]),
    ).toEqual(['packages/server/leak.xml', 'packages/bank/sample.csv', 'private/secret.txt', 'bench-private/real.json']);
  });
});
