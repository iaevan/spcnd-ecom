import { AsyncLocalStorage } from 'node:async_hooks';
import { type DbConfig, type SpcndDb, sqliteSchema as schema } from '@spacendigital/db';
import { drizzle } from 'drizzle-orm/durable-sqlite';
import { fitQuery } from './fit-query.js';

/**
 * The shop's database inside a Durable Object. Cloudflare keeps one copy of the
 * object running, so every order, payment and stock change goes through one
 * place, one transaction at a time.
 */
class DurableObjectDb implements SpcndDb {
  readonly dialect = 'sqlite' as const;
  readonly schema = schema;
  readonly drizzle: SpcndDb['drizzle'];
  /** The transaction the running code is inside, if any. */
  private readonly current = new AsyncLocalStorage<{ open: boolean }>();

  constructor(private readonly storage: DurableObjectStorage) {
    this.drizzle = drizzle({
      sql: { exec: (text: string, ...params: unknown[]) => this.run(text, params) },
    } as unknown as DurableObjectStorage) as unknown as SpcndDb['drizzle'];
  }

  private run(text: string, params: unknown[]) {
    const query = fitQuery(text, params);
    return this.storage.sql.exec(query.text, ...query.params);
  }

  async transaction<T>(fn: (tx: SpcndDb) => Promise<T>): Promise<T> {
    // Nested calls join their own caller's transaction, as on every other database.
    if (this.current.getStore()?.open) return fn(this);
    const own = { open: true };
    try {
      // Commits when fn resolves and undoes everything when it throws. No other
      // request reaches this object in between, also while fn waits for something.
      return await this.storage.transaction(() => this.current.run(own, () => fn(this)));
    } finally {
      own.open = false;
    }
  }

  async exec(sqlScript: string): Promise<void> {
    this.storage.sql.exec(sqlScript);
  }

  async queryRaw<T = Record<string, unknown>>(
    sqlText: string,
    params: unknown[] = [],
  ): Promise<T[]> {
    return this.run(sqlText, params).toArray() as T[];
  }

  async close(): Promise<void> {}
}

/**
 * Storage for `createSpcndApp` inside a Durable Object class with SQLite storage.
 *
 * ```ts
 * createSpcndApp({ db: durableObject(this.ctx.storage) })
 * ```
 */
export function durableObject(storage: DurableObjectStorage): DbConfig {
  return {
    dialect: 'sqlite',
    connect: async () => new DurableObjectDb(storage),
  };
}
