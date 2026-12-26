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

Part of [spcnd-ecom](../../README.md).
