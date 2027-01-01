import { runningLow } from '@spacendigital/core';
import type { SpcndDb } from '@spacendigital/db';
import { Money } from '@spacendigital/types';
import {
  type Column,
  type SQL,
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  lte,
  ne,
  sql,
} from 'drizzle-orm';
import { REPORTING_STATUSES } from './sync.js';

/**
 * The 10 report queries + leaderboards (RESUME step 9; feature-parity §9.2),
 * all reading the lookup tables. Amounts are integer minor units; date range
 * bounds are inclusive ISO strings.
 */

export interface ReportRange {
  after?: string;
  before?: string;
  /** Override the reporting statuses (default processing/completed/on-hold). */
  statuses?: string[];
}

const minor = (value: string | number | null) =>
  Money.fromDb(value === null ? '0' : String(value)).minor;

/**
 * Convert a raw SQL SUM() over a money column. SQLite stores money as INTEGER
 * minor units (DECISION-2), so aggregates come back as raw minor units;
 * PG/MySQL NUMERIC aggregates come back as decimal strings.
 */
function aggMinor(dialect: SpcndDb['dialect'], value: string | number | null): number {
  if (value === null) return 0;
  if (dialect === 'sqlite') return Math.round(Number(value));
  return Money.fromDb(String(value)).minor;
}

const countedStatuses = (range: ReportRange) => range.statuses ?? [...REPORTING_STATUSES];

/**
 * Which rows a report counts: those of orders that count as sales, joined as
 * order_stats, by the day they were written. For a refund that's its own day.
 */
function counted(db: SpcndDb, range: ReportRange, date: Column = db.schema.orderStats.dateCreated) {
  const conds = [inArray(db.schema.orderStats.status, countedStatuses(range))];
  if (range.after) conds.push(gte(date, range.after));
  if (range.before) conds.push(lte(date, range.before));
  return and(...conds);
}

/** What items brought in and what they cost. Whatever came back is taken off. */
function salesSums(db: SpcndDb) {
  const { orderProductLookup: sold } = db.schema;
  return {
    itemsSold: sql<number>`sum(${sold.qty})`,
    netRevenue: sql<string>`sum(${sold.totalSales})`,
    cost: sql<string | null>`sum(${sold.cost})`,
    withoutCost: sql<string>`sum(case when ${sold.cost} is null then ${sold.totalSales} else 0 end)`,
  };
}

function salesFigures(
  db: SpcndDb,
  row: {
    itemsSold: number;
    netRevenue: string | null;
    cost: string | null;
    withoutCost: string | null;
  },
) {
  const netRevenueMinor = aggMinor(db.dialect, row.netRevenue);
  const withoutCostMinor = aggMinor(db.dialect, row.withoutCost);
  return {
    itemsSold: Number(row.itemsSold ?? 0),
    netRevenueMinor,
    ...profit(netRevenueMinor, withoutCostMinor, db.dialect, row.cost),
  };
}

/** Only sales with a known cost count, or a missing one would look like profit. */
function profit(
  netRevenueMinor: number,
  withoutCostMinor: number,
  dialect: SpcndDb['dialect'],
  cost: string | null,
): { costMinor: number | null; profitMinor: number | null; withoutCostMinor: number } {
  if (cost === null) return { costMinor: null, profitMinor: null, withoutCostMinor };
  const costMinor = aggMinor(dialect, cost);
  return {
    costMinor,
    profitMinor: netRevenueMinor - withoutCostMinor - costMinor,
    withoutCostMinor,
  };
}

export interface RevenueReport {
  ordersCount: number;
  /** Without the ones that came back. */
  numItemsSold: number;
  /** All that was paid, before refunds. */
  grossSalesMinor: number;
  refundsMinor: number;
  /** What is left: `netRevenueMinor`, `taxesMinor` and `shippingMinor` together. */
  totalSalesMinor: number;
  netRevenueMinor: number;
  taxesMinor: number;
  shippingMinor: number;
  avgOrderValueMinor: number;
  /** What the sold items cost the shop; `null` as long as no cost is known. */
  costMinor: number | null;
  /** The net revenue less the cost. Payment fees and postage aren't in it. */
  profitMinor: number | null;
  /** Net sales of items with no cost filled in. They're left out of the profit. */
  withoutCostMinor: number;
  /** Per calendar day (UTC). */
  intervals: {
    date: string;
    ordersCount: number;
    grossSalesMinor: number;
    netRevenueMinor: number;
  }[];
}

/** 1. Revenue. */
export async function revenueReport(db: SpcndDb, range: ReportRange = {}): Promise<RevenueReport> {
  const s = db.schema;
  const rows = await db.drizzle.select().from(s.orderStats).where(counted(db, range));
  // Only refunds of orders that count: one refunded in full has left the sales already.
  const refunds = await db.drizzle
    .select({
      amount: s.orderRefunds.amount,
      tax: s.orderRefunds.taxTotal,
      shipping: s.orderRefunds.shippingTotal,
      dateCreated: s.orderRefunds.dateCreated,
    })
    .from(s.orderRefunds)
    .innerJoin(s.orderStats, eq(s.orderStats.orderId, s.orderRefunds.orderId))
    .where(counted(db, range, s.orderRefunds.dateCreated));
  const [sold] = await db.drizzle
    .select(salesSums(db))
    .from(s.orderProductLookup)
    .innerJoin(s.orderStats, eq(s.orderStats.orderId, s.orderProductLookup.orderId))
    .where(counted(db, range, s.orderProductLookup.dateCreated));

  const days = new Map<string, Omit<RevenueReport['intervals'][number], 'date'>>();
  const dayOf = (date: string) => {
    const day = days.get(date.slice(0, 10)) ?? {
      ordersCount: 0,
      grossSalesMinor: 0,
      netRevenueMinor: 0,
    };
    days.set(date.slice(0, 10), day);
    return day;
  };
  const sums = { gross: 0, net: 0, taxes: 0, shipping: 0, refunds: 0 };
  for (const row of rows) {
    sums.gross += minor(row.totalSales);
    sums.net += minor(row.netTotal);
    sums.taxes += minor(row.taxTotal);
    sums.shipping += minor(row.shippingTotal);
    const day = dayOf(row.dateCreated);
    day.ordersCount++;
    day.grossSalesMinor += minor(row.totalSales);
    day.netRevenueMinor += minor(row.netTotal);
  }
  for (const row of refunds) {
    const net = minor(row.amount) - minor(row.tax) - minor(row.shipping);
    sums.refunds += minor(row.amount);
    sums.net -= net;
    sums.taxes -= minor(row.tax);
    sums.shipping -= minor(row.shipping);
    dayOf(row.dateCreated).netRevenueMinor -= net;
  }
  return {
    ordersCount: rows.length,
    numItemsSold: Number(sold?.itemsSold ?? 0),
    grossSalesMinor: sums.gross,
    refundsMinor: sums.refunds,
    totalSalesMinor: sums.gross - sums.refunds,
    netRevenueMinor: sums.net,
    taxesMinor: sums.taxes,
    shippingMinor: sums.shipping,
    avgOrderValueMinor: rows.length > 0 ? Math.round(sums.gross / rows.length) : 0,
    ...profit(
      sums.net,
      aggMinor(db.dialect, sold?.withoutCost ?? null),
      db.dialect,
      sold?.cost ?? null,
    ),
    intervals: [...days.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, day]) => ({ date, ...day })),
  };
}

/** 2. Orders: per-interval counts + averages. */
export async function ordersReport(db: SpcndDb, range: ReportRange = {}) {
  const revenue = await revenueReport(db, range);
  return {
    ordersCount: revenue.ordersCount,
    avgOrderValueMinor: revenue.avgOrderValueMinor,
    avgItemsPerOrder: revenue.ordersCount > 0 ? revenue.numItemsSold / revenue.ordersCount : 0,
    intervals: revenue.intervals,
  };
}

/** 3. Products: items sold + net revenue per product. */
export async function productsReport(db: SpcndDb, range: ReportRange = {}, limit = 25) {
  const s = db.schema;
  const rows = await db.drizzle
    .select({
      productId: s.orderProductLookup.productId,
      name: s.products.name,
      ...salesSums(db),
      ordersCount: sql<number>`count(distinct case when ${s.orderProductLookup.refundId} is null then ${s.orderProductLookup.orderId} end)`,
    })
    .from(s.orderProductLookup)
    .innerJoin(s.orderStats, eq(s.orderStats.orderId, s.orderProductLookup.orderId))
    .innerJoin(s.products, eq(s.products.id, s.orderProductLookup.productId))
    .where(counted(db, range, s.orderProductLookup.dateCreated))
    .groupBy(s.orderProductLookup.productId, s.products.name)
    .orderBy(desc(sql`sum(${s.orderProductLookup.qty})`))
    .limit(limit);
  return rows.map((r) => ({
    productId: r.productId,
    name: r.name,
    ...salesFigures(db, r),
    ordersCount: Number(r.ordersCount),
  }));
}

/** 4. Categories: rollup of product sales per category. */
export async function categoriesReport(db: SpcndDb, range: ReportRange = {}, limit = 25) {
  const s = db.schema;
  const rows = await db.drizzle
    .select({
      categoryId: s.productCategoryMap.categoryId,
      name: s.productCategories.name,
      ...salesSums(db),
    })
    .from(s.orderProductLookup)
    .innerJoin(s.orderStats, eq(s.orderStats.orderId, s.orderProductLookup.orderId))
    .innerJoin(
      s.productCategoryMap,
      eq(s.productCategoryMap.productId, s.orderProductLookup.productId),
    )
    .innerJoin(s.productCategories, eq(s.productCategories.id, s.productCategoryMap.categoryId))
    .where(counted(db, range, s.orderProductLookup.dateCreated))
    .groupBy(s.productCategoryMap.categoryId, s.productCategories.name)
    .orderBy(desc(sql`sum(${s.orderProductLookup.qty})`))
    .limit(limit);
  return rows.map((r) => ({
    categoryId: r.categoryId,
    name: r.name,
    ...salesFigures(db, r),
  }));
}

/** 5. Coupons: usage + discounted amount per coupon. */
export async function couponsReport(db: SpcndDb, range: ReportRange = {}, limit = 25) {
  const s = db.schema;
  const rows = await db.drizzle
    .select({
      couponId: s.orderCouponLookup.couponId,
      code: s.coupons.code,
      ordersCount: sql<number>`count(*)`,
      amount: sql<string>`sum(${s.orderCouponLookup.discountAmount})`,
    })
    .from(s.orderCouponLookup)
    .innerJoin(s.orderStats, eq(s.orderStats.orderId, s.orderCouponLookup.orderId))
    .innerJoin(s.coupons, eq(s.coupons.id, s.orderCouponLookup.couponId))
    .where(counted(db, range, s.orderCouponLookup.dateCreated))
    .groupBy(s.orderCouponLookup.couponId, s.coupons.code)
    .orderBy(desc(sql`sum(${s.orderCouponLookup.discountAmount})`))
    .limit(limit);
  return rows.map((r) => ({
    couponId: r.couponId,
    code: r.code,
    ordersCount: Number(r.ordersCount),
    amountMinor: aggMinor(db.dialect, r.amount),
  }));
}

/** 6. Taxes: per-rate totals. */
export async function taxesReport(db: SpcndDb, range: ReportRange = {}) {
  const s = db.schema;
  const rows = await db.drizzle
    .select({
      taxRateId: s.orderTaxLookup.taxRateId,
      ordersCount: sql<number>`count(distinct case when ${s.orderTaxLookup.refundId} is null then ${s.orderTaxLookup.orderId} end)`,
      orderTax: sql<string>`sum(${s.orderTaxLookup.orderTax})`,
      shippingTax: sql<string>`sum(${s.orderTaxLookup.shippingTax})`,
      totalTax: sql<string>`sum(${s.orderTaxLookup.totalTax})`,
    })
    .from(s.orderTaxLookup)
    .innerJoin(s.orderStats, eq(s.orderStats.orderId, s.orderTaxLookup.orderId))
    .where(counted(db, range, s.orderTaxLookup.dateCreated))
    .groupBy(s.orderTaxLookup.taxRateId);
  return rows.map((r) => ({
    taxRateId: r.taxRateId,
    ordersCount: Number(r.ordersCount),
    orderTaxMinor: aggMinor(db.dialect, r.orderTax),
    shippingTaxMinor: aggMinor(db.dialect, r.shippingTax),
    totalTaxMinor: aggMinor(db.dialect, r.totalTax),
  }));
}

/** 7. Customers: from customer_lookup. */
export async function customersReport(db: SpcndDb, limit = 25) {
  const s = db.schema;
  const rows = await db.drizzle
    .select()
    .from(s.customerLookup)
    .orderBy(desc(s.customerLookup.totalSpent))
    .limit(limit);
  return rows.map((r) => ({
    customerId: r.customerId,
    name: `${r.firstName} ${r.lastName}`.trim() || r.email,
    email: r.email,
    ordersCount: r.orderCount,
    totalSpendMinor: minor(r.totalSpent),
    avgOrderValueMinor: minor(r.avgOrderValue),
    dateLastActive: r.dateLastActive,
    country: r.country,
  }));
}

/**
 * 8. Stock: what is running low or sold out. A product's own number, or its
 * variation's, comes before the shop's `lowStockThreshold`.
 */
export async function stockReport(db: SpcndDb, lowStockThreshold = 2, limit = 50) {
  const s = db.schema;
  const stock = (where: SQL | undefined) =>
    db.drizzle
      .select({
        productId: s.products.id,
        name: s.products.name,
        stockQuantity: s.products.stockQuantity,
        stockStatus: s.products.stockStatus,
      })
      .from(s.products)
      .where(where)
      .orderBy(asc(s.products.stockQuantity))
      .limit(limit);
  const outOfStock = await db.drizzle
    .select({ count: sql<number>`count(*)` })
    .from(s.productMetaLookup)
    .where(eq(s.productMetaLookup.stockStatus, 'outofstock'));
  return {
    outOfStockCount: Number(outOfStock[0]?.count ?? 0),
    lowStock: await stock(and(ne(s.products.status, 'trash'), runningLow(db, lowStockThreshold))),
    products: await stock(eq(s.products.manageStock, true)),
  };
}

/** 9. Downloads: per-product download counts. */
export async function downloadsReport(db: SpcndDb, limit = 25) {
  const s = db.schema;
  const rows = await db.drizzle
    .select({
      productId: s.downloadPermissions.productId,
      name: s.products.name,
      downloadCount: sql<number>`sum(${s.downloadPermissions.downloadCount})`,
      permissions: sql<number>`count(*)`,
    })
    .from(s.downloadPermissions)
    .innerJoin(s.products, eq(s.products.id, s.downloadPermissions.productId))
    .groupBy(s.downloadPermissions.productId, s.products.name)
    .orderBy(desc(sql`sum(${s.downloadPermissions.downloadCount})`))
    .limit(limit);
  return rows.map((r) => ({
    productId: r.productId,
    name: r.name,
    downloadCount: Number(r.downloadCount),
    permissions: Number(r.permissions),
  }));
}

/** 10. Variations: items sold + revenue per variation. */
export async function variationsReport(db: SpcndDb, range: ReportRange = {}, limit = 25) {
  const s = db.schema;
  const rows = await db.drizzle
    .select({
      variationId: s.orderProductLookup.variationId,
      productId: s.orderProductLookup.productId,
      name: s.products.name,
      ...salesSums(db),
    })
    .from(s.orderProductLookup)
    .innerJoin(s.orderStats, eq(s.orderStats.orderId, s.orderProductLookup.orderId))
    .innerJoin(s.products, eq(s.products.id, s.orderProductLookup.productId))
    .where(
      and(
        counted(db, range, s.orderProductLookup.dateCreated),
        isNotNull(s.orderProductLookup.variationId),
      ),
    )
    .groupBy(s.orderProductLookup.variationId, s.orderProductLookup.productId, s.products.name)
    .orderBy(desc(sql`sum(${s.orderProductLookup.qty})`))
    .limit(limit);
  return rows.map((r) => ({
    variationId: r.variationId,
    productId: r.productId,
    name: r.name,
    ...salesFigures(db, r),
  }));
}

/** Dashboard leaderboards: top products / categories / coupons / customers. */
export async function leaderboards(db: SpcndDb, range: ReportRange = {}, limit = 5) {
  return {
    products: await productsReport(db, range, limit),
    categories: await categoriesReport(db, range, limit),
    coupons: await couponsReport(db, range, limit),
    customers: await customersReport(db, limit),
  };
}
