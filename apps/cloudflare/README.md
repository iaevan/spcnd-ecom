# A shop on Cloudflare

The spcnd-ecom API, admin and nightly jobs on Cloudflare Workers, filled with the demo products.

## On your computer

From the repo's root. No Cloudflare account is needed.

```bash
pnpm install
pnpm build
cp apps/cloudflare/.dev.vars.example apps/cloudflare/.dev.vars   # then fill in both secrets
pnpm --filter @spacendigital/demo-cloudflare dev
```

The admin is at <http://localhost:8787/spcnd-admin/> and the API at <http://localhost:8787/api>.
Sign in with `ADMIN_EMAIL` from `wrangler.jsonc` and the `ADMIN_PASSWORD` you chose. The database
is in `.wrangler/`; delete that folder to start again.

## On Cloudflare

1. Set the shop's name, its web address (`STORE_URL`) and your email address in `wrangler.jsonc`.
2. Choose where the shop lives in `src/index.ts`, for example `shopWorker<Env>({ location: 'apac' })`.
   It can't be moved later.
3. From this folder:

```bash
npx wrangler login
npx wrangler deploy --secrets-file .dev.vars
```

The shop makes its database when it is first opened.

Part of [spcnd-ecom](../../README.md).
