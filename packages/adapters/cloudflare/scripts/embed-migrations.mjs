// A Worker has no disk to read migrations from, so the SQL files of
// @spacendigital/db become a module. Runs before every build; never edit its output.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, '../../../db/migrations/sqlite');
const files = readdirSync(source)
  .filter((file) => file.endsWith('.sql') && !file.endsWith('.down.sql'))
  .sort()
  .map((file) => ({
    name: file.replace(/\.sql$/, ''),
    sql: readFileSync(join(source, file), 'utf8'),
  }));

writeFileSync(
  join(here, '../src/migrations.generated.ts'),
  `// Made by scripts/embed-migrations.mjs.
import type { MigrationFile } from '@spacendigital/db';

export const migrations: MigrationFile[] = ${JSON.stringify(files, null, 2)};
`,
);
