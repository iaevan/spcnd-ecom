import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAdminHandler } from '@spacendigital/api/admin';

/**
 * Node-only helpers (filesystem access), kept off the main entry so edge
 * bundles never pull in node:fs.
 */

/** Folder of the admin SPA bundled with this package (null when not built). */
export function bundledAdminDir(): string | null {
  const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../admin');
  return existsSync(resolve(dir, 'index.html')) ? dir : null;
}

/**
 * `(Request) => Promise<Response | null>` serving the admin SPA at
 * `/spcnd-admin` (null for other paths, so you can fall through).
 */
export function createAdminHandler_(
  distDir?: string,
  basePath = '/spcnd-admin',
): (request: Request) => Promise<Response | null> {
  const dir = distDir ?? bundledAdminDir();
  if (!dir) {
    return async (request: Request) =>
      new URL(request.url).pathname.startsWith(basePath)
        ? new Response('Admin bundle not built (pnpm --filter @spacendigital/admin build)', {
            status: 404,
          })
        : null;
  }
  return createAdminHandler(dir, basePath);
}

export { createAdminHandler_ as createAdminHandler };
export { localMedia, type LocalMediaOptions } from './local-media.js';
