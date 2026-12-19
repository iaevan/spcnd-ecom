import { type WcCompat, createWcCompat } from '@spacendigital/compat-wc';
import { type SpcndApp, createSpcndApp, sqlite } from 'spcnd-ecom';

export const BILLING = {
  firstName: 'Ada',
  lastName: 'Lovelace',
  company: '',
  address1: '1 Analytical Way',
  address2: '',
  city: 'San Francisco',
  state: 'CA',
  postcode: '94103',
  country: 'US',
  email: 'ada@example.com',
  phone: '',
};

export interface World {
  app: SpcndApp;
  wc: WcCompat;
}

/** Fresh app with every built-in plugin and the WC compat layer. */
export async function world(): Promise<World> {
  const app = await createSpcndApp({
    db: sqlite(':memory:'),
    secret: 'compat-test-secret-0123456789',
    auth: { passwordIterations: 1000 },
    email: { send: async () => {} },
  });
  return { app, wc: createWcCompat(app.core.bus) };
}

export async function product(w: World, over: Record<string, unknown> = {}) {
  return w.app.core.products.create({ name: 'Widget', regularPrice: '10.0000', ...over } as never);
}

/** Place a COD order for one product through checkout. */
export async function placeOrder(w: World, cartId = `cart-${Math.random()}`) {
  const p = await product(w);
  await w.app.core.cart.addToCart(cartId, { productId: p.id, quantity: 2 });
  return w.app.core.checkout.processCheckout(cartId, { billing: BILLING, paymentMethod: 'cod' });
}
