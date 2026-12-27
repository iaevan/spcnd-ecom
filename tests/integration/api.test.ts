import { randomUUID } from 'node:crypto';
import {
  type DbConfig,
  REVIEWS_SERVICE,
  createSpcndApp,
  mysql,
  postgres,
  sqlite,
} from 'spcnd-ecom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * End-to-end REST tests: the whole stack from `createSpcndApp` (migrations,
 * every built-in plugin, auth) through `api.createHandler()`, exactly as a
 * Node server or Worker would call it. SQLite always runs; Postgres and MySQL
 * run when SPCND_TEST_PG_URL / SPCND_TEST_MYSQL_URL point at a server where the
 * user may create databases: every test makes one of its own and drops it.
 */

const SECRET = 'integration-secret-0123456789';
const BILLING = {
  firstName: 'Ada',
  lastName: 'Lovelace',
  address1: '1 Analytical Way',
  city: 'San Francisco',
  state: 'CA',
  postcode: '94103',
  country: 'US',
  email: 'ada@example.com',
  phone: '',
};

interface Dialect {
  name: string;
  open: (url: string) => DbConfig;
  url: string | undefined;
}

const dialects: Dialect[] = [
  { name: 'sqlite', open: sqlite, url: ':memory:' },
  { name: 'postgres', open: postgres, url: process.env.SPCND_TEST_PG_URL },
  { name: 'mysql', open: mysql, url: process.env.SPCND_TEST_MYSQL_URL },
];

async function freshDatabase({ name, open, url = '' }: Dialect) {
  if (name === 'sqlite') return { config: open(url), drop: async () => {} };
  const database = `spcnd_test_${randomUUID().replaceAll('-', '')}`;
  const server = await open(url).connect();
  await server.exec(`CREATE DATABASE ${database}`);
  const own = new URL(url);
  own.pathname = `/${database}`;
  return {
    config: open(own.href),
    async drop() {
      await server.exec(`DROP DATABASE ${database}`);
      await server.close();
    },
  };
}

type App = Awaited<ReturnType<typeof createSpcndApp>>;

for (const dialect of dialects) {
  describe.skipIf(!dialect.url)(`REST API on ${dialect.name}`, () => {
    let app: App | undefined;
    let database: Awaited<ReturnType<typeof freshDatabase>>;
    beforeEach(async () => {
      database = await freshDatabase(dialect);
    });
    afterEach(async () => {
      vi.useRealTimers();
      await app?.close();
      app = undefined;
      await database.drop();
    });

    async function boot() {
      app = await createSpcndApp({
        db: database.config,
        secret: SECRET,
        auth: { passwordIterations: 1000 },
        email: { send: async () => {} },
        api: { secureCookies: false },
      });
      const handler = app.api.createHandler();
      const call = (path: string, init: RequestInit = {}) =>
        handler(new Request(`http://shop.test${path}`, init));
      await app.auth.register({
        email: 'admin@example.com',
        password: 'admin-password',
        role: 'admin',
      });
      const login = await call(
        '/api/v1/auth/login',
        post({ email: 'admin@example.com', password: 'admin-password' }),
      );
      expect(login.status).toBe(200);
      const { token } = (await login.json()) as { token: string };
      const admin = (path: string, init: RequestInit = {}) => {
        const headers = new Headers(init.headers);
        headers.set('Authorization', `Bearer ${token}`);
        return call(path, { ...init, headers });
      };
      /** The same, for JSON both ways. */
      const api = async (method: string, path: string, body?: unknown) => {
        const response = await admin(path, {
          ...(body === undefined ? {} : post(body)),
          method,
        });
        return { status: response.status, body: (await response.json()) as any };
      };
      return { app, call, admin, api };
    }

    it('rejects anonymous admin calls and serves public catalog reads', async () => {
      const { call, admin } = await boot();
      expect((await call('/api/v1/orders')).status).toBe(401);
      expect((await call('/api/v3/products')).status).toBe(401);
      expect((await call('/api/v1/products', post({ name: 'x' }))).status).toBe(401);
      await admin('/api/v1/products', post({ name: 'Public', regularPrice: '5.0000' }));
      const list = await call('/api/v1/products');
      expect(list.status).toBe(200);
      expect(((await list.json()) as unknown[]).length).toBe(1);
    });

    it('v1: categories, products, coupons and customers CRUD', async () => {
      const { admin } = await boot();
      const cat = await admin('/api/v1/products-categories', post({ name: 'Hats' }));
      expect(cat.status).toBe(201);
      const category = (await cat.json()) as { id: number; slug: string };
      expect(category.slug).toBe('hats');

      const created = await admin(
        '/api/v1/products',
        post({ name: 'Fedora', regularPrice: '25.0000', sku: 'HAT-1', categoryIds: [category.id] }),
      );
      expect(created.status).toBe(201);
      const product = (await created.json()) as { id: number };

      const updated = await admin(`/api/v1/products/${product.id}`, put({ salePrice: '20.0000' }));
      expect(updated.status).toBe(200);
      expect(((await updated.json()) as { price: string }).price).toBe('20.0000');

      const coupon = await admin(
        '/api/v1/coupons',
        post({ code: 'SPRING', discountType: 'percent', amount: '10' }),
      );
      expect(coupon.status).toBe(201);
      expect(((await coupon.json()) as { code: string }).code).toBe('spring');

      const customer = await admin(
        '/api/v1/customers',
        post({ email: 'buyer@example.com', firstName: 'Bea', password: 'buyer-password' }),
      );
      expect(customer.status).toBe(201);
      const body = (await customer.json()) as Record<string, unknown>;
      expect(body.email).toBe('buyer@example.com');
      expect(JSON.stringify(body)).not.toContain('passwordHash');

      expect(
        (await admin(`/api/v1/products/${product.id}?force=true`, { method: 'DELETE' })).status,
      ).toBe(200);
      expect((await admin(`/api/v1/products/${product.id}`)).status).toBe(404);
    });

    it('sells one variation of a product with options, and counts its stock', async () => {
      const { call, admin } = await boot();
      const created = await admin(
        '/api/v1/products',
        post({
          name: 'Tee',
          regularPrice: '20.0000',
          options: [
            { name: 'Colour', values: ['Black', 'White'] },
            { name: 'Size', values: ['S', 'L'] },
          ],
        }),
      );
      expect(created.status).toBe(201);
      const { id } = (await created.json()) as { id: number };
      const wanted = { Colour: 'Black', Size: 'L' };
      const change = await admin(
        `/api/v1/products/${id}`,
        put({
          name: 'Nebula Tee',
          variations: [
            {
              attributes: wanted,
              regularPrice: '24.0000',
              sku: 'TEE-B-L',
              manageStock: 'yes',
              stockQuantity: 1,
            },
          ],
        }),
      );
      expect(await change.json()).toMatchObject({ type: 'variable', price: '20.0000' });

      type Choice = { id: number; attributes: object; price: string; available: boolean };
      const large = async () => {
        const response = await call(`/api/v1/products/${id}/choices`);
        const { variations } = (await response.json()) as { variations: Choice[] };
        expect(variations).toHaveLength(4);
        return variations[1] as Choice;
      };
      const choice = await large();
      expect(choice).toMatchObject({ attributes: wanted, price: '24.0000', available: true });

      const add = await call(
        '/api/store/cart/items',
        post({ productId: id, variationId: choice.id }),
      );
      expect(add.status).toBe(201);
      const checkout = await call('/api/store/checkout', {
        ...post({ billing: BILLING, paymentMethod: 'cod' }),
        headers: {
          'Content-Type': 'application/json',
          Cookie: add.headers.get('Set-Cookie')?.split(';')[0] ?? '',
        },
      });
      const { orderId } = (await checkout.json()) as { orderId: number };
      expect(await (await admin(`/api/v1/orders/${orderId}`)).json()).toMatchObject({
        total: '24.0000',
        items: [{ name: 'Nebula Tee (Colour: Black, Size: L)', variationId: choice.id }],
      });
      expect((await large()).available).toBe(false);
      const list = (await (await call('/api/v1/products')).json()) as object[];
      expect(list).toMatchObject([{ price: '20.0000', stockStatus: 'instock' }]);
    });

    it('saves everything about a product at once, and gives it back', async () => {
      const { app, api } = await boot();
      const made = await api('POST', '/api/v1/products-categories', { name: 'Apparel' });
      const tops = await api('POST', '/api/v1/products-categories', {
        name: 'Tops',
        parentId: made.body.id,
      });
      const cap = await api('POST', '/api/v1/products', { name: 'Cap', regularPrice: '12' });
      const fields = {
        name: 'Tee',
        regularPrice: '25',
        weight: 0.22,
        tagNames: ['Winter', 'winter', 'New in'],
        categoryIds: [made.body.id, tops.body.id],
        crosssellIds: [cap.body.id],
        seoTitle: 'Heavy tee',
        extraFields: [{ name: 'Care', value: 'Wash cold' }],
        cost: '9.75',
        brandName: 'Aarong',
        originCountry: 'BD',
        customsCode: '6109.10',
        status: 'draft',
        publishAt: new Date(Date.now() + 60_000).toISOString(),
      };
      const { status, body: tee } = await api('POST', '/api/v1/products', fields);
      expect(status, JSON.stringify(tee)).toBe(201);
      const wanted = {
        weight: 0.22,
        tags: [{ name: 'Winter' }, { name: 'New in' }],
        categories: [{ name: 'Apparel' }, { name: 'Tops' }],
        crosssellIds: [cap.body.id],
        seoTitle: 'Heavy tee',
        extraFields: fields.extraFields,
        cost: '9.7500',
        brand: { name: 'Aarong', slug: 'aarong' },
        originCountry: 'BD',
        customsCode: '6109.10',
      };
      expect(tee).toMatchObject({ ...wanted, publishAt: fields.publishAt });

      const refused = await api('PUT', `/api/v1/products/${tee.id}`, { tagIds: [999] });
      expect(refused).toMatchObject({ status: 400, body: { field: 'tagIds' } });
      const cleared = await api('PUT', `/api/v1/products/${tee.id}`, { extraFields: [] });
      expect(cleared.body).toMatchObject({ ...wanted, extraFields: [] });

      const statusNow = async () => {
        await app.core.jobs.run('products.go-live');
        return (await api('GET', `/api/v1/products/${tee.id}`)).body.status;
      };
      expect(await statusNow()).toBe('draft');
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 });
      expect(await statusNow()).toBe('publish');
      vi.useRealTimers();

      await api('DELETE', `/api/v1/products-categories/${made.body.id}`);
      expect((await api('GET', '/api/v1/products-categories')).body).toMatchObject([
        { name: 'Tops', parentId: null, count: 1 },
      ]);
      expect((await api('GET', '/api/v1/products-tags')).body).toMatchObject([
        { name: 'New in', count: 1 },
        { name: 'Winter', count: 1 },
      ]);
    });

    it('moderates a review, and the rating follows', async () => {
      const { app, api } = await boot();
      const { body: tee } = await api('POST', '/api/v1/products', { name: 'Tee' });
      const reviews = app.core.container.resolve(REVIEWS_SERVICE);
      const say = (rating: number) =>
        reviews.create({
          productId: tee.id,
          rating,
          content: 'Hm',
          authorName: 'Ada',
          authorEmail: 'ada@example.com',
        });
      await say(5);
      const id = await say(2);
      const rating = async () =>
        (await api('GET', `/api/v1/products/${tee.id}`)).body.averageRating;
      expect(await rating()).toBe(3.5);
      await api('PUT', `/api/v1/products-reviews/${id}`, { status: 'spam' });
      expect(await rating()).toBe(5);
      const spam = await api('GET', `/api/v1/products-reviews?status=spam&product=${tee.id}`);
      expect(spam.body).toMatchObject([{ id, rating: 2 }]);
      expect((await api('DELETE', `/api/v1/products-reviews/${id}`)).status).toBe(200);
    });

    it('storefront checkout → admin completes → partial refund', async () => {
      const { app, call, admin } = await boot();
      const product = await app.core.products.create({
        name: 'Tee',
        regularPrice: '20.0000',
      } as never);
      const add = await call('/api/store/cart/items', post({ productId: product.id, quantity: 2 }));
      expect(add.status).toBe(201);
      const cookie = add.headers.get('Set-Cookie')?.split(';')[0] ?? '';
      expect(cookie).toMatch(/^spcnd_session=/);

      const checkout = await call('/api/store/checkout', {
        ...post({ billing: BILLING, paymentMethod: 'cod' }),
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
      });
      expect(checkout.status).toBe(200);
      const placed = (await checkout.json()) as { result: string; orderId: number };
      expect(placed.result).toBe('success');

      const order = (await (await admin(`/api/v1/orders/${placed.orderId}`)).json()) as {
        status: string;
        total: string;
      };
      expect(order.status).toBe('processing');
      expect(order.total).toBe('40.0000');

      const done = await admin(
        `/api/v1/orders/${placed.orderId}/status`,
        put({ status: 'completed' }),
      );
      expect(((await done.json()) as { status: string }).status).toBe('completed');

      const refund = await admin(
        `/api/v1/orders/${placed.orderId}/refunds`,
        post({ amount: '5.0000', reason: 'Late' }),
      );
      expect(refund.status).toBe(201);
      const after = (await (await admin(`/api/v1/orders/${placed.orderId}`)).json()) as {
        status: string;
      };
      expect(after.status).toBe('completed');

      // Cart was emptied by checkout.
      const cart = (await (
        await call('/api/store/cart', { headers: { Cookie: cookie } })
      ).json()) as {
        items: unknown[];
      };
      expect(cart.items).toHaveLength(0);
    });

    it('storefront: one of three shoppers checking out at once gets the last item', async () => {
      const { app, call } = await boot();
      const product = await app.core.products.create({
        name: 'Last one',
        regularPrice: '20.0000',
        manageStock: true,
        stockQuantity: 1,
      } as never);
      const shopper = async () => {
        const add = await call('/api/store/cart/items', post({ productId: product.id }));
        const cookie = add.headers.get('Set-Cookie')?.split(';')[0] ?? '';
        return () =>
          call('/api/store/checkout', {
            ...post({ billing: BILLING, paymentMethod: 'cod' }),
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
          });
      };
      const checkouts = [await shopper(), await shopper(), await shopper()];
      const responses = await Promise.all(checkouts.map((checkout) => checkout()));
      expect(responses.map((r) => r.status).sort()).toEqual([200, 400, 400]);
      const refused = responses.find((r) => r.status === 400);
      expect(((await refused?.json()) as { code: string }).code).toBe('out_of_stock');
      expect((await app.core.products.get(product.id)).stockQuantity).toBe(0);
    });

    it('takes 30 orders at the same moment', async () => {
      const { app, call } = await boot();
      const product = await app.core.products.create({
        name: 'Poster',
        regularPrice: '20.0000',
        manageStock: true,
        stockQuantity: 100,
      });
      await app.core.coupons.create({ code: 'launch', discountType: 'percent', amount: '10' });
      const shopper = async () => {
        const add = await call('/api/store/cart/items', post({ productId: product.id }));
        const cookie = add.headers.get('Set-Cookie')?.split(';')[0] ?? '';
        const send = (path: string, body: unknown) =>
          call(path, {
            ...post(body),
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
          });
        expect((await send('/api/store/cart/coupons', { code: 'launch' })).status).toBe(201);
        return () => send('/api/store/checkout', { billing: BILLING, paymentMethod: 'cod' });
      };
      const checkouts: (() => Promise<Response>)[] = [];
      for (let i = 0; i < 30; i++) checkouts.push(await shopper());

      const responses = await Promise.all(checkouts.map((checkout) => checkout()));
      expect(responses.map((r) => r.status)).toEqual(Array(30).fill(200));
      expect((await app.core.products.get(product.id)).stockQuantity).toBe(70);
      expect((await app.core.coupons.findByCode('launch'))?.usageCount).toBe(30);
    }, 20_000);

    it('gives a coupon use back when its order is cancelled', async () => {
      const { app } = await boot();
      const { cart, checkout, coupons, orders, products } = app.core;
      const product = await products.create({ name: 'Poster', regularPrice: '20.0000' });
      await coupons.create({ code: 'launch', discountType: 'percent', amount: '10' });
      await cart.addToCart('shopper', { productId: product.id });
      await cart.applyCoupon('shopper', 'launch');
      const { orderId } = await checkout.processCheckout('shopper', {
        billing: BILLING,
        paymentMethod: 'cod',
      });
      expect((await coupons.findByCode('launch'))?.usageCount).toBe(1);
      await orders.setStatus(orderId, 'cancelled');
      expect((await coupons.findByCode('launch'))?.usageCount).toBe(0);
    });

    it('undoes everything done inside a failed transaction, whoever did it', async () => {
      const { app } = await boot();
      const db = app.core.db;
      const failed = db.transaction(async () => {
        await app.core.products.create({ name: 'Ghost', regularPrice: '1.0000' });
        await db.queryRaw("UPDATE products SET name = 'Phantom'");
        throw new Error('undo me');
      });
      await expect(failed).rejects.toThrow('undo me');
      expect(await db.drizzle.select().from(db.schema.products)).toEqual([]);
    });

    it('seeds products with their pictures', async () => {
      app = await createSpcndApp({
        db: database.config,
        secret: SECRET,
        email: { send: async () => {} },
        seed: {
          products: [
            {
              name: 'Mug',
              slug: 'mug',
              regularPrice: '9.0000',
              images: [{ url: 'https://img.example.com/mug.jpg', alt: 'A mug' }],
            },
          ],
        },
      });
      const { items } = await app.core.products.list();
      expect(items[0]?.imageId).toBeGreaterThan(0);
    });

    it('v3: WooCommerce shapes over an API key with Basic auth', async () => {
      const { app, call } = await boot();
      const owner = await app.core.customers.findByEmail('admin@example.com');
      const key = await app.auth.createApiKey(owner!.id, { permissions: 'read_write' });
      const basic = `Basic ${btoa(`${key.consumerKey}:${key.consumerSecret}`)}`;
      const v3 = (path: string, init: RequestInit = {}) =>
        app.api.createHandler()(
          new Request(`https://shop.test${path}`, {
            ...init,
            headers: { ...(init.headers as Record<string, string>), Authorization: basic },
          }),
        );

      const created = await v3('/api/v3/products', post({ name: 'Cap', regular_price: '12.50' }));
      expect(created.status).toBe(201);
      const wc = (await created.json()) as Record<string, unknown>;
      expect(wc).toMatchObject({
        name: 'Cap',
        regular_price: '12.50',
        price: '12.50',
        type: 'simple',
      });

      const list = await v3('/api/v3/products?per_page=1');
      expect(list.headers.get('X-WP-Total')).toBe('1');

      const order = await v3(
        '/api/v3/orders',
        post({
          billing: { first_name: 'Ada', email: 'ada@example.com', country: 'US' },
          line_items: [{ product_id: wc.id, quantity: 2 }],
        }),
      );
      expect(order.status).toBe(201);
      const wcOrder = (await order.json()) as { line_items: { quantity: number }[]; total: string };
      expect(wcOrder.line_items[0]?.quantity).toBe(2);
      expect(wcOrder.total).toBe('25.00');

      const readOnly = await app.auth.createApiKey(owner!.id, { permissions: 'read' });
      const denied = await app.api.createHandler()(
        new Request('https://shop.test/api/v3/products', {
          ...post({ name: 'Nope' }),
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Basic ${btoa(`${readOnly.consumerKey}:${readOnly.consumerSecret}`)}`,
          },
        }),
      );
      expect(denied.status).toBe(401);
      // Keys in the query string are only accepted over HTTPS (WC rule).
      const query = `consumer_key=${key.consumerKey}&consumer_secret=${key.consumerSecret}`;
      expect((await call(`/api/v3/products?${query}`)).status).toBe(401);
      expect(
        (await app.api.createHandler()(new Request(`https://shop.test/api/v3/products?${query}`)))
          .status,
      ).toBe(200);
    });

    it('webhooks: creating one hides the secret afterwards and queues deliveries', async () => {
      const { app, admin } = await boot();
      const created = await admin(
        '/api/v1/webhooks',
        post({
          name: 'Orders',
          topic: 'order.created',
          deliveryUrl: 'https://hooks.example.com/in',
        }),
      );
      expect(created.status).toBe(201);
      const hook = (await created.json()) as { id: number; secret?: string };
      expect(hook.secret).toBeTruthy();
      const again = (await (await admin(`/api/v1/webhooks/${hook.id}`)).json()) as {
        secret?: string;
      };
      expect(again.secret).toBeUndefined();

      const product = await app.core.products.create({
        name: 'Hook',
        regularPrice: '1.0000',
      } as never);
      await app.core.cart.addToCart('wh', { productId: product.id });
      await app.core.checkout.processCheckout('wh', { billing: BILLING, paymentMethod: 'cod' });
      const queued = await app.core.jobs.pending?.('webhooks.deliver');
      if (queued !== undefined) expect(queued).toBeGreaterThan(0);
    });
  });
}

function post(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}
function put(body: unknown): RequestInit {
  return {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}
