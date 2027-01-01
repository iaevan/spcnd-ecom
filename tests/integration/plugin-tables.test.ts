import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type DbConfig,
  SPCND_DB,
  type SpcndPlugin,
  createSpcndApp,
  defineSpcndPlugin,
  describeTables,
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
        '0003_sale_dates',
        '0004_product_extras',
        '0005_refund_lines',
        'acme/starts:0001_initial',
        'other/notes:0001_initial',
        'acme/starts:0002_reason',
      ]);
    });

    it('are described once, and give back what went in', async () => {
      const tables = describeTables((t) => ({
        gifts: t.table('acme_gifts', {
          id: t.id(),
          orderId: t.ref('order_id').notNull(),
          name: t.text('name', 100).notNull(),
          note: t.longText('note').notNull(),
          pieces: t.int('pieces').notNull(),
          wrapped: t.bool('wrapped').notNull(),
          price: t.money('price').notNull(),
          sentAt: t.ts('sent_at'),
          extra: t.json('extra').$type<{ color: string }>().notNull(),
        }),
      }));
      const make = (types: Record<'id' | 'bool' | 'money' | 'ts' | 'json', string>) => {
        const sql = `CREATE TABLE acme_gifts (
          id ${types.id}, order_id BIGINT NOT NULL, name VARCHAR(100) NOT NULL, note TEXT NOT NULL,
          pieces INTEGER NOT NULL, wrapped ${types.bool} NOT NULL, price ${types.money} NOT NULL,
          sent_at ${types.ts}, extra ${types.json} NOT NULL)`;
        return [{ name: '0001_initial', sql }];
      };
      const gift = {
        orderId: 9_007_199_254_740_991,
        name: 'Teapot',
        note: 'For Zoë 🎁'.repeat(500),
        pieces: 2,
        wrapped: true,
        price: '19.9000',
        sentAt: '2026-12-26T09:30:00.123Z',
        extra: { color: 'blue' },
      };
      const found: unknown[] = [];
      const gifts = defineSpcndPlugin({
        id: 'acme/gifts',
        version: '1.0.0',
        migrations: {
          sqlite: make({
            id: 'INTEGER PRIMARY KEY AUTOINCREMENT',
            bool: 'INTEGER',
            money: 'INTEGER',
            ts: 'TEXT',
            json: 'TEXT',
          }),
          postgres: make({
            id: 'BIGSERIAL PRIMARY KEY',
            bool: 'BOOLEAN',
            money: 'NUMERIC(19, 4)',
            ts: 'TIMESTAMPTZ',
            json: 'JSONB',
          }),
          mysql: make({
            id: 'BIGINT AUTO_INCREMENT PRIMARY KEY',
            bool: 'BOOLEAN',
            money: 'DECIMAL(19, 4)',
            ts: 'DATETIME(3)',
            json: 'JSON',
          }),
        },
        async setup({ container }) {
          const db = container.resolve(SPCND_DB);
          await db.drizzle.insert(tables(db).gifts).values([gift, { ...gift, sentAt: null }]);
          found.push(...(await db.drizzle.select().from(tables(db).gifts)));
        },
      });
      await look([gifts], 'SELECT 1');
      expect(found).toEqual([
        { id: 1, ...gift },
        { id: 2, ...gift, sentAt: null },
      ]);
    });

    it('stay when the shop goes back to an older version', async () => {
      await look([starts], 'SELECT 1');
      const connection = await config.connect();
      expect(await rollback(connection, 1)).toEqual([
        '0005_refund_lines',
        '0004_product_extras',
        '0003_sale_dates',
        '0002_search',
      ]);
      expect(await connection.queryRaw('SELECT number FROM acme_starts')).toHaveLength(1);
      await connection.close();
    });
  });
}
