import { readFileSync } from 'node:fs';
import { adminCommand } from './admin-command.js';
import { dbCommand } from './db-commands.js';
import { initCommand } from './init.js';
import { parseArgs } from './util.js';

export { applyInit, answersFromFlags, mergeEnv, renderConfig, type InitAnswers } from './init.js';
export { dbCommand } from './db-commands.js';
export { adminCommand } from './admin-command.js';
export { parseArgs, dbConfigFor, resolveDbUrl, readEnvFile } from './util.js';

const HELP = `spcnd-ecom — A free and open source commerce engine for JavaScript

Usage:
  spcnd-ecom init                     interactive setup (config, .env, scripts, database)
  spcnd-ecom init --yes [--db url] [--store-url url] [--email console|smtp|resend|sendgrid]
                        [--no-seed] [--discover] [--admin-email you@x.com] [--skip-db]
  spcnd-ecom db migrate               apply pending migrations
  spcnd-ecom db rollback --to <N>     roll back to migration N
  spcnd-ecom db seed --file seed.json idempotent seed
  spcnd-ecom db sync-lookups --rebuild  rebuild analytics lookup tables
  spcnd-ecom admin create --email you@example.com   create or promote an admin

The database URL comes from --db, SPCND_DB_URL or ./.env (default ./spcnd.db).
Admin passwords come from a hidden prompt or SPCND_ADMIN_PASSWORD; they are never written to files.`;

function version(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string;
    };
    return pkg.version;
  } catch {
    return 'unknown';
  }
}

/** Entry point shared by `spcnd-ecom` (meta-package) and `spcnd` bins. */
export async function run(argv: string[]): Promise<void> {
  const args = parseArgs(argv);
  const command = args._[0];
  if (args.flags.version === true) {
    console.log(version());
    return;
  }
  switch (command) {
    case 'init':
      return initCommand(args);
    case 'db':
      return dbCommand(args);
    case 'admin':
      return adminCommand(args);
    case undefined:
    case 'help':
      console.log(HELP);
      return;
    default:
      throw new Error(`Unknown command "${command}".\n\n${HELP}`);
  }
}
