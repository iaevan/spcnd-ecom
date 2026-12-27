import type { SpcndDb } from '@spacendigital/db';
import type { ProductOption } from '@spacendigital/types';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Media, Product } from '../entities.js';
import { optionsOf } from './variations.js';

/** A category, a tag or the brand of a product. */
export interface ProductTerm {
  id: number;
  name: string;
  slug: string;
}

export type ProductImage = Pick<Media, 'id' | 'url' | 'alt' | 'width' | 'height'>;

/** A name and a value that a theme or a plugin reads. */
export interface ExtraField {
  name: string;
  value: string;
}

/** A product as a list shows it. */
export interface ProductSummary extends Product {
  /** The cover. */
  image: ProductImage | null;
  brand: ProductTerm | null;
  categories: ProductTerm[];
}

/** A product with everything that is saved with it, apart from its variations. */
export interface ProductDetails extends ProductSummary {
  /** The cover first, then the others in order. */
  images: ProductImage[];
  options: ProductOption[];
  tags: ProductTerm[];
  upsellIds: number[];
  crosssellIds: number[];
  groupedIds: number[];
  /** What search engines show. Empty: the product's own name and words. */
  seoTitle: string;
  seoDescription: string;
  extraFields: ExtraField[];
}

/**
 * These live in product_meta. As in WooCommerce, a key that starts with an
 * underscore belongs to the system and is no extra field.
 */
export const SEO_KEYS = {
  seoTitle: '_spcnd_seo_title',
  seoDescription: '_spcnd_seo_description',
} as const;

const imageIdsOf = (product: Product): number[] => [
  ...new Set([product.imageId, ...(product.galleryImageIds ?? [])].filter((id) => id !== null)),
];

/** Pictures by id. One that has been deleted is left out. */
async function loadImages(db: SpcndDb, ids: number[]): Promise<Map<number, ProductImage>> {
  if (ids.length === 0) return new Map();
  const { media } = db.schema;
  const rows = await db.drizzle
    .select({
      id: media.id,
      url: media.url,
      alt: media.alt,
      width: media.width,
      height: media.height,
    })
    .from(media)
    .where(inArray(media.id, [...new Set(ids)]));
  return new Map(rows.map((row) => [row.id, row]));
}

async function loadCategories(db: SpcndDb, ids: number[]): Promise<Map<number, ProductTerm[]>> {
  const found = new Map<number, ProductTerm[]>(ids.map((id) => [id, []]));
  if (ids.length === 0) return found;
  const { productCategories: t, productCategoryMap: map } = db.schema;
  const rows = await db.drizzle
    .select({ productId: map.productId, id: t.id, name: t.name, slug: t.slug })
    .from(map)
    .innerJoin(t, eq(t.id, map.categoryId))
    .where(inArray(map.productId, ids))
    .orderBy(asc(t.sortOrder), asc(t.name), asc(t.id));
  for (const { productId, ...term } of rows) found.get(productId)?.push(term);
  return found;
}

async function loadBrands(db: SpcndDb, products: Product[]): Promise<Map<number, ProductTerm>> {
  const ids = new Set(products.map((product) => product.brandId).filter((id) => id !== null));
  if (ids.size === 0) return new Map();
  const { productBrands: t } = db.schema;
  const rows = await db.drizzle
    .select({ id: t.id, name: t.name, slug: t.slug })
    .from(t)
    .where(inArray(t.id, [...ids]));
  return new Map(rows.map((row) => [row.id, row]));
}

/** Adds the cover, the brand and the categories to a page of products, in three queries. */
export async function summarize(db: SpcndDb, products: Product[]): Promise<ProductSummary[]> {
  const images = await loadImages(db, products.flatMap(imageIdsOf));
  const categories = await loadCategories(
    db,
    products.map((product) => product.id),
  );
  const brands = await loadBrands(db, products);
  return products.map((product) => ({
    ...product,
    brand: brands.get(product.brandId ?? 0) ?? null,
    image: images.get(imageIdsOf(product).find((id) => images.has(id)) ?? 0) ?? null,
    categories: categories.get(product.id) ?? [],
  }));
}

/** Reads what is saved beside the product row. */
export async function loadDetails(
  db: SpcndDb,
  product: Product,
): Promise<Omit<ProductDetails, 'upsellIds' | 'crosssellIds' | 'groupedIds'>> {
  const { productTags: t, productTagMap: map, productMeta: meta } = db.schema;
  const ids = imageIdsOf(product);
  const byId = await loadImages(db, ids);
  const images = ids.map((id) => byId.get(id)).filter((image) => image !== undefined);
  const categories = (await loadCategories(db, [product.id])).get(product.id) ?? [];
  const brand = (await loadBrands(db, [product])).get(product.brandId ?? 0) ?? null;
  const tags = await db.drizzle
    .select({ id: t.id, name: t.name, slug: t.slug })
    .from(map)
    .innerJoin(t, eq(t.id, map.tagId))
    .where(eq(map.productId, product.id))
    .orderBy(asc(t.id));
  const fields = await db.drizzle
    .select({ name: meta.key, value: meta.value })
    .from(meta)
    .where(eq(meta.productId, product.id))
    .orderBy(asc(meta.id));
  const own = (key: string) => fields.find((field) => field.name === key)?.value ?? '';
  return {
    ...product,
    image: images[0] ?? null,
    images,
    options: optionsOf(product),
    brand,
    categories,
    tags,
    seoTitle: own(SEO_KEYS.seoTitle),
    seoDescription: own(SEO_KEYS.seoDescription),
    extraFields: fields
      .filter((field) => !field.name.startsWith('_'))
      .map(({ name, value }) => ({ name, value: value ?? '' })),
  };
}

/** Saves the words for search engines. An empty one goes back to the product's own. */
export async function writeSeo(
  tx: SpcndDb,
  productId: number,
  input: Partial<Record<keyof typeof SEO_KEYS, string | null>>,
): Promise<void> {
  const { productMeta: meta } = tx.schema;
  for (const field of ['seoTitle', 'seoDescription'] as const) {
    const value = input[field];
    if (value === undefined) continue;
    const key = SEO_KEYS[field];
    await tx.drizzle.delete(meta).where(and(eq(meta.productId, productId), eq(meta.key, key)));
    const words = value?.trim();
    if (words) await tx.drizzle.insert(meta).values({ productId, key, value: words });
  }
}

/** Replaces the extra fields and leaves what the system keeps there alone. */
export async function writeExtraFields(
  tx: SpcndDb,
  productId: number,
  fields: ExtraField[],
): Promise<void> {
  const { productMeta: meta } = tx.schema;
  await tx.drizzle
    .delete(meta)
    .where(and(eq(meta.productId, productId), sql`substr(${meta.key}, 1, 1) <> '_'`));
  for (const { name, value } of fields) {
    await tx.drizzle.insert(meta).values({ productId, key: name, value });
  }
}
