import {
  categoriesReport,
  couponsReport,
  customersReport,
  productsReport,
  revenueReport,
  taxesReport,
  variationsReport,
} from '@spacendigital/analytics';
import { migrate, rollback } from '@spacendigital/db';
import { type SeedData, createSpcndApp } from 'spcnd-ecom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { databases, freshDatabase } from './databases.js';

/**
 * SQLite keeps money as whole ten-thousandths, Postgres and MySQL as decimals,
 * so SQL that adds or compares money can be right on one and wrong on another.
 * Every such place is checked here on all three, with amounts worked out by hand.
 */

const seed: SeedData = {
  settings: { boolean: { calc_taxes: true } },
  categories: [{ name: 'Kitchen', slug: 'kitchen' }],
  products: [{ name: 'Mug', slug: 'mug', regularPrice: '19.9900', categories: ['kitchen'] }],
  coupons: [{ code: 'ten', discountType: 'percent', amount: '10.0000' }],
  taxRates: [{ country: 'US', state: 'CA', name: 'Sales tax', rate: '10.0000' }],
};
const BILLING = { country: 'US', state: 'CA', postcode: '94103', city: 'San Francisco' };

type App = Awaited<ReturnType<typeof createSpcndApp>>;

for (const db of databases) {
  describe.skipIf(!db.url)(`money on ${db.name}`, () => {
    let app: App;
    let database: Awaited<ReturnType<typeof freshDatabase>>;
    beforeEach(async () => {
      database = await freshDatabase(db);
      app = await createSpcndApp({
        db: database.config,
        secret: 'money-test-secret-0123456789',
        email: { send: async () => {} },
        seed,
      });
    });
    afterEach(async () => {
      await app.close();
      await database.drop();
    });

    /** Two paid orders of one customer, and one of a guest. */
    async function sell() {
      const { cart, customers, orders, products } = app.core;
      const mug = (await products.getBySlug('mug'))?.id ?? 0;
      const cap = (await products.create({ name: 'Cap', type: 'variable' })).id;
      const red = (await products.createVariation(cap, { regularPrice: '9.9500' })).id;
      const ada = (await customers.create({ email: 'ada@example.com', billing: BILLING })).id;
      const pay = async (
        line: { productId: number; variationId?: number; quantity?: number },
        customerId: number | null,
        coupon?: string,
      ) => {
        const cartId = `cart-${line.productId}-${customerId}`;
        await cart.addToCart(cartId, line);
        if (coupon) await cart.applyCoupon(cartId, coupon);
        const calculated = await cart.calculate(cartId);
        const { id } = await orders.createFromCart(calculated, { billing: BILLING, customerId });
        await orders.paymentComplete(id);
        return orders.get(id);
      };
      // 59.97 - 6.00 + 5.40 tax, 9.95 + 1.00 tax, 19.99 + 2.00 tax
      const mugs = await pay({ productId: mug, quantity: 3 }, ada, 'ten');
      const redCap = await pay({ productId: cap, variationId: red }, ada);
      const guest = await pay({ productId: mug }, null);
      expect([mugs.total, redCap.total, guest.total]).toEqual(['59.3700', '10.9500', '21.9900']);
      return { ada, cap, mugs: mugs.id, redCap: redCap.id };
    }

    const spent = async (customerId: number) =>
      (await app.core.customers.get(customerId)).totalSpent;

    it('adds up what a customer has spent, less what they got back', async () => {
      const { orders } = app.core;
      const { ada, mugs, redCap } = await sell();
      expect(await spent(ada)).toBe('70.3200');
      await orders.createRefund(mugs, { amount: '9.3700' });
      expect(await spent(ada)).toBe('60.9500');
      await orders.createRefund(redCap, { amount: '10.9500' });
      expect(await spent(ada)).toBe('50.0000');
      await orders.setStatus(mugs, 'cancelled');
      expect(await spent(ada)).toBe('0.0000');
    });

    it('counts every order of a customer who places and pays for many at once', async () => {
      const { cart, customers, orders, products } = app.core;
      const { ada, cap } = await sell();
      const sizes: number[] = [];
      for (const regularPrice of ['1.0000', '2.0000', '3.0000']) {
        const stock = { manageStock: 'yes', stockQuantity: 100 } as const;
        sizes.push((await products.createVariation(cap, { regularPrice, ...stock })).id);
      }
      // Two dollars and 20 cents each, tax included, on average.
      const buy = async (i: number) => {
        await cart.addToCart(`at-once-${i}`, { productId: cap, variationId: sizes[i % 3] });
        const calculated = await cart.calculate(`at-once-${i}`);
        const { id } = await orders.createFromCart(calculated, {
          billing: BILLING,
          customerId: ada,
        });
        await orders.paymentComplete(id);
      };
      await Promise.all(Array.from({ length: 30 }, (_, i) => buy(i)));
      const { totalSpent, orderCount } = await customers.get(ada);
      expect({ totalSpent, orderCount }).toEqual({ totalSpent: '136.3200', orderCount: 32 });
    });

    it('adds up the reports', async () => {
      const { ada, mugs, redCap } = await sell();
      const read = app.core.db;
      expect(await revenueReport(read)).toMatchObject({
        ordersCount: 3,
        grossSalesMinor: 92_3100,
        taxesMinor: 8_4000,
        netRevenueMinor: 83_9100,
        avgOrderValueMinor: 30_7700,
        refundsMinor: 0,
        totalSalesMinor: 92_3100,
      });
      expect(await productsReport(read)).toMatchObject([
        { name: 'Mug', itemsSold: 4, netRevenueMinor: 73_9600 },
        { name: 'Cap', itemsSold: 1, netRevenueMinor: 9_9500 },
      ]);
      expect(await variationsReport(read)).toMatchObject([{ netRevenueMinor: 9_9500 }]);
      expect(await categoriesReport(read)).toMatchObject([
        { name: 'Kitchen', netRevenueMinor: 73_9600 },
      ]);
      expect(await couponsReport(read)).toMatchObject([{ code: 'ten', amountMinor: 6_0000 }]);
      expect(await taxesReport(read)).toMatchObject([{ ordersCount: 3, totalTaxMinor: 8_4000 }]);
      expect(await customersReport(read)).toMatchObject([
        { customerId: ada, ordersCount: 2, totalSpendMinor: 70_3200, avgOrderValueMinor: 35_1600 },
      ]);

      await app.core.orders.createRefund(mugs, { amount: '9.3700' });
      await app.core.orders.createRefund(redCap, { amount: '10.9500' });
      // The cap went back in full, so its order is out of the sales already.
      expect(await revenueReport(read)).toMatchObject({
        grossSalesMinor: 81_3600,
        refundsMinor: 9_3700,
        totalSalesMinor: 71_9900,
      });
      expect(await customersReport(read)).toMatchObject([{ totalSpendMinor: 50_0000 }]);
    });

    it('counts the same orders in every report', async () => {
      const { orders } = app.core;
      const { mugs, redCap } = await sell();
      // One was called off and one went back in full: what's left is the guest's mug.
      await orders.setStatus(mugs, 'cancelled');
      await orders.createRefund(redCap, { amount: '10.9500' });
      const read = app.core.db;
      expect(await revenueReport(read)).toMatchObject({ ordersCount: 1, netRevenueMinor: 19_9900 });
      expect(await productsReport(read)).toMatchObject([
        { name: 'Mug', itemsSold: 1, netRevenueMinor: 19_9900, ordersCount: 1 },
      ]);
      expect(await categoriesReport(read)).toMatchObject([
        { name: 'Kitchen', itemsSold: 1, netRevenueMinor: 19_9900 },
      ]);
      expect(await variationsReport(read)).toEqual([]);
      expect(await couponsReport(read)).toEqual([]);
      expect(await taxesReport(read)).toMatchObject([{ ordersCount: 1, totalTaxMinor: 2_0000 }]);
      // The ones that were called off, for whoever asks for them.
      const cancelled = { statuses: ['cancelled'] };
      expect(await productsReport(read, cancelled)).toMatchObject([{ name: 'Mug', itemsSold: 3 }]);
      expect(await couponsReport(read, cancelled)).toMatchObject([{ code: 'ten' }]);
    });

    it('takes refunded items off sales, tax and profit, on the day of the refund', async () => {
      const { orders, products } = app.core;
      const mug = (await products.getBySlug('mug'))?.id ?? 0;
      await products.update(mug, { cost: '6.0000' });
      const { mugs } = await sell();
      const read = app.core.db;
      // Four mugs for 73.96 that cost 24.00. Nobody filled in what the cap cost.
      expect(await revenueReport(read)).toMatchObject({
        netRevenueMinor: 83_9100,
        costMinor: 24_0000,
        profitMinor: 49_9600,
        withoutCostMinor: 9_9500,
      });

      const [line] = await orders.getItems(mugs, ['line_item']);
      const lineItems = [{ orderItemId: line?.id ?? 0, quantity: 1 }];
      const refund = await orders.createRefund(mugs, { lineItems, restock: true });
      // A third of 53.97 and of 5.40 tax.
      expect(refund).toMatchObject({ amount: '19.7900', taxTotal: '1.8000' });
      expect(await revenueReport(read)).toMatchObject({
        numItemsSold: 4,
        grossSalesMinor: 92_3100,
        refundsMinor: 19_7900,
        totalSalesMinor: 72_5200,
        netRevenueMinor: 65_9200,
        taxesMinor: 6_6000,
        costMinor: 18_0000,
        profitMinor: 37_9700,
      });
      const figures = { itemsSold: 3, netRevenueMinor: 55_9700, profitMinor: 37_9700 };
      expect(await productsReport(read)).toMatchObject([
        { name: 'Mug', ordersCount: 2, ...figures },
        { name: 'Cap', netRevenueMinor: 9_9500, costMinor: null, profitMinor: null },
      ]);
      expect(await categoriesReport(read)).toMatchObject([figures]);
      expect(await taxesReport(read)).toMatchObject([{ ordersCount: 3, totalTaxMinor: 6_6000 }]);

      // Five dollars back for the whole order: no item and no tax, but less profit.
      await orders.createRefund(mugs, { amount: '5' });
      const after = await revenueReport(read);
      expect(after).toMatchObject({ netRevenueMinor: 60_9200, profitMinor: 32_9700 });

      // Tomorrow's report has neither the sales nor the refunds.
      const tomorrow = { after: new Date(Date.now() + 86_400_000).toISOString() };
      expect(await productsReport(read, tomorrow)).toEqual([]);
      expect(await revenueReport(read, tomorrow)).toMatchObject({
        netRevenueMinor: 0,
        costMinor: null,
        profitMinor: null,
      });
      // The sales stay when the product is gone.
      await products.delete(mug);
      expect(await revenueReport(read)).toMatchObject({
        netRevenueMinor: after.netRevenueMinor,
        profitMinor: after.profitMinor,
      });
    });

    it('refunds the last one once when it is asked for twice at the same time', async () => {
      const { orders } = app.core;
      const { mugs } = await sell();
      const [line] = await orders.getItems(mugs, ['line_item']);
      const back = (quantity: number) =>
        orders.createRefund(mugs, { lineItems: [{ orderItemId: line?.id ?? 0, quantity }] });
      await back(2);
      const answers = await Promise.allSettled([back(1), back(1), back(1)]);
      expect(answers.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
      expect(await orders.totalRefundedMinor(mugs)).toBe(59_3700);
    });

    it('keeps the sales when the tables for the reports are made anew', async () => {
      await sell();
      const read = app.core.db;
      const reports = async () => [await revenueReport(read), await taxesReport(read)];
      const before = await reports();
      expect(await rollback(read, 4)).toEqual(['0005_refund_lines']);
      expect(await migrate(read)).toEqual(['0005_refund_lines']);
      expect(await reports()).toEqual(before);
    });

    it('compares prices as amounts, not as text', async () => {
      const { products } = app.core;
      await products.create({ name: 'Pin', regularPrice: '2.5000' });
      await products.create({ name: 'Lamp', regularPrice: '100.0000' });
      const names = async (query: Parameters<typeof products.list>[0]) =>
        (await products.list(query)).items.map((product) => product.name);
      expect(await names({ orderBy: 'price', order: 'asc' })).toEqual(['Pin', 'Mug', 'Lamp']);
      expect(await names({ minPrice: '10', orderBy: 'price', order: 'asc' })).toEqual([
        'Mug',
        'Lamp',
      ]);
      expect(await names({ maxPrice: '19.99', orderBy: 'price', order: 'asc' })).toEqual([
        'Pin',
        'Mug',
      ]);
    });

    it('changes prices on the day a sale starts and on the day it ends', async () => {
      const { products, jobs } = app.core;
      const days = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
      const sale = {
        regularPrice: '9.9900',
        salePrice: '0.9900',
        dateOnSaleFrom: days(1),
        dateOnSaleTo: days(3),
      };
      const pen = (await products.create({ name: 'Pen', ...sale })).id;
      const cap = (await products.create({ name: 'Cap', type: 'variable' })).id;
      await products.createVariation(cap, sale);
      const prices = async () => {
        const found = await products.list({ include: [pen, cap], maxPrice: '1.0000' });
        return [(await products.get(pen)).price, (await products.get(cap)).price, found.total];
      };
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        for (const [passed, expected] of [
          [0, ['9.9900', '9.9900', 0]],
          [2, ['0.9900', '0.9900', 2]],
          [2, ['9.9900', '9.9900', 0]],
        ] as const) {
          vi.setSystemTime(Date.now() + passed * 86_400_000);
          await jobs.run('products.sale-dates');
          expect(await prices()).toEqual(expected);
        }
      } finally {
        vi.useRealTimers();
      }
    });
  });
}
