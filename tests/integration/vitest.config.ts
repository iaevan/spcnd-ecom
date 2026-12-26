import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'integration',
    include: ['**/*.test.ts'],
    testTimeout: 30_000,
    // Most tests start with an empty database of their own, and MySQL takes its time over 50 tables.
    hookTimeout: 30_000,
  },
});
