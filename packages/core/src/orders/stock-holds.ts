import type { SpcndDb } from '@spacendigital/db';
import { and, eq, like, sql } from 'drizzle-orm';
import type { CalculatedLine } from '../cart/cart-service.js';
import { type StockOwner, stockOwner } from '../catalog/product-service.js';
import { StockError } from '../errors.js';
import { nowIso } from '../utils.js';

/**
 * Stock held for orders that are being paid (docs/adr/0001-hold-stock-at-checkout.md).
 *
 * Stock is only reduced once an order is paid, so without a hold two shoppers
 * can both pay for the last item. A hold is an order_meta row per stock owner;
 * it ends when the order's stock is reduced, when the order is cancelled or
 * fails, or when it expires.
 */
export const STOCK_HOLD_KEY_PREFIX = '_stock_hold_';

export interface StockNeed {
  key: string;
  owner: StockOwner;
  productName: string;
  quantity: number;
}

interface StockHold {
  quantity: number;
  expires: string;
}

/** What the cart takes from each stock owner; lines without a limit are left out. */
export function stockNeeds(lines: CalculatedLine[]): StockNeed[] {
  const needs = new Map<string, StockNeed>();
  for (const { product, variationRow, quantity } of lines) {
    if ((variationRow ?? product).stockStatus === 'outofstock') {
      throw new StockError(`Sorry, "${product.name}" is out of stock.`);
    }
    const owner = stockOwner(product, variationRow);
    const backorders = variationRow?.backorders ?? product.backorders;
    if (!owner || backorders === 'yes' || backorders === 'notify') continue;
    const key = `${STOCK_HOLD_KEY_PREFIX}${owner.kind}_${owner.id}`;
    const need = needs.get(key);
    if (need) need.quantity += quantity;
    else needs.set(key, { key, owner, productName: product.name, quantity });
  }
  return [...needs.values()].sort(byLockOrder);
}

/**
 * Everything that locks several stock rows in one transaction goes in this
 * order, or two orders for the same items could wait on each other forever:
 * variations before products (a variation's change updates its parent after
 * it), then by id.
 */
function byLockOrder(a: StockNeed, b: StockNeed): number {
  if (a.owner.kind !== b.owner.kind) return a.owner.kind === 'variation' ? -1 : 1;
  return a.owner.id - b.owner.id;
}

/**
 * Looks for a need that can't be met any more, counting what other orders
 * hold. Call it first in the transaction that writes the order: it locks the
 * stock rows, so another checkout for the same item waits here until this one
 * is written.
 *
 * Holds of `ownOrderId` (the shopper's previous attempt) don't count.
 */
export async function findShortage(
  tx: SpcndDb,
  needs: StockNeed[],
  ownOrderId?: number,
): Promise<StockError | null> {
  // Lock everything before reading anything: MySQL fixes what a transaction
  // can see at its first read, which has to come after the wait.
  for (const need of needs) await lockStock(tx, need.owner);
  for (const need of needs) {
    const stock = await readStock(tx, need.owner);
    if (stock === null) continue;
    const available = stock - (await heldByOthers(tx, need.key, ownOrderId));
    if (need.quantity > available) {
      return new StockError(
        `Sorry, we do not have enough "${need.productName}" in stock (${Math.max(0, available)} available).`,
      );
    }
  }
  return null;
}

/** Hold stock for `orderId`, once `findShortage` found none. */
export async function holdStock(
  tx: SpcndDb,
  orderId: number,
  needs: StockNeed[],
  minutes: number,
): Promise<void> {
  const expires = new Date(Date.now() + minutes * 60_000).toISOString();
  for (const need of needs) {
    const hold: StockHold = { quantity: need.quantity, expires };
    await tx.drizzle
      .insert(tx.schema.orderMeta)
      .values({ orderId, key: need.key, value: JSON.stringify(hold) });
  }
}

export async function releaseHeldStock(db: SpcndDb, orderId: number): Promise<void> {
  const s = db.schema;
  await db.drizzle
    .delete(s.orderMeta)
    .where(
      and(eq(s.orderMeta.orderId, orderId), like(s.orderMeta.key, `${STOCK_HOLD_KEY_PREFIX}%`)),
    );
}

/** Lock what an order's lines take their stock from, in the order checkout does. */
export async function lockItems(
  tx: SpcndDb,
  items: { productId: number | null; variationId: number | null }[],
): Promise<void> {
  const ids = (key: 'productId' | 'variationId') =>
    [...new Set(items.map((item) => item[key]))].filter((id) => id !== null).sort((a, b) => a - b);
  for (const id of ids('variationId')) await lockStock(tx, { kind: 'variation', id });
  for (const id of ids('productId')) await lockStock(tx, { kind: 'product', id });
}

/** Writing the row back unchanged locks it until the transaction ends. */
async function lockStock(tx: SpcndDb, { kind, id }: StockOwner): Promise<void> {
  // SQLite runs one transaction at a time, so nobody else can be in here.
  if (tx.dialect === 'sqlite') return;
  const { products, productVariations } = tx.schema;
  if (kind === 'product') {
    await tx.drizzle
      .update(products)
      .set({ stockQuantity: sql`${products.stockQuantity}` })
      .where(eq(products.id, id));
  } else {
    await tx.drizzle
      .update(productVariations)
      .set({ stockQuantity: sql`${productVariations.stockQuantity}` })
      .where(eq(productVariations.id, id));
  }
}

async function readStock(tx: SpcndDb, { kind, id }: StockOwner): Promise<number | null> {
  const { products, productVariations } = tx.schema;
  const rows =
    kind === 'product'
      ? await tx.drizzle
          .select({ quantity: products.stockQuantity })
          .from(products)
          .where(eq(products.id, id))
      : await tx.drizzle
          .select({ quantity: productVariations.stockQuantity })
          .from(productVariations)
          .where(eq(productVariations.id, id));
  return rows[0]?.quantity ?? null;
}

async function heldByOthers(tx: SpcndDb, key: string, ownOrderId?: number): Promise<number> {
  const s = tx.schema;
  const rows = await tx.drizzle.select().from(s.orderMeta).where(eq(s.orderMeta.key, key));
  const now = nowIso();
  let held = 0;
  for (const row of rows) {
    if (row.orderId === ownOrderId) continue;
    const hold = JSON.parse(row.value ?? '{}') as Partial<StockHold>;
    if (hold.expires && hold.expires > now) held += hold.quantity ?? 0;
    else await tx.drizzle.delete(s.orderMeta).where(eq(s.orderMeta.id, row.id));
  }
  return held;
}
