import {
  createExecutionContext,
  evictDurableObject,
  runDurableObjectAlarm,
  waitOnExecutionContext,
} from 'cloudflare:test';
import { hmacSha256Hex } from 'spcnd-ecom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addProduct, failAtWrite, inside, newShop, send, shopper, stateOf } from './helpers.js';
import worker, { WEBHOOK_SECRET, internet } from './worker.js';

const login = { email: 'owner@example.com', password: 'owner-password' };

beforeEach(() => {
  internet.requests.length = 0;
  internet.status = 'succeeded';
});

describe('money and stock', () => {
  it.each(['cod', 'stripe'])('40 shoppers race for the last 5 items (%s)', async (method) => {
    const shop = newShop();
    const mug = await addProduct(shop, 5);
    const shoppers = await Promise.all(
      Array.from({ length: 40 }, () => shopper(shop, mug, method)),
    );
    const answers = await Promise.all(shoppers.map((checkOut) => checkOut()));

    expect(answers.filter((answer) => answer.status === 200)).toHaveLength(5);
    const refused = answers.filter((answer) => answer.status !== 200);
    expect(new Set(refused.map((answer) => answer.json().code))).toEqual(new Set(['out_of_stock']));
    expect(await stateOf(shop, mug)).toEqual({
      orders: Array(5).fill('processing'),
      stock: 0,
      sold: 5,
    });
    expect(internet.requests).toHaveLength(method === 'stripe' ? 5 : 0);
  });

  it('leaves no half order, whichever write of a checkout fails', async () => {
    const outcomes = new Set<string>();
    let failedAt = 0;
    for (let reached = true; reached; ) {
      failedAt++;
      const shop = newShop();
      const mug = await addProduct(shop, 5);
      const checkOut = await shopper(shop, mug, 'cod', 2);
      const failure = await failAtWrite(shop, failedAt);
      await checkOut();
      reached = failure.happened();
      const { orders, stock, sold } = await stateOf(shop, mug);
      outcomes.add(`${orders.join() || 'no order'}, ${stock} left, ${sold} sold`);
    }
    expect(failedAt).toBeGreaterThan(20);
    expect([...outcomes].sort()).toEqual([
      'no order, 5 left, 0 sold',
      'pending, 5 left, 0 sold',
      'processing, 3 left, 2 sold',
    ]);
  });

  it('counts a payment once, however often Stripe reports it', async () => {
    const shop = newShop();
    const mug = await addProduct(shop, 5);
    internet.status = 'requires_action';
    const { orderId, orderKey } = (await (await shopper(shop, mug, 'stripe', 2))()).json();
    expect(await stateOf(shop, mug)).toMatchObject({ orders: ['pending'], stock: 5 });

    const event = JSON.stringify({
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: `pi_${orderId}`,
          status: 'succeeded',
          amount: 2000,
          currency: 'usd',
          metadata: { order_id: orderId, order_key: orderKey },
        },
      },
    });
    const time = Math.floor(Date.now() / 1000);
    const signature = `t=${time},v1=${await hmacSha256Hex(WEBHOOK_SECRET, `${time}.${event}`)}`;
    const report = () =>
      send(shop, '/api/webhooks/stripe', event, { 'Stripe-Signature': signature });
    await Promise.all([report(), report(), report()]);
    await evictDurableObject(shop);
    expect((await report()).status).toBe(200);
    expect(await stateOf(shop, mug)).toEqual({ orders: ['processing'], stock: 3, sold: 2 });
  });

  it('takes an order with more lines than one query can carry', async () => {
    const shop = newShop();
    const lines = await inside(shop, async ({ core }) => {
      for (let i = 0; i < 30; i++) {
        const { id } = await core.products.create({ name: `Item ${i}`, regularPrice: '1.0000' });
        await core.cart.addToCart('big', { productId: id });
      }
      const cart = await core.cart.calculate('big');
      const { id } = await core.orders.createFromCart(cart, { billing: {} });
      await core.orders.setStatus(id, 'processing');
      return core.orders.getItems(id, ['line_item']);
    });
    expect(lines).toHaveLength(30);
  });
});

describe('the shop', () => {
  it('keeps everything while it sleeps, and seeds only once', async () => {
    const shop = newShop();
    const mug = await addProduct(shop, 5);
    await (await shopper(shop, mug, 'cod'))();
    await inside(shop, async ({ core }) => {
      const owner = await core.customers.findByEmail(login.email);
      await core.customers.update(owner?.id ?? 0, { email: 'new-owner@example.com' });
    });
    await evictDurableObject(shop);
    expect(await stateOf(shop, mug)).toEqual({ orders: ['processing'], stock: 4, sold: 1 });
    expect((await send(shop, '/api/v1/auth/login', login)).status).toBe(401);
  });

  it('gives a plugin its tables, once', async () => {
    const shop = newShop();
    const query = (sql: string) => inside(shop, ({ core }) => core.db.queryRaw(sql));
    await query("INSERT INTO acme_notes (note) VALUES ('Happy birthday')");
    await evictDurableObject(shop);
    expect(await query('SELECT note FROM acme_notes')).toEqual([{ note: 'Happy birthday' }]);
  });

  it('signs staff in, with a password hash Cloudflare can check', async () => {
    const shop = newShop();
    expect((await send(shop, '/api/v1/orders')).status).toBe(401);
    const wrong = { ...login, password: 'wrong' };
    expect((await send(shop, '/api/v1/auth/login', wrong)).status).toBe(401);
    const { token } = (await send(shop, '/api/v1/auth/login', login)).json();
    const orders = await send(shop, '/api/v1/orders', undefined, {
      Authorization: `Bearer ${token}`,
    });
    expect(orders.status).toBe(200);
    const stored = await inside(shop, ({ core }) => core.customers.findByEmail(login.email));
    expect(stored?.passwordHash).toMatch(/^scrypt\$16384\$8\$5\$/);
  });

  it('stops an address that keeps trying passwords, and nobody else', async () => {
    const shop = newShop();
    const attempt = async (address: string) => {
      const from = { 'x-forwarded-for': address };
      const wrong = { email: `${crypto.randomUUID()}@example.com`, password: 'wrong' };
      return (await send(shop, '/api/store/login', wrong, from)).status;
    };
    const statuses = [];
    for (let i = 0; i < 21; i++) statuses.push(await attempt('203.0.113.7'));
    expect(statuses).toEqual([...Array(20).fill(401), 429]);
    expect(await attempt('203.0.113.8')).toBe(401);
  });

  const webhook = { name: 'Ours', deliveryUrl: 'https://example.com/hook' };
  const delivered = () => internet.requests.map((request) => request.url);

  it('sends webhooks right after the response', async () => {
    const shop = newShop();
    const mug = await addProduct(shop, 5);
    await inside(shop, ({ core }) => core.webhooks.create({ ...webhook, topic: 'order.created' }));
    await (await shopper(shop, mug, 'cod'))();
    await expect.poll(delivered).toEqual(['https://example.com/hook']);
  });

  it('sends a webhook that was still waiting when the shop fell asleep', async () => {
    const shop = newShop();
    await inside(shop, ({ core }) =>
      core.webhooks.create({ ...webhook, topic: 'product.created' }),
    );
    await addProduct(shop, 5);
    await evictDurableObject(shop);
    expect(delivered()).toEqual([]);
    await send(shop, '/api/v1/products');
    await expect.poll(delivered).toEqual(['https://example.com/hook']);
  });

  it('signs people up for the email list, and sends the email right after the response', async () => {
    internet.mails.length = 0;
    const shop = newShop();
    const email = 'ada@example.com';
    const answer = await send(shop, '/api/store/marketing/signups', { email });
    expect(answer.status).toBe(200);
    await expect.poll(() => internet.mails.map((mail) => mail.to)).toEqual([email]);
    const link = /confirm\?t=[\w-]+/.exec(internet.mails[0]?.html ?? '')?.[0];
    await evictDurableObject(shop);
    expect((await send(shop, `/api/store/marketing/${link}`, {})).text).toContain('on the list');
    const people = await inside(shop, ({ core }) =>
      core.db.queryRaw('SELECT email, status FROM marketing_contacts'),
    );
    expect(people).toEqual([{ email, status: 'subscribed' }]);
  });

  it('has itself woken up to try an email again', async () => {
    internet.mails.length = 0;
    internet.refusedMails = 1;
    const shop = newShop();
    const start = Date.now();
    const alarm = async () =>
      ((await inside(shop, (_, { storage }) => storage.getAlarm())) ?? 0) - start;
    await send(shop, '/api/store/marketing/signups', { email: 'ada@example.com' });
    // The second try is two seconds later. Nobody visits meanwhile.
    await expect.poll(alarm).toBeGreaterThan(1000);
    expect(await alarm()).toBeLessThan(4000);
    const woken = async () => {
      await evictDurableObject(shop);
      await runDurableObjectAlarm(shop);
      return internet.mails;
    };
    await expect.poll(woken, { timeout: 5000, interval: 500 }).toHaveLength(1);
    expect(await runDurableObjectAlarm(shop)).toBe(false);
  });

  it('wakes up four hours later to remind a subscriber of their cart', async () => {
    internet.mails.length = 0;
    const shop = newShop();
    await inside(shop, async ({ core }) => {
      await core.settings.set('store_address', '12 Kettle Street');
      await core.settings.set('store_city', 'Portland');
      await core.settings.set('marketing', { confirm: false, welcome: false });
    });
    const mug = await addProduct(shop, 5);
    const email = 'ada@example.com';
    const { cookie } = await send(shop, '/api/store/marketing/signups', { email });
    const people = () =>
      inside(shop, ({ core }) => core.db.queryRaw('SELECT email FROM marketing_contacts'));
    await expect.poll(people).toEqual([{ email }]);
    await send(shop, '/api/store/cart/items', { productId: mug, quantity: 2 }, { cookie });
    const HOUR = 60 * 60 * 1000;
    const hoursLeft = async () => {
      const alarm = await inside(shop, (_, { storage }) => storage.getAlarm());
      return ((alarm ?? 0) - Date.now()) / HOUR;
    };
    await expect.poll(hoursLeft).toBeCloseTo(4);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 4 * HOUR });
    try {
      await evictDurableObject(shop);
      await runDurableObjectAlarm(shop);
      expect(internet.mails.map((mail) => mail.text)).toEqual([
        expect.stringContaining('2 × Mug, $20.00'),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs its scheduled jobs', async () => {
    expect(await newShop().runJobs()).toContain('sessions.cleanup');
  });
});

describe('the Worker in front', () => {
  it('serves the admin for its own pages and passes the real address on', async () => {
    const seen: Request[] = [];
    const answer = (name: string) => ({
      fetch: async (input: RequestInfo | URL) => {
        seen.push(new Request(input));
        return new Response(name);
      },
    });
    const env = {
      ASSETS: answer('admin'),
      SHOP: { idFromName: (name: string) => name, get: () => answer('shop') },
    } as never;
    const ctx = createExecutionContext();
    const ask = async (path: string, headers = {}) => {
      const request = new Request(`https://shop.test${path}`, { headers });
      return (await worker.fetch?.(request as never, env, ctx))?.text();
    };
    expect(await ask('/spcnd-admin/orders/12')).toBe('admin');
    const headers = { 'x-forwarded-for': '1.1.1.1', 'CF-Connecting-IP': '203.0.113.7' };
    expect(await ask('/api/v1/products', headers)).toBe('shop');
    await waitOnExecutionContext(ctx);
    expect(seen.map((request) => new URL(request.url).pathname)).toEqual([
      '/spcnd-admin/',
      '/api/v1/products',
    ]);
    expect(seen[1]?.headers.get('x-forwarded-for')).toBe('203.0.113.7');
  });
});
