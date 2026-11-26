import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests: a real browser (Chromium), the real server on a free port, a throw-away PostgreSQL database.
 * The server and the database are started by the worker (e2e/fixtures.ts), so there is nothing to start by hand.
 * Needs MARIE_TEST_DATABASE_URL (see .env.example) and a build: `pnpm test:e2e` from the repository root does both.
 */
export default defineConfig({
  testDir: 'e2e',
  // One server, one database, and a story that builds on itself: set up, sign out, sign in, ...
  workers: 1,
  fullyParallel: false,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  outputDir: 'test-results',
  use: {
    browserName: 'chromium',
    locale: 'de-AT',
    timezoneId: 'Europe/Vienna',
    colorScheme: 'light',
    viewport: { width: 1280, height: 800 },
    trace: 'off',
  },
});
