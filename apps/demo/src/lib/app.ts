import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { storefront } from '@spacendigital/astro';
import type { Hono } from 'hono';
import {
  type PaymentGateway,
  type SeedData,
  type SpcndApp,
  type SpcndCore,
  StripeGateway,
  createSpcndApp,
  randomString,
  sqlite,
} from 'spcnd-ecom';
import seed from '../../seed.json';

/**
 * Demo app boot through the public `createSpcndApp` (docs/AGENTS.md §1):
 * SQLite file + migrations + idempotent seed + the default plugin roster.
 * One instance per server process (survives dev HMR via globalThis).
 *
 * The seeded admin (admin@spcnd.test) gets SPCND_DEMO_ADMIN_PASSWORD, or a
 * random password printed once on first boot. Set SPCND_SECRET outside dev.
 */

export interface DemoApp {
  app: SpcndApp;
  core: SpcndCore;
  api: Hono;
  store: ReturnType<typeof storefront>;
}

declare global {
  // eslint-disable-next-line no-var
  var __spcndDemo: Promise<DemoApp> | undefined;
}

function demoSeed(firstBoot: boolean): SeedData {
  const data = structuredClone(seed) as unknown as SeedData & {
    users?: { email: string; password?: string; passwordHash?: string }[];
  };
  const fromEnv = process.env.SPCND_DEMO_ADMIN_PASSWORD;
  const password = fromEnv ?? randomString(20);
  for (const user of data.users ?? []) {
    user.password = user.email === 'admin@spcnd.test' ? password : randomString(20);
    delete user.passwordHash;
  }
  if (!fromEnv && firstBoot) {
    console.log(
      `[spcnd demo] admin@spcnd.test password: ${password} (set SPCND_DEMO_ADMIN_PASSWORD to choose it)`,
    );
  }
  return data;
}

async function boot(): Promise<DemoApp> {
  const dataDir = resolve(process.cwd(), '.data');
  mkdirSync(dataDir, { recursive: true });
  // The db package may be bundled into the server chunk; resolve its real
  // on-disk location so the shipped migration files are found.
  const require = createRequire(import.meta.url);
  const dbEntry = require.resolve('@spacendigital/db');
  const gateways: PaymentGateway[] = [];
  if (process.env.STRIPE_SECRET_KEY) {
    gateways.push(
      new StripeGateway({
        secretKey: process.env.STRIPE_SECRET_KEY,
        publishableKey: process.env.STRIPE_PUBLISHABLE_KEY,
        webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
      }),
    );
  }
  const storeUrl = process.env.SPCND_STORE_URL ?? 'http://localhost:4321';
  const dbPath = process.env.SPCND_DB ?? resolve(dataDir, 'demo.db');
  const app = await createSpcndApp({
    db: sqlite(dbPath),
    migrate: { dir: resolve(dirname(dbEntry), '../migrations/sqlite') },
    // Seeding is idempotent; the admin row (and its password) is only created once.
    seed: demoSeed(!existsSync(dbPath)),
    secret: process.env.SPCND_SECRET ?? 'spcnd-demo-dev-secret-change-me',
    siteUrl: storeUrl,
    payments: { gateways },
    api: { secureCookies: storeUrl.startsWith('https://') },
  });
  return {
    app,
    core: app.core,
    api: app.api.app,
    store: storefront(app.core),
  };
}

export function getApp(): Promise<DemoApp> {
  if (!globalThis.__spcndDemo) globalThis.__spcndDemo = boot();
  return globalThis.__spcndDemo;
}
