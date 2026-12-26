# @spacendigital/api

The Hono REST API.

```ts
import { createApi } from '@spacendigital/api';
const api = createApi(core, { secret: process.env.SPCND_SECRET, secureCookies: true });
export default { fetch: api.fetch };
```

Routes:

- `/api/v1/*`: the native API. Catalog reads are public; everything else needs staff.
- `/api/v3/*`: WooCommerce REST v3 shapes (products, orders incl. create, customers, coupons, batch).
- `/api/store/*`: the storefront (cart, checkout, account, payments) on a signed session cookie.
- `/api/v1/auth/*`: admin login, logout, password reset. `/api/v1/api-keys`: REST keys.
- `/api/webhooks/:provider`: inbound payment webhooks.

Admin calls take a bearer token from login, or an API key as
`Authorization: Basic base64(ck:cs)` (query-string keys only over HTTPS).
Keys are limited by their read / write / read_write permission, and logins are
throttled to 5 tries per 15 minutes.

A product is saved in one call to `/api/v1/products`, with its options and
variations, categories, tags (`tagNames` makes the missing ones), pictures,
linked products, `seoTitle`, `seoDescription` and `extraFields`. A field that
can't be saved answers 400 with its name in `field`, so a form can point at it.

Part of [spcnd-ecom](../../README.md).
