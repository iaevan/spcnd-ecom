import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, json } from './helpers.js';

/** Finding products, copying one, and changing many at once, as staff do in the admin. */

type App = Awaited<ReturnType<typeof createApp>>;
type Body = Record<string, unknown>;
type Saved = Body & { id: number; name: string };

let open: App;
beforeEach(async () => {
  open = await createApp();
});
afterEach(async () => {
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
const make = async (body: Body) => {
  const made = await call<Saved>('POST', '/products', body);
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body;
};
const get = async (id: number) => (await call<Saved>('GET', `/products/${id}`)).body;
const variationsOf = async (id: number) =>
  (await call<Saved[]>('GET', `/products/${id}/variations`)).body;
const names = async (query: string) =>
  (await call<Saved[]>('GET', `/products?status=any&${query}`)).body.map((p) => p.name);

const counted = (stockQuantity: number, more: Body = {}) => ({
  manageStock: true,
  stockQuantity,
  ...more,
});
const twoSizes = (name: string, small: Body, large: Body) => ({
  name,
  regularPrice: '20',
  options: [{ name: 'Size', values: ['S', 'L'] }],
  variations: [
    { attributes: { Size: 'S' }, ...small },
    { attributes: { Size: 'L' }, ...large },
  ],
});

describe('finding products', () => {
  it('looks at the name, SKU, barcode and tags, and at the variations', async () => {
    await make({ name: 'Mug 100% clay', sku: 'MUG-1', tagNames: ['Kitchen'] });
    await make({ name: 'Pen', globalUniqueId: '4006381333931' });
    await make(twoSizes('Shirt', { sku: 'TEE_S' }, { globalUniqueId: '5901234123457' }));
    for (const [words, found] of [
      ['mug', ['Mug 100% clay']],
      ['MUG-1', ['Mug 100% clay']],
      ['kitch', ['Mug 100% clay']],
      ['0063813', ['Pen']],
      ['tee_', ['Shirt']],
      ['5901234123457', ['Shirt']],
      // These two mean something to a database, and nothing to a shop owner.
      ['100%25', ['Mug 100% clay']],
      ['e_n', []],
    ] as const) {
      expect(await names(`search=${words}`), words).toEqual(found);
    }
  });

  it('finds what is inside a category further down', async () => {
    const top = await call<Saved>('POST', '/products-categories', { name: 'Apparel' });
    const inside = await call<Saved>('POST', '/products-categories', {
      name: 'Tops',
      parentId: top.body.id,
    });
    const deep = await call<Saved>('POST', '/products-categories', {
      name: 'Tees',
      parentId: inside.body.id,
    });
    await make({ name: 'Tee', categoryIds: [deep.body.id] });
    await make({ name: 'Belt', categoryIds: [top.body.id] });
    await make({ name: 'Mug' });
    const by = 'orderby=title';
    expect(await names(`category=${top.body.id}&${by}`)).toEqual(['Belt', 'Tee']);
    expect(await names(`category=${inside.body.id}&${by}`)).toEqual(['Tee']);
  });

  it('shows what is running low, and counts it for the tabs', async () => {
    await open.core.settings.set('notify_low_stock_amount', 3);
    await make({ name: 'Few', ...counted(3) });
    await make({ name: 'Plenty', ...counted(4) });
    await make({ name: 'Warned early', ...counted(9, { lowStockAmount: 10 }) });
    await make({ name: 'Warned late', ...counted(2, { lowStockAmount: 1 }) });
    await make({ name: 'Gone', ...counted(0) });
    await make({ name: 'Not counted' });
    await make({ name: 'Draft', status: 'draft', ...counted(1) });
    const own = (stockQuantity: number, more: Body = {}) => ({
      manageStock: 'yes',
      stockQuantity,
      ...more,
    });
    await make(twoSizes('One size low', own(50), own(1)));
    await make(twoSizes('Low by its own number', own(50), own(8, { lowStockAmount: 8 })));
    await make(twoSizes('One size gone', own(50), own(0)));
    await make({ name: 'In the bin', ...counted(1), status: 'trash' });

    expect(await names('low_stock=true&orderby=id&order=asc')).toEqual([
      'Few',
      'Warned early',
      'Draft',
      'One size low',
      'Low by its own number',
    ]);
    expect((await call('GET', '/products-counts')).body).toEqual({
      all: 10,
      publish: 9,
      draft: 1,
      pending: 0,
      private: 0,
      trash: 1,
      lowStock: 5,
      outOfStock: 1,
    });
    expect((await send(open.raw, 'GET', '/products-counts')).status).toBe(401);
    // The home screen's report goes by the same numbers.
    const report = (await call<{ lowStock: Saved[] }>('GET', '/reports/stock')).body;
    expect(report.lowStock.map((p) => p.name)).toContain('Warned early');
    expect(report.lowStock.map((p) => p.name)).not.toContain('Warned late');
  });

  it('sorts by what is left and by the last change, either way', async () => {
    const own = (stockQuantity: number) => ({ manageStock: 'yes', stockQuantity });
    const seven = await make({ name: 'Seven', ...counted(7) });
    await make({ name: 'Not counted' });
    await make(twoSizes('Two of one size', own(50), own(2)));
    await make({ name: 'Nine', ...counted(9) });
    const left = ['Two of one size', 'Seven', 'Nine'];
    expect(await names('orderby=stock&order=asc')).toEqual([...left, 'Not counted']);
    expect(await names('orderby=stock&order=desc')).toEqual([...left.reverse(), 'Not counted']);

    await new Promise((resolve) => setTimeout(resolve, 5));
    await call('PUT', `/products/${seven.id}`, { featured: true });
    expect((await names('orderby=modified'))[0]).toBe('Seven');
    expect((await call('GET', '/products?orderby=colour')).status).toBe(400);
  });
});

describe('copying a product', () => {
  it('makes a draft with everything but its numbers and its sales', async () => {
    const cap = await make({ name: 'Cap' });
    const tops = await call<Saved>('POST', '/products-categories', { name: 'Tops' });
    const original = await make({
      ...twoSizes(
        'Shirt',
        { sku: 'S-1', globalUniqueId: '4006381333931', cost: '7', manageStock: 'yes' },
        { regularPrice: '22', enabled: false },
      ),
      sku: 'SHIRT',
      globalUniqueId: '5901234123457',
      cost: '8',
      brandName: 'Aarong',
      tagNames: ['Winter'],
      categoryIds: [tops.body.id],
      crosssellIds: [cap.id],
      seoTitle: 'A warm shirt',
      extraFields: [{ name: 'Care', value: 'Wash cold' }],
    });
    const [small] = await variationsOf(original.id);
    await call('PUT', `/products/${original.id}/variations/${small?.id}`, { stockQuantity: 12 });
    const { products } = open.core.db.schema;
    await open.core.db.drizzle.update(products).set({ totalSales: 5, reviewCount: 2 });

    const { status, body: copy } = await call<Saved>('POST', `/products/${original.id}/duplicate`);
    expect(status).toBe(201);
    expect(copy).toMatchObject({
      name: 'Shirt (copy)',
      slug: 'shirt-copy',
      status: 'draft',
      type: 'variable',
      price: '20.0000',
      cost: '8.0000',
      sku: null,
      globalUniqueId: null,
      totalSales: 0,
      reviewCount: 0,
      brand: { name: 'Aarong' },
      tags: [{ name: 'Winter' }],
      categories: [{ name: 'Tops' }],
      crosssellIds: [cap.id],
      seoTitle: 'A warm shirt',
      extraFields: [{ name: 'Care', value: 'Wash cold' }],
      options: [{ name: 'Size', values: ['S', 'L'] }],
    });
    expect(await variationsOf(copy.id)).toMatchObject([
      // Counted, and none there yet: the copy's stock isn't the original's.
      {
        attributes: { Size: 'S' },
        sku: null,
        globalUniqueId: null,
        cost: '7.0000',
        stockQuantity: 0,
      },
      { attributes: { Size: 'L' }, regularPrice: '22.0000', enabled: false },
    ]);
    expect(await variationsOf(original.id)).toMatchObject([{ sku: 'S-1', stockQuantity: 12 }, {}]);
  });

  it('starts a counted product at zero', async () => {
    const { id } = await make({ name: 'Mug', regularPrice: '9', ...counted(6) });
    expect((await call('POST', `/products/${id}/duplicate`)).body).toMatchObject({
      stockQuantity: 0,
      stockStatus: 'outofstock',
      price: '9.0000',
    });
    const named = await call('POST', `/products/${id}/duplicate`, { name: 'Tasse' });
    expect(named.body).toMatchObject({ name: 'Tasse', slug: 'tasse' });
    expect((await call('POST', `/products/${id}/duplicate`, { name: '' })).status).toBe(400);
    expect((await call('POST', '/products/999/duplicate')).status).toBe(404);
  });
});

describe('changing many products at once', () => {
  const many = (ids: number[], changes: Body) =>
    call<{ changed: number[]; failed: Body[] }>('POST', '/products/bulk', { ids, ...changes });

  it('raises prices, and each variation has its own', async () => {
    const mug = await make({ name: 'Mug', regularPrice: '9.99' });
    const shirt = await make(twoSizes('Shirt', {}, { regularPrice: '22' }));
    // The same one twice is still raised once.
    const { status, body } = await many([mug.id, shirt.id, mug.id], { regularPrice: '+10%' });
    expect(status).toBe(200);
    expect(body).toEqual({ changed: [mug.id, shirt.id], failed: [] });
    expect((await get(mug.id)).price).toBe('10.9900');
    expect((await variationsOf(shirt.id)).map((v) => v.price)).toEqual(['22.0000', '24.2000']);
    expect((await get(shirt.id)).price).toBe('22.0000');
  });

  it('puts products on sale for some days, and ends the sale', async () => {
    const mug = await make({ name: 'Mug', regularPrice: '9.99' });
    const shirt = await make(twoSizes('Shirt', {}, { regularPrice: '22' }));
    const ids = [mug.id, shirt.id];
    const dateOnSaleTo = '2099-01-12T00:00:00.000Z';
    await many(ids, { salePrice: '-20%', dateOnSaleTo });
    expect(await get(mug.id)).toMatchObject({ price: '7.9900', salePrice: '7.9900', dateOnSaleTo });
    expect(await variationsOf(shirt.id)).toMatchObject([
      { salePrice: '16.0000', dateOnSaleTo },
      { salePrice: '17.6000', dateOnSaleTo },
    ]);
    expect(await names('on_sale=true&orderby=id&order=asc')).toEqual(['Mug', 'Shirt']);

    await many(ids, { salePrice: null });
    expect(await get(mug.id)).toMatchObject({
      price: '9.9900',
      salePrice: null,
      dateOnSaleTo: null,
    });
    expect(await names('on_sale=true')).toEqual([]);
  });

  it('adds and takes away tags and categories, and leaves the others', async () => {
    const tops = await call<Saved>('POST', '/products-categories', { name: 'Tops' });
    const sale = await call<Saved>('POST', '/products-categories', { name: 'Sale' });
    const mug = await make({ name: 'Mug', tagNames: ['Kitchen', 'New'] });
    const shirt = await make({ name: 'Shirt', tagNames: ['New'], categoryIds: [tops.body.id] });
    const { body } = await many([mug.id, shirt.id], {
      addTagNames: ['Winter', 'kitchen'],
      removeTagNames: ['new'],
      addCategoryIds: [sale.body.id],
      removeCategoryIds: [tops.body.id],
      brandName: 'Aarong',
      featured: true,
    });
    expect(body.failed).toEqual([]);
    const words = async (id: number) => {
      const { tags, categories, brand, featured } = await get(id);
      const list = (terms: unknown) => (terms as Saved[]).map((term) => term.name).sort();
      return [list(tags), list(categories), (brand as Saved).name, featured];
    };
    expect(await words(mug.id)).toEqual([['Kitchen', 'Winter'], ['Sale'], 'Aarong', true]);
    expect(await words(shirt.id)).toEqual([['Kitchen', 'Winter'], ['Sale'], 'Aarong', true]);
  });

  it('says which ones it could not change, and changes the rest', async () => {
    const pen = await make({ name: 'Pen', regularPrice: '2' });
    const mug = await make({ name: 'Mug', regularPrice: '9', salePrice: '8' });
    const free = await make({ name: 'Leaflet' });
    const { status, body } = await many([pen.id, mug.id, free.id, 999], { regularPrice: '-1.5' });
    expect(status).toBe(200);
    expect(body.changed).toEqual([pen.id, free.id]);
    expect(body.failed).toMatchObject([
      { id: mug.id, field: 'salePrice', message: expect.stringMatching(/lower than the price/) },
      { id: 999, code: 'product_not_found' },
    ]);
    expect((await get(pen.id)).price).toBe('0.5000');
    expect((await get(mug.id)).regularPrice).toBe('9.0000');
    // Without a price there is nothing to lower.
    expect((await get(free.id)).price).toBeNull();
  });

  it('puts them in the bin and takes them out again', async () => {
    const ids = [(await make({ name: 'Pen' })).id, (await make({ name: 'Mug' })).id];
    await many(ids, { status: 'trash' });
    expect(await names('')).toEqual([]);
    await many(ids, { status: 'draft' });
    expect(await names('orderby=title')).toEqual(['Mug', 'Pen']);
  });

  it('refuses what it cannot read, before anything changes', async () => {
    const { id } = await make({ name: 'Pen', regularPrice: '2' });
    for (const [body, field] of [
      [{ ids: [], featured: true }, 'ids'],
      [{ ids: [id], regularPrice: '10%' }, 'regularPrice'],
      [{ ids: [id], regularPrice: null }, 'regularPrice'],
      [{ ids: [id], salePrice: 'half' }, 'salePrice'],
      [{ ids: [id], sku: 'X' }, 'sku'],
      [{ ids: Array.from({ length: 101 }, (_, n) => n + 1), featured: true }, 'ids'],
    ] as const) {
      const answer = await call('POST', '/products/bulk', body);
      expect(answer, JSON.stringify(body)).toMatchObject({ status: 400, body: { field } });
    }
    expect((await get(id)).price).toBe('2.0000');
    const stranger = await send(open.raw, 'POST', '/products/bulk', { ids: [id], featured: true });
    expect(stranger.status).toBe(401);
  });
});
