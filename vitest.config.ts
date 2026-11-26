import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      // Everything but the web app runs in Node. The web package has its own project (jsdom, React Testing Library).
      { test: { name: 'node', include: ['packages/*/src/**/*.test.ts'], exclude: ['packages/web/**', '**/node_modules/**'] } },
      'packages/web',
    ],
  },
});
