import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'admin',
    environment: 'jsdom',
    include: ['test/**/*.test.tsx'],
  },
  esbuild: { jsx: 'automatic' },
});
