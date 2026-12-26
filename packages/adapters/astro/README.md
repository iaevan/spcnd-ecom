# @spacendigital/astro

Astro integration.

```ts
// src/pages/api/[...path].ts
import { createApiRoute } from '@spacendigital/astro';
export const ALL = createApiRoute(app.api.app);
```

`storefront(core)` gives `.astro` pages direct reads (products by slug,
categories, related products) without an HTTP round trip, and
`@spacendigital/astro/components/*` has drop-in ProductCard, Price,
AddToCartButton and OptionPicker components. `apps/demo` is the full example.

A product with sizes or colours needs the picker instead of the button:

```astro
const choices = await store.choices(product); // null without options
---
{choices ? <OptionPicker productId={product.id} choices={choices} />
         : <AddToCartButton productId={product.id} />}
```

Part of [spcnd-ecom](../../../README.md).
