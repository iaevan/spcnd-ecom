import { env, runInDurableObject } from 'cloudflare:test';
import type { SpcndApp } from 'spcnd-ecom';
import type { Shop } from './worker.js';

type Stub = DurableObjectStub<Shop>;

const BILLING = {
  firstName: 'Ada',
  lastName: 'Lovelace',
  address1: '1 Analytical Way',
  city: 'San Francisco',
  state: 'CA',
  postcode: '94103',
  country: 'US',
  email: 'ada@example.com',
};

/** A new, empty shop with a database of its own. */
export function newShop(): Stub {
  const { SHOP } = env as unknown as { SHOP: DurableObjectNamespace<Shop> };
  return SHOP.get(SHOP.newUniqueId());
}

export function inside<T>(
  shop: Stub,
  fn: (app: SpcndApp, state: DurableObjectState) => Promise<T>,
): Promise<T> {
  return runInDurableObject(shop, (instance, state) => fn(instance.app, state));
}

export async function send(shop: Stub, path: string, body?: unknown, headers = {}) {
  const response = await shop.fetch(`https://shop.test${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    cookie: response.headers.get('Set-Cookie')?.split(';')[0] ?? '',
    text,
    json: () => JSON.parse(text),
  };
}

export const addProduct = (shop: Stub, stockQuantity: number) =>
  inside(shop, async ({ core }) => {
    const { id } = await core.products.create({
      name: 'Mug',
      regularPrice: '10.0000',
      manageStock: true,
      stockQuantity,
    });
    return id;
  });

/** A shopper with a full cart; call the result to check out. */
export async function shopper(shop: Stub, productId: number, paymentMethod: string, quantity = 1) {
  const { cookie } = await send(shop, '/api/store/cart/items', { productId, quantity });
  return () => send(shop, '/api/store/checkout', { billing: BILLING, paymentMethod }, { cookie });
}

export const stateOf = (shop: Stub, productId: number) =>
  inside(shop, async ({ core }) => {
    const product = await core.products.get(productId);
    const { items } = await core.orders.list({ perPage: 100 });
    return {
      orders: items.map((order) => order.status),
      stock: product.stockQuantity,
      sold: product.totalSales,
    };
  });

/** Makes the shop's nth write from now on fail. */
export async function failAtWrite(shop: Stub, nth: number) {
  let writes = 0;
  await inside(shop, async ({ core }) => {
    const db = core.db as unknown as { run(text: string, params: unknown[]): unknown };
    const run = db.run.bind(db);
    db.run = (text, params) => {
      if (/^(insert|update|delete)/i.test(text) && ++writes === nth)
        throw new Error('disk trouble');
      return run(text, params);
    };
  });
  return { happened: () => writes >= nth };
}
