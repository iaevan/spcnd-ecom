# @spacendigital/react

A typed client for the storefront API plus React hooks, for custom storefronts.

```ts
import { createClient } from '@spacendigital/react';
const client = createClient({ baseUrl: 'https://shop.example.com' });
await client.cart.addItem({ productId: 12, quantity: 1 });
const cart = await client.cart.get();
```

Part of [spcnd-ecom](../../../README.md).
