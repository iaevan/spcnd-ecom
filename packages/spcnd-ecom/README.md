# spcnd-ecom

The batteries-included entry point. `createSpcndApp()` connects the database,
runs migrations, wires every built-in plugin (tax, shipping, payments, reviews,
email, analytics, auth) and returns the core, the REST API and a job runner.

```ts
import { createSpcndApp, sqlite } from 'spcnd-ecom';

const app = await createSpcndApp({
  db: sqlite('./spcnd.db'),
  secret: process.env.SPCND_SECRET, // signs session cookies; required in production
});

const handler = app.api.createHandler(); // (Request) => Promise<Response>
setInterval(() => app.runJobs(), 60_000); // webhooks, emails, session cleanup
```

Options worth knowing:

- `migrate` (default `true`, or `{ dir }`) and `seed` (a `SeedData` object).
- `payments: { gateways: [new StripeGateway({ secretKey })] }` adds gateways beside COD, BACS and Cheque.
- `email: transport` picks how mail is sent (console by default). `marketingEmail` is a second one, for
  advertising: some services only take receipts, and those keep arriving when a newsletter is marked as spam.
- `autoDiscoverPlugins: true` scans `node_modules` for `spcnd-plugin-*` packages (off by default).
- `mediaAdapter: localMedia('./media')` keeps uploaded pictures in a folder. Back it up with the database.
- `spcnd-ecom/node` has what needs a Node server: `localMedia` and the bundled admin SPA.

The package also ships the `spcnd-ecom` CLI (see `@spacendigital/cli`) and
re-exports core, db helpers, the plugin API and the WooCommerce compat layer.

Part of [spcnd-ecom](../../README.md).
