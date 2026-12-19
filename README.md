# spcnd-ecom

> **WooCommerce for the JavaScript world.** A MIT-licensed reimplementation of WooCommerce's
> behaviour as an installable TypeScript library.

Products and variations, cart, coupons, checkout, orders, refunds, payments, shipping, tax,
reviews, customers, email, webhooks, reports, a REST API with WooCommerce v3 shapes, an
admin app, and a plugin system that speaks WooCommerce hook names. Built on Hono, Drizzle
and React, on SQLite, PostgreSQL or MySQL.

## Quick start

```bash
npm install spcnd-ecom
npx spcnd-ecom init      # asks about plugins, database, store URL, admin, email, seed data
npm run dev              # API at http://localhost:4321/api, admin at /spcnd-admin
```

Or wire it into your own server:

```ts
import { createSpcndApp, sqlite } from 'spcnd-ecom';

const app = await createSpcndApp({ db: sqlite('./spcnd.db'), secret: process.env.SPCND_SECRET });
export default { fetch: app.api.createHandler() };
```

## What it is

- **An installable library**, not a hosted product. Mount the API in Astro, Hono, Express,
  Remix or anything that speaks `fetch`.
- **WooCommerce behaviour**: totals and rounding, tax rate lookup, shipping zones, coupon
  rules, order status transitions and their events, stock handling, emails and REST v3
  shapes follow WooCommerce trunk. `tests/compat` checks 37 plugin-facing behaviours.
- **Two plugin layers**: a typed bus and container for new JS plugins, plus
  `@spacendigital/compat-wc`, which exposes WooCommerce hook names, options and meta so PHP
  plugins can be ported with mostly mechanical changes.
- **Edge-friendly crypto**: passwords, sessions, webhooks and gateway signatures use
  WebCrypto only; Stripe and PayPal are called over `fetch`.

## What it isn't

- Not a WordPress plugin. There is no PHP runtime.
- Not a hosted SaaS. You run it on your own Node server (Cloudflare Workers is the v2 goal).
- Not a payment processor. It integrates with Stripe, PayPal, Cash on delivery, Bank
  transfer and Cheque.

## Packages

| Package | What it does |
|---|---|
| [`spcnd-ecom`](packages/spcnd-ecom) | `createSpcndApp()` and the `spcnd-ecom` CLI; start here |
| [`@spacendigital/core`](packages/core) | Catalog, cart, checkout, orders, sessions, webhooks, address rules |
| [`@spacendigital/api`](packages/api) | Hono REST API: v1, WooCommerce v3, storefront, auth |
| [`@spacendigital/auth`](packages/auth) | Accounts, passwords, sessions, password reset, API keys |
| [`@spacendigital/payments`](packages/payments) | Offline gateways, Stripe, PayPal, saved payment methods |
| [`@spacendigital/tax`](packages/tax) | WooCommerce tax engine |
| [`@spacendigital/shipping`](packages/shipping) | Zones, flat rate, free shipping, local pickup |
| [`@spacendigital/email`](packages/email) | 22 transactional templates and transports |
| [`@spacendigital/reviews`](packages/reviews) | Reviews, moderation, rating sync |
| [`@spacendigital/analytics`](packages/analytics) | Reports and leaderboards |
| [`@spacendigital/db`](packages/db) | Schemas for three databases, migrations, seeding |
| [`@spacendigital/plugin-system`](packages/plugin-system) | Typed bus, container, plugin contract |
| [`@spacendigital/compat-wc`](packages/compat-wc) | WooCommerce hook, option, meta and REST compatibility |
| [`@spacendigital/types`](packages/types) | Enums, ids, `Money` |
| [`@spacendigital/cli`](packages/cli) | `init`, `db`, `admin` commands |
| [`@spacendigital/astro`](packages/adapters/astro) / [`react`](packages/adapters/react) / [`next`](packages/adapters/next) | Framework adapters (Next is a stub) |
| [`@spacendigital/ui`](packages/ui) | Admin UI components |
| [`apps/admin`](apps/admin) | Admin SPA served at `/spcnd-admin` |
| [`apps/demo`](apps/demo) | Astro demo store with Playwright tests |

## Developing

```bash
pnpm install
pnpm build
pnpm test              # unit tests plus tests/compat and tests/integration
pnpm lint && pnpm typecheck
pnpm depcruise         # enforces the package dependency rules
pnpm test:e2e          # Playwright against apps/demo (needs a Chromium install)
```

Use Node 22 or newer (`.nvmrc` pins 22). If `pnpm install` fails on `better-sqlite3`,
run `pnpm install --reporter=append-only` to see the real error. Usually there is no prebuilt
binary for your Node version and the source build needs Xcode's command line tools
(`xcode-select --install` on macOS); switching to Node 22 (`nvm use`) also avoids the build.

Postgres and MySQL integration runs need `SPCND_TEST_PG_URL` / `SPCND_TEST_MYSQL_URL`
pointing at empty databases.

Docs: `docs/AGENTS.md` is the spec, `docs/DECISIONS.md` records where the build departs from
it, and `docs/RESUME.md` holds the build state. The `docs/woocommerce-*.md` reports are the
behavioural reference.

## License

MIT.