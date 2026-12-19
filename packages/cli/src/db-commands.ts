import { readFileSync } from 'node:fs';
import { rebuildAllLookups } from '@spacendigital/analytics';
import { hashPassword } from '@spacendigital/auth';
import { type SeedData, migrate, rollback, runSeed } from '@spacendigital/db';
import { type ParsedArgs, dbConfigFor, resolveDbUrl } from './util.js';

type Log = (message: string) => void;

/** `spcnd-ecom db <migrate|rollback|seed|sync-lookups>` */
export async function dbCommand(args: ParsedArgs, log: Log = console.log): Promise<void> {
  const sub = args._[1];
  const url = resolveDbUrl(args);
  const db = await dbConfigFor(url).connect();
  try {
    switch (sub) {
      case 'migrate': {
        const applied = await migrate(db);
        log(applied.length ? `Applied: ${applied.join(', ')}` : 'Already up to date');
        break;
      }
      case 'rollback': {
        const to = Number(args.flags.to);
        if (args.flags.to === undefined || !Number.isInteger(to) || to < 0) {
          throw new Error(
            'Usage: spcnd-ecom db rollback --to <N>  (keeps migrations up to number N; 0 drops everything)',
          );
        }
        const reverted = await rollback(db, to);
        log(reverted.length ? `Rolled back: ${reverted.join(', ')}` : 'Nothing to roll back');
        break;
      }
      case 'seed': {
        const file = args.flags.file;
        if (typeof file !== 'string') throw new Error('Usage: spcnd-ecom db seed --file seed.json');
        const seed = JSON.parse(readFileSync(file, 'utf8')) as SeedData;
        await runSeed(db, seed, { hashPassword, log });
        log('Seed complete');
        break;
      }
      case 'sync-lookups': {
        if (args.flags.rebuild !== true) {
          throw new Error('Usage: spcnd-ecom db sync-lookups --rebuild');
        }
        const result = await rebuildAllLookups(db);
        log(`Analytics lookups rebuilt: ${result.orders} orders, ${result.customers} customers`);
        break;
      }
      default:
        throw new Error('Usage: spcnd-ecom db <migrate|rollback|seed|sync-lookups>');
    }
  } finally {
    await db.close();
  }
}
