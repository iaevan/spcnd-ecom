import type { ProductOption } from '@spacendigital/types';
import type { NewProduct } from '../entities.js';
import type { ExtraField } from './product-details.js';
import type { VariationInput } from './variations.js';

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
