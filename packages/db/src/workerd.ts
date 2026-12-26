/**
 * What `@spacendigital/db` is inside a Cloudflare Worker (the `workerd` export):
 * everything but the drivers, which need Node. The Worker's own database comes
 * from `durableObject()` in @spacendigital/cloudflare.
 */
export { defaultMigrationsDir, migrate, rollback } from './migrate.js';
export { describeTables, type TableKit } from './plugin-tables.js';
export { runSeed } from './seed.js';
export * as sqliteSchema from './sqlite/schema.js';

function needsNode(name: string) {
  return (): never => {
    throw new Error(`${name}() needs Node. On Workers use durableObject() instead.`);
  };
}

export const sqlite = needsNode('sqlite');
export const postgres = needsNode('postgres');
export const mysql = needsNode('mysql');
