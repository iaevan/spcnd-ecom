import { randomUUID } from 'node:crypto';
import { type DbConfig, mysql, postgres, sqlite } from 'spcnd-ecom';

export interface Database {
  name: string;
  open: (url: string) => DbConfig;
  url: string | undefined;
}

/**
 * SQLite always runs. Postgres and MySQL run when SPCND_TEST_PG_URL /
 * SPCND_TEST_MYSQL_URL point at a server where the user may create databases.
 */
export const databases: Database[] = [
  { name: 'sqlite', open: sqlite, url: ':memory:' },
  { name: 'postgres', open: postgres, url: process.env.SPCND_TEST_PG_URL },
  { name: 'mysql', open: mysql, url: process.env.SPCND_TEST_MYSQL_URL },
];

/** An empty database for one test; `drop` removes it. */
export async function freshDatabase({ name, open, url = '' }: Database) {
  if (name === 'sqlite') return { config: open(url), drop: async () => {} };
  const database = `spcnd_test_${randomUUID().replaceAll('-', '')}`;
  const server = await open(url).connect();
  await server.exec(`CREATE DATABASE ${database}`);
  const own = new URL(url);
  own.pathname = `/${database}`;
  return {
    config: open(own.href),
    async drop() {
      await server.exec(`DROP DATABASE ${database}`);
      await server.close();
    },
  };
}
