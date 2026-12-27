import {
  type BrandInput,
  COUNTRIES,
  type CategoryInput,
  type CreateProductInput,
  InvalidFieldError,
  type NewProductVariation,
  type ProductsChange,
  type TagInput,
  type UpdateProductInput,
} from '@spacendigital/core';
import {
  BACKORDER_MODES,
  CATALOG_VISIBILITIES,
  CATEGORY_DISPLAY_TYPES,
  PRODUCT_STATUSES,
  PRODUCT_TYPES,
  STOCK_STATUSES,
  TAX_STATUSES,
  VARIATION_MANAGE_STOCK,
  changePrice,
} from '@spacendigital/types';
import {
  type Reader,
  type Rules,
  date,
  entry,
  flag,
  id,
  link,
  list,
  name,
  number,
  oneOf,
  optional,
  price,
  readFields,
  readOnly,
  text,
  valuesByName,
} from './fields.js';

/** What the REST API lets staff set on a product, a variation, a category, a tag and a brand. */

const size = optional(number({ min: 0 }));
const downloads = list(
  entry({ id: text(100), name: text(500), file: text(2000), sortOrder: number({ whole: true }) }),
);

/** A name for a theme or a plugin to read. Names with an underscore first are the system's. */
const extraName: Reader = (value, field) => {
  const clean = name(255)(value, field) as string;
  if (!clean.startsWith('_')) return clean;
  throw new InvalidFieldError(field, `"${field}" can't have a name that starts with "_".`);
};

const country: Reader = (value, field) => {
  const code = String(value).toUpperCase();
  if (Object.hasOwn(COUNTRIES, code)) return code;
  throw new InvalidFieldError(field, `"${field}" has to be a country's two letters, like BD.`);
};

/** The number customs go by. The first six digits mean the same all over the world. */
const customsCode: Reader = (value, field) => {
  if (typeof value === 'string' && /^\d{4}[\d.]{2,14}$/.test(value)) return value;
  throw new InvalidFieldError(field, `"${field}" has to be a customs number like 6109.10.`);
};

/** Fields that a product and a variation have in common. */
const SHARED: Rules = {
  id: readOnly,
  price: readOnly,
  sku: optional(text(100)),
  globalUniqueId: optional(text(100)),
  cost: optional(price),
  lowStockAmount: optional(number({ min: 0, whole: true })),
  regularPrice: optional(price),
  salePrice: optional(price),
  dateOnSaleFrom: optional(date),
  dateOnSaleTo: optional(date),
  stockQuantity: optional(number()),
  stockStatus: oneOf(STOCK_STATUSES),
  weight: size,
  weightUnit: optional(text(2)),
  length: size,
  width: size,
  height: size,
  dimensionsUnit: optional(text(2)),
  shippingClassId: optional(id),
  imageId: optional(id),
  virtual: flag,
  downloadable: flag,
  description: text(),
  taxStatus: oneOf(TAX_STATUSES),
  taxClass: text(200),
  downloads,
};

const VARIATION: Rules = {
  ...SHARED,
  productId: readOnly,
  sortOrder: number({ whole: true }),
  enabled: flag,
  downloadLimit: optional(number({ min: -1, whole: true })),
  downloadExpiry: optional(number({ min: -1, whole: true })),
  manageStock: oneOf(VARIATION_MANAGE_STOCK),
  backorders: optional(oneOf(BACKORDER_MODES)),
  attributes: valuesByName,
};

const variationInProduct: Reader = (value, field) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new InvalidFieldError(field, `"${field}" has an entry that can't be read.`);
  }
  return readFields(value as Record<string, unknown>, { ...VARIATION, id });
};

const PRODUCT: Rules = {
  ...SHARED,
  type: oneOf(PRODUCT_TYPES),
  name: name(500),
  slug: text(500),
  shortDescription: text(),
  status: oneOf(PRODUCT_STATUSES),
  catalogVisibility: oneOf(CATALOG_VISIBILITIES),
  featured: flag,
  manageStock: flag,
  backorders: oneOf(BACKORDER_MODES),
  soldIndividually: flag,
  purchaseNote: text(),
  originCountry: optional(country),
  customsCode: optional(customsCode),
  publishAt: optional(date),
  menuOrder: number({ whole: true }),
  postPassword: optional(text(255)),
  reviewsAllowed: flag,
  galleryImageIds: list(id),
  downloadLimit: number({ min: -1, whole: true }),
  downloadExpiry: number({ min: -1, whole: true }),
  attributes: list(
    entry({
      id: number({ min: 0, whole: true }),
      name: name(200),
      position: number({ whole: true }),
      visible: flag,
      variation: flag,
      options: list(text(500)),
    }),
  ),
  defaultAttributes: list(
    entry({ id: number({ min: 0, whole: true }), name: name(200), option: text(500) }),
  ),
  externalUrl: optional(link),
  buttonText: optional(text(200)),

  categoryIds: list(id),
  tagIds: list(id),
  tagNames: list(name(200)),
  brandId: optional(id),
  brandName: optional(name(200)),
  upsellIds: list(id),
  crosssellIds: list(id),
  groupedIds: list(id),
  options: list(entry({ name: text(200), values: list(text(200)) })),
  variations: list(variationInProduct),
  seoTitle: optional(text(500)),
  seoDescription: optional(text(2000)),
  extraFields: list(entry({ name: extraName, value: text() })),

  // These come with a product, and change by themselves or through the ids above.
  parentId: readOnly,
  dateCreated: readOnly,
  dateModified: readOnly,
  totalSales: readOnly,
  averageRating: readOnly,
  reviewCount: readOnly,
  ratingCounts: readOnly,
  image: readOnly,
  images: readOnly,
  brand: readOnly,
  categories: readOnly,
  tags: readOnly,
};

/** 15, +2.50 or -10%. */
const priceChange: Reader = (value, field) => {
  try {
    changePrice(null, String(value), 0);
    return String(value);
  } catch {
    throw new InvalidFieldError(field, `"${field}" has to be like 15, -2.50 or +10%.`);
  }
};

const ids: Reader = (value, field) => {
  const found = list(id, 100)(value, field) as number[];
  if (found.length > 0) return found;
  throw new InvalidFieldError(field, `"${field}" has to name at least one product.`);
};

const MANY: Rules = {
  ids,
  regularPrice: priceChange,
  salePrice: optional(priceChange),
  dateOnSaleFrom: optional(date),
  dateOnSaleTo: optional(date),
  status: oneOf(PRODUCT_STATUSES),
  catalogVisibility: oneOf(CATALOG_VISIBILITIES),
  featured: flag,
  brandId: optional(id),
  brandName: optional(name(200)),
  taxStatus: oneOf(TAX_STATUSES),
  taxClass: text(200),
  shippingClassId: optional(id),
  reviewsAllowed: flag,
  addCategoryIds: list(id),
  removeCategoryIds: list(id),
  addTagNames: list(name(200)),
  removeTagNames: list(name(200)),
};

type Body = Record<string, unknown>;

export function productsChange(body: Body): { ids: number[]; change: ProductsChange } {
  const { ids, ...change } = readFields({ ...body, ids: body.ids ?? [] }, MANY);
  return { ids: ids as number[], change };
}

export function newProduct(body: Body): CreateProductInput {
  return readFields({ ...body, name: body.name ?? '' }, PRODUCT) as unknown as CreateProductInput;
}

export function copyName(body: Body): string | undefined {
  return readFields(body, { name: name(500) }).name as string | undefined;
}

export function productChanges(body: Body): UpdateProductInput {
  return readFields(body, PRODUCT);
}

export function variationFields(body: Body): Omit<NewProductVariation, 'id' | 'productId'> {
  return readFields(body, VARIATION);
}

const TAG: Rules = {
  id: readOnly,
  count: readOnly,
  name: name(200),
  slug: text(200),
  description: text(),
};

const BRAND: Rules = { ...TAG, thumbnailId: optional(id) };

const CATEGORY: Rules = {
  ...BRAND,
  parentId: optional(id),
  sortOrder: number({ whole: true }),
  displayType: oneOf(CATEGORY_DISPLAY_TYPES),
};

export const categoryFields = (body: Body): CategoryInput => readFields(body, CATEGORY);
export const tagFields = (body: Body): TagInput => readFields(body, TAG);
export const brandFields = (body: Body): BrandInput => readFields(body, BRAND);
