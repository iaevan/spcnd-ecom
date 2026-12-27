import { createSpcndApp } from 'spcnd-ecom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { databases, freshDatabase } from './databases.js';

/** Finding, counting, copying and changing many products, where each database counts its own way. */

type App = Awaited<ReturnType<typeof createSpcndApp>>;

for (const db of databases) {
  describe.skipIf(!db.url)(`the product list on ${db.name}`, () => {
    let app: App;
    let database: Awaited<ReturnType<typeof freshDatabase>>;
    beforeEach(async () => {
      database = await freshDatabase(db);
      app = await createSpcndApp({
        db: database.config,
        secret: 'list-test-secret-0123456789',
        email: { send: async () => {} },
      });
    });
    afterEach(async () => {
      await app.close();
      await database.drop();
    });

    it('finds, sorts, counts, copies and changes prices alike', async () => {
      const { products } = app.core;
      const names = async (query: Parameters<typeof products.list>[0]) =>
        (await products.list({ status: 'any', ...query })).items.map((product) => product.name);
      const mug = await products.create({
        name: 'Mug 50% off',
        sku: 'MUG-1',
        regularPrice: '9.9900',
        manageStock: true,
        stockQuantity: 2,
        tagNames: ['Kitchen'],
      });
      const shirt = await products.create({
        name: 'Shirt',
        regularPrice: '20.0000',
        lowStockAmount: 1,
        options: [{ name: 'Size', values: ['S', 'L'] }],
        variations: [
          { attributes: { Size: 'S' }, manageStock: 'yes', stockQuantity: 40 },
          { attributes: { Size: 'L' }, manageStock: 'yes', stockQuantity: 1, sku: 'TEE-L' },
        ],
      });
      await products.create({ name: 'Pen', manageStock: true, stockQuantity: 3 });
      await products.create({ name: 'Card' });

      for (const [search, found] of [
        ['MUG', ['Mug 50% off']],
        ['kitchen', ['Mug 50% off']],
        ['tee-l', ['Shirt']],
        ['50%', ['Mug 50% off']],
        ['p_n', []],
      ] as const) {
        expect(await names({ search }), search).toEqual(found);
      }
      expect(await names({ lowStock: true, orderBy: 'title' })).toEqual(['Mug 50% off', 'Shirt']);
      const left = ['Shirt', 'Mug 50% off', 'Pen'];
      expect(await names({ orderBy: 'stock', order: 'asc' })).toEqual([...left, 'Card']);
      expect(await names({ orderBy: 'stock' })).toEqual([...left.reverse(), 'Card']);
      expect(await products.counts()).toMatchObject({ all: 4, publish: 4, lowStock: 2 });

      const { changed, failed } = await products.changeMany([mug.id, shirt.id, 999], {
        regularPrice: '+10%',
        salePrice: '-20%',
      });
      expect([changed, failed.length]).toEqual([[mug.id, shirt.id], 1]);
      expect(await products.get(mug.id)).toMatchObject({
        regularPrice: '10.9900',
        price: '8.7900',
      });
      expect(await products.getVariations(shirt.id)).toMatchObject([
        { regularPrice: '22.0000', price: '17.6000' },
        { regularPrice: '22.0000', price: '17.6000' },
      ]);

      // One of the two sizes can't take it, so the shirt stays as it was.
      await products.updateVariation((await products.getVariations(shirt.id))[1]?.id ?? 0, {
        regularPrice: '30.0000',
      });
      const refused = await products.changeMany([shirt.id], { regularPrice: '-10' });
      expect(refused.failed).toMatchObject([{ id: shirt.id, error: { field: 'salePrice' } }]);
      expect((await products.getVariations(shirt.id)).map((v) => v.regularPrice)).toEqual([
        '22.0000',
        '30.0000',
      ]);

      const copy = await products.duplicate(shirt.id);
      expect(copy).toMatchObject({ name: 'Shirt (copy)', status: 'draft', price: '17.6000' });
      expect(await products.getVariations(copy.id)).toMatchObject([
        { stockQuantity: 0, stockStatus: 'outofstock', sku: null },
        { stockQuantity: 0, stockStatus: 'outofstock', sku: null },
      ]);
    });
  });
}
