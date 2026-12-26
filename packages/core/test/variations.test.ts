import { afterEach, describe, expect, it } from 'vitest';
import type { ProductVariation, SpcndCore } from '../src/index.js';
import { createTestCore, seedProduct } from './helpers.js';

/** Options such as size and colour, and the variations they add up to. */

let core: SpcndCore;
afterEach(() => core.close());

const COLOUR = { name: 'Colour', values: ['Black', 'White'] };
const SIZE = { name: 'Size', values: ['S', 'L'] };

const label = (row: ProductVariation) => Object.values(row.attributes).join(' / ');
async function rows(productId: number) {
  return core.products.getVariations(productId);
}
async function labels(productId: number) {
  return (await rows(productId)).map(label);
}
async function find(productId: number, name: string) {
  const row = (await rows(productId)).find((r) => label(r) === name);
  if (!row) throw new Error(`no variation ${name}`);
  return row;
}

async function tee() {
  core = await createTestCore();
  return core.products.create({
    name: 'Nebula Tee',
    regularPrice: '25.0000',
    salePrice: '20.0000',
    options: [COLOUR, SIZE],
  });
}

describe('options and variations', () => {
  it('makes one variation per combination, in the order of the options', async () => {
    const product = await tee();
    expect(product.type).toBe('variable');
    expect(product.price).toBe('20.0000');
    expect(product.regularPrice).toBeNull();
    expect(product.attributes).toMatchObject([
      { name: 'Colour', position: 0, variation: true, options: ['Black', 'White'] },
      { name: 'Size', position: 1, variation: true, options: ['S', 'L'] },
    ]);
    expect(await labels(product.id)).toEqual(['Black / S', 'Black / L', 'White / S', 'White / L']);
    expect(await find(product.id, 'White / L')).toMatchObject({
      attributes: { Colour: 'White', Size: 'L' },
      regularPrice: '25.0000',
      salePrice: '20.0000',
      price: '20.0000',
      enabled: true,
    });
  });

  it('saves what each variation costs and has in the same go', async () => {
    const product = await tee();
    const saved = await core.products.update(product.id, {
      name: 'Nebula Tee 2',
      variations: [
        {
          attributes: { Colour: 'Black', Size: 'L' },
          regularPrice: '30.0000',
          salePrice: null,
          sku: 'TEE-B-L',
          manageStock: 'yes',
          stockQuantity: 3,
        },
        { attributes: { Colour: 'White', Size: 'S' }, enabled: false },
      ],
    });
    expect(saved).toMatchObject({ name: 'Nebula Tee 2', price: '20.0000' });
    expect(await find(product.id, 'Black / L')).toMatchObject({
      price: '30.0000',
      sku: 'TEE-B-L',
      stockQuantity: 3,
      stockStatus: 'instock',
    });
    expect((await find(product.id, 'White / S')).enabled).toBe(false);
    expect((await find(product.id, 'Black / S')).price).toBe('20.0000');
  });

  it('adds a value without touching the others, priced like its nearest neighbour', async () => {
    const product = await tee();
    const black = await find(product.id, 'Black / L');
    await core.products.update(product.id, {
      variations: [
        { id: black.id, regularPrice: '32.0000', salePrice: null },
        { attributes: { Colour: 'Black', Size: 'S' }, regularPrice: '32.0000', salePrice: null },
      ],
    });
    await core.products.update(product.id, {
      options: [COLOUR, { name: 'Size', values: ['S', 'M', 'L'] }],
    });
    expect(await labels(product.id)).toEqual([
      'Black / S',
      'Black / M',
      'Black / L',
      'White / S',
      'White / M',
      'White / L',
    ]);
    expect((await find(product.id, 'Black / L')).id).toBe(black.id);
    expect((await find(product.id, 'Black / M')).price).toBe('32.0000');
    expect((await find(product.id, 'White / M')).price).toBe('20.0000');
  });

  it('takes away the variations of a value that goes', async () => {
    const product = await tee();
    await core.products.update(product.id, { options: [COLOUR, { name: 'Size', values: ['L'] }] });
    expect(await labels(product.id)).toEqual(['Black / L', 'White / L']);
  });

  it('keeps a variation when its value or option is renamed', async () => {
    const product = await tee();
    const before = await rows(product.id);
    await core.products.update(product.id, {
      variations: before.map((r) => ({ id: r.id, manageStock: 'yes', stockQuantity: 7 })),
    });
    await core.products.update(product.id, {
      options: [{ name: 'Color', values: ['Ink', 'White'] }, SIZE],
      variations: before.map((r) => ({
        id: r.id,
        attributes: {
          Color: r.attributes.Colour === 'Black' ? 'Ink' : 'White',
          Size: r.attributes.Size as string,
        },
      })),
    });
    const after = await rows(product.id);
    expect(after.map((r) => r.id)).toEqual(before.map((r) => r.id));
    expect(after.map(label)).toEqual(['Ink / S', 'Ink / L', 'White / S', 'White / L']);
    expect(after.every((r) => r.stockQuantity === 7)).toBe(true);
  });

  it('keeps the first value of a new option for what was there', async () => {
    const product = await tee();
    const before = await rows(product.id);
    await core.products.update(product.id, {
      options: [COLOUR, SIZE, { name: 'Fit', values: ['Regular', 'Slim'] }],
    });
    expect(await labels(product.id)).toHaveLength(8);
    expect((await find(product.id, 'Black / S / Regular')).id).toBe(before[0]?.id);
  });

  it('becomes a simple product again when its options go, and keeps a price', async () => {
    const product = await tee();
    const simple = await core.products.update(product.id, { options: [] });
    expect(simple).toMatchObject({
      type: 'simple',
      regularPrice: '25.0000',
      salePrice: '20.0000',
      price: '20.0000',
      attributes: [],
    });
    expect(await rows(product.id)).toEqual([]);
  });

  it('keeps facts that are not options', async () => {
    core = await createTestCore();
    const material = {
      id: 0,
      name: 'Material',
      position: 0,
      visible: true,
      variation: false,
      options: ['Cotton'],
    };
    const product = await seedProduct(core, { attributes: [material] });
    const saved = await core.products.update(product.id, { options: [SIZE] });
    expect(saved.attributes).toMatchObject([
      { name: 'Size', position: 0, variation: true },
      { name: 'Material', position: 1, variation: false, options: ['Cotton'] },
    ]);
  });

  it('leaves the "any size" variations of a moved shop alone', async () => {
    core = await createTestCore();
    const product = await seedProduct(core, { type: 'variable', regularPrice: null });
    const any = await core.products.createVariation(product.id, {
      regularPrice: '9.0000',
      attributes: { Colour: 'Black', Size: '' },
    });
    await core.products.update(product.id, { options: [COLOUR, SIZE] });
    const after = await rows(product.id);
    expect(after.find((r) => r.id === any.id)?.attributes).toEqual({ Colour: 'Black', Size: '' });
    expect(after.map(label).sort()).toEqual(['Black / ', 'White / L', 'White / S']);
  });

  it('swaps two SKUs, and refuses one that is taken', async () => {
    const product = await tee();
    const [a, b] = await rows(product.id);
    const skus = (one: string, two: string) => ({
      variations: [
        { id: a?.id, sku: one },
        { id: b?.id, sku: two },
      ],
    });
    await core.products.update(product.id, skus('A', 'B'));
    await core.products.update(product.id, skus('B', 'A'));
    expect((await rows(product.id)).slice(0, 2).map((r) => r.sku)).toEqual(['B', 'A']);

    await expect(core.products.update(product.id, skus('C', 'C'))).rejects.toThrow(/"C"/);
    await seedProduct(core, { sku: 'TAKEN' });
    await expect(core.products.update(product.id, skus('TAKEN', 'A'))).rejects.toThrow(/TAKEN/);
    expect((await rows(product.id)).slice(0, 2).map((r) => r.sku)).toEqual(['B', 'A']);
  });

  it('says what is wrong with options it cannot use, and changes nothing', async () => {
    const product = await tee();
    const tries: [Parameters<SpcndCore['products']['update']>[1], RegExp][] = [
      [{ options: [{ name: ' ', values: ['S'] }] }, /name/],
      [{ options: [{ name: 'Size', values: [] }] }, /at least one/],
      [{ options: [SIZE, { name: 'size', values: ['M'] }] }, /twice/],
      [{ options: [{ name: 'Size', values: ['S', 'S'] }] }, /twice/],
      [{ variations: [{ attributes: { Colour: 'Pink', Size: 'S' } }] }, /Pink/],
      [
        {
          options: ['A', 'B', 'C'].map((name) => ({
            name,
            values: Array.from({ length: 6 }, (_, i) => `${name}${i}`),
          })),
        },
        /216/,
      ],
    ];
    for (const [input, message] of tries) {
      await expect(core.products.update(product.id, input)).rejects.toThrow(message);
    }
    expect(await labels(product.id)).toHaveLength(4);

    const plain = await seedProduct(core);
    await expect(
      core.products.update(plain.id, { variations: [{ attributes: { Size: 'S' } }] }),
    ).rejects.toThrow(/Add an option/);
  });
});

describe('buying a variation', () => {
  const CART = 'variation-cart';

  it('refuses one without a price', async () => {
    const product = await tee();
    const small = await find(product.id, 'Black / S');
    await core.products.update(product.id, {
      variations: [{ id: small.id, regularPrice: null, salePrice: null }],
    });
    await expect(
      core.cart.addToCart(CART, { productId: product.id, variationId: small.id }),
    ).rejects.toThrow(/cannot be purchased/);
  });

  it('takes it out of the cart when it is switched off or loses its price', async () => {
    const product = await tee();
    const [small, large, white] = await rows(product.id);
    for (const row of [small, large, white]) {
      await core.cart.addToCart(CART, { productId: product.id, variationId: row?.id });
    }
    await core.products.update(product.id, {
      variations: [
        { id: small?.id, enabled: false },
        { id: large?.id, regularPrice: null, salePrice: null },
      ],
    });
    const cart = await core.cart.calculate(CART);
    expect(cart.lines.map((line) => line.variationId)).toEqual([white?.id]);
    expect(cart.totals.subtotalMinor).toBe(200000);
  });
});

describe('what a shopper can choose', () => {
  it('lists the options, what each combination costs and whether it can be had', async () => {
    const product = await tee();
    const [bs, bl, ws] = await rows(product.id);
    await core.products.update(product.id, {
      defaultAttributes: [{ id: 0, name: 'Colour', option: 'White' }],
      variations: [
        { id: bs?.id, manageStock: 'yes', stockQuantity: 0 },
        { id: bl?.id, salePrice: null },
        { id: ws?.id, enabled: false },
      ],
    });
    const choices = await core.products.getChoices(product.id);
    expect(choices.options).toEqual([COLOUR, SIZE]);
    expect(choices.selected).toEqual({ Colour: 'White' });
    expect(
      choices.variations.map((v) => [Object.values(v.attributes).join('/'), v.price, v.available]),
    ).toEqual([
      ['Black/S', '20.0000', false],
      ['Black/L', '25.0000', true],
      ['White/L', '20.0000', true],
    ]);
    expect(choices.variations[2]).toMatchObject({ regularPrice: '25.0000' });
  });

  it('starts on the first one there is to buy', async () => {
    const product = await tee();
    const [first] = await rows(product.id);
    await core.products.update(product.id, {
      variations: [{ id: first?.id, manageStock: 'yes', stockQuantity: 0 }],
    });
    const { selected } = await core.products.getChoices(product.id);
    expect(selected).toEqual({ Colour: 'Black', Size: 'L' });
  });

  it('counts the stock that variations share', async () => {
    const product = await tee();
    await core.products.update(product.id, { manageStock: true, stockQuantity: 0 });
    const { variations } = await core.products.getChoices(product.id);
    expect(variations.some((v) => v.available)).toBe(false);
  });
});
