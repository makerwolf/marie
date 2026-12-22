import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  test: {
    name: 'web',
    environment: 'jsdom',
    // One test run at a time on this machine; also when only this package is tested.
    globalSetup: ['../../scripts/test-lock.mjs'],
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/test/setup.ts'],
    css: { modules: { classNameStrategy: 'non-scoped' } },
    // The build test runs a real Vite build.
    testTimeout: 60_000,
  },
});
