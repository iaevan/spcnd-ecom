import type { SpcndDb } from '@spacendigital/db';
import type { createToken } from '@spacendigital/plugin-system';
import { createToken as token } from '@spacendigital/plugin-system';
import type { Address } from '@spacendigital/types';
import type { Order } from '../entities.js';
import type { GatewayRefund } from '../orders/gateway-refunds.js';

/**
 * Service interfaces owned by core (docs/AGENTS.md §3.1): checkout, cart and
 * order orchestration only ever talk to these — never to impl packages.
 */

// --- Tax -------------------------------------------------------------------

export interface TaxLocation {
  country: string;
  state: string;
  postcode: string;
  city: string;
}

/** A matched tax rate in WC's find_rates() output shape. */
export interface MatchedTaxRate {
  id: number;
  rate: number;
  label: string;
  shipping: boolean;
  compound: boolean;
}

export interface TaxService {
  /** WC_Tax::find_rates — one rate per priority, most specific match wins. */
  findRates(location: TaxLocation, taxClass: string): Promise<MatchedTaxRate[]>;
  /** WC_Tax::find_shipping_rates — findRates filtered to shipping=true. */
  findShippingRates(location: TaxLocation, taxClass: string): Promise<MatchedTaxRate[]>;
  /** Rates at the shop base address. */
  getBaseRates(taxClass: string): Promise<MatchedTaxRate[]>;
  /**
   * WC_Tax::calc_tax over integer minor units. Returns unrounded amounts per
   * rate id; callers round per the store rounding mode.
   */
  calcTax(
    priceMinor: number,
    rates: MatchedTaxRate[],
    priceIncludesTax: boolean,
  ): Map<number, number>;
}

// --- Shipping --------------------------------------------------------------

export interface ShippingPackageItem {
  productId: number;
  variationId: number | null;
  quantity: number;
  /** Line subtotal in minor units (after discounts when relevant). */
  lineTotalMinor: number;
  weight: number | null;
  shippingClassId: number | null;
  needsShipping: boolean;
}

export interface ShippingPackage {
  items: ShippingPackageItem[];
  destination: Address;
  /** Cart subtotal in minor units, used by free_shipping min_amount. */
  cartSubtotalMinor: number;
  hasCouponFreeShipping: boolean;
}

export interface ShippingRateQuote {
  /** `{method_id}:{instance_id}` — WC rate id shape. */
  rateId: string;
  methodId: string;
  instanceId: number;
  label: string;
  costMinor: number;
  /** Whether this method's cost is taxable. */
  taxable: boolean;
  /** Local pickup style methods change the tax location. */
  isLocalPickup: boolean;
  metaData?: Record<string, unknown>;
}

export interface ShippingService {
  getRatesForPackage(pkg: ShippingPackage): Promise<ShippingRateQuote[]>;
  /** Whether the shop has set up any way to ship. Without this, it counts as yes. */
  hasMethods?(): Promise<boolean>;
}

// --- Payments --------------------------------------------------------------

export interface PaymentResult {
  result: 'success' | 'failure';
  /** Off-site step (PayPal approval, 3-D Secure page, …). */
  redirect?: string;
  message?: string;
  /** Data the client needs to finish payment (e.g. a Stripe client secret). */
  data?: Record<string, unknown>;
  /**
   * True when the shopper still has to complete payment (redirect or client
   * confirmation); the cart is kept and the order stays pending.
   */
  pending?: boolean;
}

export interface PaymentContext {
  /** Customer placing the order, when logged in. */
  customerId?: number | null;
  /** Saved payment_tokens row to charge. */
  paymentTokenId?: number;
  /** Ask the gateway to save the payment method for reuse. */
  savePaymentMethod?: boolean;
  /** Gateway-specific fields posted with checkout (e.g. a Stripe pm_ id). */
  fields?: Record<string, unknown>;
  /** Where off-site gateways should send the shopper back to. */
  returnUrl?: string;
  cancelUrl?: string;
}

export interface PaymentGatewayInfo {
  id: string;
  title: string;
  description: string;
  methodTitle: string;
  enabled: boolean;
  /** Features per WC $supports: products, refunds, tokenization... */
  supports: string[];
  hasFields: boolean;
  instructions?: string;
}

export interface PaymentService {
  availableGateways(): Promise<PaymentGatewayInfo[]>;
  processPayment(gatewayId: string, order: Order, context?: PaymentContext): Promise<PaymentResult>;
  /**
   * Gateway follow-up actions posted by the storefront after an off-site step
   * (e.g. PayPal `capture` once the buyer approves).
   */
  handleAction?(
    gatewayId: string,
    action: string,
    order: Order,
    body: Record<string, unknown>,
  ): Promise<PaymentResult>;
  /**
   * Send money back through the gateway. When it is `ok`, record it with
   * `OrderService.createRefund(orderId, input, sent)`, which also settles `sent`.
   */
  processRefund(
    gatewayId: string,
    order: Order,
    amountMinor: number,
    reason?: string,
  ): Promise<{
    ok: boolean;
    message?: string;
    /** The gateway may have sent the money. Asking for the same refund again is safe. */
    unanswered?: boolean;
    sent?: GatewayRefund;
  }>;
  supports(gatewayId: string, feature: string): Promise<boolean>;
}

// --- Email -----------------------------------------------------------------

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text?: string;
  cc?: string;
  bcc?: string;
  from?: string;
  /** Shown to the reader in place of the address. */
  fromName?: string;
  /** Extra headers, passed on as they are, e.g. `List-Unsubscribe`. */
  headers?: Record<string, string>;
  /** The same for each try of one email. A service that knows it sends the email once. */
  idempotencyKey?: string;
}

export interface EmailTransport {
  /** Fails with `EmailRefusedError` when the email certainly didn't go out. */
  send(message: EmailMessage): Promise<void>;
}

/**
 * The mail service said no, so the email can be tried again. After any other error, like an
 * answer that got lost, it may have gone out.
 */
export class EmailRefusedError extends Error {}

export interface EmailService {
  /** Send one of the 22 transactional templates by id. */
  sendTransactional(templateId: string, payload: Record<string, unknown>): Promise<void>;
}

// --- Media -----------------------------------------------------------------

export interface MediaAdapter {
  put(key: string, data: Uint8Array, contentType: string): Promise<{ url: string }>;
  delete(key: string): Promise<void>;
  /**
   * Streamed body for force-download delivery. Web ReadableStream so the
   * local-fs impl (Node) and R2/S3 impls (edge) are interchangeable
   * (docs/EDGE_V2_HARDENING.md gaps 3–4) — services never touch `fs`.
   */
  stream?(key: string): Promise<ReadableStream<Uint8Array>>;
  /** Signed URL for protected downloads; falls back to the public URL. */
  getSignedUrl?(key: string, expiresInSeconds: number): Promise<string>;
}

// --- Cache -----------------------------------------------------------------

export interface CacheAdapter {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T, ttlSeconds?: number): Promise<void>;
  delete(key: string): Promise<void>;
  /** Invalidate an entity scope, e.g. 'products' (WC DONOTCACHE* semantics). */
  invalidateScope(scope: string): Promise<void>;
  clear(): Promise<void>;
}

// --- Search ----------------------------------------------------------------

export interface SearchQuery {
  term: string;
  fields?: ('name' | 'sku' | 'global_unique_id' | 'description' | 'short_description')[];
  limit?: number;
}

export interface SearchAdapter {
  searchProducts(query: SearchQuery): Promise<number[]>;
}

// --- Observability ---------------------------------------------------------

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  log(level: LogLevel, message: string, context?: Record<string, unknown>): void;
  debug(message: string, context?: Record<string, unknown>): void;
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

// --- Queue -----------------------------------------------------------------

export interface QueueJob {
  id: number | string;
  queue: string;
  payload: Record<string, unknown>;
  /** How many times it was tried before. */
  attempts: number;
}

/**
 * Work for later. A job runs at least once: when a server dies in the middle of
 * one, another starts it again, so what must not happen twice (a charge, an email
 * to a customer) has to be marked as done by the handler itself.
 */
export interface QueueAdapter {
  enqueue(queue: string, payload: Record<string, unknown>, delaySeconds?: number): Promise<void>;
  /** Register a handler; the adapter decides polling/consumption strategy. */
  process(queue: string, handler: (job: QueueJob) => Promise<void>): void;
  /** Run what is due now. Left out by queues that have a runner of their own. */
  runPending?(): Promise<number>;
  /** When the next job is due, for a server that sleeps until then. Null when none waits. */
  nextDue?(): Promise<string | null>;
}

// --- Sessions --------------------------------------------------------------

export interface SessionStore {
  get(key: string): Promise<Record<string, unknown> | undefined>;
  set(key: string, value: Record<string, unknown>, expirySeconds: number): Promise<void>;
  destroy(key: string): Promise<void>;
}

// --- Analytics -------------------------------------------------------------

/** Lookup-table sync engine; runs inside the same transaction as the parent write. */
export interface AnalyticsSync {
  syncOrder(tx: SpcndDb, orderId: number): Promise<void>;
  syncCustomer(tx: SpcndDb, customerId: number): Promise<void>;
  deleteOrder(tx: SpcndDb, orderId: number): Promise<void>;
}

// --- Reviews ---------------------------------------------------------------

export interface ReviewsService {
  create(input: {
    productId: number;
    rating: number;
    content: string;
    authorName: string;
    authorEmail: string;
    customerId?: number | null;
  }): Promise<number>;
  setStatus(reviewId: number, status: string): Promise<void>;
  delete(reviewId: number): Promise<void>;
  /** Recompute average_rating / rating_counts / review_count on the product. */
  syncProductRating(productId: number): Promise<void>;
}

// --- Tokens ----------------------------------------------------------------

export const TAX_SERVICE = token<TaxService>('TaxService');
export const SHIPPING_SERVICE = token<ShippingService>('ShippingService');
export const PAYMENT_SERVICE = token<PaymentService>('PaymentService');
export const EMAIL_SERVICE = token<EmailService>('EmailService');
export const EMAIL_TRANSPORT = token<EmailTransport>('EmailTransport');
/**
 * For advertising, which not every mail service takes, and which should not cost
 * the shop's receipts their good name. The same as EMAIL_TRANSPORT unless set.
 */
export const MARKETING_EMAIL_TRANSPORT = token<EmailTransport>('MarketingEmailTransport');
export const MEDIA_ADAPTER = token<MediaAdapter>('MediaAdapter');
export const CACHE_ADAPTER = token<CacheAdapter>('CacheAdapter');
export const SEARCH_ADAPTER = token<SearchAdapter>('SearchAdapter');
export const LOGGER = token<Logger>('Logger');
export const QUEUE_ADAPTER = token<QueueAdapter>('QueueAdapter');
export const SESSION_STORE = token<SessionStore>('SessionStore');
export const ANALYTICS_SYNC = token<AnalyticsSync>('AnalyticsSync');
export const REVIEWS_SERVICE = token<ReviewsService>('ReviewsService');

/**
 * Inbound webhook receivers keyed by provider slug (`stripe`, `paypal`, …),
 * mounted by the api package at POST /api/webhooks/{provider}. Handlers get
 * the raw Request (clone before reading the body twice — EDGE gap 7).
 */
export type InboundWebhookHandler = (request: Request) => Promise<Response>;
export const INBOUND_WEBHOOKS = token<Map<string, InboundWebhookHandler>>('InboundWebhooks');

export type { createToken };
