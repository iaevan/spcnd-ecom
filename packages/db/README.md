# @spacendigital/db

Drizzle schemas for SQLite, PostgreSQL and MySQL, migrations and an idempotent seeder.

```ts
import { migrate, postgres, rollback, runSeed, sqlite } from '@spacendigital/db';

const db = await sqlite('./spcnd.db').connect(); // or postgres(url) / mysql(url)
await migrate(db);
await runSeed(db, seedData);
await rollback(db, 1);
```

The SQLite schema is the canonical typing; PostgreSQL and MySQL mirror it table
for table (a parity test checks this). Search uses FTS5, tsvector or FULLTEXT
depending on the dialect. MySQL has to be 8.0.13 or newer, the first version
that takes a default value for text and JSON columns.

Part of [spcnd-ecom](../../README.md).
