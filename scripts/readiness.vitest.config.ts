/**
 * WP-37 readiness tests: the backup and restore check (scripts/tests) and the security review's
 * proofs (docs/operations/security-tests). Kept out of `npm test`: they run the real backup and
 * restore through Docker, and each security proof is marked with its finding.
 *
 *   npx vitest run --config scripts/readiness.vitest.config.ts
 */
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('..', import.meta.url)),
  test: {
    include: ['scripts/tests/**/*.test.ts', 'docs/operations/security-tests/**/*.test.ts'],
    environment: 'node',
    // One file at a time: the machine has limited memory, and the restore check runs pg_dump.
    fileParallelism: false,
    testTimeout: 300_000,
    hookTimeout: 300_000,
    setupFiles: ['./tests/setup-env.ts'],
  },
});
