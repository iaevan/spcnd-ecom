import { afterEach, describe, expect, it } from 'vitest';
import { createApp, json } from './helpers.js';

/** Which currency a shop's pages and its admin are told to write prices in. */

let open: Awaited<ReturnType<typeof createApp>> | undefined;
afterEach(async () => {
  await open?.core.close();
  open = undefined;
});

const EURO = {
  currency: 'EUR',
  symbol: '€',
  position: 'right_space',
  decimals: 2,
  decimalSeparator: ',',
  thousandSeparator: '.',
};

async function euroShop() {
  open = await createApp();
  const { app } = open;
  const response = await app.request('/api/v1/settings', {
    ...json({
      currency: 'EUR',
      currency_pos: 'right_space',
      price_decimal_sep: ',',
      price_thousand_sep: '.',
    }),
    method: 'PUT',
  });
  expect(response.status).toBe(200);
  return open;
}

describe("the shop's currency", () => {
  it('is there for anyone to read', async () => {
    const { raw } = await euroShop();
    const response = await raw.request('/api/v1/data/currencies/current');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(EURO);
  });

  it('comes with the cart, after every change to it', async () => {
    const { core, raw } = await euroShop();
    const product = await core.products.create({ name: 'Mug', regularPrice: '5.0000' });
    const added = await raw.request('/api/store/cart/items', json({ productId: product.id }));
    expect(await added.json()).toMatchObject({ cart: { currency: EURO } });
    const headers = { Cookie: added.headers.get('Set-Cookie')?.split(';')[0] ?? '' };
    const cart = await raw.request('/api/store/cart', { headers });
    expect(await cart.json()).toMatchObject({
      currency: EURO,
      totals: { totalMinor: 50_000 },
    });
  });
});
