import type { SpcndDb } from '@spacendigital/db';
import type { TypedBus } from '@spacendigital/plugin-system';
import {
  type Address,
  Money,
  ORDER_STATUSES,
  type OrderEventType,
  type OrderStatus,
  PAID_ORDER_STATUSES,
  type PaginatedResult,
  VALID_ORDER_STATUSES_FOR_PAYMENT,
  VALID_ORDER_STATUSES_FOR_PAYMENT_COMPLETE,
} from '@spacendigital/types';
import { and, asc, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import type { CalculatedCart, CartService } from '../cart/cart-service.js';
import {
  TotalsEngine,
  type TotalsFee,
  type TotalsItem,
  type TotalsShippingLine,
} from '../cart/totals.js';
import type { ProductService } from '../catalog/product-service.js';
import type { CouponService } from '../coupons/coupon-service.js';
import type { CustomerService } from '../customers/customer-service.js';
import type {
  NewOrder,
  NewOrderItem,
  Order,
  OrderItem,
  OrderNote,
  OrderRefund,
} from '../entities.js';
import { NotFoundError, SpcndError, StockError } from '../errors.js';
import {
  checkoutCreateOrderCouponItem,
  checkoutCreateOrderFeeItem,
  checkoutCreateOrderLineItem,
  checkoutCreateOrderShippingItem,
  checkoutCreateOrderTaxItem,
  filterDefaultOrderStatus,
  filterOrderIsEditable,
  filterOrderIsPaid,
  filterOrderNeedsPayment,
  filterOrderNumber,
  filterPaymentCompleteOrderStatus,
  filterProductGetPrice,
  filterValidOrderStatusesForPayment,
  filterValidOrderStatusesForPaymentComplete,
  newCustomerNote,
  orderAfterCalculateTotals,
  orderBeforeCalculateTotals,
  orderDeleted,
  orderEditStatus,
  orderFullyRefunded,
  orderNew,
  orderNoteAdded,
  orderPartiallyRefunded,
  orderPaymentStatusChanged,
  orderRefundCreated,
  orderStatusChanged,
  orderStatusEvent,
  orderStatusTransitionEvent,
  orderUpdated,
  paymentComplete,
  paymentCompleteOrderStatusEvent,
  prePaymentComplete,
  resumeOrder,
} from '../events.js';
import { type ManyChanged, changeEach } from '../many.js';
import type { AnalyticsSync, TaxLocation, TaxService } from '../services/interfaces.js';
import type { SettingsService } from '../settings/service.js';
import { generateOrderKey, nowIso, randomString } from '../utils.js';
import {
  type GatewayRefund,
  closeGatewayRefund,
  findOpenGatewayRefund,
  lockOrder,
} from './gateway-refunds.js';
import {
  type OrderCounts,
  type OrderListQuery,
  type OrderSummary,
  countOrders,
  listOrders,
  summarizeOrders,
} from './order-list.js';
import { type RefundLine, type RefundLineInput, linesOf, planLines } from './refund-lines.js';
import { findShortage, holdStock, lockItems, releaseHeldStock, stockNeeds } from './stock-holds.js';

export interface CreateOrderInput {
  status?: OrderStatus;
  currency?: string;
  customerId?: number | null;
  billing?: Partial<Address>;
  shipping?: Partial<Address>;
  paymentMethod?: string;
  paymentMethodTitle?: string;
  transactionId?: string;
  customerNote?: string;
  createdVia?: string;
  customerIpAddress?: string;
  customerUserAgent?: string;
  pricesIncludeTax?: boolean;
  cartHash?: string;
  parentId?: number | null;
}

export interface CreateRefundInput {
  /** Left out, it's what the lines come to. */
  amount?: string;
  reason?: string;
  refundedBy?: number | null;
  refundedPayment?: boolean;
  /** What the money is for. The rest of the amount, if any, is for the order as a whole. */
  lineItems?: RefundLineInput[];
  /** Put the refunded items back in stock. */
  restock?: boolean;
}

export interface RefundPlan {
  amountMinor: number;
  alreadyRefunded: number;
  lines: RefundLine[];
  /** How much of the amount is shipping. */
  shippingMinor: number;
}

interface Deps {
  db: SpcndDb;
  bus: TypedBus;
  settings: SettingsService;
  products: ProductService;
  coupons: CouponService;
  customers: CustomerService;
  cart?: CartService;
  tax?: TaxService;
  analytics?: AnalyticsSync;
}

/** Statuses whose transition into them reduces stock / records sales (WC hooks). */
const STOCK_REDUCING_STATUSES: readonly OrderStatus[] = ['processing', 'on-hold', 'completed'];
const SALES_RECORDING_STATUSES: readonly OrderStatus[] = ['processing', 'on-hold', 'completed'];
const COUPON_COUNTING_STATUSES: readonly OrderStatus[] = [
  'pending',
  'processing',
  'on-hold',
  'completed',
];
/** Transition notes are suppressed when leaving these (§2.3 special behaviors). */
const DRAFT_STATUSES: readonly OrderStatus[] = ['draft', 'auto-draft', 'checkout-draft'];

/**
 * Order lifecycle: creation (incl. from a calculated cart), the status state
 * machine with WC's exact transition-event order (§2.3), payment_complete
 * (§2.4), totals recalculation over the shared TotalsEngine (§11.1–11.3),
 * one-shot operational events on the order_events table, refunds and notes.
 */
export class OrderService {
  constructor(private readonly deps: Deps) {}

  // --- Reads ---------------------------------------------------------------

  async get(id: number): Promise<Order> {
    const order = await this.find(id);
    if (!order) throw new NotFoundError('Order', id);
    return order;
  }

  async find(id: number): Promise<Order | undefined> {
    const { db } = this.deps;
    const rows = await db.drizzle
      .select()
      .from(db.schema.orders)
      .where(eq(db.schema.orders.id, id));
    return rows[0];
  }

  async findByOrderKey(orderKey: string): Promise<Order | undefined> {
    const { db } = this.deps;
    const rows = await db.drizzle
      .select()
      .from(db.schema.orders)
      .where(eq(db.schema.orders.orderKey, orderKey));
    return rows[0];
  }

  /** WC order number — the id unless a plugin filters it (sequential numbers etc.). */
  async getOrderNumber(order: Order): Promise<string> {
    return this.deps.bus.applyFilters(filterOrderNumber, String(order.id), order);
  }

  async list(query: OrderListQuery = {}): Promise<PaginatedResult<Order>> {
    return listOrders(this.deps.db, query);
  }

  /** Adds how many items each one has to orders from a list. */
  async summarize(orders: Order[]): Promise<OrderSummary[]> {
    return summarizeOrders(this.deps.db, orders);
  }

  /** How many orders there are of each status. */
  async counts(): Promise<OrderCounts> {
    return countOrders(this.deps.db);
  }

  async getItems(orderId: number, types?: OrderItem['type'][]): Promise<OrderItem[]> {
    const { db } = this.deps;
    const s = db.schema;
    const conds = [eq(s.orderItems.orderId, orderId)];
    if (types?.length) conds.push(inArray(s.orderItems.type, types));
    return db.drizzle
      .select()
      .from(s.orderItems)
      .where(and(...conds))
      .orderBy(asc(s.orderItems.id));
  }

  // --- Creation ------------------------------------------------------------

  async create(input: CreateOrderInput = {}): Promise<Order> {
    const { db, bus, settings } = this.deps;
    const status =
      input.status ?? (await bus.applyFilters(filterDefaultOrderStatus, 'pending' as string));
    const order = await db.transaction(async (tx) =>
      this.insertOrder(tx, input, status as OrderStatus, await settings.getString('currency')),
    );
    await bus.emit(orderNew, order);
    return order;
  }

  /**
   * WC_Checkout::create_order — build the order (or resume a matching
   * pending/failed one on identical cart_hash) from a calculated cart, writing
   * every item row and the totals in one transaction. The same transaction
   * holds the stock until the order is paid; without enough it throws a
   * StockError and writes nothing.
   */
  async createFromCart(
    cart: CalculatedCart,
    input: CreateOrderInput & { resumeOrderId?: number },
  ): Promise<Order> {
    const { db, bus, customers, settings } = this.deps;
    const currency = input.currency ?? (await settings.getString('currency'));
    const status =
      input.status ??
      ((await bus.applyFilters(filterDefaultOrderStatus, 'pending')) as OrderStatus);

    // The shopper's last attempt: carried on with if the cart is the same, and
    // otherwise replaced, so its stock hold must not stand in their way.
    let previous: Order | undefined;
    if (input.resumeOrderId) {
      const candidate = await this.find(input.resumeOrderId);
      if (candidate?.status === 'pending' || candidate?.status === 'failed') previous = candidate;
    }
    const resumed = previous?.cartHash === cart.cartHash ? previous : undefined;
    const needs = stockNeeds(cart.lines);
    const holdMinutes = Math.max(1, await settings.getInt('hold_stock_minutes'));

    const created = await db.transaction(async (tx) => {
      const s = tx.schema;
      // The order, then the customer, then the stock, as settle does, or two
      // orders could each wait for something that the other one holds.
      if (previous) await lockOrder(tx, previous.id);
      if (input.customerId) await customers.lock(tx, input.customerId);
      await lockItems(tx, cart.lines);
      // Returned, not thrown: nothing is written yet, and on SQLite a rollback
      // would also undo what other requests write on this connection meanwhile.
      const shortage = await findShortage(tx, needs, previous?.id);
      if (shortage) return shortage;
      if (previous) await releaseHeldStock(tx, previous.id);
      let order: Order;
      if (resumed) {
        await tx.drizzle.delete(s.orderItems).where(eq(s.orderItems.orderId, resumed.id));
        await tx.drizzle
          .update(s.orders)
          .set({
            ...this.orderFields(input),
            dateModified: nowIso(),
            cartHash: cart.cartHash,
            currency,
          })
          .where(eq(s.orders.id, resumed.id));
        order = (
          await tx.drizzle.select().from(s.orders).where(eq(s.orders.id, resumed.id))
        )[0] as Order;
      } else {
        order = await this.insertOrder(tx, { ...input, cartHash: cart.cartHash }, status, currency);
      }
      await holdStock(tx, order.id, needs, holdMinutes);
      await this.writeItemsFromCart(tx, order, cart);
      const t = cart.totals;
      await tx.drizzle
        .update(s.orders)
        .set({
          discountTotal: minorToDb(t.discountTotalMinor),
          discountTax: minorToDb(t.discountTaxMinor),
          shippingTotal: minorToDb(t.shippingTotalMinor),
          shippingTax: minorToDb(t.shippingTaxMinor),
          cartTax: minorToDb(t.cartTaxMinor),
          totalTax: minorToDb(t.totalTaxMinor),
          total: minorToDb(t.totalMinor),
          dateModified: nowIso(),
        })
        .where(eq(s.orders.id, order.id));
      const row = (await tx.drizzle.select().from(s.orders).where(eq(s.orders.id, order.id)))[0];
      if (!row) throw new SpcndError('Order write failed', 'order_write_failed', 500);
      if (this.deps.analytics) await this.deps.analytics.syncOrder(tx, row.id);
      return row;
    });

    if (created instanceof StockError) throw created;

    if (resumed) await bus.emit(resumeOrder, { orderId: created.id });
    else await bus.emit(orderNew, created);
    return created;
  }

  /**
   * Add a product line to an existing order at the product's current price
   * (WC `WC_Abstract_Order::add_product()`). Totals and taxes are not
   * recalculated here; call `calculateTotals()` once all lines are in, as WC
   * admin and the REST API do. `subtotal` / `total` override the line amounts
   * (DB money strings for the whole line, not per unit).
   */
  async addProduct(
    orderId: number,
    productId: number,
    quantity = 1,
    options: { variationId?: number | null; subtotal?: string; total?: string } = {},
  ): Promise<OrderItem> {
    const { db, bus, products } = this.deps;
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new SpcndError('Quantity must be a positive whole number.', 'invalid_quantity', 400);
    }
    const order = await this.get(orderId);
    const product = await products.get(productId);
    const variation = options.variationId ? await products.getVariation(options.variationId) : null;
    if (variation && variation.productId !== product.id) {
      throw new SpcndError('Variation does not belong to this product.', 'invalid_variation', 400);
    }
    const source = variation ?? product;
    const unit = await bus.applyFilters(
      filterProductGetPrice,
      products.resolveActivePrice(source).price ?? '0',
      source,
    );
    const lineMinor = Money.fromDb(unit).minor * quantity;
    const subtotal = options.subtotal ?? minorToDb(lineMinor);
    const total = options.total ?? subtotal;
    return db.transaction((tx) =>
      this.insertItem(tx, {
        orderId: order.id,
        name: product.name,
        type: 'line_item',
        productId: product.id,
        variationId: variation?.id ?? null,
        quantity,
        subtotal,
        total,
        subtotalTax: '0.0000',
        totalTax: '0.0000',
        taxClass: variation?.taxClass || product.taxClass,
        taxStatus: variation?.taxStatus ?? product.taxStatus,
        cost: variation?.cost ?? product.cost,
        taxes: { total: {}, subtotal: {} },
        metaData: [],
      }),
    );
  }

  private orderFields(input: CreateOrderInput): Partial<NewOrder> {
    const billing = input.billing ?? {};
    const shipping = input.shipping ?? {};
    return {
      customerId: input.customerId ?? null,
      billingFirstName: billing.firstName ?? '',
      billingLastName: billing.lastName ?? '',
      billingCompany: billing.company ?? '',
      billingAddress1: billing.address1 ?? '',
      billingAddress2: billing.address2 ?? '',
      billingCity: billing.city ?? '',
      billingState: billing.state ?? '',
      billingPostcode: billing.postcode ?? '',
      billingCountry: billing.country ?? '',
      billingEmail: billing.email ?? '',
      billingPhone: billing.phone ?? '',
      shippingFirstName: shipping.firstName ?? '',
      shippingLastName: shipping.lastName ?? '',
      shippingCompany: shipping.company ?? '',
      shippingAddress1: shipping.address1 ?? '',
      shippingAddress2: shipping.address2 ?? '',
      shippingCity: shipping.city ?? '',
      shippingState: shipping.state ?? '',
      shippingPostcode: shipping.postcode ?? '',
      shippingCountry: shipping.country ?? '',
      shippingPhone: shipping.phone ?? '',
      paymentMethod: input.paymentMethod ?? '',
      paymentMethodTitle: input.paymentMethodTitle ?? '',
      transactionId: input.transactionId ?? null,
      customerNote: input.customerNote ?? null,
      createdVia: input.createdVia ?? null,
      customerIpAddress: input.customerIpAddress ?? null,
      customerUserAgent: input.customerUserAgent ?? null,
      pricesIncludeTax: input.pricesIncludeTax ?? false,
      parentId: input.parentId ?? null,
      cartHash: input.cartHash ?? null,
    };
  }

  private async insertOrder(
    tx: SpcndDb,
    input: CreateOrderInput,
    status: OrderStatus,
    currency: string,
  ): Promise<Order> {
    const s = tx.schema;
    const now = nowIso();
    // WC order keys are opaque random strings (`wc_order_` + 13 chars from
    // crypto.getRandomValues); WC derives no signature from them either.
    const orderKey = generateOrderKey();
    await tx.drizzle.insert(s.orders).values({
      ...this.orderFields(input),
      status,
      currency: input.currency ?? currency,
      orderKey,
      dateCreated: now,
      dateModified: now,
    });
    const row = (
      await tx.drizzle.select().from(s.orders).where(eq(s.orders.orderKey, orderKey))
    )[0];
    if (!row) throw new SpcndError('Order insert failed', 'order_insert_failed', 500);
    return row;
  }

  private async insertItem(tx: SpcndDb, values: NewOrderItem): Promise<OrderItem> {
    const s = tx.schema;
    await tx.drizzle.insert(s.orderItems).values(values);
    const rows = await tx.drizzle
      .select()
      .from(s.orderItems)
      .where(eq(s.orderItems.orderId, values.orderId))
      .orderBy(desc(s.orderItems.id))
      .limit(1);
    const row = rows[0];
    if (!row) throw new SpcndError('Order item insert failed', 'order_item_insert_failed', 500);
    return row;
  }

  private async writeItemsFromCart(tx: SpcndDb, order: Order, cart: CalculatedCart): Promise<void> {
    const { bus } = this.deps;
    for (const line of cart.lines) {
      const name = line.variationRow
        ? `${line.product.name}${formatVariation(line.variation)}`
        : line.product.name;
      const item = await this.insertItem(tx, {
        orderId: order.id,
        name,
        type: 'line_item',
        productId: line.productId,
        variationId: line.variationId,
        quantity: line.quantity,
        subtotal: minorToDb(line.subtotalMinor),
        total: minorToDb(line.totalMinor),
        subtotalTax: minorToDb(line.subtotalTaxMinor),
        totalTax: minorToDb(line.totalTaxMinor),
        taxClass: line.variationRow?.taxClass || line.product.taxClass,
        taxStatus: line.variationRow?.taxStatus ?? line.product.taxStatus,
        cost: line.variationRow?.cost ?? line.product.cost,
        taxes: {
          total: mapMinorToDb(line.taxesByRate),
          subtotal: mapMinorToDb(line.subtotalTaxesByRate),
        },
        metaData: [
          ...Object.entries(line.variation).map(([key, value]) => ({ key, value })),
          ...Object.entries(line.cartItemData).map(([key, value]) => ({ key, value })),
        ],
      });
      await bus.emit(checkoutCreateOrderLineItem, {
        item,
        cartItemKey: line.key,
        orderId: order.id,
      });
    }
    for (const fee of cart.totals.fees) {
      const item = await this.insertItem(tx, {
        orderId: order.id,
        name: fee.name,
        type: 'fee',
        total: minorToDb(fee.totalMinor),
        totalTax: minorToDb(fee.taxMinor),
        taxes: { total: mapMinorToDb(fee.taxesByRate) },
      });
      await bus.emit(checkoutCreateOrderFeeItem, { item, orderId: order.id });
    }
    for (const ship of cart.totals.shipping) {
      const item = await this.insertItem(tx, {
        orderId: order.id,
        name: ship.label,
        type: 'shipping',
        total: minorToDb(ship.totalMinor),
        totalTax: minorToDb(ship.taxMinor),
        taxes: { total: mapMinorToDb(ship.taxesByRate) },
        metaData: [
          { key: 'method_id', value: ship.methodId },
          { key: 'instance_id', value: ship.instanceId },
          { key: 'rate_id', value: ship.rateId },
        ],
      });
      await bus.emit(checkoutCreateOrderShippingItem, { item, orderId: order.id });
    }
    await this.writeTaxLines(
      tx,
      order.id,
      cart.totals.cartTaxesByRate,
      cart.totals.shippingTaxesByRate,
    );
    for (const [code, totals] of cart.totals.couponTotals) {
      const item = await this.insertItem(tx, {
        orderId: order.id,
        name: code,
        type: 'coupon',
        total: minorToDb(totals.discountMinor),
        totalTax: minorToDb(totals.discountTaxMinor),
      });
      await bus.emit(checkoutCreateOrderCouponItem, { item, orderId: order.id });
    }
  }

  /**
   * §11.3 consolidation: one 'tax' item per rate id. total = cart tax,
   * subtotal = shipping tax (columns reused; labels/rate data in meta_data —
   * compat-wc reshapes to WC's tax-line fields).
   */
  private async writeTaxLines(
    tx: SpcndDb,
    orderId: number,
    cartTaxes: Record<string, number>,
    shippingTaxes: Record<string, number>,
  ): Promise<void> {
    const s = tx.schema;
    await tx.drizzle
      .delete(s.orderItems)
      .where(and(eq(s.orderItems.orderId, orderId), eq(s.orderItems.type, 'tax')));
    const rateIds = new Set([...Object.keys(cartTaxes), ...Object.keys(shippingTaxes)]);
    for (const rateId of rateIds) {
      const cartAmount = cartTaxes[rateId] ?? 0;
      const shippingAmount = shippingTaxes[rateId] ?? 0;
      if (cartAmount === 0 && shippingAmount === 0) continue;
      const rate = await this.findTaxRate(Number(rateId));
      const item = await this.insertItem(tx, {
        orderId,
        name: rate?.name ?? 'Tax',
        type: 'tax',
        total: minorToDb(cartAmount),
        subtotal: minorToDb(shippingAmount),
        metaData: [
          { key: 'rate_id', value: Number(rateId) },
          { key: 'rate_percent', value: rate ? Number(rate.rate) : 0 },
          { key: 'compound', value: rate?.compound ?? false },
          { key: 'label', value: rate?.name ?? 'Tax' },
        ],
      });
      await this.deps.bus.emit(checkoutCreateOrderTaxItem, { item, orderId });
    }
  }

  private async findTaxRate(rateId: number) {
    const { db } = this.deps;
    const rows = await db.drizzle
      .select()
      .from(db.schema.taxRates)
      .where(eq(db.schema.taxRates.id, rateId));
    return rows[0];
  }

  // --- Status machine ------------------------------------------------------

  /**
   * Cancel the checkout orders nobody paid for within `hold_stock_minutes` (WC
   * cancel_unpaid_orders); 0 keeps them all. Their stock hold is over by then.
   * A payment that still comes in counts, as for any cancelled order.
   */
  async cancelUnpaid(): Promise<void> {
    const { db, settings } = this.deps;
    const minutes = await settings.getInt('hold_stock_minutes');
    if (minutes <= 0) return;
    const { orders } = db.schema;
    const since = new Date(Date.now() - minutes * 60_000).toISOString();
    const unpaid = await db.drizzle
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          eq(orders.status, 'pending'),
          eq(orders.createdVia, 'checkout'),
          lt(orders.dateModified, since),
        ),
      );
    const failures: unknown[] = [];
    for (const { id } of unpaid) {
      try {
        await db.transaction(async (tx) => {
          // A payment coming in right now waits here, or shows in the status.
          await lockOrder(tx, id);
          if ((await this.get(id)).status !== 'pending') return;
          await this.setStatus(id, 'cancelled', 'Nobody paid for it in time.');
        });
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, `${failures.length} unpaid orders were not cancelled`);
    }
  }

  /**
   * §2.3 — events fire in the exact documented order. Side-effect one-shots
   * (stock, sales, coupon counts) run guarded by order_events rows.
   */
  async setStatus(id: number, to: OrderStatus, note?: string, manual = false): Promise<Order> {
    const { db, bus } = this.deps;
    if (!ORDER_STATUSES.includes(to)) {
      throw new SpcndError(`Invalid order status "${to}"`, 'invalid_order_status');
    }
    const current = await this.get(id);
    if (current.status === to) return current;

    const change = await db.transaction(async (tx) => {
      // Checkout and a payment webhook can both get here; the second one waits
      // and then finds nothing left to do.
      await lockOrder(tx, id);
      const order = await this.get(id);
      const from = order.status;
      if (from === to) return null;
      const patch: Partial<NewOrder> = { status: to, dateModified: nowIso() };
      if (!order.datePaid && PAID_ORDER_STATUSES.includes(to)) patch.datePaid = nowIso();
      if (!order.dateCompleted && to === 'completed') patch.dateCompleted = nowIso();
      await tx.drizzle.update(tx.schema.orders).set(patch).where(eq(tx.schema.orders.id, id));
      if (!DRAFT_STATUSES.includes(from)) {
        await this.addNote(
          id,
          note
            ? `Order status changed from ${from} to ${to}. ${note}`
            : `Order status changed from ${from} to ${to}.`,
          'system',
        );
      }
      await this.settle(tx, order, to);
      return { from, updated: await this.get(id) };
    });
    if (!change) return this.get(id);
    const { from, updated } = change;

    // Announced once it is final: an email can't be taken back.
    await bus.emit(orderStatusEvent(to), { orderId: id, order: updated });
    await bus.emit(orderStatusTransitionEvent(from, to), { orderId: id, order: updated });
    await bus.emit(orderStatusChanged, { orderId: id, from, to, order: updated });
    if (VALID_ORDER_STATUSES_FOR_PAYMENT.includes(from) && PAID_ORDER_STATUSES.includes(to)) {
      await bus.emit(orderPaymentStatusChanged, { orderId: id, order: updated });
    }
    if (manual) await bus.emit(orderEditStatus, { orderId: id, status: to });
    await bus.emit(orderUpdated, updated);
    return this.get(id);
  }

  /** The same status for many orders. Whoever is emailed about one is emailed about each. */
  async setStatuses(ids: number[], to: OrderStatus, note?: string): Promise<ManyChanged> {
    return changeEach(ids, (id) => this.setStatus(id, to, note, true));
  }

  /**
   * What a status settles: stock, sales and coupon counts, each once per order
   * (order_events). Runs in the transaction that writes the status. Apart from
   * it, a failure in between left a paid order whose stock never went down, and
   * a second payment webhook found nothing to do.
   */
  private async settle(tx: SpcndDb, { id, customerId }: Order, to: OrderStatus): Promise<void> {
    if (customerId !== null) await this.deps.customers.lock(tx, customerId);
    await lockItems(tx, await this.getItems(id, ['line_item']));
    if (STOCK_REDUCING_STATUSES.includes(to)) await this.maybeReduceStock(id);
    if (SALES_RECORDING_STATUSES.includes(to)) await this.maybeRecordSales(id);
    if (COUPON_COUNTING_STATUSES.includes(to)) await this.maybeRecordCouponUsage(id);
    if (to === 'cancelled' || to === 'failed') {
      await this.maybeRestoreStock(id);
      await releaseHeldStock(tx, id);
      await this.maybeReverseCouponUsage(id);
    }
    await this.updateCustomerTotals(tx, customerId);
  }

  /** After anything that changes what one of a customer's orders adds to their total. */
  private async updateCustomerTotals(tx: SpcndDb, customerId: number | null): Promise<void> {
    if (customerId === null) return;
    await this.deps.customers.updateTotalSpent(tx, customerId);
    await this.deps.analytics?.syncCustomer(tx, customerId);
  }

  /** §2.4 payment_complete. Returns false when the status disallowed it. */
  async paymentComplete(id: number, transactionId?: string): Promise<boolean> {
    const { db, bus } = this.deps;
    const order = await this.get(id);
    await bus.emit(prePaymentComplete, { orderId: id, transactionId });

    const validStatuses = await bus.applyFilters(
      filterValidOrderStatusesForPaymentComplete,
      [...VALID_ORDER_STATUSES_FOR_PAYMENT_COMPLETE],
      order,
    );
    if (!validStatuses.includes(order.status)) {
      await bus.emit(paymentCompleteOrderStatusEvent(order.status), { orderId: id, transactionId });
      return false;
    }

    const patch: Partial<NewOrder> = { dateModified: nowIso() };
    if (transactionId) patch.transactionId = transactionId;
    if (!order.datePaid) patch.datePaid = nowIso();
    await db.drizzle.update(db.schema.orders).set(patch).where(eq(db.schema.orders.id, id));

    const next = await bus.applyFilters(
      filterPaymentCompleteOrderStatus,
      (await this.needsProcessing(id)) ? 'processing' : 'completed',
      id,
      order,
    );
    await this.setStatus(id, next as OrderStatus, 'Payment completed.');
    await bus.emit(paymentComplete, { orderId: id, transactionId });
    return true;
  }

  /** WC needs_processing: anything that is not virtual+downloadable. */
  private async needsProcessing(orderId: number): Promise<boolean> {
    const items = await this.getItems(orderId, ['line_item']);
    for (const item of items) {
      if (!item.productId) return true;
      const product = await this.deps.products.find(item.productId);
      if (!product) return true;
      const variation = item.variationId
        ? await this.deps.products.getVariation(item.variationId).catch(() => null)
        : null;
      const virtual = variation?.virtual ?? product.virtual;
      const downloadable = variation?.downloadable ?? product.downloadable;
      if (!(virtual && downloadable)) return true;
    }
    return false;
  }

  // --- Conditionals (filterable) -------------------------------------------

  async needsPayment(order: Order): Promise<boolean> {
    const { bus } = this.deps;
    const statuses = await bus.applyFilters(
      filterValidOrderStatusesForPayment,
      [...VALID_ORDER_STATUSES_FOR_PAYMENT],
      order,
    );
    const needs = statuses.includes(order.status) && Money.fromDb(order.total).isPositive();
    return bus.applyFilters(filterOrderNeedsPayment, needs, order, statuses);
  }

  async isPaid(order: Order): Promise<boolean> {
    return this.deps.bus.applyFilters(
      filterOrderIsPaid,
      PAID_ORDER_STATUSES.includes(order.status),
      order,
    );
  }

  async isEditable(order: Order): Promise<boolean> {
    const editable = ['pending', 'on-hold', 'auto-draft', 'checkout-draft'].includes(order.status);
    return this.deps.bus.applyFilters(filterOrderIsEditable, editable, order);
  }

  // --- Totals recalculation (§11.1–11.3) -----------------------------------

  /**
   * Rebuild taxes and totals from the item rows through the shared engine.
   * Line items keep their stored ex-tax subtotals/totals (discounts already
   * baked in); taxes are recomputed for the order's tax location.
   */
  async calculateTotals(id: number, andTaxes = true): Promise<Order> {
    const { db, bus, settings } = this.deps;
    const order = await this.get(id);
    await bus.emit(orderBeforeCalculateTotals, { andTaxes, order });

    const items = await this.getItems(id);
    const lineItems = items.filter((i) => i.type === 'line_item');
    const feeItems = items.filter((i) => i.type === 'fee');
    const shippingItems = items.filter((i) => i.type === 'shipping');

    const location = await this.taxLocation(order);
    const calcTaxes = andTaxes && (await settings.getBool('calc_taxes'));

    const engineItems: TotalsItem[] = [];
    for (const item of lineItems) {
      engineItems.push({
        key: String(item.id),
        productId: item.productId ?? 0,
        variationId: item.variationId,
        parentProductId: null,
        quantity: item.quantity ?? 1,
        // Stored totals are ex tax; feed the discounted total as the line
        // price so taxes recompute on what the customer actually pays.
        unitPriceMinor: Math.round(
          Money.fromDb(item.total).minor / Math.max(1, item.quantity ?? 1),
        ),
        taxable: (item.taxStatus ?? 'taxable') === 'taxable',
        taxClass: item.taxClass ?? '',
        onSale: false,
        categoryIds: [],
      });
    }
    const engineFees: TotalsFee[] = feeItems.map((f) => ({
      id: String(f.id),
      name: f.name,
      amountMinor: Money.fromDb(f.total).minor,
      taxable: (f.taxStatus ?? 'taxable') === 'taxable',
      taxClass: f.taxClass ?? '',
    }));
    const engineShipping: TotalsShippingLine[] = shippingItems.map((s) => ({
      rateId: String(s.id),
      methodId: metaValue(s, 'method_id') ?? '',
      instanceId: Number(metaValue(s, 'instance_id') ?? 0),
      label: s.name,
      costMinor: Money.fromDb(s.total).minor,
      taxable: true,
    }));

    const engine = new TotalsEngine(this.deps.tax);
    const totals = await engine.calculate({
      items: engineItems,
      coupons: [],
      fees: engineFees,
      shippingLines: engineShipping,
      config: {
        calcTaxes,
        pricesIncludeTax: false,
        roundAtSubtotal: await settings.getBool('tax_round_at_subtotal'),
        sequentialDiscounts: false,
        taxLocation: location,
        shippingTaxClass: await settings.getString('shipping_tax_class'),
        vatExempt: await this.isVatExempt(id),
        priceDecimals: await settings.getInt('price_num_decimals'),
      },
    });

    const subtotalMinor = lineItems.reduce((sum, i) => sum + Money.fromDb(i.subtotal).minor, 0);
    const itemsTotalMinor = lineItems.reduce((sum, i) => sum + Money.fromDb(i.total).minor, 0);

    const updated = await db.transaction(async (tx) => {
      const s = tx.schema;
      const byKey = new Map(totals.items.map((t) => [t.key, t]));
      for (const item of lineItems) {
        const computed = byKey.get(String(item.id));
        if (!computed) continue;
        await tx.drizzle
          .update(s.orderItems)
          .set({
            totalTax: minorToDb(computed.totalTaxMinor),
            subtotalTax: minorToDb(computed.totalTaxMinor),
            taxes: { total: mapMinorToDb(computed.taxesByRate) },
          })
          .where(eq(s.orderItems.id, item.id));
      }
      const feeByKey = new Map(totals.fees.map((f) => [f.id, f]));
      for (const fee of feeItems) {
        const computed = feeByKey.get(String(fee.id));
        if (!computed) continue;
        await tx.drizzle
          .update(s.orderItems)
          .set({
            total: minorToDb(computed.totalMinor),
            totalTax: minorToDb(computed.taxMinor),
            taxes: { total: mapMinorToDb(computed.taxesByRate) },
          })
          .where(eq(s.orderItems.id, fee.id));
      }
      const shipByKey = new Map(totals.shipping.map((sh) => [sh.rateId, sh]));
      for (const ship of shippingItems) {
        const computed = shipByKey.get(String(ship.id));
        if (!computed) continue;
        await tx.drizzle
          .update(s.orderItems)
          .set({
            totalTax: minorToDb(computed.taxMinor),
            taxes: { total: mapMinorToDb(computed.taxesByRate) },
          })
          .where(eq(s.orderItems.id, ship.id));
      }
      await this.writeTaxLines(tx, id, totals.cartTaxesByRate, totals.shippingTaxesByRate);
      await tx.drizzle
        .update(s.orders)
        .set({
          discountTotal: minorToDb(Math.max(0, subtotalMinor - itemsTotalMinor)),
          discountTax: minorToDb(totals.discountTaxMinor),
          shippingTotal: minorToDb(totals.shippingTotalMinor),
          shippingTax: minorToDb(totals.shippingTaxMinor),
          cartTax: minorToDb(totals.cartTaxMinor),
          totalTax: minorToDb(totals.totalTaxMinor),
          total: minorToDb(
            Math.max(
              0,
              itemsTotalMinor +
                totals.feeTotalMinor +
                totals.shippingTotalMinor +
                totals.cartTaxMinor +
                totals.shippingTaxMinor,
            ),
          ),
          dateModified: nowIso(),
        })
        .where(eq(s.orders.id, id));
      const row = (await tx.drizzle.select().from(s.orders).where(eq(s.orders.id, id)))[0];
      if (!row) throw new NotFoundError('Order', id);
      if (this.deps.analytics) await this.deps.analytics.syncOrder(tx, id);
      await this.updateCustomerTotals(tx, row.customerId);
      return row;
    });

    await bus.emit(orderAfterCalculateTotals, { andTaxes, order: updated });
    return updated;
  }

  /** §11.2 tax location: billing / shipping / base per store setting. */
  private async taxLocation(order: Order): Promise<TaxLocation> {
    const basedOn = await this.deps.settings.getString('tax_based_on');
    if (basedOn === 'billing') {
      return {
        country: order.billingCountry,
        state: order.billingState,
        postcode: order.billingPostcode,
        city: order.billingCity,
      };
    }
    if (basedOn === 'shipping') {
      const hasShipping = order.shippingCountry !== '';
      return {
        country: hasShipping ? order.shippingCountry : order.billingCountry,
        state: hasShipping ? order.shippingState : order.billingState,
        postcode: hasShipping ? order.shippingPostcode : order.billingPostcode,
        city: hasShipping ? order.shippingCity : order.billingCity,
      };
    }
    return this.deps.settings.baseLocation();
  }

  private async isVatExempt(orderId: number): Promise<boolean> {
    const { db } = this.deps;
    const s = db.schema;
    const rows = await db.drizzle
      .select()
      .from(s.orderMeta)
      .where(and(eq(s.orderMeta.orderId, orderId), eq(s.orderMeta.key, 'is_vat_exempt')));
    return rows[0]?.value === 'yes';
  }

  // --- One-shot operational events (order_events, UNIQUE-guarded) ----------

  /** Insert the guard row; false when the op already ran for this order. */
  async recordEvent(
    orderId: number,
    eventType: OrderEventType,
    payload?: Record<string, unknown>,
    tx?: SpcndDb,
  ): Promise<boolean> {
    const db = tx ?? this.deps.db;
    const s = db.schema;
    const existing = await db.drizzle
      .select({ id: s.orderEvents.id })
      .from(s.orderEvents)
      .where(and(eq(s.orderEvents.orderId, orderId), eq(s.orderEvents.eventType, eventType)));
    if (existing.length > 0) return false;
    try {
      await db.drizzle
        .insert(s.orderEvents)
        .values({ orderId, eventType, payload: payload ?? null, createdAt: nowIso() });
    } catch (error) {
      // Checkout and a payment webhook can both get here; the unique index lets one through.
      if (await this.hasEvent(orderId, eventType)) return false;
      throw error;
    }
    return true;
  }

  async hasEvent(orderId: number, eventType: OrderEventType): Promise<boolean> {
    const { db } = this.deps;
    const s = db.schema;
    const rows = await db.drizzle
      .select({ id: s.orderEvents.id })
      .from(s.orderEvents)
      .where(and(eq(s.orderEvents.orderId, orderId), eq(s.orderEvents.eventType, eventType)));
    return rows.length > 0;
  }

  async maybeReduceStock(orderId: number): Promise<void> {
    if (!(await this.recordEvent(orderId, 'stock_reduced'))) return;
    const items = await this.getItems(orderId, ['line_item']);
    for (const item of items) {
      if (!item.productId || !item.quantity) continue;
      await this.deps.products.reduceStock(
        item.productId,
        item.quantity,
        item.variationId ?? undefined,
      );
    }
    // Only now: released any sooner, the stock would look free for a moment.
    await releaseHeldStock(this.deps.db, orderId);
    await this.addNote(orderId, 'Stock levels reduced.', 'system');
  }

  /** Restores stock only when this order actually reduced it. */
  async maybeRestoreStock(orderId: number): Promise<void> {
    const { db } = this.deps;
    const s = db.schema;
    if (!(await this.hasEvent(orderId, 'stock_reduced'))) return;
    const items = await this.getItems(orderId, ['line_item']);
    const back = (await this.getRefunds(orderId)).flatMap(linesOf).filter((l) => l.restocked);
    for (const item of items) {
      // What a refund put back on the shelf is there already.
      const quantity = back
        .filter((line) => line.orderItemId === item.id)
        .reduce((rest, line) => rest - line.quantity, item.quantity ?? 0);
      if (!item.productId || quantity <= 0) continue;
      await this.deps.products.restoreStock(
        item.productId,
        quantity,
        item.variationId ?? undefined,
      );
    }
    await db.drizzle
      .delete(s.orderEvents)
      .where(and(eq(s.orderEvents.orderId, orderId), eq(s.orderEvents.eventType, 'stock_reduced')));
    await this.addNote(orderId, 'Stock levels restored.', 'system');
  }

  async maybeRecordSales(orderId: number): Promise<void> {
    if (!(await this.recordEvent(orderId, 'recorded_sales'))) return;
    const { db } = this.deps;
    const order = await this.get(orderId);
    const items = await this.getItems(orderId, ['line_item']);
    // By product id, the order in which checkout locks products (stock-holds.ts).
    items.sort((a, b) => (a.productId ?? 0) - (b.productId ?? 0));
    await db.transaction(async (tx) => {
      const s = tx.schema;
      for (const item of items) {
        if (!item.productId || !item.quantity) continue;
        await tx.drizzle
          .update(s.products)
          .set({ totalSales: sql`${s.products.totalSales} + ${item.quantity}` })
          .where(eq(s.products.id, item.productId));
        await tx.drizzle
          .update(s.productMetaLookup)
          .set({ totalSales: sql`${s.productMetaLookup.totalSales} + ${item.quantity}` })
          .where(eq(s.productMetaLookup.productId, item.productId));
      }
      if (order.customerId) {
        await this.deps.customers.recordOrder(tx, order.customerId);
      }
    });
  }

  async maybeRecordCouponUsage(orderId: number): Promise<void> {
    if (!(await this.recordEvent(orderId, 'recorded_coupon_usage_counts'))) return;
    const { db, coupons } = this.deps;
    const order = await this.get(orderId);
    const couponItems = await this.getItems(orderId, ['coupon']);
    await db.transaction(async (tx) => {
      for (const item of couponItems) {
        const coupon = await coupons.findByCode(item.name);
        if (!coupon) continue;
        await coupons.increaseUsage(
          tx,
          coupon,
          { customerId: order.customerId, email: order.billingEmail },
          orderId,
          item.total ?? '0.0000',
        );
      }
    });
  }

  async maybeReverseCouponUsage(orderId: number): Promise<void> {
    const { db, coupons } = this.deps;
    const s = db.schema;
    if (!(await this.hasEvent(orderId, 'recorded_coupon_usage_counts'))) return;
    const couponItems = await this.getItems(orderId, ['coupon']);
    await db.transaction(async (tx) => {
      for (const item of couponItems) {
        const coupon = await coupons.findByCode(item.name);
        if (coupon) await coupons.decreaseUsage(tx, coupon.id, orderId);
      }
      await tx.drizzle
        .delete(s.orderEvents)
        .where(
          and(
            eq(s.orderEvents.orderId, orderId),
            eq(s.orderEvents.eventType, 'recorded_coupon_usage_counts'),
          ),
        );
    });
  }

  // --- Refunds -------------------------------------------------------------

  async getRefunds(orderId: number): Promise<OrderRefund[]> {
    const { db } = this.deps;
    const s = db.schema;
    return db.drizzle
      .select()
      .from(s.orderRefunds)
      .where(eq(s.orderRefunds.orderId, orderId))
      .orderBy(asc(s.orderRefunds.id));
  }

  async totalRefundedMinor(orderId: number): Promise<number> {
    const refunds = await this.getRefunds(orderId);
    return refunds.reduce((sum, r) => sum + Money.fromDb(r.amount).minor, 0);
  }

  /**
   * Throws unless `amount` can still be refunded on this order. Callers that
   * send money back through a gateway check here first, because by the time
   * createRefund could refuse the amount, the money would already be gone.
   */
  async checkRefundAmount(
    order: Order,
    amount: string,
  ): Promise<{ amountMinor: number; alreadyRefunded: number }> {
    const amountMinor = Money.fromDb(amount).minor;
    if (amountMinor <= 0) throw new SpcndError('Invalid refund amount', 'invalid_refund_amount');
    const alreadyRefunded = await this.totalRefundedMinor(order.id);
    const remaining = Money.fromDb(order.total).minor - alreadyRefunded;
    if (amountMinor > remaining) {
      throw new SpcndError('Refund amount exceeds remaining order total', 'invalid_refund_amount');
    }
    return { amountMinor, alreadyRefunded };
  }

  /**
   * What a refund comes to, before any money moves. Throws when the order, or
   * one of its lines, doesn't have that much left to give back.
   */
  async planRefund(order: Order, input: CreateRefundInput): Promise<RefundPlan> {
    const { settings } = this.deps;
    const { lines, shippingMinor, nothingLeft } = planLines(
      await this.getItems(order.id),
      await this.getRefunds(order.id),
      input.lineItems ?? [],
      {
        decimals: await settings.getInt('price_num_decimals'),
        restock: input.restock ?? false,
      },
    );
    const linesMinor = lines.reduce((sum, line) => sum + line.totalMinor + line.taxMinor, 0);
    const leftMinor = Money.fromDb(order.total).minor - (await this.totalRefundedMinor(order.id));
    // Taxes are rounded per line or once for the order, so the last lines can be a cent off.
    const sumMinor = nothingLeft ? leftMinor : Math.min(linesMinor, leftMinor);
    const checked = await this.checkRefundAmount(order, input.amount ?? minorToDb(sumMinor));
    if (input.amount !== undefined && linesMinor > checked.amountMinor) {
      throw new SpcndError(
        'The lines add up to more than the amount of the refund.',
        'invalid_refund_amount',
      );
    }
    return { ...checked, lines, shippingMinor };
  }

  /**
   * Write down that the gateway is about to be asked for this refund. When an
   * earlier one never got an answer, that one comes back to be tried again,
   * and any other amount is refused until it is settled.
   */
  async openGatewayRefund(
    orderId: number,
    amountMinor: number,
    reason?: string,
  ): Promise<GatewayRefund> {
    const isNew = await this.recordEvent(orderId, 'gateway_refund_open', {
      key: randomString(32),
      amountMinor,
      reason,
    });
    const open = await findOpenGatewayRefund(this.deps.db, orderId);
    if (open?.amountMinor === amountMinor) return { ...open, retried: !isNew };
    throw new SpcndError(
      open
        ? `The payment gateway never answered a refund of ${Money.fromMinor(open.amountMinor).toFixed(2)} on this order. Send that amount again to find out what happened. It can't be paid twice.`
        : 'Another refund of this order has just finished. Look at the list before sending more.',
      'refund_unanswered',
      409,
    );
  }

  /** The gateway refused the refund: no money moved, so the next one starts afresh. */
  async dropGatewayRefund(orderId: number, sent: GatewayRefund): Promise<void> {
    await this.deps.db.transaction(async (tx) => {
      await lockOrder(tx, orderId);
      const open = await findOpenGatewayRefund(tx, orderId);
      if (open?.key === sent.key) await closeGatewayRefund(tx, orderId);
    });
  }

  /**
   * Record a refund. `sent` is the gateway refund that paid it out: it is
   * recorded once, however often the gateway confirms it.
   */
  async createRefund(
    orderId: number,
    input: CreateRefundInput,
    sent?: GatewayRefund,
  ): Promise<OrderRefund> {
    const { db, bus } = this.deps;
    const order = await this.get(orderId);
    const planned = () => this.planRefund(order, input);
    // Money that was paid out has to be recorded, whatever was refunded meanwhile.
    const paidOut = async ({ amountMinor }: GatewayRefund): Promise<RefundPlan> => ({
      ...(await planned().catch(() => ({ lines: [], shippingMinor: 0 }))),
      amountMinor,
      alreadyRefunded: await this.totalRefundedMinor(orderId),
    });
    if (!sent) await planned();

    const done = await db.transaction(async (tx) => {
      const s = tx.schema;
      await lockOrder(tx, orderId);
      // Again, now that no other refund can get in between. Returned, not thrown, as
      // in createFromCart.
      const plan = await (sent ? paidOut(sent) : planned().catch((error: unknown) => ({ error })));
      if ('error' in plan) return plan;
      const { amountMinor, lines } = plan;
      const open = await findOpenGatewayRefund(tx, orderId);
      const recordedBefore = sent !== undefined && open?.key !== sent.key;
      // Recording an unanswered refund by hand settles it too.
      const settles = sent ? !recordedBefore : open?.amountMinor === amountMinor;
      if (settles) await closeGatewayRefund(tx, orderId);
      if (!recordedBefore) {
        await tx.drizzle.insert(s.orderRefunds).values({
          orderId,
          amount: minorToDb(amountMinor),
          taxTotal: minorToDb(lines.reduce((sum, line) => sum + line.taxMinor, 0)),
          shippingTotal: minorToDb(plan.shippingMinor),
          reason: input.reason ?? null,
          refundedBy: input.refundedBy ?? null,
          refundedPayment: input.refundedPayment ?? false,
          lineItems: lines,
          dateCreated: nowIso(),
        });
        await this.updateCustomerTotals(tx, order.customerId);
        await this.restock(tx, orderId, lines);
        await this.deps.analytics?.syncOrder(tx, orderId);
      }
      const rows = await tx.drizzle
        .select()
        .from(s.orderRefunds)
        .where(eq(s.orderRefunds.orderId, orderId))
        .orderBy(desc(s.orderRefunds.id))
        .limit(1);
      const row = rows[0];
      if (!row) throw new SpcndError('Refund insert failed', 'refund_insert_failed', 500);
      return { refund: row, recordedBefore, plan };
    });
    if ('error' in done) throw done.error;
    const { refund, recordedBefore, plan } = done;
    if (recordedBefore) return refund;
    const { amountMinor, alreadyRefunded } = plan;

    await bus.emit(orderRefundCreated, { refund, order });
    const totalRefunded = alreadyRefunded + amountMinor;
    if (totalRefunded >= Money.fromDb(order.total).minor) {
      await this.setStatus(orderId, 'refunded', 'Order fully refunded.');
      await bus.emit(orderFullyRefunded, { orderId, refundId: refund.id });
    } else {
      await this.addNote(
        orderId,
        `Refunded ${Money.fromMinor(amountMinor).toFixed(2)}${input.reason ? ` — ${input.reason}` : ''}`,
        'system',
      );
      await bus.emit(orderPartiallyRefunded, { orderId, refundId: refund.id });
    }
    return refund;
  }

  private async restock(tx: SpcndDb, orderId: number, lines: RefundLine[]): Promise<void> {
    const back = lines.filter((line) => line.restocked);
    if (back.length === 0) return;
    const items = await this.getItems(orderId, ['line_item']);
    await lockItems(tx, items);
    const byId = new Map(items.map((i) => [i.id, i]));
    for (const line of back) {
      const item = byId.get(line.orderItemId);
      if (!item?.productId) continue;
      await this.deps.products.restoreStock(
        item.productId,
        line.quantity,
        item.variationId ?? undefined,
      );
    }
  }

  // --- Notes ---------------------------------------------------------------

  async addNote(
    orderId: number,
    note: string,
    type: OrderNote['type'] = 'private',
    createdBy?: string,
  ): Promise<OrderNote> {
    const { db, bus } = this.deps;
    const s = db.schema;
    await db.drizzle
      .insert(s.orderNotes)
      .values({ orderId, note, type, createdBy: createdBy ?? null, createdAt: nowIso() });
    const rows = await db.drizzle
      .select()
      .from(s.orderNotes)
      .where(eq(s.orderNotes.orderId, orderId))
      .orderBy(desc(s.orderNotes.id))
      .limit(1);
    const row = rows[0];
    if (!row) throw new SpcndError('Note insert failed', 'note_insert_failed', 500);
    const order = await this.get(orderId);
    await bus.emit(orderNoteAdded, { noteId: row.id, order, note: row });
    if (type === 'customer') {
      await bus.emit(newCustomerNote, { orderId, customerNote: note });
    }
    return row;
  }

  async getNotes(orderId: number): Promise<OrderNote[]> {
    const { db } = this.deps;
    const s = db.schema;
    return db.drizzle
      .select()
      .from(s.orderNotes)
      .where(eq(s.orderNotes.orderId, orderId))
      .orderBy(desc(s.orderNotes.id));
  }

  async deleteNote(noteId: number): Promise<void> {
    const { db } = this.deps;
    await db.drizzle.delete(db.schema.orderNotes).where(eq(db.schema.orderNotes.id, noteId));
  }

  // --- Deletion ------------------------------------------------------------

  async trash(id: number): Promise<void> {
    await this.setStatus(id, 'trash');
  }

  async delete(id: number): Promise<void> {
    const { db, bus } = this.deps;
    const { customerId } = await this.get(id);
    await db.transaction(async (tx) => {
      if (this.deps.analytics) await this.deps.analytics.deleteOrder(tx, id);
      await tx.drizzle.delete(tx.schema.orders).where(eq(tx.schema.orders.id, id));
      await this.updateCustomerTotals(tx, customerId);
    });
    await bus.emit(orderDeleted, { id });
  }
}

function minorToDb(minor: number): string {
  return Money.fromMinor(minor).toDbString();
}

function mapMinorToDb(byRate: Record<string, number>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [rateId, minor] of Object.entries(byRate)) out[rateId] = minorToDb(minor);
  return out;
}

function metaValue(item: OrderItem, key: string): string | undefined {
  const entry = item.metaData?.find((m) => m.key === key);
  return entry === undefined ? undefined : String(entry.value);
}

function formatVariation(variation: Record<string, string>): string {
  const parts = Object.entries(variation).map(([k, v]) => `${k}: ${v}`);
  return parts.length > 0 ? ` (${parts.join(', ')})` : '';
}
