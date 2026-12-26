import {
  INBOUND_WEBHOOKS,
  PAYMENT_SERVICE,
  type SpcndCore,
  createSpcndCore,
  hmacSha256Hex,
} from '@spacendigital/core';
import { migrate, sqlite } from '@spacendigital/db';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  PAYMENT_TOKENS,
  PayPalGateway,
  type PaymentGateway,
  StripeGateway,
  createPaymentsPlugin,
  minorToDecimalString,
  toSmallestUnit,
  verifyStripeSignature,
} from '../src/index.js';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

/** Scripted fetch: routes by URL substring, records every call. */
function mockFetch(routes: [string, (call: Call) => { status?: number; json: unknown }][]) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit = {}) => {
    const call: Call = {
      url,
      method: init.method ?? 'GET',
      headers: (init.headers ?? {}) as Record<string, string>,
      body: String(init.body ?? ''),
    };
    calls.push(call);
    const route = routes.find(([match]) => url.includes(match));
    if (!route) return new Response('{}', { status: 404 });
    const out = route[1](call);
    return new Response(JSON.stringify(out.json), { status: out.status ?? 200 });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

async function coreWith(gateways: PaymentGateway[]): Promise<SpcndCore> {
  const db = await sqlite(':memory:').connect();
  await migrate(db);
  return createSpcndCore({ db, plugins: [createPaymentsPlugin({ gateways })] });
}

describe('amount helpers', () => {
  it('converts DB money strings without floats', () => {
    expect(toSmallestUnit('12.3400', 2)).toBe(1234);
    expect(toSmallestUnit('12.3450', 2)).toBe(1235);
    expect(toSmallestUnit('1000.0000', 0)).toBe(1000);
    expect(toSmallestUnit('0.1000', 2)).toBe(10);
    expect(minorToDecimalString(123400, 2)).toBe('12.34');
    expect(minorToDecimalString(123450, 2)).toBe('12.35');
    expect(minorToDecimalString(10000000, 0)).toBe('1000');
    expect(minorToDecimalString(500, 2)).toBe('0.05');
  });
});

describe('StripeGateway (S5)', () => {
  it('creates a confirmed PaymentIntent and completes the order', async () => {
    const { fn, calls } = mockFetch([
      [
        '/v1/payment_intents',
        (call) => {
          const params = new URLSearchParams(call.body);
          return {
            json: {
              id: 'pi_123',
              status: 'succeeded',
              amount: Number(params.get('amount')),
              currency: params.get('currency'),
              metadata: { order_id: params.get('metadata[order_id]') },
            },
          };
        },
      ],
    ]);
    const core = await coreWith([new StripeGateway({ secretKey: 'sk_test_x', fetch: fn })]);
    const payments = core.container.resolve(PAYMENT_SERVICE);
    const order = await core.orders.create({
      billing: { email: 'p@example.com' },
      currency: 'USD',
    });
    await core.db.drizzle
      .update(core.db.schema.orders)
      .set({ total: '19.9900' })
      .where(eq(core.db.schema.orders.id, order.id));
    const fresh = await core.orders.get(order.id);
    const result = await payments.processPayment('stripe', fresh, {
      fields: { paymentMethodId: 'pm_card_visa' },
    });
    expect(result.result).toBe('success');
    const call = calls[0] as Call;
    expect(call.headers.Authorization).toBe('Bearer sk_test_x');
    expect(call.headers['Idempotency-Key']).toContain(fresh.orderKey);
    const params = new URLSearchParams(call.body);
    expect(params.get('amount')).toBe('1999');
    expect(params.get('currency')).toBe('usd');
    expect(params.get('payment_method')).toBe('pm_card_visa');
    expect(params.get('confirm')).toBe('true');
    const paid = await core.orders.get(order.id);
    // No shippable lines → WC payment_complete goes straight to completed.
    expect(['processing', 'completed']).toContain(paid.status);
    expect(paid.datePaid).not.toBeNull();
    expect(paid.transactionId).toBe('pi_123');
  });

  it('returns the client secret when the shopper must confirm, and fails declines', async () => {
    let status = 'requires_action';
    const { fn } = mockFetch([
      [
        '/v1/payment_intents',
        () => ({
          json: {
            id: 'pi_9',
            status,
            amount: 1000,
            currency: 'usd',
            client_secret: 'pi_9_secret',
            last_payment_error:
              status === 'requires_payment_method' ? { message: 'Card declined' } : null,
          },
        }),
      ],
    ]);
    const core = await coreWith([
      new StripeGateway({ secretKey: 'sk_test_x', publishableKey: 'pk_test_y', fetch: fn }),
    ]);
    const payments = core.container.resolve(PAYMENT_SERVICE);
    const order = await core.orders.create({ currency: 'USD' });
    const pending = await payments.processPayment('stripe', order, {});
    expect(pending).toMatchObject({
      result: 'success',
      pending: true,
      data: { clientSecret: 'pi_9_secret', publishableKey: 'pk_test_y' },
    });
    status = 'requires_payment_method';
    const declined = await payments.processPayment('stripe', order, {});
    expect(declined).toMatchObject({ result: 'failure', message: 'Card declined' });
  });

  it('verifies webhook signatures (v1 scheme, tolerance) and completes on succeeded', async () => {
    const secret = 'whsec_test';
    const core = await coreWith([
      new StripeGateway({ secretKey: 'sk_test_x', webhookSecret: secret, fetch: mockFetch([]).fn }),
    ]);
    const order = await core.orders.create({ currency: 'USD' });
    const payload = JSON.stringify({
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: 'pi_hook',
          status: 'succeeded',
          amount: 0,
          currency: 'usd',
          metadata: { order_id: String(order.id), order_key: order.orderKey },
        },
      },
    });
    const t = Math.floor(Date.now() / 1000);
    const sig = await hmacSha256Hex(secret, `${t}.${payload}`);
    expect(await verifyStripeSignature(payload, `t=${t},v1=${sig}`, secret)).toBe(true);
    expect(await verifyStripeSignature(payload, `t=${t},v1=${'0'.repeat(64)}`, secret)).toBe(false);
    expect(await verifyStripeSignature(payload, `t=${t - 1000},v1=${sig}`, secret)).toBe(false);
    expect(await verifyStripeSignature(`${payload} `, `t=${t},v1=${sig}`, secret)).toBe(false);

    const inbound = core.container.resolve(INBOUND_WEBHOOKS);
    const handler = inbound.get('stripe');
    expect(handler).toBeDefined();
    const forged = await handler?.(
      new Request('https://shop.test/api/webhooks/stripe', {
        method: 'POST',
        body: payload,
        headers: { 'stripe-signature': `t=${t},v1=deadbeef` },
      }),
    );
    expect(forged?.status).toBe(400);
    const ok = await handler?.(
      new Request('https://shop.test/api/webhooks/stripe', {
        method: 'POST',
        body: payload,
        headers: { 'stripe-signature': `t=${t},v1=${sig}` },
      }),
    );
    expect(ok?.status).toBe(200);
    expect((await core.orders.get(order.id)).transactionId).toBe('pi_hook');
  });

  it('refunds against the payment intent', async () => {
    const { fn, calls } = mockFetch([
      ['/v1/refunds', () => ({ json: { id: 're_1', status: 'succeeded' } })],
    ]);
    const core = await coreWith([new StripeGateway({ secretKey: 'sk_test_x', fetch: fn })]);
    const payments = core.container.resolve(PAYMENT_SERVICE);
    const order = await core.orders.create({ currency: 'USD' });
    await core.orders.paymentComplete(order.id, 'pi_paid');
    const refund = await payments.processRefund(
      'stripe',
      await core.orders.get(order.id),
      52500,
      'dent',
    );
    expect(refund.ok).toBe(true);
    const params = new URLSearchParams(calls[0]?.body);
    expect(params.get('payment_intent')).toBe('pi_paid');
    expect(params.get('amount')).toBe('525');
  });
});

describe('PayPalGateway (S5)', () => {
  function paypalFetch(captureValue: string) {
    return mockFetch([
      ['/v1/oauth2/token', () => ({ json: { access_token: 'A21', expires_in: 3600 } })],
      [
        '/capture',
        () => ({
          json: {
            id: 'PP-1',
            status: 'COMPLETED',
            purchase_units: [
              {
                payments: {
                  captures: [
                    {
                      id: 'CAP-1',
                      status: 'COMPLETED',
                      amount: { currency_code: 'USD', value: captureValue },
                    },
                  ],
                },
              },
            ],
          },
        }),
      ],
      [
        '/v2/checkout/orders',
        () => ({
          status: 201,
          json: {
            id: 'PP-1',
            status: 'CREATED',
            links: [
              { rel: 'approve', href: 'https://www.sandbox.paypal.com/checkoutnow?token=PP-1' },
            ],
          },
        }),
      ],
    ]);
  }

  it('creates an order, redirects for approval, then captures and completes', async () => {
    const { fn, calls } = paypalFetch('0.00');
    const core = await coreWith([
      new PayPalGateway({ clientId: 'id', clientSecret: 'secret', sandbox: true, fetch: fn }),
    ]);
    const payments = core.container.resolve(PAYMENT_SERVICE);
    const order = await core.orders.create({ currency: 'USD', paymentMethod: 'paypal' });
    const result = await payments.processPayment('paypal', order, {
      returnUrl: 'https://shop.test/thanks',
    });
    expect(result).toMatchObject({ result: 'success', pending: true });
    expect(result.redirect).toContain('sandbox.paypal.com');
    expect(calls[0]?.url).toContain('api-m.sandbox.paypal.com/v1/oauth2/token');
    const created = JSON.parse(calls[1]?.body ?? '{}');
    expect(created.purchase_units[0].custom_id).toBe(String(order.id));

    const captured = await payments.handleAction?.(
      'paypal',
      'capture',
      await core.orders.get(order.id),
      {},
    );
    expect(captured?.result).toBe('success');
    expect((await core.orders.get(order.id)).transactionId).toBe('CAP-1');
  });

  it('holds the order when the captured amount does not match', async () => {
    const { fn } = paypalFetch('999.00');
    const core = await coreWith([
      new PayPalGateway({ clientId: 'id', clientSecret: 's', fetch: fn }),
    ]);
    const payments = core.container.resolve(PAYMENT_SERVICE);
    const order = await core.orders.create({ currency: 'USD', paymentMethod: 'paypal' });
    await payments.processPayment('paypal', order, {});
    await payments.handleAction?.('paypal', 'capture', order, {});
    expect((await core.orders.get(order.id)).status).toBe('on-hold');
  });

  describe('refunds', () => {
    /** An order paid by capture CAP-1; `reply` is what PayPal says to a refund. */
    async function paidWithPayPal(reply: () => { status?: number; json: unknown }) {
      const { fn, calls } = mockFetch([
        ['/v1/oauth2/token', () => ({ json: { access_token: 'A21', expires_in: 3600 } })],
        ['/refund', () => reply()],
      ]);
      const core = await coreWith([
        new PayPalGateway({ clientId: 'id', clientSecret: 's', fetch: fn }),
      ]);
      const { id } = await core.orders.create({ currency: 'USD', paymentMethod: 'paypal' });
      await core.orders.paymentComplete(id, 'CAP-1');
      const order = await core.orders.get(id);
      const payments = core.container.resolve(PAYMENT_SERVICE);
      return {
        core,
        order,
        refund: () => payments.processRefund('paypal', order, 150000),
        requestIds: () =>
          calls.filter((c) => c.url.includes('/refund')).map((c) => c.headers['PayPal-Request-Id']),
      };
    }

    it('repeats an unanswered refund with the same request id, and only that one', async () => {
      const replies = [
        { status: 500, json: { message: 'Internal error' } },
        { json: { id: 'R-1', status: 'COMPLETED' } },
        { json: { id: 'R-2', status: 'COMPLETED' } },
      ];
      const { core, order, refund, requestIds } = await paidWithPayPal(
        () => replies.shift() ?? { json: {} },
      );
      expect(await refund()).toMatchObject({ ok: false, unanswered: true });
      const answered = await refund();
      expect(answered.ok).toBe(true);
      await core.orders.createRefund(order.id, { amount: '0' }, answered.sent);
      await refund();
      const [first, second, third] = requestIds();
      expect(first).toBeTruthy();
      expect(second).toBe(first);
      expect(third).not.toBe(first);
    });

    it('does not repeat a refund that PayPal no longer remembers', async () => {
      const { core, refund, requestIds } = await paidWithPayPal(() => ({ status: 500, json: {} }));
      await refund();
      const { orderEvents } = core.db.schema;
      const createdAt = new Date(Date.now() - 46 * 86_400_000).toISOString();
      await core.db.drizzle.update(orderEvents).set({ createdAt });
      const result = await refund();
      expect(result).toMatchObject({ ok: false, unanswered: true });
      expect(result.message).toContain('Look for it in PayPal');
      expect(requestIds()).toHaveLength(1);
    });
  });
});

describe('saved payment methods (S5)', () => {
  it('scopes tokens to their owner and keeps one default', async () => {
    const core = await coreWith([]);
    const tokens = core.container.resolve(PAYMENT_TOKENS);
    const a = await core.customers.create({ email: 'a@example.com' });
    const b = await core.customers.create({ email: 'b@example.com' });
    const t1 = await tokens.add({ userId: a.id, gateway: 'stripe', token: 'pm_1', last4: '4242' });
    const t2 = await tokens.add({ userId: a.id, gateway: 'stripe', token: 'pm_2', last4: '1881' });
    expect(t1.isDefault).toBe(true);
    expect(t2.isDefault).toBe(false);
    await tokens.setDefault(t2.id, a.id);
    expect((await tokens.list(a.id)).find((t) => t.isDefault)?.id).toBe(t2.id);
    await expect(tokens.getForUser(t1.id, b.id)).rejects.toThrow();
    await expect(tokens.delete(t1.id, b.id)).rejects.toThrow();
    await tokens.delete(t2.id, a.id);
    expect((await tokens.list(a.id))[0]?.isDefault).toBe(true);
  });
});
