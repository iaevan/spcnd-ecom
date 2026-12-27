import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, json } from './helpers.js';

/** Cost, brand, barcodes, where it comes from, the day it goes live, and the order of links. */

type App = Awaited<ReturnType<typeof createApp>>;
type Body = Record<string, unknown>;
type Saved = Body & { id: number };

let open: App;
beforeEach(async () => {
  open = await createApp();
});
afterEach(async () => {
  vi.useRealTimers();
  await open.core.close();
});

async function send<T = Body>(app: App['app'], method: string, path: string, body?: unknown) {
  const response = await app.request(`/api/v1${path}`, {
    ...(body === undefined ? {} : json(body)),
    method,
  });
  return { status: response.status, body: (await response.json()) as T };
}
const call = <T = Body>(method: string, path: string, body?: unknown) =>
  send<T>(open.app, method, path, body);
/** As someone who isn't logged in. */
const visit = <T = Body>(path: string) => send<T>(open.raw, 'GET', path);
const make = async (body: Body) => {
  const made = await call<Saved>('POST', '/products', body);
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body;
};
const change = async (id: number, body: Body) => {
  const saved = await call<Saved>('PUT', `/products/${id}`, body);
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  return saved.body;
};
const refused = async (method: string, path: string, body: Body) => {
  const { status, body: answer } = await call<Body>(method, path, body);
  expect(status, JSON.stringify(answer)).toBe(400);
  return answer;
};

const shirt = {
  name: 'Shirt',
  regularPrice: '25',
  cost: '8.5',
  options: [{ name: 'Size', values: ['S', 'M'] }],
};

describe('what it costs the shop', () => {
  it('is saved on a product and on a variation, for staff only', async () => {
    const { id } = await make({
      ...shirt,
      variations: [{ attributes: { Size: 'S' }, cost: '9.25' }],
    });
    expect((await call('GET', `/products/${id}`)).body.cost).toBe('8.5000');
    const costs = async () =>
      (await call<Body[]>('GET', `/products/${id}/variations`)).body.map((v) => v.cost);
    // Without a cost of its own, a variation has the product's.
    expect(await costs()).toEqual(['9.2500', null]);

    // A new size starts like the one it's nearest to.
    await change(id, { options: [{ name: 'Size', values: ['S', 'L'] }] });
    expect(await costs()).toEqual(['9.2500', '9.2500']);

    for (const path of ['', '?search=shirt', `/${id}`, `/${id}/variations`, `/${id}/choices`]) {
      const { status, body } = await visit(`/products${path}`);
      expect(status).toBe(200);
      expect(JSON.stringify(body), path).not.toMatch(/"cost"|9\.25|8\.5/);
    }
  });

  it('has to be an amount of money', async () => {
    for (const cost of ['-1', 'free', '1.23456']) {
      expect(await refused('POST', '/products', { name: 'Pen', cost })).toMatchObject({
        field: 'cost',
      });
    }
  });
});

describe('barcode, stock warning and customs', () => {
  it('are saved, the first two for each variation', async () => {
    const own = { globalUniqueId: '4006381333931', lowStockAmount: 3 };
    const { id } = await make({
      ...shirt,
      originCountry: 'bd',
      customsCode: '6109.10.0012',
      variations: [{ attributes: { Size: 'M' }, ...own }],
    });
    expect((await call('GET', `/products/${id}`)).body).toMatchObject({
      originCountry: 'BD',
      customsCode: '6109.10.0012',
    });
    const [small, medium] = (await call<Saved[]>('GET', `/products/${id}/variations`)).body;
    expect(small).toMatchObject({ globalUniqueId: null, lowStockAmount: null });
    expect(medium).toMatchObject(own);

    const path = `/products/${id}/variations/${small?.id}`;
    expect((await call('PUT', path, { lowStockAmount: 1 })).body).toMatchObject({
      lowStockAmount: 1,
    });
  });

  it.each([
    ['originCountry', 'Bangladesh'],
    ['originCountry', 'XX'],
    ['customsCode', 'cotton'],
  ])('says so when %s is "%s"', async (field, value) => {
    expect(await refused('POST', '/products', { name: 'Pen', [field]: value })).toMatchObject({
      field,
    });
  });
});

describe('brands', () => {
  it('are added, changed, counted and removed, and their products stay', async () => {
    const made = await call<Saved>('POST', '/products-brands', { name: 'Aarong' });
    expect(made).toMatchObject({ status: 201, body: { name: 'Aarong', slug: 'aarong' } });
    const { id } = made.body;
    const live = await make({ name: 'Bag', brandId: id });
    await make({ name: 'Draft bag', brandId: id, status: 'draft' });

    expect((await call('GET', `/products/${live.id}`)).body.brand).toEqual({
      id,
      name: 'Aarong',
      slug: 'aarong',
    });
    const counts = async (get: typeof visit) =>
      (await get<Body[]>('/products-brands')).body.map((b) => [b.name, b.count]);
    expect(await counts((path) => call('GET', path))).toEqual([['Aarong', 2]]);
    expect(await counts(visit)).toEqual([['Aarong', 1]]);

    const renamed = await call('PUT', `/products-brands/${id}`, { name: 'Aarong Earth' });
    expect(renamed.body).toMatchObject({ name: 'Aarong Earth', slug: 'aarong' });
    expect((await visit(`/products/${live.id}`)).body.brand).toMatchObject({
      name: 'Aarong Earth',
    });

    expect((await call('DELETE', `/products-brands/${id}`)).status).toBe(200);
    expect((await visit(`/products/${live.id}`)).body).toMatchObject({ brand: null });
    expect((await send(open.raw, 'POST', '/products-brands', { name: 'Mine' })).status).toBe(401);
  });

  it('can be typed on a product, and one with that name is used again', async () => {
    const first = await make({ name: 'Mug', brandName: 'Clay & Co' });
    const second = await make({ name: 'Bowl', brandName: ' clay & co ' });
    expect(first.brand).toMatchObject({ name: 'Clay & Co', slug: 'clay-co' });
    expect(second.brand).toEqual(first.brand);
    expect((await change(first.id, { name: 'Big mug' })).brand).toEqual(first.brand);
    expect((await change(first.id, { brandName: '' })).brand).toBeNull();
    expect((await change(second.id, { brandId: null })).brand).toBeNull();
  });

  it('fill a list of their own', async () => {
    const { brand } = await make({ name: 'Mug', brandName: 'Clay & Co' });
    await make({ name: 'Bag', brandName: 'Aarong' });
    const { body } = await visit<Body[]>(`/products?brand=${(brand as Saved).id}`);
    expect(body.map((product) => product.name)).toEqual(['Mug']);
  });

  it('need a name of their own, and have to exist', async () => {
    await call('POST', '/products-brands', { name: 'Aarong' });
    expect(await refused('POST', '/products-brands', { name: 'aarong' })).toMatchObject({
      field: 'name',
    });
    expect(await refused('POST', '/products', { name: 'Bag', brandId: 99 })).toMatchObject({
      field: 'brandId',
    });
  });

  it('and categories can have a picture', async () => {
    const { drizzle, schema } = open.core.db;
    await drizzle
      .insert(schema.media)
      .values({ url: '/logo.png', source: 'local', dateCreated: '2026-12-27T00:00:00.000Z' });
    for (const kind of ['brands', 'categories']) {
      const made = await call<Saved>('POST', `/products-${kind}`, { name: 'Clay', thumbnailId: 1 });
      expect(made.body, kind).toMatchObject({ thumbnailId: 1 });
      const none = await call('PUT', `/products-${kind}/${made.body.id}`, { thumbnailId: null });
      expect(none.body, kind).toMatchObject({ thumbnailId: null });
      expect(
        await refused('PUT', `/products-${kind}/${made.body.id}`, { thumbnailId: 7 }),
      ).toMatchObject({ field: 'thumbnailId' });
    }
  });
});

describe('the day a product goes live', () => {
  const day = 24 * 60 * 60 * 1000;
  const now = Date.now();
  const at = (days: number) => {
    vi.useFakeTimers({ toFake: ['Date'], now: now + days * day });
  };
  const publishAt = new Date(now + day).toISOString();
  const minute = () => open.core.jobs.run('products.go-live');

  it('puts a draft in the shop by itself', async () => {
    at(0);
    const { id } = await make({ name: 'Eid shirt', status: 'draft', publishAt });
    await minute();
    expect((await visit(`/products/${id}`)).status).toBe(404);
    expect((await call('GET', `/products/${id}`)).body).toMatchObject({ publishAt });

    at(1.001);
    await minute();
    expect((await visit(`/products/${id}`)).status).toBe(200);
    // Taking it back out of the shop is the owner's word from then on.
    expect(await change(id, { status: 'draft' })).toMatchObject({ publishAt: null });
    await minute();
    expect((await visit(`/products/${id}`)).status).toBe(404);
  });

  it('is forgotten when the product goes live earlier, or in the bin', async () => {
    at(0);
    const early = await make({ name: 'Early', status: 'draft', publishAt });
    expect(await change(early.id, { status: 'publish' })).toMatchObject({ publishAt: null });
    const binned = await make({ name: 'Binned', status: 'draft', publishAt });
    await call('DELETE', `/products/${binned.id}`);

    at(2);
    await minute();
    expect((await call('GET', `/products/${binned.id}`)).body).toMatchObject({ status: 'trash' });
  });

  it('is only for a draft, and still to come', async () => {
    at(0);
    for (const body of [
      { publishAt },
      { status: 'private', publishAt },
      { status: 'draft', publishAt: new Date(now - day).toISOString() },
    ]) {
      expect(await refused('POST', '/products', { name: 'Pen', ...body })).toMatchObject({
        field: 'publishAt',
      });
    }
  });
});

it('keeps upsells and cross-sells in the order they were given', async () => {
  const ids: number[] = [];
  for (const name of ['One', 'Two', 'Three']) ids.push((await make({ name })).id);
  const order = [ids[2], ids[0], ids[1]];
  const { id } = await make({ name: 'Set', upsellIds: order, crosssellIds: order });
  expect((await visit(`/products/${id}`)).body).toMatchObject({
    upsellIds: order,
    crosssellIds: order,
  });
  const turned = [...order].reverse();
  expect(await change(id, { crosssellIds: turned })).toMatchObject({
    upsellIds: order,
    crosssellIds: turned,
  });
});
