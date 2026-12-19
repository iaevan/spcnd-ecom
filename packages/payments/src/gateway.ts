import type {
  Logger,
  Order,
  OrderService,
  PaymentContext,
  PaymentResult,
  SettingsService,
} from '@spacendigital/core';
import type { SpcndDb } from '@spacendigital/db';
import { and, eq } from 'drizzle-orm';
import type { PaymentTokenService } from './tokens.js';

/**
 * A payment gateway (WC_Payment_Gateway). Built-ins: COD, BACS, Cheque
 * (offline), Stripe (PaymentIntents) and PayPal (Orders v2), the last two over
 * plain fetch (DECISION-8). Credentials come from the gateway's constructor
 * (environment / app config), never from the settings tables, so they can't
 * leak through the settings REST endpoint.
 */
export interface GatewayConfig {
  enabled: boolean;
  title: string;
  description: string;
  instructions: string;
  [key: string]: unknown;
}

export interface GatewayDeps {
  db: SpcndDb;
  orders: OrderService;
  settings: SettingsService;
  tokens: PaymentTokenService;
  log: Logger;
}

export interface RefundResult {
  ok: boolean;
  message?: string;
  refundId?: string;
}

export interface PaymentGateway {
  readonly id: string;
  readonly methodTitle: string;
  /** WC $supports: products, refunds, tokenization, … */
  readonly supports: readonly string[];
  readonly hasFields: boolean;
  /** Admin-editable presentation defaults (title, description, enabled…). */
  readonly defaults: GatewayConfig;
  process(
    order: Order,
    context: PaymentContext,
    deps: GatewayDeps,
    config: GatewayConfig,
  ): Promise<PaymentResult>;
  refund?(
    order: Order,
    amountMinor: number,
    reason: string | undefined,
    deps: GatewayDeps,
  ): Promise<RefundResult>;
  /** Storefront follow-up actions (e.g. PayPal `capture`). */
  action?(
    action: string,
    order: Order,
    body: Record<string, unknown>,
    deps: GatewayDeps,
  ): Promise<PaymentResult>;
  /** Provider webhook receiver, mounted at POST /api/webhooks/{id}. */
  webhook?(request: Request, deps: GatewayDeps): Promise<Response>;
}

/** Read/write a single order_meta value (gateway references like intent ids). */
export async function getOrderMeta(
  db: SpcndDb,
  orderId: number,
  key: string,
): Promise<string | null> {
  const s = db.schema;
  const rows = await db.drizzle
    .select({ value: s.orderMeta.value })
    .from(s.orderMeta)
    .where(and(eq(s.orderMeta.orderId, orderId), eq(s.orderMeta.key, key)));
  return rows[0]?.value ?? null;
}

export async function setOrderMeta(
  db: SpcndDb,
  orderId: number,
  key: string,
  value: string,
): Promise<void> {
  const s = db.schema;
  await db.transaction(async (tx) => {
    await tx.drizzle
      .delete(s.orderMeta)
      .where(and(eq(s.orderMeta.orderId, orderId), eq(s.orderMeta.key, key)));
    await tx.drizzle.insert(s.orderMeta).values({ orderId, key, value });
  });
}

/** Amount in the currency's smallest unit from a "12.3400" DB string (no floats). */
export function toSmallestUnit(amount: string, decimals: number): number {
  const negative = amount.trim().startsWith('-');
  const [whole = '0', frac = ''] = amount.trim().replace(/^[-+]/, '').split('.');
  const padded = `${frac}${'0'.repeat(decimals + 1)}`;
  const kept = padded.slice(0, decimals);
  const next = Number(padded[decimals] ?? '0');
  let value = Number(`${whole}${kept}`);
  if (next >= 5) value += 1; // half away from zero (PHP round)
  return negative ? -value : value;
}

/** Decimal string with `decimals` places from 4dp minor units (Money). */
export function minorToDecimalString(minor4dp: number, decimals: number): string {
  const factor = 10 ** (4 - decimals);
  const absMinor = Math.abs(minor4dp);
  let scaled = Math.trunc(absMinor / factor);
  if ((absMinor % factor) * 2 >= factor) scaled += 1;
  const negative = minor4dp < 0 && scaled !== 0;
  const abs = scaled.toString().padStart(decimals + 1, '0');
  const out = decimals === 0 ? abs : `${abs.slice(0, -decimals)}.${abs.slice(-decimals)}`;
  return negative ? `-${out}` : out;
}
