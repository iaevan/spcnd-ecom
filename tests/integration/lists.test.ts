import { createSpcndApp } from 'spcnd-ecom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { databases, freshDatabase } from './databases.js';

/** Finding, counting and changing many products and orders, where each database has its own way. */

type App = Awaited<ReturnType<typeof createSpcndApp>>;

for (const db of databases) {
  describe.skipIf(!db.url)(`the lists on ${db.name}`, () => {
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

    it('finds, sorts, counts, copies and changes products alike', async () => {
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

    it('finds, counts and changes orders and customers alike', async () => {
      const { products, orders, customers } = app.core;
      const mug = await products.create({ name: 'Blue mug', regularPrice: '9.0000' });
      const order = async (firstName: string, lastName: string, quantity: number) => {
        const { id } = await orders.create({ billing: { firstName, lastName } });
        await orders.addProduct(id, mug.id, quantity);
        await orders.calculateTotals(id);
        await orders.setStatus(id, 'processing');
        return id;
      };
      const ada = await order('Ada', 'Lovelace', 3);
      const riya = await order('Riya', 'Sen', 12);
      const found = async (query: Parameters<typeof orders.list>[0]) =>
        (await orders.list({ orderBy: 'total', order: 'asc', ...query })).items.map((o) => o.id);
      expect(await found({ search: 'LOVELACE ada' })).toEqual([ada]);
      expect(await found({ search: `#${riya}` })).toEqual([riya]);
      expect(await found({ search: 'MUG', productId: mug.id })).toEqual([ada, riya]);
      expect(await found({ after: new Date(Date.now() + 60_000).toISOString() })).toEqual([]);
      const { items } = await orders.list({ search: 'riya' });
      expect(await orders.summarize(items)).toMatchObject([{ id: riya, itemCount: 12 }]);

      const { changed, failed } = await orders.setStatuses([ada, 999], 'completed');
      expect([changed, failed.length]).toEqual([[ada], 1]);
      await orders.trash(riya);
      expect(await found({})).toEqual([ada]);
      expect(await orders.counts()).toMatchObject({
        all: 1,
        completed: 1,
        processing: 0,
        trash: 1,
      });

      await customers.create({ email: 'ada@example.com', firstName: 'Ada', lastName: 'Lovelace' });
      expect((await customers.list({ search: 'ada LOVE' })).total).toBe(1);
      expect((await customers.list({ search: 'ada_' })).total).toBe(0);
    });
  });
}
