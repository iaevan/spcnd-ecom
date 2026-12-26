import AnalyticsPlugin from '@spacendigital/analytics';
import { AUTH_SERVICE, createAuthPlugin } from '@spacendigital/auth';
import { createSpcndCore } from '@spacendigital/core';
import { migrate, sqlite } from '@spacendigital/db';
import { StripeGateway, createPaymentsPlugin } from '@spacendigital/payments';
import type { SpcndPlugin } from '@spacendigital/plugin-system';
import { describe, expect, it } from 'vitest';
import { createApi } from '../src/index.js';

const SECRET = 'api-test-secret-0123456789';

/**
 * App with auth wired; `app.request` sends an admin bearer token, `raw` sends
 * nothing (storefront / public calls).
 */
async function createApp(plugins: SpcndPlugin[] = []) {
  const db = await sqlite(':memory:').connect();
  await migrate(db);
  const core = await createSpcndCore({
    db,
    plugins: [AnalyticsPlugin, createAuthPlugin({ passwordIterations: 1000 }), ...plugins],
  });
  const raw = createApi(core, { secret: SECRET, secureCookies: false });
  const auth = core.container.resolve(AUTH_SERVICE);
  await auth.register({ email: 'admin@example.com', password: 'admin-password', role: 'admin' });
  const { token } = await auth.login('admin@example.com', 'admin-password');
  const app = {
    request(path: string, init: RequestInit = {}) {
      const headers = new Headers(init.headers);
      if (!headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
      return raw.request(path, { ...init, headers });
    },
  };
  return { core, app, raw, auth };
}

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const BILLING = {
  firstName: 'Ada',
  lastName: 'Lovelace',
  address1: '1 Way',
  city: 'SF',
  state: 'CA',
  postcode: '94103',
  country: 'US',
  email: 'ada@example.com',
  phone: '',
};

function cookieOf(res: Response): string {
  return res.headers.get('Set-Cookie')?.split(';')[0] ?? '';
}

describe('api', () => {
  it('health + v1 product CRUD with pagination headers', async () => {
    const { core, app } = await createApp();
    expect((await app.request('/api/health')).status).toBe(200);

    const created = await app.request(
      '/api/v1/products',
      json({ name: 'Widget', regularPrice: '19.9900', sku: 'W-1' }),
    );
    expect(created.status).toBe(201);
    const product = (await created.json()) as { id: number; price: string };
    expect(product.price).toBe('19.9900');

    const list = await app.request('/api/v1/products?per_page=5');
    expect(list.status).toBe(200);
    expect(list.headers.get('X-WP-Total')).toBe('1');
    expect(list.headers.get('X-WP-TotalPages')).toBe('1');

    const missing = await app.request('/api/v1/products/9999');
    expect(missing.status).toBe(404);
    await core.close();
  });

  it('v3 serves WC shapes and batch updates', async () => {
    const { core, app } = await createApp();
    await core.products.create({ name: 'Fedora', regularPrice: '25.0000', salePrice: '19.9900' });

    const list = await app.request('/api/v3/products');
    expect(list.headers.get('X-WP-Total')).toBe('1');
    const [wc] = (await list.json()) as Record<string, unknown>[];
    expect(wc).toMatchObject({
      name: 'Fedora',
      price: '19.99',
      regular_price: '25.00',
      on_sale: true,
      dimensions: { length: '', width: '', height: '' },
    });

    const batch = await app.request(
      '/api/v3/products/batch',
      json({
        create: [{ name: 'Batched', regular_price: '5.00' }],
        update: [{ id: wc.id, regular_price: '30.00', sale_price: '' }],
      }),
    );
    const result = (await batch.json()) as {
      create: Record<string, unknown>[];
      update: Record<string, unknown>[];
    };
    expect(result.create[0]).toMatchObject({ name: 'Batched', price: '5.00' });
    expect(result.update[0]).toMatchObject({ regular_price: '30.00', on_sale: false });
    await core.close();
  });

  it('storefront: cookie cart → coupon → checkout → order received', async () => {
    const { core, app } = await createApp();
    const product = await core.products.create({ name: 'Cart item', regularPrice: '10.0000' });
    await core.coupons.create({ code: 'ten', discountType: 'percent', amount: '10.0000' });

    const add = await app.request(
      '/api/store/cart/items',
      json({ productId: product.id, quantity: 3 }),
    );
    expect(add.status).toBe(201);
    const cookie = cookieOf(add);
    expect(cookie).toMatch(/^spcnd_session=/);

    const withCoupon = await app.request('/api/store/cart/coupons', {
      ...json({ code: 'ten' }),
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
    });
    const cart = (await withCoupon.json()) as { totals: { totalMinor: number } };
    expect(cart.totals.totalMinor).toBe(270000);

    const checkout = await app.request('/api/store/checkout', {
      ...json({ billing: BILLING, paymentMethod: 'cod' }),
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
    });
    expect(checkout.status).toBe(200);
    const placed = (await checkout.json()) as { orderId: number; orderKey: string };
    expect(placed.orderKey).toMatch(/^wc_order_/);

    const received = await app.request(
      `/api/store/order-received/${placed.orderId}?key=${placed.orderKey}`,
    );
    expect(received.status).toBe(200);
    const wrongKey = await app.request(`/api/store/order-received/${placed.orderId}?key=nope`);
    expect(wrongKey.status).toBe(403);

    // The cart cookie was consumed by checkout.
    const after = await app.request('/api/store/cart', { headers: { Cookie: cookie } });
    const emptied = (await after.json()) as { items: unknown[] };
    expect(emptied.items).toHaveLength(0);
    await core.close();
  });

  describe('v1 refunds through the gateway', () => {
    /**
     * Stripe, as far as refunds go. A repeated idempotency key gets the first
     * answer again and moves no money. `next` says how the next refund goes.
     */
    function standInStripe() {
      const paidOut: { id: string; amount: string; metadata: Record<string, string> }[] = [];
      const answers = new Map<string, { asked: string; status: number; body: unknown }>();
      const running = new Set<string>();
      const stripe = {
        paidOut,
        next: 'answer' as
          | 'answer'
          | 'lose the reply'
          | 'refuse'
          | 'refuse and lose the reply'
          | 'too many requests',
        forgetKeys: () => answers.clear(),
        fetch: (async (_url: string, init: RequestInit = {}) => {
          if (stripe.next === 'too many requests') {
            stripe.next = 'answer';
            return Response.json({ error: { message: 'Slow down' } }, { status: 429 });
          }
          if (init.method === 'GET') return Response.json({ data: paidOut });
          const asked = String(init.body);
          const params = new URLSearchParams(asked);
          const key = new Headers(init.headers).get('Idempotency-Key') ?? '';
          if (running.has(key)) return Response.json({ error: {} }, { status: 409 });
          if (answers.has(key) && answers.get(key)?.asked !== asked) {
            const error = { message: 'Same key, different parameters' };
            return Response.json({ error }, { status: 400 });
          }
          if (!answers.has(key)) {
            running.add(key);
            await new Promise((resolve) => setTimeout(resolve, 5));
            running.delete(key);
            const id = `re_${paidOut.length + 1}`;
            const refused = stripe.next.startsWith('refuse');
            answers.set(
              key,
              refused
                ? { asked, status: 400, body: { error: { message: 'Insufficient funds' } } }
                : { asked, status: 200, body: { id, status: 'succeeded' } },
            );
            if (!refused) {
              const refundKey = params.get('metadata[refund_key]') ?? '';
              const metadata = { refund_key: refundKey };
              paidOut.push({ id, amount: params.get('amount') ?? '', metadata });
            }
          }
          const how = stripe.next;
          stripe.next = 'answer';
          if (how.endsWith('lose the reply')) throw new TypeError('socket hang up');
          const answer = answers.get(key);
          return Response.json(answer?.body, { status: answer?.status });
        }) as unknown as typeof fetch,
      };
      return stripe;
    }

    /** A 40.00 order paid with the stand-in Stripe. */
    async function paidWithStripe() {
      const stripe = standInStripe();
      const gateway = new StripeGateway({ secretKey: 'sk_test_x', fetch: stripe.fetch });
      const { core, app } = await createApp([createPaymentsPlugin({ gateways: [gateway] })]);
      const product = await core.products.create({ name: 'R', regularPrice: '40.0000' });
      const { id } = await core.orders.create({ billing: BILLING, paymentMethod: 'stripe' });
      await core.orders.addProduct(id, product.id);
      await core.orders.calculateTotals(id);
      await core.orders.paymentComplete(id, 'pi_paid');
      const refund = (body: unknown) => app.request(`/api/v1/orders/${id}/refunds`, json(body));
      const amounts = async () => (await core.orders.getRefunds(id)).map((r) => r.amount);
      return { core, app, id, stripe, refund, amounts };
    }

    it('sends the money back once and marks the refund as paid', async () => {
      const { core, stripe, refund, amounts } = await paidWithStripe();
      const response = await refund({ amount: '15', reason: 'damaged', apiRefund: true });
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({ amount: '15.0000', refundedPayment: true });
      expect(stripe.paidOut).toMatchObject([{ amount: '1500' }]);
      expect(await amounts()).toEqual(['15.0000']);
      await core.close();
    });

    it("pays once when Stripe's reply was lost and the refund is sent again", async () => {
      const { core, stripe, refund, amounts } = await paidWithStripe();
      stripe.next = 'lose the reply';
      const unanswered = await refund({ amount: '15', apiRefund: true });
      expect(unanswered.status).toBe(502);
      expect(((await unanswered.json()) as { code: string }).code).toBe('refund_unanswered');
      expect(await amounts()).toEqual([]);

      expect((await refund({ amount: '15', apiRefund: true })).status).toBe(201);
      expect(stripe.paidOut).toHaveLength(1);
      expect(await amounts()).toEqual(['15.0000']);
      await core.close();
    });

    it('finds a refund Stripe made even after it has forgotten the key', async () => {
      const { core, stripe, refund, amounts } = await paidWithStripe();
      stripe.next = 'lose the reply';
      await refund({ amount: '15', apiRefund: true });
      stripe.forgetKeys();
      expect((await refund({ amount: '15', apiRefund: true })).status).toBe(201);
      expect(stripe.paidOut).toHaveLength(1);
      expect(await amounts()).toEqual(['15.0000']);
      await core.close();
    });

    it('keeps an unanswered refund open while Stripe turns requests away', async () => {
      const { core, stripe, refund, amounts } = await paidWithStripe();
      stripe.next = 'lose the reply';
      await refund({ amount: '15', apiRefund: true });
      stripe.next = 'too many requests';
      expect((await refund({ amount: '15', apiRefund: true })).status).toBe(502);
      expect((await refund({ amount: '15', apiRefund: true })).status).toBe(201);
      expect(stripe.paidOut).toHaveLength(1);
      expect(await amounts()).toEqual(['15.0000']);
      await core.close();
    });

    it('learns that a refund was refused when that reply was lost', async () => {
      const { core, stripe, refund, amounts } = await paidWithStripe();
      stripe.next = 'refuse and lose the reply';
      await refund({ amount: '15', reason: 'damaged', apiRefund: true });
      // The admin leaves the reason out this time; Stripe has to be asked the same thing.
      const refused = await refund({ amount: '15', apiRefund: true });
      expect(((await refused.json()) as { message: string }).message).toBe('Insufficient funds');
      expect((await refund({ amount: '10', apiRefund: true })).status).toBe(201);
      expect(await amounts()).toEqual(['10.0000']);
      await core.close();
    });

    it('sends no other amount until the unanswered one is settled', async () => {
      const { core, stripe, refund, amounts } = await paidWithStripe();
      stripe.next = 'lose the reply';
      await refund({ amount: '15', apiRefund: true });
      const other = await refund({ amount: '10', apiRefund: true });
      expect(other.status).toBe(409);
      expect(((await other.json()) as { message: string }).message).toContain('15.00');
      expect(stripe.paidOut).toHaveLength(1);

      // The admin saw in Stripe that it was paid, and records it by hand.
      expect((await refund({ amount: '15' })).status).toBe(201);
      expect((await refund({ amount: '10', apiRefund: true })).status).toBe(201);
      expect(stripe.paidOut).toHaveLength(2);
      expect((await amounts()).sort()).toEqual(['10.0000', '15.0000']);
      await core.close();
    });

    it('pays and records one refund when it is sent twice at the same moment', async () => {
      const { core, stripe, refund, amounts } = await paidWithStripe();
      const body = { amount: '15', apiRefund: true };
      const statuses = (await Promise.all([refund(body), refund(body)])).map((r) => r.status);
      expect(statuses).toContain(201);
      expect(stripe.paidOut).toHaveLength(1);
      expect(await amounts()).toEqual(['15.0000']);
      await core.close();
    });

    it('can refund the same amount twice on purpose', async () => {
      const { core, stripe, refund, amounts } = await paidWithStripe();
      expect((await refund({ amount: '15', apiRefund: true })).status).toBe(201);
      expect((await refund({ amount: '15', apiRefund: true })).status).toBe(201);
      expect(stripe.paidOut).toHaveLength(2);
      expect(await amounts()).toEqual(['15.0000', '15.0000']);
      await core.close();
    });

    it('starts afresh after Stripe refused', async () => {
      const { core, stripe, refund, amounts } = await paidWithStripe();
      stripe.next = 'refuse';
      const refused = await refund({ amount: '15', apiRefund: true });
      expect(refused.status).toBe(400);
      expect(((await refused.json()) as { message: string }).message).toBe('Insufficient funds');
      expect((await refund({ amount: '10', apiRefund: true })).status).toBe(201);
      expect(stripe.paidOut).toMatchObject([{ amount: '1000' }]);
      expect(await amounts()).toEqual(['10.0000']);
      await core.close();
    });

    it('refuses more than is left before any money moves', async () => {
      const { core, stripe, refund, amounts } = await paidWithStripe();
      expect((await refund({ amount: '30', apiRefund: true })).status).toBe(201);
      const tooMuch = await refund({ amount: '20', apiRefund: true });
      expect(tooMuch.status).toBe(400);
      expect(((await tooMuch.json()) as { code: string }).code).toBe('invalid_refund_amount');
      expect(stripe.paidOut).toHaveLength(1);
      expect(await amounts()).toEqual(['30.0000']);
      await core.close();
    });

    it('records a refund without moving money when apiRefund is left out', async () => {
      const { core, stripe, refund } = await paidWithStripe();
      const response = await refund({ amount: '15' });
      expect(await response.json()).toMatchObject({ refundedPayment: false });
      expect(stripe.paidOut).toHaveLength(0);
      await core.close();
    });

    it('tells the admin which orders the gateway can refund', async () => {
      const { core, app, id } = await paidWithStripe();
      const offline = await core.orders.create({ billing: BILLING, paymentMethod: 'cod' });
      const detail = async (orderId: number) =>
        (await app.request(`/api/v1/orders/${orderId}`)).json();
      expect(await detail(id)).toMatchObject({ gatewayRefunds: true });
      expect(await detail(offline.id)).toMatchObject({ gatewayRefunds: false });
      await core.close();
    });
  });

  it('v1 orders: status transitions, refunds, reports read the flow', async () => {
    const { core, app } = await createApp();
    const product = await core.products.create({ name: 'O', regularPrice: '40.0000' });
    await core.cart.addToCart('api-o', { productId: product.id });
    const result = await core.checkout.processCheckout('api-o', {
      billing: BILLING,
      paymentMethod: 'cod',
    });

    const refund = await app.request(
      `/api/v1/orders/${result.orderId}/refunds`,
      json({ amount: '10.0000', reason: 'damaged' }),
    );
    expect(refund.status).toBe(201);

    const revenue = await app.request('/api/v1/reports/revenue');
    const report = (await revenue.json()) as { ordersCount: number; refundsMinor: number };
    expect(report.ordersCount).toBe(1);
    expect(report.refundsMinor).toBe(100000);

    const gateways = await app.request('/api/v1/payment-gateways');
    expect(await gateways.json()).toEqual([]);

    const status = await app.request('/api/v1/system_status');
    expect(((await status.json()) as { security: { auth: string } }).security.auth).toBe('enabled');
    await core.close();
  });

  it('settings round-trip and data endpoints', async () => {
    const { core, app } = await createApp();
    await app.request('/api/v1/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currency: 'EUR' }),
    });
    expect(await core.settings.getString('currency')).toBe('EUR');
    const countries = (await (await app.request('/api/v1/data/countries')).json()) as Record<
      string,
      string
    >;
    expect(countries.US).toBeDefined();
    await core.close();
  });
});
