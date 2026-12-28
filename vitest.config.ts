import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // The global teardown drops the run's test databases; their first checkpoint took about 8 s (packages/db/src/test-run.ts).
    teardownTimeout: 60_000,
    projects: [
      // Everything but the web app runs in Node. The web package has its own project (jsdom, React Testing Library).
      // The global setup names and, at the end, drops the test databases of the run (packages/db/src/test-run.ts).
      // Before it, in both projects: one test run at a time on this machine (scripts/test-lock.mjs).
      // 5 s, the default time limit of a test, was too short on a busy CI machine (2026-12-23).
      { test: { name: 'node', testTimeout: 20_000, include: ['packages/*/src/**/*.test.ts'], exclude: ['packages/web/**', '**/node_modules/**'], globalSetup: ['scripts/test-lock.mjs', 'packages/db/src/test-run.ts'] } },
      'packages/web',
    ],
  },
});
