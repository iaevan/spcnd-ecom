import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { productUpdated } from '../src/events.js';
import type { SpcndCore } from '../src/index.js';
import { createTestCore, seedProduct } from './helpers.js';

const START = '2027-01-10T00:00:00.000Z';
const END = '2027-01-12T00:00:00.000Z';
const at = (time: string) => vi.setSystemTime(new Date(time));

describe('a sale with a first and a last day', () => {
  let core: SpcndCore;
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    at('2027-01-09T12:00:00.000Z');
    core = await createTestCore();
  });
  afterEach(async () => {
    await core.close();
    vi.useRealTimers();
  });

  const sale = {
    regularPrice: '20.0000',
    salePrice: '15.0000',
    dateOnSaleFrom: START,
    dateOnSaleTo: END,
  };
  const passMinute = () => core.jobs.runDue();
  const priceOf = async (id: number) => (await core.products.get(id)).price;
  const onSaleIds = async () =>
    (await core.products.list({ onSale: true })).items.map((product) => product.id);

  it('changes the price in lists when it starts and when it ends', async () => {
    const { id } = await seedProduct(core, sale);
    await passMinute();
    expect(await priceOf(id)).toBe('20.0000');

    at('2027-01-10T00:01:00.000Z');
    await passMinute();
    expect(await priceOf(id)).toBe('15.0000');
    expect(await onSaleIds()).toEqual([id]);
    expect((await core.products.list({ maxPrice: '16.0000' })).total).toBe(1);

    at('2027-01-12T00:01:00.000Z');
    await passMinute();
    expect(await priceOf(id)).toBe('20.0000');
    expect(await onSaleIds()).toEqual([]);
    expect((await core.products.list({ maxPrice: '16.0000' })).total).toBe(0);
  });

  it('changes the "from" price of a product with options', async () => {
    const { id } = await core.products.create({
      name: 'Shirt',
      regularPrice: '20.0000',
      options: [{ name: 'Size', values: ['S', 'L'] }],
      variations: [{ attributes: { Size: 'L' }, ...sale }],
    });
    expect(await priceOf(id)).toBe('20.0000');

    at('2027-01-10T00:01:00.000Z');
    await passMinute();
    expect(await priceOf(id)).toBe('15.0000');
    expect((await core.products.getVariations(id)).map((v) => v.price)).toEqual([
      '20.0000',
      '15.0000',
    ]);

    at('2027-01-12T00:01:00.000Z');
    await passMinute();
    expect(await priceOf(id)).toBe('20.0000');
    expect(await onSaleIds()).toEqual([]);
  });

  it('tells the plugins once, and only about products whose price changed', async () => {
    await seedProduct(core, { name: 'No sale' });
    await seedProduct(core, { name: 'Always on sale', regularPrice: '9', salePrice: '8' });
    // WooCommerce lets a sale price be the same as the price.
    await core.db.drizzle.insert(core.db.schema.products).values({
      name: 'Same price',
      slug: 'same-price',
      regularPrice: '5.0000',
      salePrice: '5.0000',
      price: '5.0000',
      dateOnSaleTo: '2027-01-01T00:00:00.000Z',
      dateCreated: START,
      dateModified: START,
    });
    const { id } = await seedProduct(core, sale);
    const changed: number[] = [];
    core.bus.on(productUpdated, (product) => {
      changed.push(product.id);
    });

    at('2027-01-10T00:01:00.000Z');
    await passMinute();
    at('2027-01-10T00:02:00.000Z');
    await passMinute();
    expect(changed).toEqual([id]);
  });

  it('leaves a product without its price when only the sale had one', async () => {
    const { id } = await seedProduct(core, { ...sale, regularPrice: null, dateOnSaleFrom: null });
    expect(await priceOf(id)).toBe('15.0000');
    at('2027-01-12T00:01:00.000Z');
    await passMinute();
    expect(await priceOf(id)).toBeNull();
  });
});
