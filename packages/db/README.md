# @spacendigital/db

Drizzle schemas for SQLite, PostgreSQL and MySQL, migrations and an idempotent seeder.

```ts
import { migrate, postgres, rollback, runSeed, sqlite } from '@spacendigital/db';

const db = await sqlite('./spcnd.db').connect(); // or postgres(url) / mysql(url)
await migrate(db); // { plugins } adds the tables of plugins, as createSpcndApp does
await runSeed(db, seedData);
await rollback(db, 1);
```

The SQLite schema is the canonical typing; PostgreSQL and MySQL mirror it table
for table (a parity test checks this). Search uses FTS5, tsvector or FULLTEXT
depending on the dialect. MySQL has to be 8.0.13 or newer, the first version
that takes a default value for text and JSON columns.

## Tables of a plugin

```ts
export default defineSpcndPlugin({
  id: 'acme/gift-notes',
  version: '1.0.0',
  migrations: {
    sqlite: [{ name: '0001_initial', sql: 'CREATE TABLE gift_notes (…)' }],
    postgres: [{ name: '0001_initial', sql: 'CREATE TABLE gift_notes (…)' }],
    mysql: [{ name: '0001_initial', sql: 'CREATE TABLE gift_notes (…)' }],
  },
  setup({ container }) {
    const db = container.resolve(SPCND_DB);
  },
});
```

Each change runs once, when the shop starts and before `setup()`. To change a table later, add a
`0002_…` and leave the first as it is. The SQL is part of the code, not a file beside it, because a
shop on Cloudflare has no disk. Several statements go on lines of their own with
`--> statement-breakpoint` between them, as drizzle-kit writes them. Tables stay when a plugin is
taken out of the shop.

To read and write them without SQL, describe the tables once for all three databases:

```ts
const tables = describeTables((t) => ({
  notes: t.table('gift_notes', {
    id: t.id(),
    orderId: t.ref('order_id').notNull(),
    note: t.text('note', 200).notNull(),
    price: t.money('price').notNull(),
    createdAt: t.ts('created_at').notNull(),
  }),
}));

await db.drizzle.select().from(tables(db).notes);
```

| | SQLite | PostgreSQL | MySQL | In the app |
| --- | --- | --- | --- | --- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | `BIGSERIAL PRIMARY KEY` | `BIGINT AUTO_INCREMENT PRIMARY KEY` | `12` |
| `ref` | `INTEGER` | `BIGINT` | `BIGINT` | `12` |
| `int` | `INTEGER` | `INTEGER` | `INT` | `3` |
| `text(name, length)` | `TEXT` | `TEXT` | `VARCHAR(length)` | `'blue'` |
| `longText` | `TEXT` | `TEXT` | `TEXT` | `'blue'` |
| `bool` | `INTEGER` | `BOOLEAN` | `BOOLEAN` | `true` |
| `money` | `INTEGER` | `NUMERIC(19, 4)` | `DECIMAL(19, 4)` | `'19.9000'` |
| `ts` | `TEXT` | `TIMESTAMPTZ` | `DATETIME(3)` | `'2026-12-26T09:30:00.000Z'` |
| `json` | `TEXT` | `JSONB` | `JSON` | `{ color: 'blue' }` |

Part of [spcnd-ecom](../../README.md).
