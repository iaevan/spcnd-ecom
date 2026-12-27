import type { SpcndDb } from '@spacendigital/db';
import type { CategoryDisplayType } from '@spacendigital/types';
import { asc, eq, ne, sql } from 'drizzle-orm';
import type { ProductCategory, ProductTag } from '../entities.js';
import { InvalidFieldError, NotFoundError } from '../errors.js';
import { slugify } from '../utils.js';

export interface TagInput {
  name?: string;
  /** The end of its address in the shop. Made from the name when it's left out. */
  slug?: string;
  description?: string;
}

export interface CategoryInput extends TagInput {
  /** The category this one is inside; `null` puts it at the top. */
  parentId?: number | null;
  sortOrder?: number;
  displayType?: CategoryDisplayType;
}

/** How many products a category or a tag has. */
export type Counted<T> = T & { count: number };

const MAX_NAME = 200;

/** Categories and tags. */
export class TaxonomyService {
  constructor(private readonly deps: { db: SpcndDb }) {}

  /** Every category with its number of products. Shoppers only count published ones. */
  async categories(count: 'published' | 'all' = 'all'): Promise<Counted<ProductCategory>[]> {
    const { drizzle, schema: s } = this.deps.db;
    const t = s.productCategories;
    const rows = await drizzle.select().from(t).orderBy(asc(t.sortOrder), asc(t.name), asc(t.id));
    const map = s.productCategoryMap;
    const counts = await drizzle
      .select({ id: map.categoryId, count: sql<number>`count(*)` })
      .from(map)
      .innerJoin(s.products, eq(s.products.id, map.productId))
      .where(this.counting(count))
      .groupBy(map.categoryId);
    return withCounts(rows, counts);
  }

  /** Every tag with its number of products. */
  async tags(count: 'published' | 'all' = 'all'): Promise<Counted<ProductTag>[]> {
    const { drizzle, schema: s } = this.deps.db;
    const t = s.productTags;
    const rows = await drizzle.select().from(t).orderBy(asc(t.name), asc(t.id));
    const map = s.productTagMap;
    const counts = await drizzle
      .select({ id: map.tagId, count: sql<number>`count(*)` })
      .from(map)
      .innerJoin(s.products, eq(s.products.id, map.productId))
      .where(this.counting(count))
      .groupBy(map.tagId);
    return withCounts(rows, counts);
  }

  async createCategory(input: CategoryInput): Promise<ProductCategory> {
    return this.deps.db.transaction(async (tx) => {
      const t = tx.schema.productCategories;
      const name = checkName(input.name);
      const parentId = input.parentId ?? null;
      const all = await tx.drizzle.select().from(t);
      checkPlace(all, { name, parentId });
      const slug = freeSlug(all, input.slug ?? name, 'category');
      const { description = '', sortOrder = 0, displayType = 'default' } = input;
      await tx.drizzle
        .insert(t)
        .values({ name, slug, description, parentId, sortOrder, displayType });
      return (await tx.drizzle.select().from(t).where(eq(t.slug, slug)))[0] as ProductCategory;
    });
  }

  async updateCategory(id: number, input: CategoryInput): Promise<ProductCategory> {
    return this.deps.db.transaction(async (tx) => {
      const t = tx.schema.productCategories;
      const all = await tx.drizzle.select().from(t);
      const current = all.find((row) => row.id === id);
      if (!current) throw new NotFoundError('Category', id);
      const next = { ...current, ...given(input) };
      next.name = checkName(next.name);
      checkPlace(all, next);
      if (input.slug !== undefined) next.slug = freeSlug(all, input.slug, 'category', id);
      await tx.drizzle.update(t).set(next).where(eq(t.id, id));
      return next;
    });
  }

  /** The categories inside it move up to where it was. Its products stay. */
  async deleteCategory(id: number): Promise<ProductCategory> {
    return this.deps.db.transaction(async (tx) => {
      const t = tx.schema.productCategories;
      const category = (await tx.drizzle.select().from(t).where(eq(t.id, id)))[0];
      if (!category) throw new NotFoundError('Category', id);
      await tx.drizzle.update(t).set({ parentId: category.parentId }).where(eq(t.parentId, id));
      await tx.drizzle.delete(t).where(eq(t.id, id));
      return category;
    });
  }

  async createTag(input: TagInput): Promise<ProductTag> {
    return this.deps.db.transaction(async (tx) => {
      const name = checkName(input.name);
      const all = await tx.drizzle.select().from(tx.schema.productTags);
      checkTagName(all, name);
      return insertTag(tx, all, { ...input, name });
    });
  }

  async updateTag(id: number, input: TagInput): Promise<ProductTag> {
    return this.deps.db.transaction(async (tx) => {
      const t = tx.schema.productTags;
      const all = await tx.drizzle.select().from(t);
      const current = all.find((row) => row.id === id);
      if (!current) throw new NotFoundError('Tag', id);
      const next = { ...current, ...given(input) };
      next.name = checkName(next.name);
      checkTagName(all, next.name, id);
      if (input.slug !== undefined) next.slug = freeSlug(all, input.slug, 'tag', id);
      await tx.drizzle.update(t).set(next).where(eq(t.id, id));
      return next;
    });
  }

  async deleteTag(id: number): Promise<ProductTag> {
    const { drizzle, schema } = this.deps.db;
    const t = schema.productTags;
    const tag = (await drizzle.select().from(t).where(eq(t.id, id)))[0];
    if (!tag) throw new NotFoundError('Tag', id);
    await drizzle.delete(t).where(eq(t.id, id));
    return tag;
  }

  private counting(count: 'published' | 'all') {
    const { status } = this.deps.db.schema.products;
    return count === 'published' ? eq(status, 'publish') : ne(status, 'trash');
  }
}

/** The ids of these tags, making the ones that aren't there yet. */
export async function tagIdsByName(tx: SpcndDb, names: string[]): Promise<number[]> {
  const all = await tx.drizzle.select().from(tx.schema.productTags);
  const ids = new Set<number>();
  for (const word of names) {
    const name = checkName(word, 'tagNames');
    let tag = all.find((row) => same(row.name, name));
    if (!tag) {
      tag = await insertTag(tx, all, { name });
      all.push(tag);
    }
    ids.add(tag.id);
  }
  return [...ids];
}

async function insertTag(
  tx: SpcndDb,
  all: ProductTag[],
  { name, slug: wanted, description = '' }: TagInput & { name: string },
): Promise<ProductTag> {
  const t = tx.schema.productTags;
  const slug = freeSlug(all, wanted ?? name, 'tag');
  await tx.drizzle.insert(t).values({ name, slug, description });
  return (await tx.drizzle.select().from(t).where(eq(t.slug, slug)))[0] as ProductTag;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Only what was sent, so that a field left out stays as it is. */
function given<T extends object>(input: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

function checkName(name: string | undefined, field = 'name'): string {
  const clean = (name ?? '').trim();
  if (!clean) throw new InvalidFieldError(field, `"${field}" can't be empty.`);
  if (clean.length > MAX_NAME) {
    throw new InvalidFieldError(field, `"${field}" can have ${MAX_NAME} characters at most.`);
  }
  return clean;
}

function checkTagName(all: ProductTag[], name: string, id?: number): void {
  if (all.some((row) => row.id !== id && same(row.name, name))) {
    throw new InvalidFieldError('name', `There is a tag called "${name}" already.`);
  }
}

/** A category needs a parent that exists and isn't inside it, and a name of its own there. */
function checkPlace(
  all: ProductCategory[],
  { id, name, parentId }: Pick<ProductCategory, 'name' | 'parentId'> & { id?: number },
): void {
  const seen = new Set<number>();
  for (let at = parentId; at !== null && !seen.has(at); ) {
    seen.add(at);
    if (at === id) {
      throw new InvalidFieldError('parentId', "A category can't be inside itself.");
    }
    const parent = all.find((row) => row.id === at);
    if (!parent) throw new InvalidFieldError('parentId', `There is no category ${at}.`);
    at = parent.parentId;
  }
  if (all.some((row) => row.id !== id && row.parentId === parentId && same(row.name, name))) {
    throw new InvalidFieldError('name', `There is a category called "${name}" there already.`);
  }
}

function freeSlug(
  all: { id: number; slug: string }[],
  words: string,
  fallback: string,
  id?: number,
): string {
  const base = slugify(words).slice(0, MAX_NAME - 6) || fallback;
  const taken = new Set(all.filter((row) => row.id !== id).map((row) => row.slug));
  for (let i = 1; ; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    if (!taken.has(slug)) return slug;
  }
}

function withCounts<T extends { id: number }>(
  rows: T[],
  counts: { id: number; count: number }[],
): Counted<T>[] {
  const byId = new Map(counts.map((row) => [row.id, Number(row.count)]));
  return rows.map((row) => ({ ...row, count: byId.get(row.id) ?? 0 }));
}
