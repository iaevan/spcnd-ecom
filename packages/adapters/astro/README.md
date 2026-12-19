# @spacendigital/astro

Astro integration.

```ts
// src/pages/api/[...path].ts
import { createApiRoute } from '@spacendigital/astro';
export const ALL = createApiRoute(app.api.app);
```

`storefront(core)` gives `.astro` pages direct reads (products by slug,
categories, related products) without an HTTP round trip, and
`@spacendigital/astro/components/*` has drop-in ProductCard, Price and
AddToCartButton components. `apps/demo` is the full example.

Part of [spcnd-ecom](../../../README.md).
