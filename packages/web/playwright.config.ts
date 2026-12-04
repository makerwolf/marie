import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests: a real browser (Chromium), the real server on a free port, a throw-away PostgreSQL database.
 * Each spec file starts its own server and database (or takes the worker's, e2e/fixtures.ts), so there is nothing to
 * start by hand and the files run side by side. Needs MARIE_TEST_DATABASE_URL (see .env.example) and a build:
 * `pnpm test:e2e` from the repository root does both.
 * `pnpm test:e2e:only <file> ...` runs the named files against the build that is there. A file is the smallest unit
 * that runs alone: its tests are one story, so a `--grep` for single tests leaves out the steps they build on.
 *
 * MARIE_E2E_WORKERS sets the number of files that run at once (default 6; 1 is the old serial run).
 * MARIE_E2E_SCREENSHOTS=1 also writes the screenshots (or a directory to write them to); see e2e/fixtures.ts.
 */
const workers = Number.parseInt(process.env['MARIE_E2E_WORKERS'] ?? '', 10);

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/global-setup.ts',
  // Files in parallel; inside a file the tests are a story that builds on itself (set up, sign out, sign in, ...).
  workers: Number.isInteger(workers) && workers > 0 ? workers : 6,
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
    reducedMotion: 'reduce',
    viewport: { width: 1280, height: 800 },
    trace: 'off',
  },
});
