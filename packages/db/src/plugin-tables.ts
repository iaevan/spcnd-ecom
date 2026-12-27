import * as mysqlCore from 'drizzle-orm/mysql-core';
import * as pgCore from 'drizzle-orm/pg-core';
import * as sqliteCore from 'drizzle-orm/sqlite-core';
import * as mysql from './mysql/columns.js';
import * as postgres from './postgres/columns.js';
import * as sqlite from './sqlite/columns.js';
import type { DbDialect, SpcndDb } from './types.js';

/** What a table is made of. Each works alike on the three databases. */
export interface TableKit {
  table: typeof sqliteCore.sqliteTable;
  index: typeof sqliteCore.index;
  uniqueIndex: typeof sqliteCore.uniqueIndex;
  /** A number that the database hands out, called `id`. */
  id: typeof sqlite.id;
  /** The `id` of a row in another table. */
  ref: typeof sqlite.bigintNum;
  /** Text of at most `length` letters. MySQL can have an index on it. */
  text: (name: string, length: number) => ReturnType<typeof sqlite.ts>;
  /** Text of any length, without an index. */
  longText: (name: string) => ReturnType<typeof sqlite.ts>;
  int: typeof sqlite.bigintNum;
  bool: typeof sqlite.bool;
  /** An amount like `'19.9000'`, exact. */
  money: typeof sqlite.money;
  /** A moment like `'2026-12-26T09:30:00.000Z'`. */
  ts: typeof sqlite.ts;
  json: typeof sqlite.json;
}

// The app sees the same types on every database, so SQLite's stand for all of them.
const KITS: Record<DbDialect, TableKit> = {
  sqlite: {
    ...sqlite,
    ...pick(sqliteCore),
    table: sqliteCore.sqliteTable,
    ref: sqlite.bigintNum,
    int: sqlite.bigintNum,
    text: (name) => sqlite.ts(name),
    longText: sqlite.ts,
  },
  postgres: {
    ...postgres,
    ...pick(pgCore),
    table: pgCore.pgTable,
    text: (name: string) => pgCore.text(name),
    longText: (name: string) => pgCore.text(name),
    bool: pgCore.boolean,
    json: pgCore.jsonb,
  } as unknown as TableKit,
  mysql: {
    ...mysql,
    ...pick(mysqlCore),
    table: mysqlCore.mysqlTable,
    text: (name: string, length: number) => mysqlCore.varchar(name, { length }),
    longText: (name: string) => mysqlCore.text(name),
    int: mysqlCore.int,
    bool: mysqlCore.boolean,
    json: mysqlCore.json,
  } as unknown as TableKit,
};

function pick<I, U>({ index, uniqueIndex }: { index: I; uniqueIndex: U }) {
  return { index, uniqueIndex };
}

/**
 * Describe the tables of a plugin once, for all three databases:
 *
 * ```ts
 * const tables = describeTables((t) => ({
 *   notes: t.table('gift_notes', { id: t.id(), note: t.text('note', 200).notNull() }),
 * }));
 *
 * await db.drizzle.select().from(tables(db).notes);
 * ```
 *
 * This is for reading and writing. The plugin's `migrations` make the tables.
 */
export function describeTables<T>(describe: (t: TableKit) => T): (db: SpcndDb) => T {
  const made = new Map<DbDialect, T>();
  return ({ dialect }) => {
    const tables = made.get(dialect) ?? describe(KITS[dialect]);
    made.set(dialect, tables);
    return tables;
  };
}
