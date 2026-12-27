import type { SpcndDb } from '@spacendigital/db';
import { type SQL, sql } from 'drizzle-orm';
import { tables } from './tables.js';

export type Contacts = ReturnType<typeof tables>['contacts'];
export type Contact = Contacts['$inferSelect'];

/** Writing the line back unchanged locks it, so that two requests can't both change it. */
export async function lock(tx: SpcndDb, where: SQL): Promise<Contact | undefined> {
  const { contacts } = tables(tx);
  await tx.drizzle
    .update(contacts)
    .set({ status: sql`${contacts.status}` })
    .where(where);
  const [contact] = await tx.drizzle.select().from(contacts).where(where);
  return contact;
}
