import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { storefront } from '@spacendigital/astro';
import { DISPLAYS, MarketingPlugin } from '@spacendigital/marketing';
import type { Hono } from 'hono';
import {
  type PaymentGateway,
  type SeedData,
  type SpcndApp,
  type SpcndCore,
  StripeGateway,
  createSpcndApp,
  hashPassword,
  randomString,
  sqlite,
} from 'spcnd-ecom';
import { localMedia } from 'spcnd-ecom/node';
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

const ADMIN_EMAIL = 'admin@spcnd.test';

function demoSeed(adminPassword: string): SeedData {
  const data = structuredClone(seed) as unknown as SeedData & {
    users?: { email: string; password?: string; passwordHash?: string }[];
  };
  for (const user of data.users ?? []) {
    user.password = user.email === ADMIN_EMAIL ? adminPassword : randomString(20);
    delete user.passwordHash;
  }
  return data;
}

/**
 * Databases created before auth landed hold a placeholder (`pending_s4`)
 * instead of a password hash, and seeding never rewrites existing users, so
 * after an upgrade nobody could sign in. Give those seeded accounts real
 * passwords. Returns true when the admin password was set here.
 */
async function repairPlaceholderPasswords(app: SpcndApp, adminPassword: string): Promise<boolean> {
  let adminSet = false;
  for (const { email } of seed.users) {
    const customer = await app.core.customers.findByEmail(email);
    if (!customer || customer.passwordHash?.startsWith('pbkdf2$')) continue;
    const isAdmin = email === ADMIN_EMAIL;
    await app.core.customers.update(customer.id, {
      passwordHash: await hashPassword(isAdmin ? adminPassword : randomString(20)),
    });
    if (isAdmin) adminSet = true;
  }
  return adminSet;
}

/** A seed file holds simple products only, so the hoodie gets its colours and sizes here. */
async function giveHoodieOptions({ core }: SpcndApp): Promise<void> {
  const hoodie = await core.products.getBySlug('orbit-hoodie');
  if (!hoodie || hoodie.type !== 'simple') return;
  await core.products.update(hoodie.id, {
    options: [
      { name: 'Colour', values: ['Rust', 'Black'] },
      { name: 'Size', values: ['S', 'M', 'L'] },
    ],
    variations: [
      { attributes: { Colour: 'Rust', Size: 'S' }, stockStatus: 'outofstock' },
      { attributes: { Colour: 'Black', Size: 'L' }, regularPrice: '62.0000', salePrice: null },
    ],
  });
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
  const firstBoot = !existsSync(dbPath);
  const fromEnv = process.env.SPCND_DEMO_ADMIN_PASSWORD;
  const adminPassword = fromEnv ?? randomString(20);
  const app = await createSpcndApp({
    db: sqlite(dbPath),
    migrate: { dir: resolve(dirname(dbEntry), '../migrations/sqlite') },
    // Seeding is idempotent; the admin row (and its password) is only created once.
    seed: demoSeed(adminPassword),
    secret: process.env.SPCND_SECRET ?? 'spcnd-demo-dev-secret-change-me',
    siteUrl: storeUrl,
    mediaAdapter: localMedia(process.env.SPCND_MEDIA_DIR ?? resolve(dataDir, 'media')),
    payments: { gateways },
    plugins: [MarketingPlugin],
    api: { secureCookies: storeUrl.startsWith('https://') },
  });
  if (firstBoot) {
    await giveHoodieOptions(app);
    const displays = app.core.container.resolve(DISPLAYS);
    await displays.create({
      name: 'Free shipping',
      kind: 'bar',
      live: true,
      words: { text: 'Free shipping in the US from $50.', button: 'See what we have' },
      link: '/shop',
      rules: { never: ['/checkout'] },
    });
    const offer = { type: 'percent', amount: '10', prefix: 'WELCOME', daysValid: 30 };
    const words = { title: '10% off your first order' };
    await displays.create({ name: 'Footer', live: true, words, offer });
    await displays.create({ name: 'Welcome', kind: 'popup', live: true, words, offer });
  }
  // The emails that wait for their turn, and everything else that a shop does by the clock.
  setInterval(() => app.runJobs().catch(console.error), 60_000).unref();
  const repaired = await repairPlaceholderPasswords(app, adminPassword);
  if (!fromEnv && (firstBoot || repaired)) {
    console.log(
      `[spcnd demo] ${ADMIN_EMAIL} password: ${adminPassword} (set SPCND_DEMO_ADMIN_PASSWORD to choose it)`,
    );
  }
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
