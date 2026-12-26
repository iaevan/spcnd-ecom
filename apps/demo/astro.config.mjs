import node from '@astrojs/node';
import { defineConfig } from 'astro/config';

export default defineConfig({
  output: 'server',
  adapter: node({ mode: 'standalone' }),
  // Astro 7 drops spaces between inline elements by default ("Status: processing").
  compressHTML: true,
  server: { port: 4321 },
  vite: {
    ssr: {
      // Native/CJS server deps must stay external to the ESM server bundle.
      external: ['better-sqlite3', 'nodemailer'],
    },
  },
});
