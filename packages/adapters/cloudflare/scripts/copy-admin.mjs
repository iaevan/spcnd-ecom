#!/usr/bin/env node
// Copies the built admin into the folder that Cloudflare serves as static files:
// `spcnd-cloudflare-admin public` fills public/spcnd-admin.
import { cpSync, existsSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = join(dirname(fileURLToPath(import.meta.resolve('spcnd-ecom'))), '../admin');
const target = resolve(process.argv[2] ?? 'public', 'spcnd-admin');
if (!existsSync(join(source, 'index.html'))) {
  console.error('The admin is not built yet. Run: pnpm --filter @spacendigital/admin build');
  process.exit(1);
}
rmSync(target, { recursive: true, force: true });
cpSync(source, target, { recursive: true });
