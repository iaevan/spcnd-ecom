import type { SpcndDb } from '@spacendigital/db';
import { type AnyColumn, inArray } from 'drizzle-orm';
import { InvalidFieldError } from '../errors.js';

/** An error that names the field when one of these ids isn't in the table. */
export async function checkExist(
  db: SpcndDb,
  field: string,
  table: { id: AnyColumn },
  ids: number[],
): Promise<void> {
  if (ids.length === 0) return;
  // Every table has an id column, and that is all this reads.
  const t = table as unknown as typeof db.schema.media;
  const rows = await db.drizzle.select({ id: t.id }).from(t).where(inArray(t.id, ids));
  const missing = ids.find((id) => !rows.some((row) => row.id === id));
  if (missing !== undefined) {
    throw new InvalidFieldError(field, `"${field}" has ${missing}, which doesn't exist.`);
  }
}
