# @spacendigital/admin

The admin SPA (Vite + React), served at `/spcnd-admin`.

Staff sign in with their store account (customers are turned away). Screens
cover the dashboard, products, orders, customers, coupons, reports, settings,
webhooks, REST API keys and system status. The session token lives in
`sessionStorage` and is sent as a bearer token.

```bash
pnpm --filter @spacendigital/admin dev
pnpm --filter @spacendigital/admin build   # copied into spcnd-ecom/admin on publish
```

Part of [spcnd-ecom](../../README.md).
