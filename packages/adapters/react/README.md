# @spacendigital/react

A typed client for the storefront API plus React hooks, for custom storefronts.

```ts
import { createClient, formatMinor } from '@spacendigital/react';
const client = createClient({ baseUrl: 'https://shop.example.com' });
await client.cart.addItem({ productId: 12, quantity: 1 });
const cart = await client.cart.get();
formatMinor(cart.totals.totalMinor, cart.currency); // "$25.00", or "25,00 €"
```

Part of [spcnd-ecom](../../../README.md).
