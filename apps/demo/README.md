# @spacendigital/demo

The Astro demo store: shop, product, category and tag pages, cart, checkout,
login, register, password reset, my account, and the admin at `/spcnd-admin`.

```bash
pnpm --filter @spacendigital/demo dev
```

Environment:

- `SPCND_SECRET`: signs session cookies (a dev fallback is used if unset).
- `SPCND_DEMO_ADMIN_PASSWORD`: password for the seeded admin. If unset, a random one is printed on first boot.
- `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET`: optional, adds Stripe.

`pnpm --filter @spacendigital/demo test:e2e` runs the Playwright purchase flow.

Part of [spcnd-ecom](../../README.md).
