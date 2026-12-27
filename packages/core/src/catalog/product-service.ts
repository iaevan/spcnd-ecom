import type { SpcndDb } from '@spacendigital/db';
import type { TypedBus } from '@spacendigital/plugin-system';
import {
  type DefaultAttributeData,
  Money,
  type PaginatedResult,
  type ProductChoices,
  type ProductOption,
  type StockStatus,
  type VariationChoice,
} from '@spacendigital/types';
import {
  type AnyColumn,
  type SQL,
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lte,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import type { NewProduct, NewProductVariation, Product, ProductVariation } from '../entities.js';
import { InvalidFieldError, NotFoundError, SpcndError } from '../errors.js';
import {
  filterProductIdBySku,
  filterProductIsInStock,
  filterProductIsOnSale,
  filterProductIsPurchasable,
  filterProductIsVisible,
  productBeforeDelete,
  productBeforeStockSet,
  productCreated,
  productDeleted,
  productRead,
  productSaveAfter,
  productSaveBefore,
  productStockSet,
  productStockStatusSet,
  productTrashed,
  productTypeChanged,
  productUpdated,
  productUpdatedProps,
  productVisibilitySet,
  variableProductSync,
  variationBeforeStockSet,
  variationStockSet,
  variationStockStatusSet,
} from '../events.js';
import type { SettingsService } from '../settings/service.js';
import { nowIso, slugify } from '../utils.js';
import { checkExist } from './links.js';
import {
  type ExtraField,
  type ProductDetails,
  type ProductSummary,
  loadDetails,
  summarize,
  writeExtraFields,
  writeSeo,
} from './product-details.js';
import { brandIdByName, tagIdsByName } from './taxonomy-service.js';
import {
  type VariationInput,
  type VariationPlan,
  checkOptions,
  optionsOf,
  planVariations,
  withOptions,
} from './variations.js';

/** What is saved beside the row fields on create/update. A list replaces the one before it. */
export interface ProductRelationsInput {
  categoryIds?: number[];
  tagIds?: number[];
  /** Tags by name instead of by id. One that doesn't exist yet is made. */
  tagNames?: string[];
  /** The brand by name instead of `brandId`. A new one is made; `null` for none. */
  brandName?: string | null;
  upsellIds?: number[];
  crosssellIds?: number[];
  /** For `grouped` products: the member product ids in display order. */
  groupedIds?: number[];
  /** What search engines show; empty for the product's own name and words. */
  seoTitle?: string | null;
  seoDescription?: string | null;
  extraFields?: ExtraField[];
}

/** A variable product's options and variations, saved with the product in one go. */
export interface ProductVariationsInput {
  /**
   * Replaces the options. There is one variation for every combination after
   * the save. An empty list makes it a simple product again.
   */
  options?: ProductOption[];
  /** Changes to single variations; the rest stay as they are. */
  variations?: VariationInput[];
}

export type CreateProductInput = Omit<NewProduct, 'id' | 'dateCreated' | 'dateModified' | 'slug'> &
  Partial<Pick<NewProduct, 'slug'>> &
  ProductRelationsInput &
  ProductVariationsInput;

export type UpdateProductInput = Partial<Omit<NewProduct, 'id' | 'dateCreated'>> &
  ProductRelationsInput &
  ProductVariationsInput;

export interface ProductListQuery {
  page?: number;
  perPage?: number;
  /** `any` is everything but the trash. */
  status?: Product['status'] | 'any';
  /** Only what a shopper should find there, going by each product's visibility. */
  shownIn?: 'catalog' | 'search';
  type?: Product['type'];
  featured?: boolean;
  categoryId?: number;
  tagId?: number;
  brandId?: number;
  onSale?: boolean;
  stockStatus?: StockStatus;
  /** Fixed-decimal strings, compared against product_meta_lookup min/max price. */
  minPrice?: string;
  maxPrice?: string;
  /** LIKE match against name and sku. Use SearchAdapter for real search. */
  search?: string;
  include?: number[];
  exclude?: number[];
  orderBy?: 'date' | 'id' | 'title' | 'menu_order' | 'price' | 'popularity' | 'rating';
  order?: 'asc' | 'desc';
}

interface Deps {
  db: SpcndDb;
  bus: TypedBus;
  settings: SettingsService;
}

/**
 * Catalog product service. All writes go through one path (`create`/`update`/
 * stock ops) that recomputes the active price from the sale window and syncs
 * `product_meta_lookup` inside the same transaction as the product row
 * (docs/AGENTS.md §4.1 rule 10).
 */
export class ProductService {
  constructor(private readonly deps: Deps) {}

  // --- Reads ---------------------------------------------------------------

  async get(id: number): Promise<Product> {
    const { db, bus } = this.deps;
    const rows = await db.drizzle
      .select()
      .from(db.schema.products)
      .where(eq(db.schema.products.id, id));
    const product = rows[0];
    if (!product) throw new NotFoundError('Product', id);
    await bus.emit(productRead, product);
    return product;
  }

  async find(id: number): Promise<Product | undefined> {
    const { db } = this.deps;
    const rows = await db.drizzle
      .select()
      .from(db.schema.products)
      .where(eq(db.schema.products.id, id));
    return rows[0];
  }

  async getBySlug(slug: string): Promise<Product | undefined> {
    const { db } = this.deps;
    const rows = await db.drizzle
      .select()
      .from(db.schema.products)
      .where(eq(db.schema.products.slug, slug));
    return rows[0];
  }

  /** WC `wc_get_product_id_by_sku`: product id for a SKU, `0` when absent (filterable). */
  async getIdBySku(sku: string): Promise<number> {
    const { db, bus } = this.deps;
    const rows = await db.drizzle
      .select({ id: db.schema.products.id })
      .from(db.schema.products)
      .where(eq(db.schema.products.sku, sku));
    return bus.applyFilters(filterProductIdBySku, rows[0]?.id ?? 0, sku);
  }

  /** SKU lookup across products and variations (variations are separate rows here). */
  async findBySku(
    sku: string,
  ): Promise<{ product: Product; variation?: ProductVariation } | undefined> {
    const { db } = this.deps;
    const s = db.schema;
    const products = await db.drizzle.select().from(s.products).where(eq(s.products.sku, sku));
    if (products[0]) return { product: products[0] };
    const variations = await db.drizzle
      .select()
      .from(s.productVariations)
      .where(eq(s.productVariations.sku, sku));
    const variation = variations[0];
    if (!variation) return undefined;
    const parent = await this.find(variation.productId);
    return parent ? { product: parent, variation } : undefined;
  }

  async list(query: ProductListQuery = {}): Promise<PaginatedResult<Product>> {
    const { db } = this.deps;
    const s = db.schema;
    const d = db.drizzle;
    const page = Math.max(1, query.page ?? 1);
    const perPage = Math.min(100, Math.max(1, query.perPage ?? 10));

    const conds = [];
    if (query.status === 'any') conds.push(ne(s.products.status, 'trash'));
    else conds.push(eq(s.products.status, query.status ?? 'publish'));
    if (query.shownIn) {
      conds.push(inArray(s.products.catalogVisibility, ['visible', query.shownIn]));
      if (await this.deps.settings.getBool('hide_out_of_stock_items')) {
        conds.push(ne(s.products.stockStatus, 'outofstock'));
      }
    }
    if (query.type) conds.push(eq(s.products.type, query.type));
    if (query.featured !== undefined) conds.push(eq(s.products.featured, query.featured));
    if (query.include?.length) conds.push(inArray(s.products.id, query.include));
    if (query.exclude?.length)
      conds.push(
        sql`${s.products.id} NOT IN (${sql.join(
          query.exclude.map((v) => sql`${v}`),
          sql`, `,
        )})`,
      );
    if (query.categoryId !== undefined) {
      conds.push(
        inArray(
          s.products.id,
          d
            .select({ id: s.productCategoryMap.productId })
            .from(s.productCategoryMap)
            .where(eq(s.productCategoryMap.categoryId, query.categoryId)),
        ),
      );
    }
    if (query.tagId !== undefined) {
      conds.push(
        inArray(
          s.products.id,
          d
            .select({ id: s.productTagMap.productId })
            .from(s.productTagMap)
            .where(eq(s.productTagMap.tagId, query.tagId)),
        ),
      );
    }
    if (query.brandId !== undefined) conds.push(eq(s.products.brandId, query.brandId));
    if (query.onSale !== undefined) conds.push(eq(s.productMetaLookup.onsale, query.onSale));
    if (query.stockStatus) conds.push(eq(s.productMetaLookup.stockStatus, query.stockStatus));
    if (query.minPrice !== undefined) conds.push(gte(s.productMetaLookup.minPrice, query.minPrice));
    if (query.maxPrice !== undefined) conds.push(lte(s.productMetaLookup.maxPrice, query.maxPrice));
    if (query.search) {
      const term = `%${query.search}%`;
      conds.push(or(like(s.products.name, term), like(s.products.sku, term)));
    }
    const where = conds.length > 0 ? and(...conds) : undefined;

    const dir = query.order === 'asc' ? asc : query.order === 'desc' ? desc : undefined;
    const orderColumn = {
      date: s.products.dateCreated,
      id: s.products.id,
      title: s.products.name,
      menu_order: s.products.menuOrder,
      price: s.productMetaLookup.minPrice,
      popularity: s.productMetaLookup.totalSales,
      rating: s.productMetaLookup.averageRating,
    }[query.orderBy ?? 'date'];
    // WC defaults: menu_order/title ascending, everything else descending.
    const defaultDir = query.orderBy === 'menu_order' || query.orderBy === 'title' ? asc : desc;
    const orderBy = (dir ?? defaultDir)(orderColumn);

    const base = d
      .select({ product: s.products })
      .from(s.products)
      .leftJoin(s.productMetaLookup, eq(s.productMetaLookup.productId, s.products.id));
    const rows = await (where ? base.where(where) : base)
      .orderBy(orderBy, asc(s.products.id))
      .limit(perPage)
      .offset((page - 1) * perPage);

    const countBase = d
      .select({ count: sql<number>`count(*)` })
      .from(s.products)
      .leftJoin(s.productMetaLookup, eq(s.productMetaLookup.productId, s.products.id));
    const total = Number((await (where ? countBase.where(where) : countBase))[0]?.count ?? 0);

    return {
      items: rows.map((r) => r.product),
      total,
      totalPages: Math.ceil(total / perPage),
      page,
      perPage,
    };
  }

  /** Adds the cover and the categories to products from a list. */
  async summarize(products: Product[]): Promise<ProductSummary[]> {
    return summarize(this.deps.db, products);
  }

  /** Everything that is saved with a product, apart from its variations. */
  async getDetails(product: Product): Promise<ProductDetails> {
    return {
      ...(await loadDetails(this.deps.db, product)),
      upsellIds: await this.getUpsellIds(product.id),
      crosssellIds: await this.getCrosssellIds(product.id),
      groupedIds: await this.getGroupedIds(product.id),
    };
  }

  /** The ones of these that are published, in the same order. */
  async onlyPublished(ids: number[]): Promise<number[]> {
    if (ids.length === 0) return [];
    const { drizzle, schema } = this.deps.db;
    const { products: t } = schema;
    const rows = await drizzle
      .select({ id: t.id })
      .from(t)
      .where(and(inArray(t.id, ids), eq(t.status, 'publish')));
    const published = new Set(rows.map((row) => row.id));
    return ids.filter((id) => published.has(id));
  }

  // --- Price resolution ----------------------------------------------------

  /**
   * Active price per WC's sync_price: the sale price when one is set and the
   * sale window contains `now`, otherwise the regular price.
   */
  resolveActivePrice(
    row: Pick<Product, 'regularPrice' | 'salePrice' | 'dateOnSaleFrom' | 'dateOnSaleTo'>,
    now = new Date(),
  ): { price: string | null; onSale: boolean } {
    const regular = row.regularPrice;
    const sale = row.salePrice;
    if (sale === null || sale === undefined || sale === '') {
      return { price: regular ?? null, onSale: false };
    }
    const from = row.dateOnSaleFrom ? new Date(row.dateOnSaleFrom) : null;
    const to = row.dateOnSaleTo ? new Date(row.dateOnSaleTo) : null;
    const started = !from || from.getTime() <= now.getTime();
    const ended = to !== null && to.getTime() < now.getTime();
    if (started && !ended) return { price: sale, onSale: true };
    return { price: regular ?? null, onSale: false };
  }

  /**
   * Lists, filters and sorting read the saved price, so it has to change on the
   * day a sale starts or ends (WC wc_scheduled_sales). Runs every minute.
   */
  async applySaleDates(): Promise<void> {
    const { db, bus } = this.deps;
    const { products, productVariations } = db.schema;
    const now = nowIso();
    // What resolveActivePrice says, for the database to write in one go.
    const activePrice = (t: typeof products | typeof productVariations) => {
      const onSale = and(
        isNotNull(t.salePrice),
        or(isNull(t.dateOnSaleFrom), lte(t.dateOnSaleFrom, now)),
        or(isNull(t.dateOnSaleTo), gte(t.dateOnSaleTo, now)),
      );
      return sql`CASE WHEN ${onSale} THEN ${t.salePrice} ELSE ${t.regularPrice} END`;
    };
    // The dates come first: a product without them is left out by the index.
    const outdated = (t: typeof products | typeof productVariations) =>
      and(
        or(isNotNull(t.dateOnSaleFrom), isNotNull(t.dateOnSaleTo)),
        sql`coalesce(${t.price}, -1) <> coalesce(${activePrice(t)}, -1)`,
      );
    // A product with options has the lowest price of its variations instead.
    const ownPrice = and(ne(products.type, 'variable'), outdated(products));

    const ids = [
      ...(await db.drizzle.select({ id: products.id }).from(products).where(ownPrice)),
      ...(await db.drizzle
        .select({ id: productVariations.productId })
        .from(productVariations)
        .where(outdated(productVariations))),
    ].map((row) => row.id);

    await each(new Set(ids), 'products kept their old price', async (id) => {
      const product = await db.transaction(async (tx) => {
        await tx.drizzle
          .update(products)
          .set({ price: activePrice(products), dateModified: now })
          .where(and(eq(products.id, id), ownPrice));
        await tx.drizzle
          .update(productVariations)
          .set({ price: activePrice(productVariations) })
          .where(and(eq(productVariations.productId, id), outdated(productVariations)));
        return this.syncTx(tx, id);
      });
      await bus.emit(productUpdated, product);
      await bus.emit(productUpdatedProps, { product, updatedProps: ['price'] });
    });
  }

  /** Puts drafts in the shop on the day their owner chose. Runs every minute. */
  async goLive(): Promise<void> {
    const { drizzle, schema } = this.deps.db;
    const t = schema.products;
    const due = await drizzle
      .select({ id: t.id, status: t.status })
      .from(t)
      .where(lte(t.publishAt, nowIso()));
    await each(due, 'products did not go live', async ({ id, status }) => {
      if (status === 'draft') await this.update(id, { status: 'publish' });
    });
  }

  /** WC `is_on_sale` (filterable): active price equals a set sale price. */
  async isOnSale(product: Product): Promise<boolean> {
    const { onSale } = this.resolveActivePrice(product);
    return this.deps.bus.applyFilters(filterProductIsOnSale, onSale, product);
  }

  // --- Conditionals --------------------------------------------------------

  async isInStock(product: Product): Promise<boolean> {
    return this.deps.bus.applyFilters(
      filterProductIsInStock,
      product.stockStatus !== 'outofstock',
      product,
    );
  }

  /** WC `is_purchasable`: exists, is publish, and has a price (filterable). */
  async isPurchasable(product: Product): Promise<boolean> {
    const purchasable =
      product.status === 'publish' &&
      product.type !== 'grouped' &&
      product.type !== 'external' &&
      product.price !== null &&
      product.price !== '';
    return this.deps.bus.applyFilters(filterProductIsPurchasable, purchasable, product);
  }

  /**
   * WC `is_visible`: shown in the catalog — published, catalog_visibility not
   * hidden/search-only, and not out of stock when the store hides those.
   */
  async isVisible(product: Product): Promise<boolean> {
    let visible =
      product.status === 'publish' &&
      (product.catalogVisibility === 'visible' || product.catalogVisibility === 'catalog');
    if (visible && product.stockStatus === 'outofstock') {
      visible = !(await this.deps.settings.getBool('hide_out_of_stock_items'));
    }
    return this.deps.bus.applyFilters(filterProductIsVisible, visible, product.id);
  }

  async setVisibility(id: number, visibility: Product['catalogVisibility']): Promise<Product> {
    const product = await this.update(id, { catalogVisibility: visibility });
    await this.deps.bus.emit(productVisibilitySet, { productId: id, visibility });
    return product;
  }

  // --- Writes (single path) ------------------------------------------------

  async create(input: CreateProductInput): Promise<Product> {
    const { db, bus } = this.deps;
    const s = db.schema;
    const now = nowIso();
    const slug = await this.uniqueSlug(input.slug ?? slugify(input.name));
    if (input.sku) await this.assertUniqueSku(input.sku);

    const { beside, options, variations, fields } = split(input);
    checkSalePrice(fields, fields);
    checkPublishAt(fields, fields.status ?? 'publish');
    await this.checkLinks(fields);
    const { price } = this.resolveActivePrice({
      regularPrice: fields.regularPrice ?? null,
      salePrice: fields.salePrice ?? null,
      dateOnSaleFrom: fields.dateOnSaleFrom ?? null,
      dateOnSaleTo: fields.dateOnSaleTo ?? null,
    });
    const row: NewProduct = {
      ...fields,
      slug,
      price,
      dateCreated: now,
      dateModified: now,
    };
    await this.applyStock(row);
    await bus.emit(productSaveBefore, row as Product);

    const product = await db.transaction(async (tx) => {
      await tx.drizzle.insert(s.products).values(row);
      const inserted = (
        await tx.drizzle.select().from(s.products).where(eq(s.products.slug, slug))
      )[0];
      if (!inserted) throw new SpcndError('Product insert failed', 'product_insert_failed', 500);
      await this.writeRelations(tx, inserted.id, beside);
      if (options || variations) return this.saveVariations(tx, inserted, { options, variations });
      return this.syncTx(tx, inserted.id);
    });

    await bus.emit(productCreated, product);
    await bus.emit(productSaveAfter, product);
    return product;
  }

  async update(id: number, input: UpdateProductInput): Promise<Product> {
    const { db, bus } = this.deps;
    const s = db.schema;
    const existing = await this.get(id);
    await bus.emit(productSaveBefore, existing);

    const { beside, options, variations, fields } = split(input);
    if (fields.sku && fields.sku !== existing.sku) await this.assertUniqueSku(fields.sku, id);
    if (fields.slug && fields.slug !== existing.slug) {
      fields.slug = await this.uniqueSlug(fields.slug, id);
    }

    // Its go-live day is over once it's out, or in the bin.
    if (fields.status && fields.status !== 'draft') fields.publishAt ??= null;
    const merged = { ...existing, ...fields };
    checkSalePrice(fields, merged);
    checkPublishAt(fields, merged.status);
    await this.checkLinks(fields);
    const { price } = this.resolveActivePrice(merged);
    const patch: Partial<NewProduct> = { ...fields, price, dateModified: nowIso() };
    await this.applyStock(patch, merged);

    const updated = await db.transaction(async (tx) => {
      await tx.drizzle.update(s.products).set(patch).where(eq(s.products.id, id));
      await this.writeRelations(tx, id, beside);
      if (options || variations) {
        return this.saveVariations(tx, { ...merged, ...patch }, { options, variations });
      }
      return this.syncTx(tx, id);
    });

    const updatedProps = Object.keys(fields).filter(
      (key) =>
        (existing as Record<string, unknown>)[key] !== (updated as Record<string, unknown>)[key],
    );
    if (existing.type !== updated.type) {
      await bus.emit(productTypeChanged, {
        product: updated,
        from: existing.type,
        to: updated.type,
      });
    }
    if (existing.stockStatus !== updated.stockStatus) {
      await bus.emit(productStockStatusSet, { productId: id, status: updated.stockStatus });
    }
    await bus.emit(productUpdated, updated);
    if (updatedProps.length > 0)
      await bus.emit(productUpdatedProps, { product: updated, updatedProps });
    await bus.emit(productSaveAfter, updated);
    return updated;
  }

  /** Soft delete: status → trash (WC `wp_trash_post`). */
  async trash(id: number): Promise<void> {
    const { db, bus } = this.deps;
    const s = db.schema;
    await this.get(id);
    await db.drizzle
      .update(s.products)
      .set({ status: 'trash', publishAt: null, dateModified: nowIso() })
      .where(eq(s.products.id, id));
    await bus.emit(productTrashed, { id });
  }

  /** Hard delete; cascades remove variations, meta, lookup and junction rows. */
  async delete(id: number): Promise<void> {
    const { db, bus } = this.deps;
    await this.get(id);
    await bus.emit(productBeforeDelete, { id });
    await db.drizzle.delete(db.schema.products).where(eq(db.schema.products.id, id));
    await bus.emit(productDeleted, { id });
  }

  // --- Stock ops -----------------------------------------------------------

  /** Set absolute stock on the product (or its variation) and derive stock_status. */
  async setStock(id: number, quantity: number | null, variationId?: number): Promise<void> {
    if (variationId) return this.writeVariationStock(variationId, { to: quantity });
    return this.writeProductStock(id, { to: quantity });
  }

  private async writeProductStock(id: number, change: StockChange): Promise<void> {
    const { db, bus, settings } = this.deps;
    const s = db.schema;
    const product = await this.get(id);
    await bus.emit(productBeforeStockSet, {
      product,
      quantity: expectedStock(product.stockQuantity, change),
    });

    const noStockAmount = await settings.getInt('notify_no_stock_amount');
    const updated = await db.transaction(async (tx) => {
      await tx.drizzle
        .update(s.products)
        .set({
          stockQuantity: stockWrite(s.products.stockQuantity, change),
          dateModified: nowIso(),
        })
        .where(eq(s.products.id, id));
      const changed = (await tx.drizzle.select().from(s.products).where(eq(s.products.id, id)))[0];
      if (!changed) throw new NotFoundError('Product', id);
      const row = {
        ...changed,
        stockStatus: deriveStockStatus(changed.stockQuantity, changed.backorders, noStockAmount),
      };
      await tx.drizzle
        .update(s.products)
        .set({ stockStatus: row.stockStatus })
        .where(eq(s.products.id, id));
      return this.syncTx(tx, id);
    });

    await bus.emit(productStockSet, { product: updated, quantity: updated.stockQuantity });
    if (updated.stockStatus !== product.stockStatus) {
      await bus.emit(productStockStatusSet, { productId: id, status: updated.stockStatus });
    }
  }

  /** WC `wc_update_product_stock( $product, $qty, 'decrease' )`. */
  async reduceStock(id: number, quantity: number, variationId?: number): Promise<void> {
    await this.changeStock(id, -quantity, variationId);
  }

  /** WC stock restore on cancel/refund ('increase'). */
  async restoreStock(id: number, quantity: number, variationId?: number): Promise<void> {
    await this.changeStock(id, quantity, variationId);
  }

  /** Adjust the row that owns the stock; does nothing when no quantity is tracked. */
  private async changeStock(id: number, by: number, variationId?: number): Promise<void> {
    const product = await this.get(id);
    const variation = variationId ? await this.getVariation(variationId) : null;
    const owner = stockOwner(product, variation);
    if (owner?.kind === 'variation' && variation?.stockQuantity !== null) {
      await this.writeVariationStock(owner.id, { by });
    } else if (owner?.kind === 'product' && product.stockQuantity !== null) {
      await this.writeProductStock(owner.id, { by });
    }
  }

  // --- Variations ----------------------------------------------------------

  async getVariation(id: number): Promise<ProductVariation> {
    const { db } = this.deps;
    const rows = await db.drizzle
      .select()
      .from(db.schema.productVariations)
      .where(eq(db.schema.productVariations.id, id));
    const variation = rows[0];
    if (!variation) throw new NotFoundError('ProductVariation', id);
    return variation;
  }

  async getVariations(productId: number): Promise<ProductVariation[]> {
    const { db } = this.deps;
    const s = db.schema;
    return db.drizzle
      .select()
      .from(s.productVariations)
      .where(eq(s.productVariations.productId, productId))
      .orderBy(asc(s.productVariations.sortOrder), asc(s.productVariations.id));
  }

  /** What a shopper can choose on a variable product, for an option picker. */
  async getChoices(productId: number): Promise<ProductChoices> {
    const product = await this.get(productId);
    const shared = product.manageStock ? await this.countedStatus(product) : null;
    const variations: VariationChoice[] = [];
    for (const row of await this.getVariations(productId)) {
      const { price, onSale } = this.resolveActivePrice(row);
      if (!row.enabled || price === null) continue;
      const stock = shared && row.manageStock === 'parent' ? shared : row.stockStatus;
      variations.push({
        id: row.id,
        attributes: row.attributes,
        price,
        regularPrice: row.regularPrice,
        onSale,
        imageId: row.imageId,
        available: stock !== 'outofstock',
      });
    }
    const defaults = (product.defaultAttributes ?? []) as DefaultAttributeData[];
    // The owner's choice, or else the first one there is to buy.
    const first = (variations.find((v) => v.available) ?? variations[0])?.attributes ?? {};
    const selected = defaults.length
      ? defaults.map(({ name, option }) => [name, option])
      : Object.entries(first).filter(([, value]) => value);
    return { options: optionsOf(product), variations, selected: Object.fromEntries(selected) };
  }

  async createVariation(
    productId: number,
    input: Omit<typeof this.deps.db.schema.productVariations.$inferInsert, 'id' | 'productId'>,
  ): Promise<ProductVariation> {
    const { db } = this.deps;
    const s = db.schema;
    const parent = await this.get(productId);
    if (input.sku) await this.assertUniqueSku(input.sku);
    checkSalePrice(input, input);
    await this.checkLinks(input);
    const { price } = this.resolveActivePrice({
      regularPrice: input.regularPrice ?? null,
      salePrice: input.salePrice ?? null,
      dateOnSaleFrom: input.dateOnSaleFrom ?? null,
      dateOnSaleTo: input.dateOnSaleTo ?? null,
    });
    const row = { ...input, price, productId };
    await this.applyVariationStock(row, row, parent);
    const variation = await db.transaction(async (tx) => {
      await tx.drizzle.insert(s.productVariations).values(row);
      const rows = await tx.drizzle
        .select()
        .from(s.productVariations)
        .where(eq(s.productVariations.productId, productId))
        .orderBy(desc(s.productVariations.id))
        .limit(1);
      const inserted = rows[0];
      if (!inserted)
        throw new SpcndError('Variation insert failed', 'variation_insert_failed', 500);
      await this.syncTx(tx, parent.id);
      return inserted;
    });
    return variation;
  }

  async updateVariation(
    id: number,
    input: Partial<typeof this.deps.db.schema.productVariations.$inferInsert>,
  ): Promise<ProductVariation> {
    const { db } = this.deps;
    const s = db.schema;
    const existing = await this.getVariation(id);
    if (input.sku && input.sku !== existing.sku)
      await this.assertUniqueSku(input.sku, undefined, id);
    const merged = { ...existing, ...input };
    checkSalePrice(input, merged);
    await this.checkLinks(input);
    const { price } = this.resolveActivePrice(merged);
    const parent = await this.get(existing.productId);
    const patch = { ...input, price };
    await this.applyVariationStock(patch, merged, parent);
    return db.transaction(async (tx) => {
      await tx.drizzle.update(s.productVariations).set(patch).where(eq(s.productVariations.id, id));
      const row = (
        await tx.drizzle.select().from(s.productVariations).where(eq(s.productVariations.id, id))
      )[0];
      if (!row) throw new NotFoundError('ProductVariation', id);
      await this.syncTx(tx, parent.id);
      return row;
    });
  }

  /** Bring the variations in line with the options, inside the product's own save. */
  private async saveVariations(
    tx: SpcndDb,
    product: Product,
    input: ProductVariationsInput,
  ): Promise<Product> {
    const s = tx.schema;
    const d = tx.drizzle;
    const options = input.options ? checkOptions(input.options) : optionsOf(product);
    if (options.length === 0 && input.variations?.length) {
      throw new SpcndError('Add an option before its variations.', 'product_invalid_variation');
    }
    const existing = await d
      .select()
      .from(s.productVariations)
      .where(eq(s.productVariations.productId, product.id))
      .orderBy(asc(s.productVariations.sortOrder), asc(s.productVariations.id));

    const patch: Partial<NewProduct> = { attributes: withOptions(product, options) };
    if (options.length === 0) {
      if (product.type === 'variable') patch.type = 'simple';
      const first = existing[0];
      if (first?.cost) patch.cost = first.cost;
      if (first && !product.regularPrice) {
        const { regularPrice, salePrice, dateOnSaleFrom, dateOnSaleTo } = first;
        Object.assign(patch, { regularPrice, salePrice, dateOnSaleFrom, dateOnSaleTo });
      }
      await d.delete(s.productVariations).where(eq(s.productVariations.productId, product.id));
    } else {
      // The variations carry the prices from here on.
      const none = {
        regularPrice: null,
        salePrice: null,
        dateOnSaleFrom: null,
        dateOnSaleTo: null,
      };
      Object.assign(patch, { type: 'variable', ...none });
      const values = new Map(options.map((o) => [o.name, o.values]));
      patch.defaultAttributes = (product.defaultAttributes ?? []).filter((choice) => {
        const { name, option } = choice as DefaultAttributeData;
        return values.get(name)?.includes(option);
      });
      const plan = planVariations(product, options, existing, input.variations ?? []);
      await this.writeVariations(tx, product, plan);
    }

    patch.price = this.resolveActivePrice({ ...product, ...patch }).price;
    await d.update(s.products).set(patch).where(eq(s.products.id, product.id));
    return this.syncTx(tx, product.id);
  }

  private async writeVariations(
    tx: SpcndDb,
    product: Product,
    { write, remove }: VariationPlan,
  ): Promise<void> {
    const s = tx.schema;
    const d = tx.drizzle;
    const t = s.productVariations;
    if (remove.length > 0) {
      const ids = remove.map((row) => row.id);
      await d.delete(t).where(inArray(t.id, ids));
    }

    const moved = write.filter((w) => w.fields.sku && w.fields.sku !== w.existing?.sku);
    // Let go of the old SKUs first, so that two variations can swap theirs.
    for (const { existing } of moved) {
      if (existing?.sku) await d.update(t).set({ sku: null }).where(eq(t.id, existing.id));
    }
    const wanted = new Set<string>();
    for (const { existing, fields } of write) {
      const sku = fields.sku === undefined ? existing?.sku : fields.sku;
      if (sku && wanted.has(sku)) throw skuTaken(sku);
      if (sku) wanted.add(sku);
    }
    for (const { fields } of moved) await this.assertUniqueSku(fields.sku as string);

    for (const { existing, fields } of write) {
      const merged = { ...existing, ...fields } as ProductVariation;
      checkSalePrice(fields, merged);
      if (fields.imageId !== existing?.imageId) await this.checkLinks(fields);
      const row = { ...fields, price: this.resolveActivePrice(merged).price };
      await this.applyVariationStock(row, merged, product);
      if (existing) await d.update(t).set(row).where(eq(t.id, existing.id));
      else await d.insert(t).values({ ...row, productId: product.id });
    }
  }

  async deleteVariation(id: number): Promise<void> {
    const { db } = this.deps;
    const s = db.schema;
    const variation = await this.getVariation(id);
    const parent = await this.get(variation.productId);
    await db.transaction(async (tx) => {
      await tx.drizzle.delete(s.productVariations).where(eq(s.productVariations.id, id));
      await this.syncTx(tx, parent.id);
    });
  }

  private async writeVariationStock(variationId: number, change: StockChange): Promise<void> {
    const { db, bus, settings } = this.deps;
    const s = db.schema;
    const variation = await this.getVariation(variationId);
    await bus.emit(variationBeforeStockSet, {
      variation,
      quantity: expectedStock(variation.stockQuantity, change),
    });
    const parent = await this.get(variation.productId);
    const backorders = variation.backorders ?? parent.backorders;
    const noStockAmount = await settings.getInt('notify_no_stock_amount');
    const updated = await db.transaction(async (tx) => {
      await tx.drizzle
        .update(s.productVariations)
        .set({ stockQuantity: stockWrite(s.productVariations.stockQuantity, change) })
        .where(eq(s.productVariations.id, variationId));
      const changed = (
        await tx.drizzle
          .select()
          .from(s.productVariations)
          .where(eq(s.productVariations.id, variationId))
      )[0];
      if (!changed) throw new NotFoundError('ProductVariation', variationId);
      const stockStatus = deriveStockStatus(changed.stockQuantity, backorders, noStockAmount);
      await tx.drizzle
        .update(s.productVariations)
        .set({ stockStatus })
        .where(eq(s.productVariations.id, variationId));
      await this.syncTx(tx, parent.id);
      return { ...changed, stockStatus };
    });
    await bus.emit(variationStockSet, { variation: updated, quantity: updated.stockQuantity });
    if (updated.stockStatus !== variation.stockStatus) {
      await bus.emit(variationStockStatusSet, { variationId, status: updated.stockStatus });
    }
  }

  /**
   * WC_Product_Variable::sync — recompute the parent's price span, on-sale
   * flag and stock rollup from enabled variations, then re-sync the lookup.
   */
  async syncVariableProduct(productId: number): Promise<Product> {
    const { db, bus } = this.deps;
    const parent = await this.get(productId);
    const synced = await db.transaction(async (tx) => this.syncTx(tx, parent.id));
    await bus.emit(variableProductSync, { product: synced });
    return synced;
  }

  /**
   * After any write: bring the lookup row up to date and, for a variable
   * product, the price span and stock that its variations add up to.
   */
  private async syncTx(tx: SpcndDb, productId: number): Promise<Product> {
    const s = tx.schema;
    const read = async () => {
      const rows = await tx.drizzle.select().from(s.products).where(eq(s.products.id, productId));
      if (!rows[0]) throw new NotFoundError('Product', productId);
      return rows[0];
    };
    const parent = await read();
    if (parent.type !== 'variable') {
      await this.syncMetaLookup(tx, parent, this.resolveActivePrice(parent).onSale);
      return parent;
    }
    const variations = await tx.drizzle
      .select()
      .from(s.productVariations)
      .where(
        and(eq(s.productVariations.productId, parent.id), eq(s.productVariations.enabled, true)),
      );

    const shared = parent.manageStock ? await this.countedStatus(parent) : null;
    let min: Money | null = null;
    let max: Money | null = null;
    let anyOnSale = false;
    const statuses = new Set<StockStatus>();
    for (const v of variations) {
      const { price, onSale } = this.resolveActivePrice(v);
      if (price !== null) {
        const m = Money.fromDb(price);
        if (min === null || m.lt(min)) min = m;
        if (max === null || m.gt(max)) max = m;
      }
      anyOnSale ||= onSale;
      statuses.add(shared && v.manageStock === 'parent' ? shared : v.stockStatus);
    }
    const stockStatus: StockStatus =
      variations.length === 0
        ? parent.stockStatus
        : statuses.has('instock')
          ? 'instock'
          : statuses.has('onbackorder')
            ? 'onbackorder'
            : 'outofstock';

    await tx.drizzle
      .update(s.products)
      .set({
        price: min?.toDbString() ?? null,
        stockStatus,
        dateModified: nowIso(),
      })
      .where(eq(s.products.id, parent.id));
    const row = await read();
    await this.syncMetaLookup(tx, row, anyOnSale, {
      minPrice: min?.toDbString() ?? null,
      maxPrice: max?.toDbString() ?? null,
    });
    return row;
  }

  // --- Related / upsell / cross-sell ---------------------------------------

  async getUpsellIds(productId: number): Promise<number[]> {
    const { db } = this.deps;
    const s = db.schema;
    const rows = await db.drizzle
      .select({ id: s.productUpsellMap.upsellId })
      .from(s.productUpsellMap)
      .where(eq(s.productUpsellMap.productId, productId))
      .orderBy(asc(s.productUpsellMap.sortOrder), asc(s.productUpsellMap.upsellId));
    return rows.map((r) => r.id);
  }

  async getCrosssellIds(productId: number): Promise<number[]> {
    const { db } = this.deps;
    const s = db.schema;
    const rows = await db.drizzle
      .select({ id: s.productCrosssellMap.crosssellId })
      .from(s.productCrosssellMap)
      .where(eq(s.productCrosssellMap.productId, productId))
      .orderBy(asc(s.productCrosssellMap.sortOrder), asc(s.productCrosssellMap.crosssellId));
    return rows.map((r) => r.id);
  }

  async getGroupedIds(groupId: number): Promise<number[]> {
    const { db } = this.deps;
    const s = db.schema;
    const rows = await db.drizzle
      .select({ id: s.productGroupedMap.productId })
      .from(s.productGroupedMap)
      .where(eq(s.productGroupedMap.groupId, groupId))
      .orderBy(asc(s.productGroupedMap.sortOrder));
    return rows.map((r) => r.id);
  }

  /** Category ids per product for a set of products (one query). */
  async getCategoryIdMap(productIds: number[]): Promise<Map<number, number[]>> {
    const map = new Map<number, number[]>();
    if (productIds.length === 0) return map;
    const { db } = this.deps;
    const s = db.schema;
    const rows = await db.drizzle
      .select()
      .from(s.productCategoryMap)
      .where(inArray(s.productCategoryMap.productId, productIds));
    for (const row of rows) {
      const list = map.get(row.productId) ?? [];
      list.push(row.categoryId);
      map.set(row.productId, list);
    }
    return map;
  }

  /**
   * WC `wc_get_related_products`: products in the catalog (see `isVisible`)
   * sharing a category or a tag with the given product, excluding itself.
   */
  async getRelatedIds(productId: number, limit = 5): Promise<number[]> {
    const { db } = this.deps;
    const s = db.schema;
    const d = db.drizzle;
    const catIds = d
      .select({ id: s.productCategoryMap.categoryId })
      .from(s.productCategoryMap)
      .where(eq(s.productCategoryMap.productId, productId));
    const tagIds = d
      .select({ id: s.productTagMap.tagId })
      .from(s.productTagMap)
      .where(eq(s.productTagMap.productId, productId));
    const byCategory = d
      .select({ id: s.productCategoryMap.productId })
      .from(s.productCategoryMap)
      .where(inArray(s.productCategoryMap.categoryId, catIds));
    const byTag = d
      .select({ id: s.productTagMap.productId })
      .from(s.productTagMap)
      .where(inArray(s.productTagMap.tagId, tagIds));

    const hideSoldOut = await this.deps.settings.getBool('hide_out_of_stock_items');

    const rows = await d
      .select({ id: s.products.id })
      .from(s.products)
      .where(
        and(
          ne(s.products.id, productId),
          eq(s.products.status, 'publish'),
          inArray(s.products.catalogVisibility, ['visible', 'catalog']),
          hideSoldOut ? ne(s.products.stockStatus, 'outofstock') : undefined,
          or(inArray(s.products.id, byCategory), inArray(s.products.id, byTag)),
        ),
      )
      .limit(limit);
    return rows.map((r) => r.id);
  }

  // --- Internals -----------------------------------------------------------

  /**
   * WC `validate_props`: a product that counts its stock gets its status from
   * the count, and one that doesn't has no count.
   */
  private async applyStock(
    patch: Partial<NewProduct>,
    merged: Partial<NewProduct> = patch,
  ): Promise<void> {
    if (!changesStock(patch)) return;
    if (merged.manageStock) patch.stockStatus = await this.countedStatus(merged);
    else patch.stockQuantity = null;
  }

  private async applyVariationStock(
    patch: Partial<NewProductVariation>,
    merged: Partial<NewProductVariation>,
    parent: Product,
  ): Promise<void> {
    if (merged.manageStock !== 'yes' || !changesStock(patch)) return;
    const backorders = merged.backorders ?? parent.backorders;
    patch.stockStatus = await this.countedStatus({ ...merged, backorders });
  }

  private async countedStatus(row: {
    stockQuantity?: number | null;
    backorders?: string;
  }): Promise<StockStatus> {
    return deriveStockStatus(
      row.stockQuantity ?? null,
      row.backorders ?? 'no',
      await this.deps.settings.getInt('notify_no_stock_amount'),
    );
  }

  private async uniqueSlug(base: string, excludeId?: number): Promise<string> {
    const { db } = this.deps;
    const s = db.schema;
    const candidate = base || 'product';
    for (let i = 0; ; i++) {
      const slug = i === 0 ? candidate : `${candidate}-${i + 1}`;
      const conds = [eq(s.products.slug, slug)];
      if (excludeId !== undefined) conds.push(ne(s.products.id, excludeId));
      const rows = await db.drizzle
        .select({ id: s.products.id })
        .from(s.products)
        .where(and(...conds));
      if (rows.length === 0) return slug;
    }
  }

  private async assertUniqueSku(
    sku: string,
    excludeProductId?: number,
    excludeVariationId?: number,
  ): Promise<void> {
    const { db } = this.deps;
    const s = db.schema;
    const productConds = [eq(s.products.sku, sku)];
    if (excludeProductId !== undefined) productConds.push(ne(s.products.id, excludeProductId));
    const inProducts = await db.drizzle
      .select({ id: s.products.id })
      .from(s.products)
      .where(and(...productConds));
    const variationConds = [eq(s.productVariations.sku, sku)];
    if (excludeVariationId !== undefined)
      variationConds.push(ne(s.productVariations.id, excludeVariationId));
    const inVariations = await db.drizzle
      .select({ id: s.productVariations.id })
      .from(s.productVariations)
      .where(and(...variationConds));
    if (inProducts.length > 0 || inVariations.length > 0) {
      throw skuTaken(sku);
    }
  }

  private async writeRelations(
    tx: SpcndDb,
    productId: number,
    beside: ProductRelationsInput,
  ): Promise<void> {
    const s = tx.schema;
    const d = tx.drizzle;
    /** Each id once, never the product itself, and an error for one that isn't there. */
    const checked = async (field: keyof ProductRelationsInput, table: { id: AnyColumn }) => {
      const wanted = beside[field] as number[] | undefined;
      if (!wanted) return undefined;
      const ids = [...new Set(wanted)].filter((id) => table !== s.products || id !== productId);
      await checkExist(tx, field, table, ids);
      return ids;
    };
    const categoryIds = await checked('categoryIds', s.productCategories);
    if (categoryIds) {
      await d.delete(s.productCategoryMap).where(eq(s.productCategoryMap.productId, productId));
      for (const categoryId of categoryIds) {
        await d.insert(s.productCategoryMap).values({ productId, categoryId });
      }
    }
    const tagIds = beside.tagNames
      ? await tagIdsByName(tx, beside.tagNames)
      : await checked('tagIds', s.productTags);
    if (tagIds) {
      await d.delete(s.productTagMap).where(eq(s.productTagMap.productId, productId));
      for (const tagId of tagIds) {
        await d.insert(s.productTagMap).values({ productId, tagId });
      }
    }
    if (beside.brandName !== undefined) {
      const brandId = await brandIdByName(tx, beside.brandName ?? '');
      await d.update(s.products).set({ brandId }).where(eq(s.products.id, productId));
    }
    const upsellIds = await checked('upsellIds', s.products);
    if (upsellIds) {
      await d.delete(s.productUpsellMap).where(eq(s.productUpsellMap.productId, productId));
      for (const [sortOrder, upsellId] of upsellIds.entries()) {
        await d.insert(s.productUpsellMap).values({ productId, upsellId, sortOrder });
      }
    }
    const crosssellIds = await checked('crosssellIds', s.products);
    if (crosssellIds) {
      await d.delete(s.productCrosssellMap).where(eq(s.productCrosssellMap.productId, productId));
      for (const [sortOrder, crosssellId] of crosssellIds.entries()) {
        await d.insert(s.productCrosssellMap).values({ productId, crosssellId, sortOrder });
      }
    }
    const groupedIds = await checked('groupedIds', s.products);
    if (groupedIds) {
      await d.delete(s.productGroupedMap).where(eq(s.productGroupedMap.groupId, productId));
      for (const [sortOrder, memberId] of groupedIds.entries()) {
        await d
          .insert(s.productGroupedMap)
          .values({ groupId: productId, productId: memberId, sortOrder });
      }
    }
    await writeSeo(tx, productId, beside);
    if (beside.extraFields) await writeExtraFields(tx, productId, beside.extraFields);
  }

  /** The brand, the pictures and the shipping class on the row itself. */
  private async checkLinks(
    fields: Partial<
      Pick<NewProduct, 'brandId' | 'imageId' | 'galleryImageIds' | 'shippingClassId'>
    >,
  ): Promise<void> {
    const { db } = this.deps;
    const { media, productBrands, shippingClasses } = db.schema;
    if (fields.brandId) await checkExist(db, 'brandId', productBrands, [fields.brandId]);
    if (fields.imageId) await checkExist(db, 'imageId', media, [fields.imageId]);
    if (fields.galleryImageIds) {
      await checkExist(db, 'galleryImageIds', media, fields.galleryImageIds);
    }
    if (fields.shippingClassId) {
      await checkExist(db, 'shippingClassId', shippingClasses, [fields.shippingClassId]);
    }
  }

  /**
   * The lookup row mirrors the product row (docs/AGENTS.md §5
   * product_meta_lookup) and must be written in the caller's transaction.
   */
  private async syncMetaLookup(
    tx: SpcndDb,
    product: Product,
    onSale: boolean,
    priceSpan?: { minPrice: string | null; maxPrice: string | null },
  ): Promise<void> {
    const s = tx.schema;
    const ratingCounts = product.ratingCounts ?? {};
    const ratingCount = Object.values(ratingCounts).reduce((sum, n) => sum + Number(n || 0), 0);
    const values = {
      sku: product.sku,
      globalUniqueId: product.globalUniqueId,
      virtual: product.virtual,
      downloadable: product.downloadable,
      minPrice: priceSpan ? priceSpan.minPrice : product.price,
      maxPrice: priceSpan ? priceSpan.maxPrice : product.price,
      onsale: onSale,
      stockQuantity: product.stockQuantity,
      stockStatus: product.stockStatus,
      ratingCount,
      averageRating: product.averageRating,
      totalSales: product.totalSales,
      taxStatus: product.taxStatus,
      taxClass: product.taxClass,
    };
    const existing = await tx.drizzle
      .select({ productId: s.productMetaLookup.productId })
      .from(s.productMetaLookup)
      .where(eq(s.productMetaLookup.productId, product.id));
    if (existing.length > 0) {
      await tx.drizzle
        .update(s.productMetaLookup)
        .set(values)
        .where(eq(s.productMetaLookup.productId, product.id));
    } else {
      await tx.drizzle.insert(s.productMetaLookup).values({ productId: product.id, ...values });
    }
  }
}

/** A save that leaves the stock alone mustn't undo a sale made at the same moment. */
/** The product's own fields apart from what is saved beside them. */
function split<T extends UpdateProductInput>(input: T) {
  const {
    categoryIds,
    tagIds,
    tagNames,
    brandName,
    upsellIds,
    crosssellIds,
    groupedIds,
    seoTitle,
    seoDescription,
    extraFields,
    options,
    variations,
    ...fields
  } = input;
  const beside: ProductRelationsInput = {
    categoryIds,
    tagIds,
    tagNames,
    brandName,
    upsellIds,
    crosssellIds,
    groupedIds,
    seoTitle,
    seoDescription,
    extraFields,
  };
  return { beside, options, variations, fields };
}

/** A sale price has to be lower than the price, looked at when either one changes. */
function checkSalePrice(
  changed: { regularPrice?: string | null; salePrice?: string | null },
  merged: { regularPrice?: string | null; salePrice?: string | null },
): void {
  if (changed.regularPrice === undefined && changed.salePrice === undefined) return;
  const { regularPrice, salePrice } = merged;
  if (!salePrice || !regularPrice) return;
  if (Money.fromDecimal(salePrice).lt(Money.fromDecimal(regularPrice))) return;
  throw new InvalidFieldError('salePrice', '"salePrice" has to be lower than the price.');
}

/** Only a draft can be waiting for its day, and the day has to be still to come. */
function checkPublishAt(changed: { publishAt?: string | null }, status: string): void {
  if (!changed.publishAt) return;
  const refuse = (message: string) => new InvalidFieldError('publishAt', message);
  if (status !== 'draft') {
    throw refuse('Only a draft has a day to go live. Send "status": "draft" with it.');
  }
  if (new Date(changed.publishAt).getTime() <= Date.now()) {
    throw refuse('The day to go live has to be still to come.');
  }
}

/** Does something for each one. One that fails doesn't stop the others. */
async function each<T>(
  items: Iterable<T>,
  failed: string,
  work: (item: T) => Promise<void>,
): Promise<void> {
  const failures: unknown[] = [];
  for (const item of items) {
    try {
      await work(item);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw new AggregateError(failures, `${failures.length} ${failed}`);
}

function changesStock(patch: object): boolean {
  return ['manageStock', 'stockQuantity', 'stockStatus', 'backorders'].some((key) => key in patch);
}

function skuTaken(sku: string): SpcndError {
  return new SpcndError(`SKU "${sku}" is already in use`, 'product_invalid_sku');
}

/** The row that tracks stock for something being bought. */
export interface StockOwner {
  kind: 'product' | 'variation';
  id: number;
}

/** Honors a variation's `manage_stock: 'parent'`; null when no stock is tracked. */
export function stockOwner(
  product: Product,
  variation: ProductVariation | null,
): StockOwner | null {
  if (variation?.manageStock === 'yes') return { kind: 'variation', id: variation.id };
  if (variation?.manageStock === 'no') return null;
  return product.manageStock ? { kind: 'product', id: product.id } : null;
}

/**
 * A new quantity, or a difference. A difference is added by the database
 * itself, so changes that arrive together all count.
 */
type StockChange = { to: number | null } | { by: number };

function stockWrite(column: AnyColumn, change: StockChange): SQL | number | null {
  return 'by' in change ? sql`${column} + ${sql.param(change.by, column)}` : change.to;
}

/** What the change should lead to, for the hooks that fire before it. */
function expectedStock(current: number | null, change: StockChange): number | null {
  if ('to' in change) return change.to;
  return current === null ? null : current + change.by;
}

/**
 * WC `validate_props` stock-status derivation: quantity above the no-stock
 * threshold → instock; backorders allowed → onbackorder; else outofstock.
 */
export function deriveStockStatus(
  quantity: number | null,
  backorders: string,
  noStockAmount: number,
): StockStatus {
  if (quantity === null) return 'instock';
  if (quantity > noStockAmount) return 'instock';
  if (backorders === 'yes' || backorders === 'notify') return 'onbackorder';
  return 'outofstock';
}
