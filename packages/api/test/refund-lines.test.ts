import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, json } from './helpers.js';

/** Giving back single items of an order, and what that does to stock and profit. */

type App = Awaited<ReturnType<typeof createApp>>;
interface Line {
  id: number;
  type: string;
  cost?: string | null;
  refunded: { quantity: number; totalMinor: number; taxMinor: number };
}

const BILLING = { email: 'ada@example.com', country: 'US', state: 'CA', postcode: '94103' };

let open: App;
let mug: number;
/** Three mugs at 10.00 with 1 off in all: 29.00. */
let id: number;
let line: number;
beforeEach(async () => {
  open = await createApp();
  const { coupons, cart, orders, products } = open.core;
  const stock = { manageStock: true, stockQuantity: 10 };
  const input = { name: 'Mug', regularPrice: '10.0000', cost: '4.0000', ...stock };
  mug = (await products.create(input)).id;
  await coupons.create({ code: 'one', discountType: 'fixed_cart', amount: '1.0000' });
  await cart.addToCart('bag', { productId: mug, quantity: 3 });
  await cart.applyCoupon('bag', 'one');
  const order = await orders.createFromCart(await cart.calculate('bag'), {
    billing: BILLING,
  });
  id = order.id;
  await orders.paymentComplete(id);
  line = (await orders.getItems(id, ['line_item']))[0]?.id ?? 0;
});
afterEach(async () => {
  await open.core.close();
});

async function call<T = Record<string, unknown>>(method: string, path: string, body?: unknown) {
  const response = await open.app.request(`/api/v1${path}`, {
    ...(body === undefined ? {} : json(body)),
    method,
  });
  return { status: response.status, body: (await response.json()) as T };
}
const refund = (body: unknown) => call('POST', `/orders/${id}/refunds`, body);
const some = (quantity: number, more = {}) => [{ orderItemId: line, quantity, ...more }];
const left = async () => (await open.core.products.get(mug)).stockQuantity;
const mugLine = async () =>
  (await call<{ items: Line[] }>('GET', `/orders/${id}`)).body.items.find((i) => i.id === line);

describe('refunding single items', () => {
  it('works out what one of three comes to, and the last one gets what rounding left', async () => {
    expect((await open.core.orders.get(id)).total).toBe('29.0000');
    const plan = await call('POST', `/orders/${id}/refunds/calculate`, { lineItems: some(1) });
    expect(plan.body).toMatchObject({
      amountMinor: 9_6700,
      lines: [{ orderItemId: line, quantity: 1, totalMinor: 9_6700, taxMinor: 0 }],
    });
    expect((await call<unknown[]>('GET', `/orders/${id}/refunds`)).body).toEqual([]);

    const amounts: unknown[] = [];
    for (let n = 0; n < 3; n++) amounts.push((await refund({ lineItems: some(1) })).body.amount);
    expect(amounts).toEqual(['9.6700', '9.6700', '9.6600']);
    expect((await open.core.orders.get(id)).status).toBe('refunded');
  });

  it('shows what went back of each line, and refuses more than is left of it', async () => {
    expect((await mugLine())?.refunded).toEqual({ quantity: 0, totalMinor: 0, taxMinor: 0 });
    await refund({ lineItems: some(2), reason: 'Too small' });
    expect((await mugLine())?.refunded).toMatchObject({ quantity: 2 });

    const message = async (body: unknown) => {
      const answer = await refund(body);
      expect(answer.status).toBe(400);
      return answer.body.message;
    };
    expect(await message({ lineItems: some(2) })).toBe('Only 1 of "Mug" can still be refunded.');
    expect(await message({ lineItems: [...some(1), ...some(1)] })).toBe(
      'Only 0 of "Mug" can still be refunded.',
    );
    expect(await message({ lineItems: some(1, { totalMinor: 20_0000 }) })).toMatch(/^From 0 to/);
    expect(await message({ lineItems: some(0) })).toBe(
      'Say how many of "Mug" to refund, or how much.',
    );
    expect(await message({ lineItems: [{ orderItemId: 999, quantity: 1 }] })).toMatch(
      /no line 999/,
    );
    expect(await message({ amount: '1', lineItems: some(1) })).toMatch(/add up to more/);
    expect(await message({ amount: 'ten' })).toMatch(/amount/);
    expect((await call<unknown[]>('GET', `/orders/${id}/refunds`)).body).toHaveLength(1);
  });

  it('puts back on the shelf what came back, and no more than that', async () => {
    expect(await left()).toBe(7);
    await refund({ lineItems: some(1), restock: true });
    expect(await left()).toBe(8);
    await refund({ lineItems: some(1) });
    expect(await left()).toBe(8);
    expect((await refund({ lineItems: some(100), restock: true })).status).toBe(400);
    expect(await left()).toBe(8);
    // Called off after that: the other two come back, and not the first one again.
    await open.core.orders.setStatus(id, 'cancelled');
    expect(await left()).toBe(10);
  });

  it('gives the last one back only once when two people press the button', async () => {
    await refund({ lineItems: some(2) });
    const both = await Promise.all([
      refund({ lineItems: some(1), restock: true }),
      refund({ lineItems: some(1), restock: true }),
    ]);
    expect(both.map(({ status }) => status).sort()).toEqual([201, 400]);
    expect(await left()).toBe(8);
  });
});

describe('what an item cost', () => {
  const report = async (path: string) => (await call<never>('GET', `/reports/${path}`)).body;

  it('is kept with the order when the price of the next ones changes', async () => {
    await call('PUT', `/products/${mug}`, { cost: '9' });
    expect((await mugLine())?.cost).toBe('4.0000');
    expect(await report('revenue')).toMatchObject({ costMinor: 12_0000, profitMinor: 17_0000 });
  });

  it('comes off when the item is back on the shelf, and not when it is lost', async () => {
    await refund({ lineItems: some(1), restock: true });
    // 29.00 - 9.67, less two mugs of 4.00
    expect(await report('revenue')).toMatchObject({
      numItemsSold: 2,
      netRevenueMinor: 19_3300,
      costMinor: 8_0000,
      profitMinor: 11_3300,
    });
    await refund({ lineItems: some(1) });
    expect(await report('products')).toMatchObject([
      { itemsSold: 1, netRevenueMinor: 9_6600, costMinor: 8_0000, profitMinor: 1_6600 },
    ]);
  });

  it('stays out of what the shopper gets to see', async () => {
    const { orderKey } = await open.core.orders.get(id);
    const answer = await open.raw.request(`/api/store/order-received/${id}?key=${orderKey}`);
    const { items } = (await answer.json()) as { items: object[] };
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) expect(item).not.toHaveProperty('cost');
  });
});
