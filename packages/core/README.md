# @spacendigital/core

The engine: products and variations, cart, discounts, totals, checkout, orders
and their status machine, refunds, customers, coupons, stock, settings, sessions,
webhooks, jobs and address rules (states, address formats, postcode checks).
It depends only on interfaces; tax, shipping, payments, email and auth plug in
through the container.

```ts
import { createSpcndCore } from '@spacendigital/core';
import { migrate, sqlite } from '@spacendigital/db';

const db = await sqlite(':memory:').connect();
await migrate(db);
const core = await createSpcndCore({ db, plugins: [] });

const product = await core.products.create({ name: 'Tee', regularPrice: '20.0000' });
await core.cart.addToCart('cart-1', { productId: product.id, quantity: 2 });
const result = await core.checkout.processCheckout('cart-1', { billing, paymentMethod: 'cod' });
```

Behaviour follows WooCommerce: totals round to the store's price decimals
(whole cents by default), order status transitions fire WC's events in WC's
order, stock and coupon usage are adjusted once per order, and sessions use a
signed `customerKey|expiration|expiring|tag` cookie with a 48 hour lifetime.
Money is handled as integer minor units (`Money` from `@spacendigital/types`).

Part of [spcnd-ecom](../../README.md).
