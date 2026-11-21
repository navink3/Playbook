import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'packages/*/test/**/*.test.{ts,tsx}',
      'packages/*/src/**/*.test.{ts,tsx}',
      'apps/*/src/**/*.test.{ts,tsx}',
      'apps/*/test/**/*.test.{ts,tsx}',
      'tests/isolation/**/*.test.ts',
    ],
    // Screen tests opt in to a browser-like environment with a first-line comment:
    // // @vitest-environment jsdom
    environment: 'node',
    // The table isolation suite tries every forbidden action on every table; under a full parallel
    // run it can take longer than 30 seconds without being stuck.
    testTimeout: 120_000,
    hookTimeout: 60_000,
    setupFiles: ['./tests/setup-env.ts'],
  },
});
