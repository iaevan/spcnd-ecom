import { AsyncLocalStorage } from 'node:async_hooks';
import { drizzle } from 'drizzle-orm/mysql2';
import mysql2 from 'mysql2/promise';
import type { DbConfig, Schema, SpcndDb, SpcndDrizzle } from '../types.js';
import * as mysqlSchema from './schema.js';

interface OpenTransaction {
  open: boolean;
  connection: mysql2.PoolConnection;
  drizzle: SpcndDrizzle;
}

class MySqlDb implements SpcndDb {
  readonly dialect = 'mysql' as const;
  readonly schema = mysqlSchema as unknown as Schema;
  private readonly pooled: SpcndDrizzle;
  /** The transaction the running code is inside, if any. */
  private readonly current = new AsyncLocalStorage<OpenTransaction>();

  constructor(private readonly pool: mysql2.Pool) {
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
    const connection = await this.pool.getConnection();
    const own = {
      open: true,
      connection,
      drizzle: drizzle(connection) as unknown as SpcndDrizzle,
    };
    let broken = false;
    try {
      // Like Postgres. MySQL's own default also locks the gaps between rows, and
      // orders written at the same moment would deadlock on them.
      await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED; START TRANSACTION');
      const result = await this.current.run(own, () => fn(this));
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback().catch(() => {
        broken = true;
      });
      throw error;
    } finally {
      own.open = false;
      if (broken) connection.destroy();
      else connection.release();
    }
  }

  async exec(sqlScript: string): Promise<void> {
    await (this.inside?.connection ?? this.pool).query(sqlScript);
  }

  async queryRaw<T = Record<string, unknown>>(
    sqlText: string,
    params: unknown[] = [],
  ): Promise<T[]> {
    const [rows] = await (this.inside?.connection ?? this.pool).query(sqlText, params);
    return rows as T[];
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

/**
 * MySQL storage. Connections run with UTC session timezone so DATETIME(3)
 * columns always hold UTC.
 *
 * ```ts
 * createSpcndApp({ db: mysql('mysql://user:pass@host:3306/spcnd') })
 * ```
 */
export function mysql(url: string): DbConfig {
  return {
    dialect: 'mysql',
    async connect() {
      const pool = mysql2.createPool({
        uri: url,
        timezone: 'Z',
        multipleStatements: true,
        supportBigNumbers: true,
      });
      return new MySqlDb(pool);
    },
  };
}
