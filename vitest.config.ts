import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // The global teardown drops the run's test databases; their first checkpoint took about 8 s (packages/db/src/test-run.ts).
    teardownTimeout: 60_000,
    projects: [
      // Everything but the web app runs in Node. The web package has its own project (jsdom, React Testing Library).
      // The global setup names and, at the end, drops the test databases of the run (packages/db/src/test-run.ts).
      { test: { name: 'node', include: ['packages/*/src/**/*.test.ts'], exclude: ['packages/web/**', '**/node_modules/**'], globalSetup: ['packages/db/src/test-run.ts'] } },
      'packages/web',
    ],
  },
});
