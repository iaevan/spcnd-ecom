import type { SpcndDb } from '@spacendigital/db';
import { changePrice } from '@spacendigital/types';
import type { Product, ProductVariation } from '../entities.js';
import { InvalidFieldError } from '../errors.js';
import type { ProductDetails } from './product-details.js';
import type { UpdateProductInput } from './product-input.js';

/** The same change for many products. The status `trash` takes no other change with it. */
export interface ProductsChange
  extends Pick<
    UpdateProductInput,
    | 'status'
    | 'catalogVisibility'
    | 'featured'
    | 'brandId'
    | 'brandName'
    | 'taxStatus'
    | 'taxClass'
    | 'shippingClassId'
    | 'reviewsAllowed'
  > {
  /**
   * '15' sets it, '+2.50' and '-10%' move it (see `changePrice`). A product
   * with options has it changed on each of its variations.
   */
  regularPrice?: string;
  /** The same, counted from the regular price: '-20%' is 20% off. `null` ends the sale. */
  salePrice?: string | null;
  /** The first and the last day of the sale, for products that have a sale price. */
  dateOnSaleFrom?: string | null;
  dateOnSaleTo?: string | null;
  addCategoryIds?: number[];
  removeCategoryIds?: number[];
  addTagNames?: string[];
  removeTagNames?: string[];
}

export interface ManyChanged {
  changed: number[];
  /** The ones that stayed as they were, and why. */
  failed: { id: number; error: unknown }[];
}

/** What this needs of the ProductService. */
interface Products {
  get(id: number): Promise<Product>;
  getDetails(product: Product): Promise<ProductDetails>;
  getVariations(id: number): Promise<ProductVariation[]>;
  update(id: number, input: UpdateProductInput): Promise<unknown>;
  updateVariation(id: number, input: Prices): Promise<unknown>;
  trash(id: number): Promise<void>;
}

/** Changes each product as a whole or not at all. One that can't be changed doesn't stop the rest. */
export async function changeMany(
  { db, products, decimals }: { db: SpcndDb; products: Products; decimals: number },
  ids: number[],
  change: ProductsChange,
): Promise<ManyChanged> {
  const result: ManyChanged = { changed: [], failed: [] };
  // Each one once, or it would be raised twice.
  for (const id of new Set(ids)) {
    try {
      await db.transaction(() => changeOne(products, id, change, decimals));
      result.changed.push(id);
    } catch (error) {
      result.failed.push({ id, error });
    }
  }
  return result;
}

async function changeOne(
  products: Products,
  id: number,
  change: ProductsChange,
  decimals: number,
): Promise<void> {
  const {
    regularPrice: _r,
    salePrice: _s,
    dateOnSaleFrom: _f,
    dateOnSaleTo: _t,
    addCategoryIds = [],
    removeCategoryIds = [],
    addTagNames = [],
    removeTagNames = [],
    ...fields
  } = change;
  const product = await products.get(id);
  const update: UpdateProductInput = fields;

  if (product.type === 'variable') {
    for (const variation of await products.getVariations(id)) {
      const prices = newPrices(variation, change, decimals);
      if (Object.keys(prices).length > 0) await products.updateVariation(variation.id, prices);
    }
  } else {
    Object.assign(update, newPrices(product, change, decimals));
  }
  if (
    addCategoryIds.length +
    removeCategoryIds.length +
    addTagNames.length +
    removeTagNames.length
  ) {
    const { categories, tags } = await products.getDetails(product);
    const same = (word: string) => word.trim().toLowerCase();
    const unwanted = new Set(removeTagNames.map(same));
    update.categoryIds = [...categories.map((category) => category.id), ...addCategoryIds].filter(
      (categoryId) => !removeCategoryIds.includes(categoryId),
    );
    update.tagNames = [...tags.map((tag) => tag.name), ...addTagNames].filter(
      (word) => !unwanted.has(same(word)),
    );
  }

  if (change.status !== 'trash') await products.update(id, update);
  else await products.trash(id);
}

type Prices = Pick<
  UpdateProductInput,
  'regularPrice' | 'salePrice' | 'dateOnSaleFrom' | 'dateOnSaleTo'
>;

function newPrices(
  current: { regularPrice: string | null; salePrice: string | null },
  change: ProductsChange,
  decimals: number,
): Prices {
  const moved = (field: 'regularPrice' | 'salePrice', from: string | null, by: string) => {
    try {
      return changePrice(from, by, decimals);
    } catch (error) {
      throw new InvalidFieldError(field, (error as Error).message);
    }
  };
  const prices: Prices = {};
  let { regularPrice, salePrice } = current;
  if (change.regularPrice !== undefined) {
    regularPrice = moved('regularPrice', regularPrice, change.regularPrice);
    prices.regularPrice = regularPrice;
  }
  if (change.salePrice === null) {
    return { ...prices, salePrice: null, dateOnSaleFrom: null, dateOnSaleTo: null };
  }
  if (change.salePrice !== undefined && regularPrice !== null) {
    salePrice = moved('salePrice', regularPrice, change.salePrice);
    prices.salePrice = salePrice;
  }
  if (salePrice !== null) {
    if (change.dateOnSaleFrom !== undefined) prices.dateOnSaleFrom = change.dateOnSaleFrom;
    if (change.dateOnSaleTo !== undefined) prices.dateOnSaleTo = change.dateOnSaleTo;
  }
  return prices;
}
