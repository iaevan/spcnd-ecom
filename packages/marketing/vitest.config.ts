import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'marketing',
    include: ['test/**/*.test.ts'],
  },
});
