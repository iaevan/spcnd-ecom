# @spacendigital/cloudflare

Runs a spcnd-ecom shop on Cloudflare Workers: the API, the admin and the nightly jobs.

```ts
// src/index.ts
import { type ShopBindings, SpcndShop, shopWorker } from '@spacendigital/cloudflare';

interface Env extends ShopBindings {
  SPCND_SECRET: string;
}

export class Shop extends SpcndShop<Env> {
  configure(env: Env) {
    return { secret: env.SPCND_SECRET };
  }
}

export default shopWorker<Env>({ location: 'apac' });
```

`configure` returns the options of `createSpcndApp` (payments, email, plugins and so on) without
`db`. [`apps/cloudflare`](../../../apps/cloudflare) is a complete example with its `wrangler.jsonc`.

## How it works

The shop is one Durable Object with its own SQLite database. The engine runs inside it, unchanged.
A small Worker in front serves the admin's files and passes everything else on.

- **Transactions**: `db.transaction()` commits everything or nothing, also when the work waits for
  something halfway, and no other request gets in between. D1 has no such transactions, which is
  why it isn't used ([ADR 2](../../../docs/adr/0002-durable-object-database.md)).
- **Updates**: a new version's migrations run when the shop next starts, all in one transaction.
- **Passwords**: scrypt with OWASP's settings, because Workers refuse PBKDF2 above 100,000 rounds.
  An address gets 20 sign-ins a minute, since each one keeps the shop busy for a moment.
- **Queries**: Cloudflare refuses more than 100 values in a query and searches over 50 bytes (17
  Bangla letters). `fit-query.ts` rewrites those.
- **Work for later**: an email that has to go out later, or once more, wakes the shop at its
  time with an [alarm](https://developers.cloudflare.com/durable-objects/api/alarms/). A shop with
  nothing waiting sleeps on.

`location` is where the shop should live, for example `apac` or `weur`. Cloudflare reads it once,
when the shop is first opened, and never moves a shop.

## What it doesn't do yet

- Product pictures need an address elsewhere. `MediaAdapter` is the place for R2 storage.
- The demo storefront (`apps/demo`) reads the engine directly, so it needs Node. A storefront on
  Cloudflare uses the store API at `/api/store`.
- Email goes through Resend or SendGrid. SMTP is untested here.
- `npx spcnd-ecom db` can't reach the shop's database. The first admin comes from the `seed`.
- Accounts moved over from a Node shop need a password reset.

## Developing

```bash
pnpm --filter @spacendigital/cloudflare test   # inside Cloudflare's own runtime, on your computer
```

`src/migrations.generated.ts` is made from `packages/db/migrations/sqlite` before every build,
since a Worker has no disk to read them from.

Part of [spcnd-ecom](../../../README.md).
