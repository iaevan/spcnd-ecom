/**
 * Typed fetch client over the spcnd-ecom HTTP surface (storefront + v1
 * browse). Framework-free; the hooks in hooks.ts wrap it for React.
 */

import type { PriceFormat, ProductChoices, ProductOption } from '@spacendigital/types';

export {
  type PriceFormat,
  type ProductChoices,
  type VariationChoice,
  canChoose,
  findVariation,
  formatMinor,
  formatPrice,
} from '@spacendigital/types';

export interface StoreCart {
  items: {
    key: string;
    productId: number;
    variationId: number | null;
    name: string;
    /** The chosen options, such as `{ Size: 'L' }`; empty without any. */
    variation: Record<string, string>;
    quantity: number;
    unitPriceMinor: number;
    totalMinor: number;
  }[];
  coupons: string[];
  removedCoupons: string[];
  totals: {
    subtotalMinor: number;
    discountTotalMinor: number;
    shippingTotalMinor: number;
    totalTaxMinor: number;
    totalMinor: number;
  };
  needsShipping: boolean;
  needsPayment: boolean;
  /** For `formatMinor`. */
  currency: PriceFormat;
}

export interface StoreProduct {
  id: number;
  name: string;
  slug: string;
  price: string | null;
  regularPrice: string | null;
  salePrice: string | null;
  shortDescription: string;
  description: string;
  stockStatus: string;
  type: string;
  /** The cover. `client.pictureUrl` gives its whole address. */
  image: StorePicture | null;
  categories: { id: number; name: string; slug: string }[];
  brand: { id: number; name: string; slug: string } | null;
}

export interface StorePicture {
  id: number;
  url: string;
  alt: string | null;
  width: number | null;
  height: number | null;
}

/** One product with everything that belongs on its page. */
export interface StoreProductDetails extends StoreProduct {
  images: StorePicture[];
  options: ProductOption[];
  tags: { id: number; name: string; slug: string }[];
  upsellIds: number[];
  crosssellIds: number[];
  groupedIds: number[];
  seoTitle: string;
  seoDescription: string;
}

/** The cart with an address: the ways to ship there, and what it comes to. */
export interface CheckoutPreview extends StoreCart {
  shippingRates: { rateId: string; label: string; costMinor: number }[];
  shippingRateId: string | null;
  /** Why the shop can't ship to the address, or null. */
  shippingProblem: string | null;
}

export interface CheckoutPayload {
  billing: Record<string, string>;
  shipping?: Record<string, string>;
  shipToDifferentAddress?: boolean;
  /** One of the preview's `shippingRates`; the first one without it. */
  shippingRateId?: string;
  /** The total the shopper saw. The order is refused when it has changed. */
  totalMinor?: number;
  paymentMethod?: string;
  customerNote?: string;
  createAccount?: boolean;
  termsAccepted?: boolean;
}

export interface CheckoutResult {
  result: 'success';
  orderId: number;
  orderKey: string;
  redirect: string;
  removedCoupons: string[];
}

export class SpcndClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface SpcndClientOptions {
  /** Origin of the spcnd-ecom API, '' for same-origin. */
  baseUrl?: string;
  /** Custom fetch (tests, SSR with cookie forwarding). */
  fetch?: typeof fetch;
}

export function createClient(options: SpcndClientOptions = {}) {
  const base = (options.baseUrl ?? '').replace(/\/$/, '');
  const doFetch = options.fetch ?? fetch;

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await doFetch(`${base}${path}`, {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      ...init,
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { code?: string; message?: string };
      throw new SpcndClientError(
        response.status,
        body.code ?? 'error',
        body.message ?? response.statusText,
      );
    }
    return (await response.json()) as T;
  }

  return {
    /** The whole address of a picture; the shop gives its own ones without the host. */
    pictureUrl: ({ url }: Pick<StorePicture, 'url'>) =>
      url.startsWith('/') ? `${base}${url}` : url,
    /** For `formatPrice`, on a page without the cart. */
    priceFormat: () => request<PriceFormat>('/api/v1/data/currencies/current'),
    products: {
      list: (query: Record<string, string> = {}) =>
        request<StoreProduct[]>(`/api/v1/products?${new URLSearchParams(query)}`),
      get: (id: number) => request<StoreProductDetails>(`/api/v1/products/${id}`),
      choices: (id: number) => request<ProductChoices>(`/api/v1/products/${id}/choices`),
    },
    cart: {
      get: () => request<StoreCart>('/api/store/cart'),
      addItem: (input: {
        productId: number;
        quantity?: number;
        variationId?: number;
        /** The chosen options, for a variation that takes any value of one. */
        variation?: Record<string, string>;
      }) =>
        request<{ key: string; cart: StoreCart }>('/api/store/cart/items', {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      setQuantity: (key: string, quantity: number) =>
        request<StoreCart>(`/api/store/cart/items/${key}`, {
          method: 'PATCH',
          body: JSON.stringify({ quantity }),
        }),
      removeItem: (key: string) =>
        request<StoreCart>(`/api/store/cart/items/${key}`, { method: 'DELETE' }),
      applyCoupon: (code: string) =>
        request<StoreCart>('/api/store/cart/coupons', {
          method: 'POST',
          body: JSON.stringify({ code }),
        }),
      removeCoupon: (code: string) =>
        request<StoreCart>(`/api/store/cart/coupons/${encodeURIComponent(code)}`, {
          method: 'DELETE',
        }),
    },
    /** Ask again after every change to the address or the way to ship. */
    previewCheckout: (payload: CheckoutPayload) =>
      request<CheckoutPreview>('/api/store/checkout/preview', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    checkout: (payload: CheckoutPayload) =>
      request<CheckoutResult>('/api/store/checkout', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    orderReceived: (orderId: number, orderKey: string) =>
      request<Record<string, unknown>>(`/api/store/order-received/${orderId}?key=${orderKey}`),
  };
}

export type SpcndClient = ReturnType<typeof createClient>;
