import { AUTH_SERVICE, createAuthPlugin } from '@spacendigital/auth';
import { createSpcndCore, resetPasswordNotification } from '@spacendigital/core';
import { migrate, sqlite } from '@spacendigital/db';
import { describe, expect, it } from 'vitest';
import { createApi } from '../src/index.js';

const SECRET = 'api-test-secret-0123456789';

async function setup(withAuth = true) {
  const db = await sqlite(':memory:').connect();
  await migrate(db);
  const core = await createSpcndCore({
    db,
    plugins: withAuth ? [createAuthPlugin({ passwordIterations: 1000 })] : [],
  });
  const app = createApi(core, { secret: SECRET, secureCookies: false });
  return { core, app, auth: withAuth ? core.container.resolve(AUTH_SERVICE) : undefined };
}

const post = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body),
});

const cookieOf = (res: Response) => res.headers.get('Set-Cookie')?.split(';')[0] ?? '';

describe('admin auth (S6)', () => {
  it('keeps catalog reads public and admin routes closed', async () => {
    const { app } = await setup();
    expect((await app.request('/api/v1/products')).status).toBe(200);
    expect((await app.request('/api/v1/products-categories')).status).toBe(200);
    expect((await app.request('/api/v1/data/countries')).status).toBe(200);
    expect((await app.request('/api/v1/orders')).status).toBe(401);
    expect((await app.request('/api/v1/customers')).status).toBe(401);
    expect((await app.request('/api/v1/products', post({ name: 'x' }))).status).toBe(401);
    expect((await app.request('/api/v3/products')).status).toBe(401);
    expect((await app.request('/api/v1/settings')).status).toBe(401);
  });

  it('answers 401 with a clear code when no auth package is registered', async () => {
    const { app } = await setup(false);
    const res = await app.request('/api/v1/orders');
    expect(res.status).toBe(401);
    expect(((await res.json()) as { code: string }).code).toBe('spcnd_rest_auth_unavailable');
  });

  it('logs staff in with a bearer token and forbids customers', async () => {
    const { app, auth } = await setup();
    await auth?.register({ email: 'boss@example.com', password: 'boss-password', role: 'admin' });
    await auth?.register({ email: 'cust@example.com', password: 'cust-password' });

    const bad = await app.request(
      '/api/v1/auth/login',
      post({ email: 'boss@example.com', password: 'nope' }),
    );
    expect(bad.status).toBe(401);

    const login = await app.request(
      '/api/v1/auth/login',
      post({ email: 'boss@example.com', password: 'boss-password' }),
    );
    const { token, customer } = (await login.json()) as {
      token: string;
      customer: Record<string, unknown>;
    };
    expect(customer).not.toHaveProperty('passwordHash');
    const authz = { Authorization: `Bearer ${token}` };
    expect((await app.request('/api/v1/orders', { headers: authz })).status).toBe(200);
    expect((await app.request('/api/v3/orders', { headers: authz })).status).toBe(200);
    expect((await app.request('/api/v1/auth/me', { headers: authz })).status).toBe(200);

    const custLogin = await app.request(
      '/api/v1/auth/login',
      post({ email: 'cust@example.com', password: 'cust-password' }),
    );
    const custToken = ((await custLogin.json()) as { token: string }).token;
    const forbidden = await app.request('/api/v1/orders', {
      headers: { Authorization: `Bearer ${custToken}` },
    });
    expect(forbidden.status).toBe(403);

    await app.request('/api/v1/auth/logout', { method: 'POST', headers: authz });
    expect((await app.request('/api/v1/orders', { headers: authz })).status).toBe(401);
  });

  it('throttles repeated failed logins', async () => {
    const { app, auth } = await setup();
    await auth?.register({ email: 'x@example.com', password: 'right-password' });
    for (let i = 0; i < 5; i++) {
      await app.request('/api/v1/auth/login', post({ email: 'x@example.com', password: 'wrong' }));
    }
    const locked = await app.request(
      '/api/v1/auth/login',
      post({ email: 'x@example.com', password: 'right-password' }),
    );
    expect(locked.status).toBe(429);
  });

  it('issues API keys and enforces read / write permissions over HTTP Basic', async () => {
    const { app, auth } = await setup();
    await auth?.register({ email: 'boss@example.com', password: 'boss-password', role: 'admin' });
    const { token } = (await auth?.login('boss@example.com', 'boss-password')) ?? { token: '' };
    const authz = { Authorization: `Bearer ${token}` };

    const createRes = await app.request(
      '/api/v1/api-keys',
      post({ description: 'reader', permissions: 'read' }, authz),
    );
    expect(createRes.status).toBe(201);
    const key = (await createRes.json()) as {
      id: number;
      consumerKey: string;
      consumerSecret: string;
    };
    const basic = { Authorization: `Basic ${btoa(`${key.consumerKey}:${key.consumerSecret}`)}` };

    expect((await app.request('/api/v3/products', { headers: basic })).status).toBe(200);
    const write = await app.request('/api/v3/products', post({ name: 'Nope' }, basic));
    expect(write.status).toBe(401);
    const wrong = { Authorization: `Basic ${btoa(`${key.consumerKey}:cs_nope`)}` };
    expect((await app.request('/api/v3/products', { headers: wrong })).status).toBe(401);

    // Query-string keys only over HTTPS (WC rule).
    const q = `consumer_key=${key.consumerKey}&consumer_secret=${key.consumerSecret}`;
    expect((await app.request(`http://shop.test/api/v3/products?${q}`)).status).toBe(401);
    expect((await app.request(`https://shop.test/api/v3/products?${q}`)).status).toBe(200);

    const list = (await (
      await app.request('/api/v1/api-keys', { headers: authz })
    ).json()) as unknown[];
    expect(JSON.stringify(list)).not.toContain('cs_');
    await app.request(`/api/v1/api-keys/${key.id}`, { method: 'DELETE', headers: authz });
    expect((await app.request('/api/v3/products', { headers: basic })).status).toBe(401);
  });

  it('never accepts a raw passwordHash through the customers endpoint', async () => {
    const { app, auth, core } = await setup();
    await auth?.register({ email: 'boss@example.com', password: 'boss-password', role: 'admin' });
    const { token } = (await auth?.login('boss@example.com', 'boss-password')) ?? { token: '' };
    const res = await app.request(
      '/api/v1/customers',
      post(
        { email: 'new@example.com', passwordHash: 'pbkdf2$1$x$y', password: 'chosen-password' },
        { Authorization: `Bearer ${token}` },
      ),
    );
    expect(res.status).toBe(201);
    const row = await core.customers.findByEmail('new@example.com');
    expect(row?.passwordHash).not.toBe('pbkdf2$1$x$y');
    expect(await auth?.authenticate('new@example.com', 'chosen-password')).not.toBeNull();
  });
});

describe('storefront sessions (S2)', () => {
  it('ignores forged cookies and issues signed guest sessions', async () => {
    const { app } = await setup();
    const first = await app.request('/api/store/cart');
    const cookie = cookieOf(first);
    expect(decodeURIComponent(cookie)).toMatch(/^spcnd_session=t_[A-Za-z0-9]+\|\d+\|\d+\|[\w-]+$/);
    // Same cookie → no new cookie.
    const again = await app.request('/api/store/cart', { headers: { Cookie: cookie } });
    expect(again.headers.get('Set-Cookie')).toBeNull();
    // Forged customer id → treated as absent, fresh guest issued.
    const forged = cookie.replace(/t_[A-Za-z0-9]+/, '1');
    const res = await app.request('/api/store/me', { headers: { Cookie: forged } });
    expect(res.status).toBe(401);
    expect(cookieOf(res)).toMatch(/^spcnd_session=t_/);
  });

  it('logs a shopper in, carrying the guest cart, then out', async () => {
    const { app, auth, core } = await setup();
    await auth?.register({ email: 'shopper@example.com', password: 'shop-password' });
    const product = await core.products.create({ name: 'Mug', regularPrice: '8.0000' });
    const add = await app.request(
      '/api/store/cart/items',
      post({ productId: product.id, quantity: 2 }),
    );
    const guest = cookieOf(add);

    const login = await app.request(
      '/api/store/login',
      post({ email: 'shopper@example.com', password: 'shop-password' }, { Cookie: guest }),
    );
    expect(login.status).toBe(200);
    const member = cookieOf(login);
    expect(decodeURIComponent(member)).toMatch(/^spcnd_session=\d+\|/);
    const cart = (await (
      await app.request('/api/store/cart', { headers: { Cookie: member } })
    ).json()) as {
      items: { quantity: number }[];
    };
    expect(cart.items[0]?.quantity).toBe(2);
    expect((await app.request('/api/store/me', { headers: { Cookie: member } })).status).toBe(200);

    const logout = await app.request('/api/store/logout', {
      method: 'POST',
      headers: { Cookie: member },
    });
    expect(decodeURIComponent(cookieOf(logout))).toMatch(/^spcnd_session=t_/);
  });

  it('sends a password reset link and resets through the storefront', async () => {
    const { app, auth, core } = await setup();
    const customer = await auth?.register({ email: 'r@example.com', password: 'first-password' });
    let key = '';
    core.bus.on(resetPasswordNotification, async ({ resetKey }) => {
      key = resetKey;
    });
    const res = await app.request('/api/store/lost-password', post({ email: 'r@example.com' }));
    const unknown = await app.request(
      '/api/store/lost-password',
      post({ email: 'zz@example.com' }),
    );
    expect(await res.json()).toEqual(await unknown.json());
    const reset = await app.request(
      '/api/store/reset-password',
      post({ id: customer?.id, key, password: 'second-password' }),
    );
    expect(reset.status).toBe(200);
    expect(await auth?.authenticate('r@example.com', 'second-password')).not.toBeNull();
  });
});
