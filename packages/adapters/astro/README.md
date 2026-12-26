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
AddToCartButton, OptionPicker and ProductPictures components. `apps/demo` is the full example.

A product with sizes or colours needs the picker instead of the button:

```astro
const choices = await store.choices(product); // null without options
---
{choices ? <OptionPicker productId={product.id} choices={choices} format={format} />
         : <AddToCartButton productId={product.id} />}
```

Prices need to know how the shop writes them, from its currency settings:

```astro
const format = await store.priceFormat();
---
<ProductCard product={product} format={format} />
<p>{formatPrice(order.total, inCurrency(format, order.currency))}</p>
```

The pictures and everything else on a product's page:

```astro
const details = await store.details(product); // pictures, tags, seoTitle, extraFields…
---
<ProductPictures product={details} />
```

Choosing a colour in the picker brings that colour's picture up.

Part of [spcnd-ecom](../../../README.md).
