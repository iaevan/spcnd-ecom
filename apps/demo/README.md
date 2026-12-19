# @spacendigital/demo

The Astro demo store: shop, product, category and tag pages, cart, checkout,
login, register, password reset, my account, and the admin at `/spcnd-admin`.

```bash
pnpm install
pnpm --filter @spacendigital/demo dev
```

`dev` builds the workspace packages the demo imports (through turbo, cached) before
starting Astro, so it also works straight after a `git pull`.

Data lives in `apps/demo/.data/demo.db`. Delete that folder to start from a fresh seed.
A database created by an older version that still has placeholder passwords gets real ones
on the next boot, and the new admin password is printed.

Environment:

- `SPCND_SECRET`: signs session cookies (a dev fallback is used if unset).
- `SPCND_DEMO_ADMIN_PASSWORD`: password for the seeded admin. If unset, a random one is printed on first boot.
- `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET`: optional, adds Stripe.

`pnpm --filter @spacendigital/demo test:e2e` runs the Playwright purchase flow.

Part of [spcnd-ecom](../../README.md).
