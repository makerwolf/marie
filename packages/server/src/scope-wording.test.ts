import { scopeCatalog } from '@marie/auth-server';
import { describeScope } from '@marie/shared-ui';
import { describe, expect, it } from 'vitest';
import { createCommandRegistry } from './commands.js';

describe('the plain-language wording of scopes', () => {
  it('covers every scope of the command registry in both languages, so no scope shows up as a bare technical name', () => {
    const { registry } = createCommandRegistry();
    for (const info of scopeCatalog(registry)) {
      for (const locale of ['de-AT', 'en'] as const) {
        const words = describeScope(info.scope, locale);
        expect(words.title, `${info.scope} (${locale})`).not.toBe(info.scope);
      }
    }
  });
});
