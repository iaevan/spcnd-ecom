import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'spcnd-ecom',
    include: ['test/**/*.test.ts'],
  },
});
