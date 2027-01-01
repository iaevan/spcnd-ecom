/**
 * @spacendigital/core — the framework-agnostic commerce engine.
 * `createSpcndCore` builds an isolated kernel; the `spcnd-ecom` meta-package
 * wraps it with api + default impl plugins as `createSpcndApp` (DECISION-7).
 */

export * from './entities.js';
export * from './errors.js';
export * from './events.js';
export * from './utils.js';
export * from './services/interfaces.js';
export * from './settings/defaults.js';
export * from './settings/service.js';

// i18n: countries, currencies, states, address formats, country locale.
export * from './i18n/index.js';

export * from './catalog/product-service.js';
export type * from './catalog/product-input.js';
export type { ProductsChange } from './catalog/change-many.js';
export type { ManyChanged } from './many.js';
export {
  PRODUCT_ORDERS,
  type ProductCounts,
  type ProductListQuery,
  runningLow,
} from './catalog/product-list.js';
export type {
  ExtraField,
  ProductDetails,
  ProductImage,
  ProductSummary,
  ProductTerm,
} from './catalog/product-details.js';
export {
  type BrandInput,
  type CategoryInput,
  type Counted,
  type TagInput,
  TaxonomyService,
} from './catalog/taxonomy-service.js';
export { type VariationInput, optionsOf } from './catalog/variations.js';
export * from './customers/customer-service.js';
export * from './coupons/coupon-service.js';
export * from './discounts/discounts.js';
export * from './cart/totals.js';
export * from './cart/cart-service.js';
export * from './checkout/checkout-service.js';
export * from './orders/order-service.js';
export {
  ORDER_ORDERS,
  type OrderCounts,
  type OrderListQuery,
  type OrderSummary,
} from './orders/order-list.js';
export type { GatewayRefund } from './orders/gateway-refunds.js';
export {
  type RefundLine,
  type RefundLineInput,
  type RefundedAmounts,
  linesOf,
  refundedByLine,
} from './orders/refund-lines.js';
export { STOCK_HOLD_KEY_PREFIX } from './orders/stock-holds.js';
export * from './sessions/session-service.js';
export * from './webhooks/webhook-service.js';
export * from './media/media-service.js';
export * from './downloads/download-service.js';
export * from './queue/db-queue.js';
export * from './queue/memory-queue.js';
export * from './cache/memory-cache.js';
export * from './search/db-search.js';
export * from './seo/jsonld.js';
export * from './gdpr/exporters.js';
export * from './gdpr/personal-data.js';
export * from './jobs/scheduled.js';
export * from './app.js';
