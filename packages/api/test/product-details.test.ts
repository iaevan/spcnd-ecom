import { ReviewsPlugin } from '@spacendigital/reviews';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, json } from './helpers.js';

/** Everything a shop owner fills in on a product, through the REST API. */

type App = Awaited<ReturnType<typeof createApp>>;
type Body = Record<string, unknown>;

let open: App | undefined;
afterEach(async () => {
  await open?.core.close();
  open = undefined;
});

async function boot() {
  open = await createApp([ReviewsPlugin]);
  const { app, raw, core } = open;
  const call = async <T = Body>(method: string, path: string, body?: unknown) => {
    const response = await app.request(`/api/v1${path}`, {
      ...(body === undefined ? {} : json(body)),
      method,
    });
    return { status: response.status, body: (await response.json()) as T, response };
  };
  /** As someone who isn't logged in. */
  const visit = async <T = Body>(path: string) => {
    const response = await raw.request(`/api/v1${path}`);
    return { status: response.status, body: (await response.json()) as T };
  };
  const make = async (body: Body) => {
    const made = await call<Body & { id: number }>('POST', '/products', body);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body;
  };
  return { core, call, visit, make };
}

const picture = (url: string) => ({ url, source: 'external' as const, dateCreated: '2026-12-26' });

describe('a product in full', () => {
  it('gives back everything that was saved, in one answer', async () => {
    const { core, call, visit, make } = await boot();
    const { drizzle, schema } = core.db;
    await drizzle
      .insert(schema.media)
      .values([
        { ...picture('https://img.example/front.jpg'), alt: 'A tee' },
        picture('https://img.example/back.jpg'),
      ]);
    const apparel = await call('POST', '/products-categories', { name: 'Apparel' });
    const winter = await call('POST', '/products-tags', { name: 'Winter' });
    const cap = await make({ name: 'Cap', regularPrice: '12' });
    const socks = await make({ name: 'Socks', regularPrice: '6' });

    const tee = await make({
      name: 'Tee',
      regularPrice: '25',
      options: [{ name: 'Size', values: ['S', 'M'] }],
      categoryIds: [apparel.body.id],
      tagIds: [winter.body.id],
      upsellIds: [cap.id],
      crosssellIds: [socks.id, cap.id],
      imageId: 2,
      galleryImageIds: [1],
      seoTitle: 'Tee in heavy cotton',
      seoDescription: 'Printed by hand.',
    });
    const wanted = {
      name: 'Tee',
      type: 'variable',
      options: [{ name: 'Size', values: ['S', 'M'] }],
      categories: [{ id: apparel.body.id, name: 'Apparel', slug: 'apparel' }],
      tags: [{ id: winter.body.id, name: 'Winter', slug: 'winter' }],
      upsellIds: [cap.id],
      crosssellIds: [cap.id, socks.id],
      groupedIds: [],
      image: { id: 2, url: 'https://img.example/back.jpg' },
      images: [
        { id: 2, url: 'https://img.example/back.jpg' },
        { id: 1, url: 'https://img.example/front.jpg', alt: 'A tee' },
      ],
      seoTitle: 'Tee in heavy cotton',
      seoDescription: 'Printed by hand.',
    };
    expect(tee).toMatchObject(wanted);
    expect((await call('GET', `/products/${tee.id}`)).body).toMatchObject(wanted);
    expect((await visit(`/products/${tee.id}`)).body).toMatchObject(wanted);

    const changed = await call('PUT', `/products/${tee.id}`, {
      seoTitle: '',
      tagIds: [],
      crosssellIds: [cap.id],
    });
    expect(changed.body).toMatchObject({
      ...wanted,
      seoTitle: '',
      tags: [],
      crosssellIds: [cap.id],
    });
  });

  it('can be sent back as it came', async () => {
    const { call, make } = await boot();
    const mug = await make({ name: 'Mug', regularPrice: '14', tagNames: ['Gift'], sku: 'MUG' });
    const saved = await call('PUT', `/products/${mug.id}`, { ...mug, name: 'Meteor mug' });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toMatchObject({ id: mug.id, name: 'Meteor mug', tags: [{ name: 'Gift' }] });
  });

  it('has extra fields for a theme or a plugin, which only staff see here', async () => {
    const { core, call, visit, make } = await boot();
    const extraFields = [
      { name: 'Care', value: 'Wash cold' },
      { name: 'Supplier', value: 'Lisbon' },
    ];
    const tee = await make({ name: 'Tee', extraFields, seoTitle: 'Heavy tee' });
    expect(tee.extraFields).toEqual(extraFields);
    expect(JSON.stringify((await visit(`/products/${tee.id}`)).body)).not.toContain('Lisbon');

    const changed = await call('PUT', `/products/${tee.id}`, { extraFields: [extraFields[0]] });
    expect(changed.body).toMatchObject({ extraFields: [extraFields[0]], seoTitle: 'Heavy tee' });
    const system = await call('PUT', `/products/${tee.id}`, {
      extraFields: [{ name: '_spcnd_seo_title', value: 'x' }],
    });
    expect(system).toMatchObject({ status: 400, body: { field: 'name' } });
    const product = await core.products.get(tee.id);
    expect(await core.products.getDetails(product)).toMatchObject({ seoTitle: 'Heavy tee' });
  });

  it('keeps links to unpublished products from shoppers', async () => {
    const { call, visit, make } = await boot();
    const draft = await make({ name: 'Secret', status: 'draft' });
    const cap = await make({ name: 'Cap', regularPrice: '12' });
    const tee = await make({
      name: 'Tee',
      upsellIds: [draft.id, cap.id],
      crosssellIds: [draft.id],
    });
    expect((await call('GET', `/products/${tee.id}`)).body.upsellIds).toEqual([draft.id, cap.id]);
    expect((await visit(`/products/${tee.id}`)).body).toMatchObject({
      upsellIds: [cap.id],
      crosssellIds: [],
    });
  });

  it('makes a new tag from its name, once', async () => {
    const { call, make } = await boot();
    const tee = await make({ name: 'Tee', tagNames: ['Winter', ' winter ', 'New in'] });
    const mug = await make({ name: 'Mug', tagNames: ['WINTER'] });
    expect((tee.tags as Body[]).map((t) => t.name)).toEqual(['Winter', 'New in']);
    expect(mug.tags).toEqual([(tee.tags as Body[])[0]]);
    expect((await call<Body[]>('GET', '/products-tags')).body).toMatchObject([
      { name: 'New in', count: 1 },
      { name: 'Winter', count: 2 },
    ]);
  });
});

describe('what a product refuses', () => {
  it.each([
    [{ name: ' ' }, 'name', /can't be empty/],
    [{ regularPrice: 'ten' }, 'regularPrice', /like 19\.99/],
    [{ regularPrice: '-1' }, 'regularPrice', /like 19\.99/],
    [{ regularPrice: '10', salePrice: '10' }, 'salePrice', /lower than the price/],
    [{ regularPrice: '10', salePrice: '12' }, 'salePrice', /lower than the price/],
    [{ status: 'live' }, 'status', /publish, draft/],
    [{ backorders: 'maybe' }, 'backorders', /no, yes, notify/],
    [{ featured: 'yes' }, 'featured', /true or false/],
    [{ stockQuantity: 'many' }, 'stockQuantity', /number/],
    [{ weight: -2 }, 'weight', /number/],
    [{ dateOnSaleFrom: 'soon' }, 'dateOnSaleFrom', /date/],
    [{ externalUrl: 'javascript:alert(1)' }, 'externalUrl', /https:/],
    [{ categoryIds: [77] }, 'categoryIds', /77/],
    [{ tagIds: 'winter' }, 'tagIds', /list/],
    [{ upsellIds: [88] }, 'upsellIds', /88/],
    [{ imageId: 99 }, 'imageId', /99/],
    [{ galleryImageIds: [99] }, 'galleryImageIds', /99/],
    [{ sku: 'x'.repeat(101) }, 'sku', /100/],
    [{ priec: '10' }, 'priec', /isn't a field/],
  ])('%j', async (body, field, message) => {
    const { call, make } = await boot();
    const added = await call('POST', '/products', { name: 'Tee', ...body });
    expect(added.status).toBe(400);
    expect(added.body).toMatchObject({ field, message: expect.stringMatching(message) });

    const tee = await make({ name: 'Tee', regularPrice: '20', salePrice: '15' });
    const changed = await call('PUT', `/products/${tee.id}`, body);
    expect(changed.status).toBe(400);
    expect(changed.body).toMatchObject({ field });
    expect((await call('GET', `/products/${tee.id}`)).body).toMatchObject({
      name: 'Tee',
      regularPrice: '20.0000',
      salePrice: '15.0000',
    });
  });

  it('a new price below the sale price it already has', async () => {
    const { call, make } = await boot();
    const tee = await make({ name: 'Tee', regularPrice: '20', salePrice: '15' });
    const cheaper = await call('PUT', `/products/${tee.id}`, { regularPrice: '12' });
    expect(cheaper).toMatchObject({ status: 400, body: { field: 'salePrice' } });
    const both = await call('PUT', `/products/${tee.id}`, { regularPrice: '12', salePrice: '' });
    expect(both.body).toMatchObject({ price: '12.0000', salePrice: null });
  });

  it('a variation with a bad price or an unknown field, and keeps the rest as it was', async () => {
    const { call, make } = await boot();
    const options = [{ name: 'Size', values: ['S', 'M'] }];
    const tee = await make({ name: 'Tee', regularPrice: '20', options });
    for (const [change, field] of [
      [{ regularPrice: 'x' }, 'regularPrice'],
      [{ salePrice: '30' }, 'salePrice'],
      [{ productId: 9, colour: 'red' }, 'colour'],
    ] as const) {
      const variations = [{ attributes: { Size: 'M' }, ...change }];
      const saved = await call('PUT', `/products/${tee.id}`, { name: 'Tea', variations });
      expect(saved, field).toMatchObject({ status: 400, body: { field } });
    }
    const [small] = (await call<{ id: number }[]>('GET', `/products/${tee.id}/variations`)).body;
    const path = `/products/${tee.id}/variations/${small?.id}`;
    expect(await call('PUT', path, { salePrice: '20' })).toMatchObject({ status: 400 });
    expect(await call('PUT', path, { salePrice: '18' })).toMatchObject({
      status: 200,
      body: { price: '18.0000' },
    });
    expect((await call('GET', `/products/${tee.id}`)).body.name).toBe('Tee');
  });

  it("changes to a variation through another product's address", async () => {
    const { call, make } = await boot();
    const tee = await make({ name: 'Tee', options: [{ name: 'Size', values: ['S'] }] });
    const mug = await make({ name: 'Mug' });
    const [small] = (await call<{ id: number }[]>('GET', `/products/${tee.id}/variations`)).body;
    const path = `/products/${mug.id}/variations/${small?.id}`;
    expect((await call('PUT', path, { regularPrice: '1' })).status).toBe(404);
    expect((await call('DELETE', path)).status).toBe(404);
  });

  it('nothing in what fills itself in: an empty SKU is no SKU', async () => {
    const { make } = await boot();
    expect((await make({ name: 'One', sku: '' })).sku).toBeNull();
    expect((await make({ name: 'Two', sku: '  ' })).sku).toBeNull();
  });
});

describe('the list of products', () => {
  it('has a picture and the categories on every row', async () => {
    const { core, call, visit, make } = await boot();
    const { drizzle, schema } = core.db;
    await drizzle.insert(schema.media).values(picture('https://img.example/tee.jpg'));
    const apparel = await call('POST', '/products-categories', { name: 'Apparel' });
    await make({ name: 'Tee', imageId: 1, categoryIds: [apparel.body.id] });
    await make({ name: 'Mug' });
    for (const { body } of [
      await call<Body[]>('GET', '/products?orderby=title'),
      await visit<Body[]>('/products?orderby=title'),
    ]) {
      expect(body).toMatchObject([
        { name: 'Mug', image: null, categories: [] },
        {
          name: 'Tee',
          image: { url: 'https://img.example/tee.jpg' },
          categories: [{ name: 'Apparel' }],
        },
      ]);
    }
  });

  it('leaves deleted products out of "any"', async () => {
    const { call, make } = await boot();
    await make({ name: 'Draft', status: 'draft' });
    const old = await make({ name: 'Old' });
    await call('DELETE', `/products/${old.id}`);
    const names = async (status: string) =>
      (await call<Body[]>('GET', `/products?status=${status}`)).body.map((p) => p.name);
    expect(await names('any')).toEqual(['Draft']);
    expect(await names('trash')).toEqual(['Old']);
  });

  it('shows shoppers what the shop and the search are meant to show', async () => {
    const { call, visit, make } = await boot();
    for (const catalogVisibility of ['visible', 'catalog', 'search', 'hidden']) {
      await make({ name: `Mug ${catalogVisibility}`, catalogVisibility });
    }
    const names = (rows: Body[]) => rows.map((p) => String(p.name).slice(4)).sort();
    expect(names((await visit<Body[]>('/products')).body)).toEqual(['catalog', 'visible']);
    expect(names((await visit<Body[]>('/products?search=mug')).body)).toEqual([
      'search',
      'visible',
    ]);
    expect((await call<Body[]>('GET', '/products')).body).toHaveLength(4);
    const hidden = (await call<Body[]>('GET', '/products?search=hidden')).body[0];
    expect((await visit(`/products/${hidden?.id}`)).status).toBe(200);
  });
});

describe('categories and tags', () => {
  it('can be made, changed and counted', async () => {
    const { call, visit, make } = await boot();
    const apparel = (await call('POST', '/products-categories', { name: 'Apparel' })).body;
    const tees = await call('POST', '/products-categories', {
      name: 'Tees',
      parentId: apparel.id,
      description: 'Soft ones',
    });
    expect(tees.status).toBe(201);
    await make({ name: 'Tee', categoryIds: [apparel.id, tees.body.id] });
    await make({ name: 'Draft', status: 'draft', categoryIds: [apparel.id] });

    const renamed = await call('PUT', `/products-categories/${tees.body.id}`, {
      name: 'T-shirts',
      slug: 'T Shirts',
    });
    expect(renamed.body).toMatchObject({
      name: 'T-shirts',
      slug: 't-shirts',
      parentId: apparel.id,
      description: 'Soft ones',
    });
    expect((await call<Body[]>('GET', '/products-categories')).body).toMatchObject([
      { name: 'Apparel', count: 2 },
      { name: 'T-shirts', count: 1 },
    ]);
    expect((await visit<Body[]>('/products-categories')).body).toMatchObject([
      { name: 'Apparel', count: 1 },
      { name: 'T-shirts', count: 1 },
    ]);
  });

  it('keep the categories inside one that is deleted', async () => {
    const { call, make } = await boot();
    const add = async (name: string, parentId?: unknown) =>
      (await call('POST', '/products-categories', { name, parentId })).body.id;
    const apparel = await add('Apparel');
    const tops = await add('Tops', apparel);
    const tees = await add('Tees', tops);
    const tee = await make({ name: 'Tee', categoryIds: [tops, tees] });

    expect((await call('DELETE', `/products-categories/${tops}`)).status).toBe(200);
    expect((await call<Body[]>('GET', '/products-categories')).body).toMatchObject([
      { name: 'Apparel', parentId: null },
      { name: 'Tees', parentId: apparel },
    ]);
    expect((await call('GET', `/products/${tee.id}`)).body.categories).toMatchObject([
      { name: 'Tees' },
    ]);
  });

  it("can't be inside themselves, or there twice in one place", async () => {
    const { call } = await boot();
    const add = (name: string, parentId?: unknown) =>
      call('POST', '/products-categories', { name, parentId });
    const apparel = (await add('Apparel')).body.id;
    const tops = (await add('Tops', apparel)).body.id;
    for (const parentId of [apparel, tops]) {
      const moved = await call('PUT', `/products-categories/${apparel}`, { parentId });
      expect(moved).toMatchObject({ status: 400, body: { field: 'parentId' } });
    }
    expect(await add('apparel')).toMatchObject({ status: 400, body: { field: 'name' } });
    expect(await add('')).toMatchObject({ status: 400, body: { field: 'name' } });
    expect(await add('Hats', 99)).toMatchObject({ status: 400, body: { field: 'parentId' } });
    // The same name somewhere else is fine, with an address of its own.
    const sale = (await add('Sale')).body.id;
    expect((await add('Tops', sale)).body.slug).toBe('tops-2');
  });

  it('tags can be renamed and deleted', async () => {
    const { call, make } = await boot();
    const tee = await make({ name: 'Tee', tagNames: ['Winter', 'New'] });
    const [winter, fresh] = tee.tags as { id: number }[];
    expect((await call('PUT', `/products-tags/${winter?.id}`, { name: 'Cold days' })).body).toEqual(
      { id: winter?.id, name: 'Cold days', slug: 'winter', description: '' },
    );
    expect(await call('PUT', `/products-tags/${fresh?.id}`, { name: 'cold days' })).toMatchObject({
      status: 400,
      body: { field: 'name' },
    });
    expect((await call('DELETE', `/products-tags/${fresh?.id}`)).status).toBe(200);
    expect((await call('GET', `/products/${tee.id}`)).body.tags).toMatchObject([
      { name: 'Cold days' },
    ]);
    expect((await call('DELETE', `/products-tags/${fresh?.id}`)).status).toBe(404);
  });

  it('are for staff to change', async () => {
    const { call } = await boot();
    const id = (await call('POST', '/products-categories', { name: 'Apparel' })).body.id;
    for (const [method, path] of [
      ['POST', '/products-categories'],
      ['PUT', `/products-categories/${id}`],
      ['DELETE', `/products-categories/${id}`],
      ['DELETE', '/products-tags/1'],
      ['DELETE', '/products-reviews/1'],
    ] as const) {
      const response = await open?.raw.request(`/api/v1${path}`, { ...json({}), method });
      expect(response?.status, `${method} ${path}`).toBe(401);
    }
  });
});

describe('reviews', () => {
  async function withReviews() {
    const shop = await boot();
    const mug = await shop.make({ name: 'Mug' });
    const tee = await shop.make({ name: 'Tee' });
    const { call } = shop;
    const { REVIEWS_SERVICE } = await import('@spacendigital/core');
    const reviews = shop.core.container.resolve(REVIEWS_SERVICE);
    const say = (productId: number, rating: number, content: string) =>
      reviews.create({
        productId,
        rating,
        content,
        authorName: 'Ada',
        authorEmail: 'ada@example.com',
      });
    const good = await say(mug.id, 5, 'Lovely');
    const bad = await say(mug.id, 1, 'Buy pills');
    await say(tee.id, 4, 'Fits');
    const rating = async () => (await call('GET', `/products/${mug.id}`)).body.averageRating;
    return { ...shop, mug, tee, good, bad, rating };
  }

  it('can be hidden, shown again and deleted, and the rating follows', async () => {
    const { call, visit, mug, bad, good, rating } = await withReviews();
    expect(await rating()).toBe(3);
    const hidden = await call('PUT', `/products-reviews/${bad}`, { status: 'spam' });
    expect(hidden.body).toMatchObject({ id: bad, status: 'spam', content: 'Buy pills' });
    expect(await rating()).toBe(5);
    expect((await visit<Body[]>(`/products-reviews?product=${mug.id}`)).body).toMatchObject([
      { content: 'Lovely' },
    ]);
    await call('PUT', `/products-reviews/${bad}`, { status: 'approved' });
    expect(await rating()).toBe(3);
    expect((await call('DELETE', `/products-reviews/${good}`)).status).toBe(200);
    expect(await rating()).toBe(1);
    expect((await call('DELETE', `/products-reviews/${good}`)).status).toBe(404);
    expect(await call('PUT', `/products-reviews/${bad}`, { status: 'loved' })).toMatchObject({
      status: 400,
      body: { field: 'status' },
    });
  });

  it('can be listed by status and by product', async () => {
    const { call, bad, mug } = await withReviews();
    await call('PUT', `/products-reviews/${bad}`, { status: 'pending' });
    const pending = await call<Body[]>('GET', '/products-reviews?status=pending');
    expect(pending.body).toMatchObject([{ id: bad, authorEmail: 'ada@example.com' }]);
    expect(pending.response.headers.get('X-WP-Total')).toBe('1');
    expect((await call<Body[]>('GET', `/products-reviews?product=${mug.id}`)).body).toHaveLength(2);
    expect((await call<Body[]>('GET', '/products-reviews?per_page=1&page=2')).body).toHaveLength(1);
  });

  it('of a draft stay with staff', async () => {
    const { call, visit, mug } = await withReviews();
    await call('PUT', `/products/${mug.id}`, { status: 'draft' });
    expect((await visit<Body[]>('/products-reviews')).body).toMatchObject([{ content: 'Fits' }]);
    expect((await visit<Body[]>(`/products-reviews?product=${mug.id}`)).body).toEqual([]);
  });
});
