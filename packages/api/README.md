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
- `/api/v1/media`: the shop's pictures. `/api/media/:key` shows one to anyone.
- `/api/webhooks/:provider`: inbound payment webhooks.

Admin calls take a bearer token from login, or an API key as
`Authorization: Basic base64(ck:cs)` (query-string keys only over HTTPS).
Keys are limited by their read / write / read_write permission, and logins are
throttled to 5 tries per 15 minutes.

A product is saved in one call to `/api/v1/products`, with its options and
variations, categories, tags (`tagNames` makes the missing ones), pictures,
linked products, `seoTitle`, `seoDescription` and `extraFields`. A field that
can't be saved answers 400 with its name in `field`, so a form can point at it.

To add a picture, send the file as the body, up to 10 MB:

```sh
curl -u ck:cs --data-binary @front.jpg -H 'Content-Type: image/jpeg' \
  'https://shop.example/api/v1/media?name=front&alt=The%20front'
```

Then give its `id` to a product as `imageId`, or in `galleryImageIds`. The kind
of file is read from its bytes: JPG, PNG, WebP, GIF or AVIF. The file is kept
as it is sent, with any place a phone wrote into it, so shrink photos first.

A checkout page asks `POST /api/store/checkout/preview` with the address, after
every change to it, for the ways to ship there, the tax and the total. Send the
chosen `shippingRateId` and the `totalMinor` that you showed along with the
order: when the total has changed since, the order is refused.

Part of [spcnd-ecom](../../README.md).
