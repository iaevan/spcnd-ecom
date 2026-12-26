import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DbDialect, SpcndDb } from './types.js';

const CREATE_MIGRATIONS_TABLE: Record<string, string> = {
  sqlite: `CREATE TABLE IF NOT EXISTS _migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    applied_at TEXT NOT NULL
  )`,
  postgres: `CREATE TABLE IF NOT EXISTS _migrations (
    id BIGSERIAL PRIMARY KEY,
    name VARCHAR(255) NOT NULL UNIQUE,
    applied_at TIMESTAMPTZ NOT NULL
  )`,
  mysql: `CREATE TABLE IF NOT EXISTS _migrations (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(255) NOT NULL UNIQUE,
    applied_at DATETIME(3) NOT NULL
  )`,
};

/** Default migrations directory shipped inside the @spacendigital/db package. */
export function defaultMigrationsDir(dialect: string): string {
  return fileURLToPath(new URL(`../migrations/${dialect}`, import.meta.url));
}

/**
 * drizzle-kit emits `--> statement-breakpoint` markers, on a line of their own or
 * after a statement; MySQL can't parse them as comments.
 */
function splitStatements(script: string): string[] {
  return script
    .split(/-->\s*statement-breakpoint/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export interface MigrationFile {
  /** File name without `.sql`, e.g. `0001_initial`. */
  name: string;
  sql: string;
}

function readMigrationFiles(dir: string): MigrationFile[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql') && !f.endsWith('.down.sql'))
    .sort()
    .map((f) => ({ name: f.replace(/\.sql$/, ''), sql: readFileSync(join(dir, f), 'utf8') }));
}

async function appliedNames(db: SpcndDb): Promise<Set<string>> {
  const rows = await db.queryRaw<{ name: string }>('SELECT name FROM _migrations');
  return new Set(rows.map((r) => r.name));
}

function nowValue(db: SpcndDb): string {
  return db.dialect === 'mysql'
    ? new Date().toISOString().replace('T', ' ').replace('Z', '')
    : new Date().toISOString();
}

export interface MigrateOptions {
  dir?: string;
  /** Instead of `dir`, where there is no disk to read them from (Workers). */
  files?: MigrationFile[];
  /** Plugins that bring tables of their own. They come after the shop's, in this order. */
  plugins?: { id: string; migrations?: Record<DbDialect, MigrationFile[]> }[];
}

/** Stands between a plugin's id and its file name, so that two plugins can both have a `0001`. */
const OF_PLUGIN = ':';

/** Apply all pending migrations. Returns the applied migration names. */
export async function migrate(db: SpcndDb, opts: MigrateOptions = {}): Promise<string[]> {
  const files = opts.files ?? readMigrationFiles(opts.dir ?? defaultMigrationsDir(db.dialect));
  const ofPlugins = (opts.plugins ?? []).flatMap(({ id, migrations }) =>
    (migrations?.[db.dialect] ?? []).map(({ name, sql }) => ({
      name: `${id}${OF_PLUGIN}${name}`,
      sql,
    })),
  );
  await db.exec(CREATE_MIGRATIONS_TABLE[db.dialect] as string);
  const done = await appliedNames(db);
  const applied: string[] = [];
  for (const { name, sql } of [...files, ...ofPlugins]) {
    if (done.has(name)) continue;
    for (const statement of splitStatements(sql)) {
      await db.exec(statement);
    }
    const placeholder = db.dialect === 'postgres' ? '($1, $2)' : '(?, ?)';
    await db.queryRaw(`INSERT INTO _migrations (name, applied_at) VALUES ${placeholder}`, [
      name,
      nowValue(db),
    ]);
    applied.push(name);
  }
  return applied;
}

/**
 * Roll back applied migrations down to (and keeping) migration number `to`.
 * Requires matching `NNNN_name.down.sql` files. Tables of plugins stay.
 */
export async function rollback(
  db: SpcndDb,
  to: number,
  opts: { dir?: string } = {},
): Promise<string[]> {
  const dir = opts.dir ?? defaultMigrationsDir(db.dialect);
  await db.exec(CREATE_MIGRATIONS_TABLE[db.dialect] as string);
  const done = [...(await appliedNames(db))].sort().reverse();
  const rolledBack: string[] = [];
  for (const name of done) {
    if (name.includes(OF_PLUGIN)) continue;
    const num = Number.parseInt(name.slice(0, 4), 10);
    if (Number.isNaN(num) || num <= to) continue;
    const downFile = join(dir, `${name}.down.sql`);
    const sqlScript = readFileSync(downFile, 'utf8');
    for (const statement of splitStatements(sqlScript)) {
      await db.exec(statement);
    }
    const placeholder = db.dialect === 'postgres' ? '$1' : '?';
    await db.queryRaw(`DELETE FROM _migrations WHERE name = ${placeholder}`, [name]);
    rolledBack.push(name);
  }
  return rolledBack;
}
