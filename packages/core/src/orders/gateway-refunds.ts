import type { SpcndDb } from '@spacendigital/db';
import { and, eq, sql } from 'drizzle-orm';

/**
 * A refund the payment gateway was asked for and that isn't settled yet.
 *
 * If the gateway's answer is lost, nobody knows whether the customer got the
 * money. The request is therefore written down before it is sent, as the
 * order's `gateway_refund_open` event, and trying again repeats that request
 * with its `key`, which gateways use to recognise it and not pay twice.
 */
export interface GatewayRefund {
  key: string;
  amountMinor: number;
  /** As first sent: gateways turn down a repeated key with anything else in the request. */
  reason?: string;
  /** When it was first sent; gateways don't remember keys forever. */
  startedAt: string;
  /** True when it was sent before and that answer never came. */
  retried: boolean;
}

export async function findOpenGatewayRefund(
  db: SpcndDb,
  orderId: number,
): Promise<Omit<GatewayRefund, 'retried'> | undefined> {
  const { orderEvents } = db.schema;
  const [row] = await db.drizzle.select().from(orderEvents).where(openRefundOf(db, orderId));
  if (!row?.payload) return undefined;
  const sent = row.payload as Pick<GatewayRefund, 'key' | 'amountMinor' | 'reason'>;
  return { ...sent, startedAt: row.createdAt };
}

export async function closeGatewayRefund(db: SpcndDb, orderId: number): Promise<void> {
  await db.drizzle.delete(db.schema.orderEvents).where(openRefundOf(db, orderId));
}

/** Writing the order back unchanged makes others wait here until the transaction ends. */
export async function lockOrder(tx: SpcndDb, orderId: number): Promise<void> {
  // SQLite runs one transaction at a time already.
  if (tx.dialect === 'sqlite') return;
  const { orders } = tx.schema;
  await tx.drizzle
    .update(orders)
    .set({ total: sql`${orders.total}` })
    .where(eq(orders.id, orderId));
}

function openRefundOf(db: SpcndDb, orderId: number) {
  const { orderEvents } = db.schema;
  return and(eq(orderEvents.orderId, orderId), eq(orderEvents.eventType, 'gateway_refund_open'));
}
