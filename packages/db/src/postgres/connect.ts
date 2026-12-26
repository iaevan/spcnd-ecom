import { AsyncLocalStorage } from 'node:async_hooks';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { DbConfig, Schema, SpcndDb, SpcndDrizzle } from '../types.js';
import * as pgSchema from './schema.js';

interface OpenTransaction {
  open: boolean;
  client: pg.PoolClient;
  drizzle: SpcndDrizzle;
}

class PostgresDb implements SpcndDb {
  readonly dialect = 'postgres' as const;
  readonly schema = pgSchema as unknown as Schema;
  private readonly pooled: SpcndDrizzle;
  /** The transaction the running code is inside, if any. */
  private readonly current = new AsyncLocalStorage<OpenTransaction>();

  constructor(private readonly pool: pg.Pool) {
    this.pooled = drizzle(pool) as unknown as SpcndDrizzle;
  }

  /**
   * Code inside a transaction stays on that transaction's connection, also when
   * it reaches the database through a service. If it took a second one from the
   * pool, enough transactions at once would hold every connection while each
   * waits for one more, and none would ever finish.
   */
  private get inside(): OpenTransaction | undefined {
    const transaction = this.current.getStore();
    return transaction?.open ? transaction : undefined;
  }

  get drizzle(): SpcndDrizzle {
    return this.inside?.drizzle ?? this.pooled;
  }

  async transaction<T>(fn: (tx: SpcndDb) => Promise<T>): Promise<T> {
    if (this.inside) return fn(this);
    const client = await this.pool.connect();
    const own = { open: true, client, drizzle: drizzle(client) as unknown as SpcndDrizzle };
    let broken: Error | undefined;
    try {
      await client.query('BEGIN');
      const result = await this.current.run(own, () => fn(this));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch((rollbackError: Error) => {
        broken = rollbackError;
      });
      throw error;
    } finally {
      own.open = false;
      // The pool throws away a connection that is released with an error.
      client.release(broken);
    }
  }

  async exec(sqlScript: string): Promise<void> {
    await (this.inside?.client ?? this.pool).query(sqlScript);
  }

  async queryRaw<T = Record<string, unknown>>(
    sqlText: string,
    params: unknown[] = [],
  ): Promise<T[]> {
    const result = await (this.inside?.client ?? this.pool).query(sqlText, params);
    return result.rows as T[];
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

/**
 * PostgreSQL storage (production recommendation).
 *
 * ```ts
 * createSpcndApp({ db: postgres(process.env.DATABASE_URL) })
 * ```
 */
export function postgres(url: string): DbConfig {
  return {
    dialect: 'postgres',
    async connect() {
      return new PostgresDb(new pg.Pool({ connectionString: url }));
    },
  };
}
