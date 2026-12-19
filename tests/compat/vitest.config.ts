import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'compat',
    include: ['**/*.test.ts'],
    testTimeout: 30_000,
  },
});
