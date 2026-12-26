import { afterEach, describe, expect, it } from 'vitest';
import { type SpcndApp, createSpcndApp, sqlite } from '../src/index.js';

/** What a shopper sees before paying, and that it's what they are charged. */

const ADDRESS = {
  firstName: 'Ada',
  lastName: 'Lovelace',
  address1: '1 Analytical Way',
  city: 'San Francisco',
  state: 'CA',
  postcode: '94103',
  country: 'US',
  email: 'ada@example.com',
};
const US_ZONE = {
  name: 'United States',
  locations: [{ type: 'country', code: 'US' }],
  methods: [
    { methodId: 'flat_rate', settings: { title: 'Standard', cost: '5' } },
    { methodId: 'flat_rate', settings: { title: 'Express', cost: '20' } },
  ],
};

interface Preview {
  totals: { shippingTotalMinor: number; totalTaxMinor: number; totalMinor: number };
  shippingRates: { rateId: string; label: string; costMinor: number }[];
  shippingRateId: string | null;
  shippingProblem: string | null;
}

let app: SpcndApp | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** A shop with one mug in the cart, and a browser that keeps its cookie. */
async function shopWithMug(shippingZones: object[]) {
  app = await createSpcndApp({
    db: sqlite(':memory:'),
    secret: 'checkout-test-secret-0123456789',
    seed: {
      settings: { boolean: { calc_taxes: true } },
      products: [{ name: 'Mug', slug: 'mug', regularPrice: '40.0000' }],
      taxRates: [{ country: 'US', state: 'CA', name: 'CA', rate: '10.0000', shipping: false }],
      shippingZones,
    } as never,
    email: { send: async () => {} },
    api: { secureCookies: false },
  });
  const handler = app.api.createHandler();
  let cookie = '';
  const post = async (path: string, body: object) => {
    const response = await handler(
      new Request(`http://shop.test/api/store${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify(body),
      }),
    );
    cookie = response.headers.get('Set-Cookie')?.split(';')[0] ?? cookie;
    return { status: response.status, body: await response.json() };
  };
  const { orders, products } = app.core;
  await post('/cart/items', { productId: (await products.getBySlug('mug'))?.id });
  return {
    app,
    preview: async (data: object) => {
      const { status, body } = await post('/checkout/preview', data);
      expect(status).toBe(200);
      return body as Preview;
    },
    placeOrder: (data: object) => post('/checkout', { paymentMethod: 'cod', ...data }),
    orderCount: async () => (await orders.list({})).total,
    order: (id: number) => orders.get(id),
  };
}

describe('the checkout total', () => {
  it('shows the ways to ship, the tax and the total for an address', async () => {
    const { preview } = await shopWithMug([US_ZONE]);
    const shown = await preview({ billing: { country: 'US', state: 'CA', postcode: '94103' } });
    expect(shown.shippingRates).toMatchObject([
      { label: 'Standard', costMinor: 50_000 },
      { label: 'Express', costMinor: 200_000 },
    ]);
    expect(shown.shippingRateId).toBe(shown.shippingRates[0]?.rateId);
    expect(shown.totals).toMatchObject({
      shippingTotalMinor: 50_000,
      totalTaxMinor: 40_000,
      totalMinor: 490_000,
    });
    expect(shown.shippingProblem).toBeNull();
  });

  it('is what the order costs, with the way to ship that was chosen', async () => {
    const { preview, placeOrder, order } = await shopWithMug([US_ZONE]);
    const billing = { ...ADDRESS, state: 'California' };
    const first = await preview({ billing });
    const shippingRateId = first.shippingRates[1]?.rateId;
    const shown = await preview({ billing, shippingRateId });
    expect(shown.shippingRateId).toBe(shippingRateId);

    const { totalMinor } = shown.totals;
    const placed = await placeOrder({ billing, shippingRateId, totalMinor });
    expect(placed.status).toBe(200);
    const paid = await order(placed.body.orderId);
    expect(paid).toMatchObject({ total: '64.0000', shippingTotal: '20.0000', totalTax: '4.0000' });
    expect(totalMinor).toBe(640_000);
  });

  it('is never raised behind the shopper’s back', async () => {
    const { app, preview, placeOrder, orderCount } = await shopWithMug([US_ZONE]);
    const { totals } = await preview({ billing: ADDRESS });
    const mug = await app.core.products.getBySlug('mug');
    await app.core.products.update(mug?.id ?? 0, { regularPrice: '45.0000' });
    const refused = await placeOrder({ billing: ADDRESS, totalMinor: totals.totalMinor });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toContain('total has changed');
    expect(await orderCount()).toBe(0);
  });
});

describe('an address the shop does not ship to', () => {
  const abroad = { ...ADDRESS, country: 'DE', state: '', postcode: '10115', city: 'Berlin' };

  it('is refused, and the shopper hears it before paying', async () => {
    const { preview, placeOrder, orderCount } = await shopWithMug([US_ZONE]);
    const shown = await preview({ billing: abroad });
    expect(shown.shippingRates).toEqual([]);
    expect(shown.shippingProblem).toContain('no way to ship');
    const refused = await placeOrder({ billing: abroad });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toBe(shown.shippingProblem);
    expect(await orderCount()).toBe(0);
  });

  it('is fine in a shop that has not set up shipping', async () => {
    const { preview, placeOrder } = await shopWithMug([]);
    expect((await preview({ billing: abroad })).shippingProblem).toBeNull();
    expect((await placeOrder({ billing: abroad })).status).toBe(200);
  });

  it('cannot be reached with a way to ship that belongs to another', async () => {
    const { preview, placeOrder, orderCount } = await shopWithMug([
      US_ZONE,
      { name: 'World', methods: [{ methodId: 'flat_rate', settings: { cost: '30' } }] },
    ]);
    const { shippingRates } = await preview({ billing: ADDRESS });
    const shippingRateId = shippingRates[0]?.rateId;
    const refused = await placeOrder({ billing: abroad, shippingRateId });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toContain('choose how to ship');
    expect(await orderCount()).toBe(0);
  });
});
