import { DurableObject } from 'cloudflare:workers';
import { LoginThrottle } from '@spacendigital/api';
import { type SeedData, migrate, runSeed } from '@spacendigital/db';
import { type SpcndApp, type SpcndAppConfig, createSpcndApp } from 'spcnd-ecom';
import { durableObject } from './durable-object-db.js';
import { migrations } from './migrations.generated.js';
import { scryptPasswords } from './passwords.js';

export interface ShopConfig extends Omit<SpcndAppConfig, 'db' | 'migrate' | 'autoDiscoverPlugins'> {
  /** Signs carts and sessions. Set it with `wrangler secret put SPCND_SECRET`. */
  secret: string;
  /** Applied once, when the shop's database is new. */
  seed?: SeedData;
}

/** Only a new, empty shop still has this one to do. */
const FIRST = migrations[0]?.name ?? '';
/** Requests that hash a password, which keeps the whole shop busy for a moment. */
const HASHES_PASSWORD = /\/(login|register|reset-password)$/;
const PASSWORDS_A_MINUTE = 20;

/**
 * The shop: a Durable Object with its own database, the engine and the API.
 *
 * ```ts
 * export class Shop extends SpcndShop<Env> {
 *   configure(env: Env) {
 *     return { secret: env.SPCND_SECRET };
 *   }
 * }
 * ```
 */
export abstract class SpcndShop<Env = unknown> extends DurableObject<Env> {
  protected app!: SpcndApp;
  private readonly passwords = new LoginThrottle(PASSWORDS_A_MINUTE, 60_000);

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.app = await boot(ctx.storage, this.configure(env));
    });
  }

  abstract configure(env: Env): ShopConfig;

  override async fetch(request: Request): Promise<Response> {
    if (request.method === 'POST' && HASHES_PASSWORD.test(new URL(request.url).pathname)) {
      const address = request.headers.get('x-forwarded-for') ?? '';
      if (this.passwords.blocked(address)) {
        const message = 'Too many attempts. Try again in a minute.';
        return Response.json({ code: 'too_many_attempts', message }, { status: 429 });
      }
      this.passwords.fail(address);
    }
    const response = await this.app.api.app.fetch(request);
    // An idle shop is put to sleep within seconds, so whatever is waiting to go
    // out goes right after the response.
    this.ctx.waitUntil(this.runQueue());
    return response;
  }

  /** Cloudflare wakes the shop for what it had put off. */
  override alarm(): Promise<void> {
    return this.runQueue();
  }

  private async runQueue(): Promise<void> {
    const { queue } = this.app.core;
    const { storage } = this.ctx;
    await queue.runPending?.();
    const alarm = await storage.getAlarm();
    const next = await queue.nextDue?.();
    // Setting it counts as a write, and most requests change nothing about it.
    if (next && Date.parse(next) !== alarm) await storage.setAlarm(Date.parse(next));
  }

  runJobs(): Promise<string[]> {
    return this.app.runJobs();
  }
}

async function boot(storage: DurableObjectStorage, config: ShopConfig): Promise<SpcndApp> {
  if (!config.secret) throw new Error('Set SPCND_SECRET: wrangler secret put SPCND_SECRET');
  const { seed, ...rest } = config;
  const db = await durableObject(storage).connect();
  const auth = { passwords: scryptPasswords, ...config.auth };
  // One transaction: a new version is either fully in place or not at all.
  await db.transaction(async () => {
    const applied = await migrate(db, { files: migrations, plugins: config.plugins });
    if (seed && applied.includes(FIRST)) {
      await runSeed(db, seed, { hashPassword: (password) => auth.passwords.hash(password) });
    }
  });
  return createSpcndApp({ capabilities: [], ...rest, db, auth, migrate: false });
}
