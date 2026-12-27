import { type AnyColumn, type SQL, and, sql } from 'drizzle-orm';

/**
 * Whether a column has this in it, in capitals or not. Postgres tells them
 * apart in a plain LIKE, and "%" and "_" mean something to it but not to a person.
 */
export function contains(column: AnyColumn, word: string): SQL {
  const pattern = `%${word.replace(/[!%_]/g, '!$&')}%`;
  return sql`lower(${column}) LIKE lower(${sql.param(pattern)}) ESCAPE '!'`;
}

/** Each word has to be found, in any order: "lovelace ada" finds Ada Lovelace. */
export function everyWord(
  search: string,
  found: (word: string) => SQL | undefined,
): SQL | undefined {
  const words = search.trim().split(/\s+/).filter(Boolean).slice(0, 10);
  return and(...words.map(found));
}
