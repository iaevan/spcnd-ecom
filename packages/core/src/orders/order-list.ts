import type { SpcndDb } from '@spacendigital/db';
import { ORDER_STATUSES, type OrderStatus, type PaginatedResult } from '@spacendigital/types';
import {
  type SQL,
  and,
  asc,
  desc,
  eq,
  exists,
  gte,
  inArray,
  lt,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import type { Order } from '../entities.js';
import { contains, everyWord } from '../search/words.js';

/** Statuses that nobody sees unless they ask: the bin, and checkouts that weren't finished. */
const UNSEEN = ['trash', 'auto-draft', 'checkout-draft'] as const satisfies OrderStatus[];

export const ORDER_ORDERS = ['date', 'modified', 'id', 'total'] as const;

export interface OrderListQuery {
  page?: number;
  perPage?: number;
  /** Without one: all but the bin and unfinished checkouts. */
  status?: OrderStatus | OrderStatus[];
  customerId?: number;
  /** Orders with this product in them. */
  productId?: number;
  /** ISO dates: placed on or after the first, and before the second. */
  after?: string;
  before?: string;
  /** The number, or words from the name, company, email, phone or what was bought. */
  search?: string;
  orderBy?: (typeof ORDER_ORDERS)[number];
  order?: 'asc' | 'desc';
}

/** An order as a list shows it. */
export interface OrderSummary extends Order {
  /** How many things were bought, a pair of socks twice being two. */
  itemCount: number;
}

/** Orders by status, for the tabs above a list. `all` leaves the unseen ones out. */
export type OrderCounts = Record<OrderStatus | 'all', number>;

export async function listOrders(
  db: SpcndDb,
  query: OrderListQuery,
): Promise<PaginatedResult<Order>> {
  const { orders: t, orderItems } = db.schema;
  const page = Math.max(1, query.page ?? 1);
  const perPage = Math.min(100, Math.max(1, query.perPage ?? 10));
  const where = and(
    query.status ? inArray(t.status, [query.status].flat()) : notInArray(t.status, [...UNSEEN]),
    query.customerId === undefined ? undefined : eq(t.customerId, query.customerId),
    query.productId === undefined
      ? undefined
      : bought(db, eq(orderItems.productId, query.productId)),
    query.after ? gte(t.dateCreated, query.after) : undefined,
    query.before ? lt(t.dateCreated, query.before) : undefined,
    query.search ? matching(db, query.search) : undefined,
  );
  const column = { date: t.dateCreated, modified: t.dateModified, id: t.id, total: t.total };
  const items = await db.drizzle
    .select()
    .from(t)
    .where(where)
    .orderBy((query.order === 'asc' ? asc : desc)(column[query.orderBy ?? 'date']), desc(t.id))
    .limit(perPage)
    .offset((page - 1) * perPage);
  const counted = await db.drizzle.select({ count: sql<number>`count(*)` }).from(t).where(where);
  const total = Number(counted[0]?.count ?? 0);
  return { items, total, totalPages: Math.ceil(total / perPage), page, perPage };
}

export async function countOrders(db: SpcndDb): Promise<OrderCounts> {
  const { orders: t } = db.schema;
  const rows = await db.drizzle
    .select({ status: t.status, count: sql<number>`count(*)` })
    .from(t)
    .groupBy(t.status);
  const counts = Object.fromEntries(ORDER_STATUSES.map((status) => [status, 0])) as OrderCounts;
  counts.all = 0;
  for (const { status, count } of rows) {
    counts[status] = Number(count);
    if (!UNSEEN.some((unseen) => unseen === status)) counts.all += Number(count);
  }
  return counts;
}

/** Adds the number of items to a page of orders, in one query. */
export async function summarizeOrders(db: SpcndDb, orders: Order[]): Promise<OrderSummary[]> {
  if (orders.length === 0) return [];
  const { orderItems: t } = db.schema;
  const ids = orders.map((order) => order.id);
  const rows = await db.drizzle
    .select({ orderId: t.orderId, quantity: t.quantity })
    .from(t)
    .where(and(inArray(t.orderId, ids), eq(t.type, 'line_item')));
  const counts = new Map<number, number>();
  for (const { orderId, quantity } of rows) {
    counts.set(orderId, (counts.get(orderId) ?? 0) + (quantity ?? 0));
  }
  return orders.map((order) => ({ ...order, itemCount: counts.get(order.id) ?? 0 }));
}

function matching(db: SpcndDb, search: string): SQL | undefined {
  const { orders: t, orderItems } = db.schema;
  const words = everyWord(search, (word) =>
    or(
      ...[
        t.billingFirstName,
        t.billingLastName,
        t.billingCompany,
        t.billingEmail,
        t.billingPhone,
        t.shippingFirstName,
        t.shippingLastName,
        t.shippingCompany,
        t.shippingPhone,
      ].map((column) => contains(column, word)),
      bought(db, contains(orderItems.name, word)),
    ),
  );
  const number = /^#?(\d{1,15})$/.exec(search.trim())?.[1];
  return number ? or(eq(t.id, Number(number)), words) : words;
}

/** Orders with something in them that this is true of. */
function bought(db: SpcndDb, what: SQL): SQL {
  const { orders, orderItems: t } = db.schema;
  return exists(
    db.drizzle
      .select({ id: t.id })
      .from(t)
      .where(and(eq(t.orderId, orders.id), eq(t.type, 'line_item'), what)),
  );
}
