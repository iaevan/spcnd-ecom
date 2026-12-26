import AnalyticsPlugin from '@spacendigital/analytics';
import { type CreateApiOptions, createApi } from '@spacendigital/api';
import {
  AUTH_SERVICE,
  type AuthPluginOptions,
  type AuthService,
  createAuthPlugin,
  pbkdf2,
} from '@spacendigital/auth';
import {
  type EmailTransport,
  type SpcndCore,
  type SpcndCoreConfig,
  createSpcndCore,
} from '@spacendigital/core';
import { type DbConfig, type SeedData, type SpcndDb, migrate, runSeed } from '@spacendigital/db';
import EmailPlugin, { provideTransport } from '@spacendigital/email';
import { type PaymentGateway, createPaymentsPlugin } from '@spacendigital/payments';
import type { SpcndPlugin } from '@spacendigital/plugin-system';
import ReviewsPlugin from '@spacendigital/reviews';
import ShippingPlugin from '@spacendigital/shipping';
import TaxPlugin from '@spacendigital/tax';
import type { Hono } from 'hono';

/**
 * `createSpcndApp` (DECISION-7): the user-facing factory from docs/AGENTS.md §1.
 * Composes the core kernel with the default service plugins (tax, shipping,
 * payments, reviews, email, analytics, auth) and the Hono API. Every call is
 * an isolated app — no module-level state (§3.2).
 */
export interface SpcndAppConfig
  extends Omit<SpcndCoreConfig, 'db' | 'plugins' | 'migrate' | 'discoverPlugins'> {
  /** `sqlite('./spcnd.db')`, `postgres(url)`, `mysql(url)` or a connected SpcndDb. */
  db: DbConfig | SpcndDb;
  /**
   * Cookie/session secret (≥16 chars). Required outside development; without
   * one a random per-process secret is used and carts reset on restart.
   */
  secret?: string;
  /** Email transport (console by default). */
  email?: EmailTransport;
  /**
   * A second one for advertising. Some mail services only take receipts and the
   * like; and when people mark a newsletter as spam, receipts still arrive.
   */
  marketingEmail?: EmailTransport;
  /** Your plugins, set up after the built-ins. */
  plugins?: SpcndPlugin[];
  /**
   * Opt-in node_modules scan for packages with `package.json["spcnd-ecom"].kind
   * === "plugin"` (Node only). Default off.
   */
  autoDiscoverPlugins?: boolean | { root?: string };
  /** Run pending migrations on boot (default true). `{ dir }` overrides the folder. */
  migrate?: boolean | { dir?: string };
  /** Idempotent seed applied after migrations (demo data, first admin…). */
  seed?: SeedData;
  payments?: { gateways?: PaymentGateway[]; offline?: boolean };
  auth?: AuthPluginOptions;
  api?: Omit<CreateApiOptions, 'secret'>;
  /** Replace the default built-in plugin list entirely (advanced). */
  builtinPlugins?: SpcndPlugin[];
}

export interface SpcndApp {
  core: SpcndCore;
  auth: AuthService;
  api: {
    /** The Hono app: mount `api.app.fetch` anywhere that speaks fetch. */
    app: Hono;
    /** `(Request) => Promise<Response>` for Node servers, Astro, Workers. */
    createHandler(): (request: Request) => Promise<Response>;
  };
  /** Run every scheduled job that's due (cron runner / setInterval in v1). */
  runJobs(): Promise<string[]>;
  close(): Promise<void>;
}

function warnIfNoSecret(config: SpcndAppConfig): void {
  const env = typeof process !== 'undefined' ? process.env?.NODE_ENV : undefined;
  if (!config.secret && env === 'production') {
    throw new Error('createSpcndApp: `secret` is required in production (set SPCND_SECRET).');
  }
}

/** Plugins found in node_modules, when the shop opted in to looking there. */
async function discovered({ autoDiscoverPlugins }: SpcndAppConfig): Promise<SpcndPlugin[]> {
  if (!autoDiscoverPlugins) return [];
  const root = typeof autoDiscoverPlugins === 'object' ? autoDiscoverPlugins.root : undefined;
  const { discoverPlugins } = await import('@spacendigital/plugin-system/discover');
  return (await discoverPlugins(root)).map(({ plugin }) => plugin);
}

export async function createSpcndApp(config: SpcndAppConfig): Promise<SpcndApp> {
  warnIfNoSecret(config);

  const builtins = config.builtinPlugins ?? [
    provideTransport(config.email, config.marketingEmail),
    TaxPlugin,
    ShippingPlugin,
    createPaymentsPlugin(config.payments),
    ReviewsPlugin,
    EmailPlugin,
    AnalyticsPlugin,
    createAuthPlugin(config.auth),
  ];

  const db = 'connect' in config.db ? await config.db.connect() : config.db;
  const plugins = [...builtins, ...(config.plugins ?? []), ...(await discovered(config))];
  if (config.migrate !== false) {
    const dir = typeof config.migrate === 'object' ? config.migrate.dir : undefined;
    await migrate(db, { dir, plugins });
  }
  if (config.seed) {
    const passwords = config.auth?.passwords ?? pbkdf2(config.auth?.passwordIterations);
    await runSeed(db, config.seed, { hashPassword: (pw) => passwords.hash(pw) });
  }

  const {
    secret,
    email: _email,
    plugins: _plugins,
    seed: _seed,
    payments: _p,
    auth: _a,
    api: apiOptions,
    marketingEmail: _marketing,
    autoDiscoverPlugins: _d,
    builtinPlugins: _b,
    migrate: _m,
    db: _db,
    ...coreConfig
  } = config;
  const core = await createSpcndCore({
    ...coreConfig,
    db,
    plugins,
    capabilities: coreConfig.capabilities ?? (typeof process !== 'undefined' ? ['node:fs'] : []),
  });
  const auth = core.container.resolve(AUTH_SERVICE);
  const app = createApi(core, { ...apiOptions, secret });
  return {
    core,
    auth,
    api: {
      app: app as unknown as Hono,
      createHandler: () => (request: Request) => Promise.resolve(app.fetch(request)),
    },
    runJobs: () => core.jobs.runDue(0),
    close: () => core.close(),
  };
}
