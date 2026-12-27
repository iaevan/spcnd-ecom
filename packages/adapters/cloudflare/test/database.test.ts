import type { SpcndDb } from '@spacendigital/db';
import { describe, expect, it } from 'vitest';
import { fitQuery } from '../src/fit-query.js';
import { inside, newShop } from './helpers.js';

const pause = () => new Promise((resolve) => setTimeout(resolve, 1));
const setNote = (db: SpcndDb, value: string) =>
  db.queryRaw("UPDATE settings_string SET value = ? WHERE key = 'note'", [value]);
const note = async (db: SpcndDb) =>
  (await db.queryRaw("SELECT value FROM settings_string WHERE key = 'note'"))[0]?.value;

async function withNote(fn: (db: SpcndDb) => Promise<void>) {
  await inside(newShop(), async ({ core }) => {
    await core.db.queryRaw("INSERT INTO settings_string (key, value) VALUES ('note', 'old')");
    await fn(core.db);
  });
}

describe('transactions', () => {
  it('undo everything when the work fails, also after waiting for something', () =>
    withNote(async (db) => {
      const work = db.transaction(async () => {
        await setNote(db, 'half');
        await pause();
        await setNote(db, 'more');
        throw new Error('failed');
      });
      await expect(work).rejects.toThrow('failed');
      expect(await note(db)).toBe('old');
    }));

  it('take everything inside along, however deep', () =>
    withNote(async (db) => {
      const work = db.transaction(async () => {
        await db.transaction(async () => {
          await setNote(db, 'inner');
        });
        throw new Error('failed');
      });
      await expect(work).rejects.toThrow('failed');
      expect(await note(db)).toBe('old');
    }));

  it('wait for each other', () =>
    withNote(async (db) => {
      const append = (letter: string) =>
        db.transaction(async () => {
          const before = await note(db);
          await pause();
          await setNote(db, `${before}${letter}`);
        });
      await Promise.all([append('a'), append('b'), append('c')]);
      expect(await note(db)).toBe('oldabc');
    }));
});

describe('fitQuery', () => {
  const list = (count: number) => Array.from({ length: count }, (_, i) => i);

  it('leaves a query alone that Cloudflare takes as it is', () => {
    const text = 'select * from "t" where "t"."a" like ? and "b" = ?';
    expect(fitQuery(text, ['%x%', 1])).toEqual({ text, params: ['%x%', 1] });
  });

  it('keeps every value and its type beyond 100 of them', () =>
    withNote(async (db) => {
      const values = [...list(120), 'it\'s "quoted" ?', 'নীল', null, 1.5];
      await db.queryRaw('CREATE TABLE "kept?" ("value?")');
      await db.queryRaw(
        `INSERT INTO "kept?" ("value?") VALUES ('?'), ${values.map(() => '(?)').join(', ')}`,
        values,
      );
      const rows = await db.queryRaw('SELECT "value?" AS value FROM "kept?" ORDER BY rowid');
      expect(rows.map((row) => row.value)).toEqual(['?', ...values]);
    }));

  it('finds what LIKE would find, for text that is too long for LIKE', () =>
    withNote(async (db) => {
      const name = 'নীল রঙের সুতি টি শার্ট বড় সাইজ XL';
      const find = (term: string, more: number[] = []) =>
        db.queryRaw(
          `select 1 from (select ? as "name") "t" where "t"."name" like ? and 1 in (${[1, ...more].map(() => '?').join(', ')})`,
          [name, `%${term}%`, 1, ...more],
        );
      expect(await find('রঙের সুতি টি শার্ট বড় সাইজ xl')).toHaveLength(1);
      expect(await find('রঙের সুতি টি শার্ট বড় সাইজ xs')).toHaveLength(0);
      expect(await find('রঙের সুতি টি শার্ট বড় সাইজ xl', list(150))).toHaveLength(1);
    }));
});
