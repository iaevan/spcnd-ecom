import { afterEach, describe, expect, it } from 'vitest';
import { createApi } from '../src/index.js';
import { createApp } from './helpers.js';

/** What the REST API tells a shopper about the catalog, and what only staff can see. */

type App = Awaited<ReturnType<typeof createApp>>;

let open: App | undefined;
async function boot(): Promise<App> {
  open = await createApp();
  return open;
}
afterEach(async () => {
  await open?.core.close();
  open = undefined;
});

async function read<T = Record<string, unknown>>(response: Response | Promise<Response>) {
  return (await (await response).json()) as T;
}
const names = (rows: { name: string }[]) => rows.map((row) => row.name).sort();

describe('catalog for shoppers', () => {
  async function shopWithDraft() {
    const app = await boot();
    const live = await app.core.products.create({ name: 'Live', regularPrice: '10.0000' });
    const draft = await app.core.products.create({
      name: 'Secret launch',
      regularPrice: '99.0000',
      status: 'draft',
    });
    return { ...app, live, draft };
  }

  it('lists published products only, whatever status is asked for', async () => {
    const { app, raw } = await shopWithDraft();
    expect(names(await read(raw.request('/api/v1/products')))).toEqual(['Live']);
    for (const status of ['any', 'draft', 'private', 'trash']) {
      const response = await raw.request(`/api/v1/products?status=${status}`);
      expect(response.status, status).toBe(401);
      expect(await response.text(), status).not.toContain('Secret launch');
    }
    expect(names(await read(app.request('/api/v1/products?status=any')))).toEqual([
      'Live',
      'Secret launch',
    ]);
  });

  it('shows everything when a developer turns the login off', async () => {
    const { core } = await shopWithDraft();
    const dev = createApi(core, { devTrustAll: true });
    expect(names(await read(dev.request('/api/v1/products?status=any')))).toHaveLength(2);
    expect((await dev.request('/api/v1/products/2')).status).toBe(200);
  });

  it('answers "not found" for a draft, its variations and its related products', async () => {
    const { app, raw, live, draft } = await shopWithDraft();
    for (const path of ['', '/variations', '/related']) {
      expect((await raw.request(`/api/v1/products/${draft.id}${path}`)).status, path).toBe(404);
      expect((await raw.request(`/api/v1/products/${live.id}${path}`)).status, path).toBe(200);
      expect((await app.request(`/api/v1/products/${draft.id}${path}`)).status, path).toBe(200);
    }
  });

  it('keeps paid files, notes for buyers and passwords to staff', async () => {
    const { core, app, raw } = await boot();
    const product = await core.products.create({
      name: 'Wallpaper pack',
      type: 'variable',
      postPassword: 'letmein',
      purchaseNote: 'Your licence key is inside',
      downloads: [{ id: 'a', name: 'Pack', file: '/files/pack.zip' }],
    });
    await core.products.createVariation(product.id, {
      regularPrice: '9.0000',
      downloads: [{ id: 'b', name: 'Large', file: '/files/large.zip' }],
    });
    await core.products.createVariation(product.id, { regularPrice: '1.0000', enabled: false });

    for (const path of [
      '/api/v1/products',
      `/api/v1/products/${product.id}`,
      `/api/v1/products/${product.id}/variations`,
    ]) {
      const seen = await (await raw.request(path)).text();
      expect(seen, path).not.toMatch(/\.zip|letmein|licence key/);
    }
    const offered = await read<unknown[]>(raw.request(`/api/v1/products/${product.id}/variations`));
    expect(offered).toHaveLength(1);

    expect(await read(app.request(`/api/v1/products/${product.id}`))).toMatchObject({
      postPassword: 'letmein',
      downloads: [{ file: '/files/pack.zip' }],
    });
    const all = await read<unknown[]>(app.request(`/api/v1/products/${product.id}/variations`));
    expect(all).toHaveLength(2);
  });

  it('shows approved reviews without the email address', async () => {
    const { core, app, raw } = await boot();
    const product = await core.products.create({ name: 'Mug', regularPrice: '5.0000' });
    for (const status of ['approved', 'pending', 'spam'] as const) {
      await core.db.drizzle.insert(core.db.schema.reviews).values({
        productId: product.id,
        rating: 5,
        content: `A ${status} review`,
        status,
        authorName: 'Ada',
        authorEmail: 'ada@example.com',
        dateCreated: new Date().toISOString(),
      });
    }
    const seen = await read<Record<string, unknown>[]>(raw.request('/api/v1/products-reviews'));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ content: 'A approved review', authorName: 'Ada', rating: 5 });
    expect(JSON.stringify(seen)).not.toContain('ada@example.com');

    const all = await read<Record<string, unknown>[]>(app.request('/api/v1/products-reviews'));
    expect(all).toHaveLength(3);
    expect(all[0]).toMatchObject({ authorEmail: 'ada@example.com' });
  });

  it('treats a signed-in customer as a shopper, and says so when a login has ended', async () => {
    const { raw, auth, draft } = await shopWithDraft();
    await auth.register({ email: 'shopper@example.com', password: 'shopper-password' });
    const { token } = await auth.login('shopper@example.com', 'shopper-password');
    const as = (bearer: string) => ({ headers: { Authorization: `Bearer ${bearer}` } });

    expect(names(await read(raw.request('/api/v1/products', as(token))))).toEqual(['Live']);
    expect((await raw.request('/api/v1/products?status=any', as(token))).status).toBe(403);
    expect((await raw.request(`/api/v1/products/${draft.id}`, as(token))).status).toBe(404);
    // Otherwise the admin would show half a catalog instead of the login page.
    expect((await raw.request('/api/v1/products', as('ended'))).status).toBe(401);
  });
});
