import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type DbConfig,
  SPCND_DB,
  type SpcndPlugin,
  createSpcndApp,
  defineSpcndPlugin,
  rollback,
  sqlite,
} from 'spcnd-ecom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { databases, freshDatabase } from './databases.js';

const onEach = (sql: string) => {
  const migrations = [{ name: '0001_initial', sql }];
  return { sqlite: migrations, postgres: migrations, mysql: migrations };
};

/** A plugin that notes each start of the shop in a table of its own. */
const starts = defineSpcndPlugin({
  id: 'acme/starts',
  version: '1.0.0',
  migrations: onEach('CREATE TABLE acme_starts (number INTEGER NOT NULL)'),
  async setup({ container }) {
    const db = container.resolve(SPCND_DB);
    await db.queryRaw('INSERT INTO acme_starts (number) VALUES (1)');
  },
});

/** Somebody else's, whose file has the same name. */
const notes = defineSpcndPlugin({
  id: 'other/notes',
  version: '1.0.0',
  migrations: onEach('CREATE TABLE other_notes (note VARCHAR(200) NOT NULL)'),
  setup() {},
});

for (const db of databases) {
  describe.skipIf(!db.url)(`tables of a plugin on ${db.name}`, () => {
    let config: DbConfig;
    let drop: () => Promise<void>;
    beforeEach(async () => {
      if (db.name === 'sqlite') {
        const dir = mkdtempSync(join(tmpdir(), 'spcnd-plugin-'));
        config = sqlite(join(dir, 'shop.db'));
        drop = async () => rmSync(dir, { recursive: true });
      } else {
        ({ config, drop } = await freshDatabase(db));
      }
    });
    afterEach(() => drop());

    /** Opens the shop, looks something up and closes it again. */
    async function look(plugins: SpcndPlugin[], sql: string) {
      const app = await createSpcndApp({
        db: config,
        secret: 'plugin-tables-secret-01234',
        email: { send: async () => {} },
        plugins,
      });
      try {
        return await app.core.db.queryRaw<Record<string, unknown>>(sql);
      } finally {
        await app.close();
      }
    }

    it('are there once the shop starts, and keep what is in them', async () => {
      const all = 'SELECT number FROM acme_starts';
      expect(await look([starts], all)).toHaveLength(1);
      expect(await look([starts], all)).toHaveLength(2);
      // Left out for a while, the plugin loses nothing.
      expect(await look([], all)).toHaveLength(2);
      expect(await look([starts], all)).toHaveLength(3);
    });

    it('grow with a new version, and leave another plugin alone', async () => {
      const count = 'SELECT COUNT(*) AS n FROM';
      await look([starts, notes], `${count} other_notes`);
      const second = {
        name: '0002_reason',
        sql: `ALTER TABLE acme_starts ADD reason VARCHAR(200);
--> statement-breakpoint
CREATE INDEX acme_starts_reason_idx ON acme_starts (reason);`,
      };
      const [first] = starts.migrations?.sqlite ?? [];
      if (!first) throw new Error('No first version');
      const both = [first, second];
      const updated = { ...starts, migrations: { sqlite: both, postgres: both, mysql: both } };
      expect(await look([updated, notes], 'SELECT reason FROM acme_starts')).toEqual([
        { reason: null },
        { reason: null },
      ]);
      const changes = await look([updated, notes], 'SELECT name FROM _migrations ORDER BY id');
      expect(changes.map(({ name }) => name)).toEqual([
        '0001_initial',
        '0002_search',
        'acme/starts:0001_initial',
        'other/notes:0001_initial',
        'acme/starts:0002_reason',
      ]);
    });

    it('stay when the shop goes back to an older version', async () => {
      await look([starts], 'SELECT 1');
      const connection = await config.connect();
      expect(await rollback(connection, 1)).toEqual(['0002_search']);
      expect(await connection.queryRaw('SELECT number FROM acme_starts')).toHaveLength(1);
      await connection.close();
    });
  });
}
