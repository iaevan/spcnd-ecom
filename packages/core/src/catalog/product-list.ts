import type { Schema, SpcndDb } from '@spacendigital/db';
import type { PaginatedResult, StockStatus } from '@spacendigital/types';
import {
  type AnyColumn,
  type SQL,
  and,
  asc,
  desc,
  eq,
  exists,
  gte,
  inArray,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import type { Product } from '../entities.js';
import type { SettingsService } from '../settings/service.js';

export const PRODUCT_ORDERS = [
  'date',
  'modified',
  'id',
  'title',
  'menu_order',
  'price',
  'popularity',
  'rating',
  'stock',
] as const;

export interface ProductListQuery {
  page?: number;
  perPage?: number;
  /** `any` is everything but the trash. */
  status?: Product['status'] | 'any';
  /** Only what a shopper should find there, going by each product's visibility. */
  shownIn?: 'catalog' | 'search';
  type?: Product['type'];
  featured?: boolean;
  /** Products in this category, and in the ones inside it. */
  categoryId?: number;
  tagId?: number;
  brandId?: number;
  onSale?: boolean;
  stockStatus?: StockStatus;
  /** Running low, but not sold out: see `runningLow`. */
  lowStock?: boolean;
  /** Fixed-decimal strings, compared against product_meta_lookup min/max price. */
  minPrice?: string;
  maxPrice?: string;
  /**
   * A part of the name, a tag, or the SKU or barcode of the product or one of
   * its variations. Use SearchAdapter for real search.
   */
  search?: string;
  include?: number[];
  exclude?: number[];
  /** `stock` is how many are left, of the variation with the fewest. */
  orderBy?: (typeof PRODUCT_ORDERS)[number];
  order?: 'asc' | 'desc';
}

/** Products by status, for the tabs above a list. The rest leaves the trash out. */
export interface ProductCounts extends Record<Product['status'], number> {
  all: number;
  lowStock: number;
  outOfStock: number;
}

interface Deps {
  db: SpcndDb;
  settings: SettingsService;
}

export async function listProducts(
  { db, settings }: Deps,
  query: ProductListQuery,
): Promise<PaginatedResult<Product>> {
  const s = db.schema;
  const d = db.drizzle;
  const page = Math.max(1, query.page ?? 1);
  const perPage = Math.min(100, Math.max(1, query.perPage ?? 10));

  const conds: (SQL | undefined)[] = [
    query.status === 'any'
      ? ne(s.products.status, 'trash')
      : eq(s.products.status, query.status ?? 'publish'),
  ];
  if (query.shownIn) {
    conds.push(inArray(s.products.catalogVisibility, ['visible', query.shownIn]));
    if (await settings.getBool('hide_out_of_stock_items')) {
      conds.push(ne(s.products.stockStatus, 'outofstock'));
    }
  }
  if (query.type) conds.push(eq(s.products.type, query.type));
  if (query.featured !== undefined) conds.push(eq(s.products.featured, query.featured));
  if (query.include?.length) conds.push(inArray(s.products.id, query.include));
  if (query.exclude?.length) conds.push(notInArray(s.products.id, query.exclude));
  if (query.categoryId !== undefined) {
    const map = s.productCategoryMap;
    const categories = await withInside(db, query.categoryId);
    const found = d.select({ id: map.productId }).from(map);
    conds.push(inArray(s.products.id, found.where(inArray(map.categoryId, categories))));
  }
  if (query.tagId !== undefined) {
    const map = s.productTagMap;
    const found = d.select({ id: map.productId }).from(map).where(eq(map.tagId, query.tagId));
    conds.push(inArray(s.products.id, found));
  }
  if (query.brandId !== undefined) conds.push(eq(s.products.brandId, query.brandId));
  if (query.onSale !== undefined) conds.push(eq(s.productMetaLookup.onsale, query.onSale));
  if (query.stockStatus) conds.push(eq(s.productMetaLookup.stockStatus, query.stockStatus));
  if (query.lowStock) {
    conds.push(runningLow(db, await settings.getInt('notify_low_stock_amount')));
  }
  if (query.minPrice !== undefined) conds.push(gte(s.productMetaLookup.minPrice, query.minPrice));
  if (query.maxPrice !== undefined) conds.push(lte(s.productMetaLookup.maxPrice, query.maxPrice));
  if (query.search) conds.push(matching(db, query.search));
  const where = and(...conds);

  const rows = await d
    .select({ product: s.products })
    .from(s.products)
    .leftJoin(s.productMetaLookup, eq(s.productMetaLookup.productId, s.products.id))
    .where(where)
    .orderBy(...inOrder(s, query), asc(s.products.id))
    .limit(perPage)
    .offset((page - 1) * perPage);
  const counted = await d
    .select({ count: sql<number>`count(*)` })
    .from(s.products)
    .leftJoin(s.productMetaLookup, eq(s.productMetaLookup.productId, s.products.id))
    .where(where);
  const total = Number(counted[0]?.count ?? 0);

  return {
    items: rows.map((r) => r.product),
    total,
    totalPages: Math.ceil(total / perPage),
    page,
    perPage,
  };
}

export async function countProducts({ db, settings }: Deps): Promise<ProductCounts> {
  const { products: t } = db.schema;
  const count = async (where: SQL | undefined) => {
    const rows = await db.drizzle
      .select({ status: t.status, count: sql<number>`count(*)` })
      .from(t)
      .where(where)
      .groupBy(t.status);
    return rows.map((row) => ({ status: row.status, count: Number(row.count) }));
  };
  const total = (rows: { count: number }[]) => rows.reduce((sum, row) => sum + row.count, 0);
  const kept = ne(t.status, 'trash');
  const low = runningLow(db, await settings.getInt('notify_low_stock_amount'));

  const counts = { publish: 0, draft: 0, pending: 0, private: 0, trash: 0 };
  for (const row of await count(undefined)) counts[row.status] = row.count;
  return {
    ...counts,
    all: Object.values(counts).reduce((sum, n) => sum + n, 0) - counts.trash,
    lowStock: total(await count(and(kept, low))),
    outOfStock: total(await count(and(kept, eq(t.stockStatus, 'outofstock')))),
  };
}

/**
 * Products that have few left, going by the number on the variation, else the
 * one on the product, else the shop's own. Sold out is not running low.
 */
export function runningLow(db: SpcndDb, shopAmount: number): SQL | undefined {
  const { products: p, productVariations: v } = db.schema;
  // SQLite counts stock in thousandths, and these numbers in ones.
  const one = sql.raw(db.dialect === 'sqlite' ? '1000' : '1');
  const shop = sql.param(shopAmount);
  const own = and(
    eq(p.manageStock, true),
    eq(p.stockStatus, 'instock'),
    sql`${p.stockQuantity} <= coalesce(${p.lowStockAmount}, ${shop}) * ${one}`,
  );
  const few = and(
    eq(v.productId, p.id),
    eq(v.enabled, true),
    eq(v.manageStock, 'yes'),
    eq(v.stockStatus, 'instock'),
    sql`${v.stockQuantity} <= coalesce(${v.lowStockAmount}, ${p.lowStockAmount}, ${shop}) * ${one}`,
  );
  return or(own, exists(db.drizzle.select({ id: v.id }).from(v).where(few)));
}

function matching(db: SpcndDb, words: string): SQL | undefined {
  const { products: p, productVariations: v, productTags: t, productTagMap: map } = db.schema;
  const d = db.drizzle;
  // "%" and "_" are wildcards to the database, but not to who typed them.
  const pattern = `%${words.trim().replace(/[!%_]/g, '!$&')}%`;
  const has = (column: AnyColumn) =>
    sql`lower(${column}) LIKE lower(${sql.param(pattern)}) ESCAPE '!'`;
  const variations = d
    .select({ id: v.productId })
    .from(v)
    .where(or(has(v.sku), has(v.globalUniqueId)));
  const tagged = d
    .select({ id: map.productId })
    .from(map)
    .innerJoin(t, eq(t.id, map.tagId))
    .where(has(t.name));
  return or(
    has(p.name),
    has(p.sku),
    has(p.globalUniqueId),
    inArray(p.id, variations),
    inArray(p.id, tagged),
  );
}

/** This category and every one inside it, however deep. */
async function withInside(db: SpcndDb, id: number): Promise<number[]> {
  const { productCategories: t } = db.schema;
  const all = await db.drizzle.select({ id: t.id, parentId: t.parentId }).from(t);
  const found = new Set([id]);
  for (const at of found) {
    for (const row of all) if (row.parentId === at) found.add(row.id);
  }
  return [...found];
}

function inOrder(s: Schema, { orderBy = 'date', order }: ProductListQuery): SQL[] {
  // WC defaults: menu_order/title ascending, everything else descending.
  const usual = orderBy === 'menu_order' || orderBy === 'title' ? 'asc' : 'desc';
  const inDirection = (order ?? usual) === 'asc' ? asc : desc;
  if (orderBy === 'stock') {
    const { products: p, productVariations: v } = s;
    const left = sql`coalesce(
      (SELECT min(${v.stockQuantity}) FROM ${v}
        WHERE ${v.productId} = ${p.id} AND ${eq(v.enabled, true)} AND ${eq(v.manageStock, 'yes')}),
      ${p.stockQuantity}
    )`;
    // What isn't counted comes last, whichever way.
    return [asc(sql`CASE WHEN ${left} IS NULL THEN 1 ELSE 0 END`), inDirection(left)];
  }
  const column = {
    date: s.products.dateCreated,
    modified: s.products.dateModified,
    id: s.products.id,
    title: s.products.name,
    menu_order: s.products.menuOrder,
    price: s.productMetaLookup.minPrice,
    popularity: s.productMetaLookup.totalSales,
    rating: s.productMetaLookup.averageRating,
  }[orderBy];
  return [inDirection(column)];
}
