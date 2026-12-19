// Ship the built admin SPA inside the published package (served by
// app.admin.createHandler()). Skipped quietly when apps/admin hasn't been built.
import { cpSync, existsSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(here, '../../../apps/admin/dist');
const target = resolve(here, '../admin');
if (existsSync(source)) {
  rmSync(target, { recursive: true, force: true });
  cpSync(source, target, { recursive: true });
  console.log('spcnd-ecom: admin bundle copied');
} else {
  console.log('spcnd-ecom: apps/admin/dist not found; admin bundle not bundled');
}
