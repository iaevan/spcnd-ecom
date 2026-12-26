import { describe, expect, it } from 'vitest';
import {
  ConsoleTransport,
  MARKETING_EMAIL_TRANSPORT,
  createSpcndApp,
  sqlite,
} from '../src/index.js';
import { bundledAdminDir, createAdminHandler } from '../src/node.js';

const SEED = {
  settings: {
    string: { store_url: 'https://shop.test', currency: 'USD' },
    boolean: { calc_taxes: false },
  },
  users: [
    {
      email: 'owner@shop.test',
      password: 'owner-password',
      role: 'admin' as const,
      firstName: 'O',
    },
  ],
  products: [{ name: 'Mug', slug: 'mug', regularPrice: '12.0000' }],
};

async function boot() {
  const sent: string[] = [];
  const email = new ConsoleTransport();
  email.send = async (m) => {
    sent.push(m.subject);
  };
  const app = await createSpcndApp({
    db: sqlite(':memory:'),
    secret: 'meta-test-secret-0123456789',
    seed: SEED as never,
    email,
    auth: { passwordIterations: 1000 },
    api: { secureCookies: false },
  });
  return { app, sent, handler: app.api.createHandler() };
}

const json = (
  method: string,
  body: unknown,
  headers: Record<string, string> = {},
): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body),
});

describe('createSpcndApp', () => {
  it('boots migrations + seed + all plugins and runs a COD purchase end to end', async () => {
    const { app, handler, sent } = await boot();
    const base = 'http://localhost:4321';

    const products = (await (await handler(new Request(`${base}/api/v1/products`))).json()) as {
      id: number;
    }[];
    expect(products).toHaveLength(1);

    const gateways = (await (
      await handler(new Request(`${base}/api/store/payment-methods`))
    ).json()) as {
      id: string;
    }[];
    expect(gateways.map((g) => g.id)).toEqual(['cod']);

    const add = await handler(
      new Request(
        `${base}/api/store/cart/items`,
        json('POST', { productId: products[0]?.id, quantity: 2 }),
      ),
    );
    const cookie = add.headers.get('Set-Cookie')?.split(';')[0] ?? '';
    const checkout = await handler(
      new Request(
        `${base}/api/store/checkout`,
        json(
          'POST',
          {
            paymentMethod: 'cod',
            billing: {
              firstName: 'Ada',
              lastName: 'L',
              address1: '1 Way',
              city: 'SF',
              state: 'CA',
              postcode: '94103',
              country: 'US',
              email: 'ada@example.com',
            },
          },
          { Cookie: cookie },
        ),
      ),
    );
    expect(checkout.status).toBe(200);
    const { orderId } = (await checkout.json()) as { orderId: number };

    // Admin logs in (seeded with a hashed password) and sees the order.
    const login = await handler(
      new Request(
        `${base}/api/v1/auth/login`,
        json('POST', { email: 'owner@shop.test', password: 'owner-password' }),
      ),
    );
    const { token } = (await login.json()) as { token: string };
    const order = (await (
      await handler(
        new Request(`${base}/api/v1/orders/${orderId}`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
      )
    ).json()) as { status: string; total: string };
    expect(order.status).toBe('processing');
    expect(order.total).toBe('24.0000');
    expect(sent.some((s) => /order/i.test(s))).toBe(true);

    expect(await app.runJobs()).toContain('sessions.cleanup');
    await app.close();
  });

  it('sends advertising another way than receipts, if asked to', async () => {
    const open = async (marketingEmail?: ConsoleTransport) => {
      const email = new ConsoleTransport();
      const { core } = await createSpcndApp({ db: sqlite(':memory:'), email, marketingEmail });
      await core.customers.create({ email: 'ada@example.com' });
      const advertising = core.container.resolve(MARKETING_EMAIL_TRANSPORT);
      const receipts = email.sent.length;
      await core.close();
      return { email, advertising, receipts };
    };
    const newsletters = new ConsoleTransport();
    const two = await open(newsletters);
    expect(two.advertising).toBe(newsletters);
    expect([two.receipts, newsletters.sent.length]).toEqual([1, 0]);
    const one = await open();
    expect(one.advertising).toBe(one.email);
  });

  it('refuses to boot without a secret in production', async () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    await expect(createSpcndApp({ db: sqlite(':memory:') })).rejects.toThrow(/secret/);
    process.env.NODE_ENV = prev;
  });

  it('admin handler answers only under /spcnd-admin', async () => {
    const admin = createAdminHandler(bundledAdminDir() ?? undefined);
    expect(await admin(new Request('http://x/api/health'))).toBeNull();
    const res = await admin(new Request('http://x/spcnd-admin/'));
    expect([200, 404]).toContain(res?.status);
  });
});
