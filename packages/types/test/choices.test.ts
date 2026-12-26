import { describe, expect, it } from 'vitest';
import { type ProductChoices, canChoose, findVariation } from '../src/index.js';

const variation = (id: number, Colour: string, Size: string, available = true) => ({
  id,
  attributes: { Colour, Size },
  price: '20.0000',
  regularPrice: '20.0000',
  onSale: false,
  imageId: null,
  available,
});

const tee: ProductChoices = {
  options: [
    { name: 'Colour', values: ['Black', 'White'] },
    { name: 'Size', values: ['S', 'L'] },
  ],
  variations: [
    variation(1, 'Black', 'S', false),
    variation(2, 'Black', 'L'),
    variation(3, 'White', 'S'),
  ],
  selected: {},
};

describe('choosing a variation', () => {
  it('finds it once every option has a value', () => {
    expect(findVariation(tee, { Colour: 'Black' })).toBeUndefined();
    expect(findVariation(tee, { Colour: 'Black', Size: 'L' })?.id).toBe(2);
    expect(findVariation(tee, { Colour: 'White', Size: 'L' })).toBeUndefined();
  });

  it('knows which values lead to something in stock', () => {
    expect(canChoose(tee, {}, 'Size', 'S')).toBe(true);
    expect(canChoose(tee, { Colour: 'Black' }, 'Size', 'S')).toBe(false);
    expect(canChoose(tee, { Colour: 'White' }, 'Size', 'L')).toBe(false);
    // The value of the option itself doesn't stand in its own way.
    expect(canChoose(tee, { Colour: 'Black', Size: 'L' }, 'Colour', 'Black')).toBe(true);
  });

  it('lets an "any size" variation stand in, and prefers the exact one', () => {
    const moved = { ...tee, variations: [variation(9, 'Black', ''), variation(2, 'Black', 'L')] };
    expect(findVariation(moved, { Colour: 'Black', Size: 'S' })?.id).toBe(9);
    expect(findVariation(moved, { Colour: 'Black', Size: 'L' })?.id).toBe(2);
  });
});
