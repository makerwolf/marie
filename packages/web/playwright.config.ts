import { readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests: a real browser (Chromium), the real server on a free port, a throw-away PostgreSQL database.
 * Each spec file starts its own server and database (or takes the worker's, e2e/fixtures.ts), so there is nothing to
 * start by hand and the files run side by side. Needs MARIE_TEST_DATABASE_URL (see .env.example) and a build:
 * `pnpm test:e2e` from the repository root does both.
 * `pnpm test:e2e:only <file> ...` runs the named files against the build that is there. A file is the smallest unit
 * that runs alone: its tests are one story, so a `--grep` for single tests leaves out the steps they build on.
 *
 * MARIE_E2E_WORKERS sets the number of files that run at once (default 6; 1 is the old serial run). Measured on
 * 16 cores (2026-12-19): 6 workers 2.3 min and seven of seven runs passed; 8 workers 1.9 min, but six of sixteen runs
 * had a failing test (races in tests and pages that six workers do not bring out); 10 about 1.6 min; 12 slower again.
 * MARIE_E2E_SCREENSHOTS=1 also writes the screenshots (or a directory to write them to); see e2e/fixtures.ts.
 */
const workers = Number.parseInt(process.env['MARIE_E2E_WORKERS'] ?? '', 10);

/**
 * The largest spec files start first. Playwright takes the files by name, so the long ones late in the alphabet
 * (layouts, receipts) used to start last and the run ended with one of them alone on one worker. Files start in the
 * order of the projects, so every file is a project of its own, largest file first: size is a fair guess of duration
 * and needs no list that somebody has to keep.
 */
const E2E_DIR = fileURLToPath(new URL('e2e/', import.meta.url));
const specsBySize = readdirSync(E2E_DIR)
  .filter((name) => name.endsWith('.spec.ts'))
  .map((name) => ({ name, size: statSync(`${E2E_DIR}${name}`).size }))
  .sort((a, b) => b.size - a.size || a.name.localeCompare(b.name));

export default defineConfig({
  testDir: 'e2e',
  // First the lock: one test run at a time on this machine (scripts/test-lock.mjs).
  globalSetup: ['../../scripts/test-lock.mjs', './e2e/global-setup.ts'],
  // Files in parallel; inside a file the tests are a story that builds on itself (set up, sign out, sign in, ...).
  workers: Number.isInteger(workers) && workers > 0 ? workers : 6,
  fullyParallel: false,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  projects: specsBySize.map(({ name }) => ({ name: name.slice(0, -'.spec.ts'.length), testMatch: `**/${name}` })),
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
