import { isCancel, password as passwordPrompt } from '@clack/prompts';
import { AUTH_SERVICE, createAuthPlugin } from '@spacendigital/auth';
import { createSpcndCore } from '@spacendigital/core';
import { migrate } from '@spacendigital/db';
import { type ParsedArgs, dbConfigFor, resolveDbUrl } from './util.js';

/**
 * `spcnd-ecom admin create --email you@example.com` — creates (or promotes)
 * an admin. The password comes from SPCND_ADMIN_PASSWORD or a hidden prompt;
 * it is never written to a file.
 */
export async function adminCommand(args: ParsedArgs, log: (m: string) => void = console.log) {
  if (args._[1] !== 'create') throw new Error('Usage: spcnd-ecom admin create --email <email>');
  const email = typeof args.flags.email === 'string' ? args.flags.email : '';
  if (!email.includes('@')) throw new Error('Usage: spcnd-ecom admin create --email <email>');
  let password = process.env.SPCND_ADMIN_PASSWORD ?? '';
  if (!password) {
    const answer = await passwordPrompt({
      message: `Password for ${email} (min 8 characters)`,
      validate: (v) => (v && v.length >= 8 ? undefined : 'At least 8 characters'),
    });
    if (isCancel(answer)) throw new Error('Cancelled');
    password = answer;
  }
  const db = await dbConfigFor(resolveDbUrl(args)).connect();
  await migrate(db);
  const core = await createSpcndCore({ db, plugins: [createAuthPlugin()] });
  try {
    const auth = core.container.resolve(AUTH_SERVICE);
    const existing = await core.customers.findByEmail(email);
    if (existing) {
      await core.customers.update(existing.id, { role: 'admin' });
      await auth.setPassword(existing.id, password);
      log(`Updated ${email}: role admin, new password set.`);
    } else {
      await auth.register({ email, password, role: 'admin' });
      log(`Created admin ${email}.`);
    }
  } finally {
    await core.close();
  }
}
