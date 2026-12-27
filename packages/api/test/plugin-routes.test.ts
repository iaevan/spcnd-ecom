import { AUTH_SERVICE, createAuthPlugin } from '@spacendigital/auth';
import { SpcndError, createSpcndCore } from '@spacendigital/core';
import { migrate, sqlite } from '@spacendigital/db';
import { defineSpcndPlugin } from '@spacendigital/plugin-system';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addRoutes, createApi, createRouter, shopperOf } from '../src/index.js';

/** A plugin with one page for staff and three for shoppers. */
function giftNotes(at = 'gift-notes', id = 'acme/gift-notes') {
  const staff = createRouter()
    .get('/', (c) => c.json(['Happy birthday']))
    .post('/', (c) => c.json({ saved: true }, 201));
  const store = createRouter()
    .get('/ideas', (c) => c.json(['Happy birthday']))
    .get('/mine', async (c) => {
      const { cartId, customerId } = await shopperOf(c);
      const { lines } = await c.get('core').cart.calculate(cartId);
      return c.json({ items: lines.map((line) => line.product.name), customerId });
    })
    .post('/', () => {
      throw new SpcndError('A note can have 200 letters.', 'note_too_long', 400);
    });
  return defineSpcndPlugin({
    id,
    version: '1.0.0',
    setup: (host) => addRoutes(host, at, { staff, store }),
  });
}

async function openShop(plugins = [giftNotes()]) {
  const db = await sqlite(':memory:').connect();
  await migrate(db);
  const core = await createSpcndCore({
    db,
    plugins: [createAuthPlugin({ passwordIterations: 1000 }), ...plugins],
  });
  const api = createApi(core, { secret: 'plugin-routes-secret-0123', secureCookies: false });
  return { core, api, auth: core.container.resolve(AUTH_SERVICE) };
}

describe('routes of a plugin', () => {
  let shop: Awaited<ReturnType<typeof openShop>>;
  beforeEach(async () => {
    shop = await openShop();
  });
  afterEach(() => shop.core.close());

  async function send(method: string, path: string, headers = {}, body?: unknown) {
    const response = await shop.api.request(path, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const Cookie = response.headers.get('Set-Cookie')?.split(';')[0] ?? '';
    return { status: response.status, body: await response.json(), Cookie };
  }

  async function signIn(role: 'admin' | 'customer') {
    const login = { email: `${role}@example.com`, password: `${role}-password` };
    const { id } = await shop.auth.register({ ...login, role });
    return { id, login };
  }

  it('gives the staff part to staff, and to nobody else', async () => {
    const admin = await signIn('admin');
    const { token } = await shop.auth.login(admin.login.email, admin.login.password);
    const Authorization = `Bearer ${token}`;
    expect(await send('GET', '/api/v1/gift-notes', { Authorization })).toMatchObject({
      status: 200,
      body: ['Happy birthday'],
    });

    const { login } = await signIn('customer');
    const { Cookie } = await send('POST', '/api/store/login', {}, login);
    expect((await send('GET', '/api/v1/gift-notes', { Cookie })).status).toBe(401);
    expect((await send('GET', '/api/v1/gift-notes')).status).toBe(401);
  });

  it('holds an API key to what it may do', async () => {
    const { id } = await signIn('admin');
    const key = await shop.auth.createApiKey(id, { permissions: 'read' });
    const Authorization = `Basic ${btoa(`${key.consumerKey}:${key.consumerSecret}`)}`;
    expect((await send('GET', '/api/v1/gift-notes', { Authorization })).status).toBe(200);
    expect((await send('POST', '/api/v1/gift-notes', { Authorization })).status).toBe(401);
  });

  it('tells the store part whose cart it is', async () => {
    const mug = await shop.core.products.create({ name: 'Mug', regularPrice: '10.0000' });
    const guest = await send('POST', '/api/store/cart/items', {}, { productId: mug.id });
    const mine = (Cookie: string) => send('GET', '/api/store/gift-notes/mine', { Cookie });
    expect((await mine(guest.Cookie)).body).toEqual({ items: ['Mug'], customerId: null });

    const { id, login } = await signIn('customer');
    const signedIn = await send('POST', '/api/store/login', {}, login);
    expect((await mine(signedIn.Cookie)).body).toEqual({ items: [], customerId: id });
  });

  it('gives a new visitor one cookie, and only when the plugin asks who they are', async () => {
    expect((await send('GET', '/api/store/gift-notes/ideas')).Cookie).toBe('');
    const { Cookie } = await send('GET', '/api/store/gift-notes/mine');
    expect(Cookie).toMatch(/^spcnd_session=t_/);
    expect((await send('GET', '/api/store/gift-notes/mine', { Cookie })).Cookie).toBe('');
  });

  it('answers with the mistake a plugin reports', async () => {
    expect(await send('POST', '/api/store/gift-notes')).toMatchObject({
      status: 400,
      body: { code: 'note_too_long', message: 'A note can have 200 letters.' },
    });
  });

  it('refuses to start when an address is taken', async () => {
    const theirs = giftNotes('gift-notes', 'other/gift-notes');
    await expect(openShop([giftNotes(), theirs])).rejects.toThrow(/Two plugins .*gift-notes/);
    await expect(openShop([giftNotes('orders')])).rejects.toThrow(/orders.*already has/);
    await expect(openShop([giftNotes('checkout')])).rejects.toThrow(/checkout.*already has/);
    await expect(openShop([giftNotes('../products')])).rejects.toThrow(/part of an address/);
  });
});
