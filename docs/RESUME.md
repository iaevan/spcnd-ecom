# RESUME — build state handoff

## Current state (Dec 19, 2026): v1 feature-complete on branch `finish/v1`

Every build step (1–17) and every deferred security item (S1–S8 in
`docs/SECURITY_WORK.md`) has landed. No `TODO:security-blocked` markers remain.
The work sits on branch `finish/v1` with a pull request to `main` for review
(the brief for this pass asked for a PR instead of pushing to main).

What landed in this pass:

- Lint and typecheck cleaned up (admin tsconfig needed the DOM lib).
- S1 integrity helpers (HMAC-SHA256, SHA-256, timing-safe compare, random tokens).
- S2 sessions: signed `customerKey|expiration|expiring|tag` cookie, 48h TTL,
  DB store with cleanup job, guest → customer migration.
- S3 webhooks: CRUD, WC delivery headers and base64 HMAC signature, queue,
  auto-disable after 5 failures, private-host blocking.
- S4 auth: PBKDF2 passwords, roles and capabilities, sessions, password reset,
  REST API keys (stored as SHA-256 hashes).
- S5 payments: Stripe (PaymentIntents, saved cards, webhooks, refunds) and PayPal
  (Orders v2, capture, webhook verification, refunds) over fetch; saved tokens.
- S6 API auth: bearer sessions + API keys with read/write permissions, login
  throttling, storefront accounts, inbound payment webhooks.
- S7 admin: real login, API keys screen, webhooks screen, demo login/register/reset.
- S8 i18n: states for 14 countries, address formats, locale field rules, postcode checks.
- `@spacendigital/cli` (init TUI + db/admin commands) and the `spcnd-ecom` meta-package.
- WC parity fix: cart and order totals now round to whole cents (store price decimals).
- `product.get_price` filter, `OrderService.addProduct`, v3 `POST /orders`.
- `tests/compat` (37 WC hook behaviours) and `tests/integration` (REST over the full stack;
  Postgres/MySQL run when `SPCND_TEST_PG_URL` / `SPCND_TEST_MYSQL_URL` are set).
- A README in every package; root README rewritten.

Not verified in this pass: the Playwright e2e suite (no browser could be
downloaded in the build environment) and the Postgres/MySQL integration runs
(no database servers available). Run both before a release.

Open for later: the Next.js adapter is still a stub (planned after v1). On Cloudflare
Workers (`packages/adapters/cloudflare`): picture storage on R2 and a storefront.

---

The rest of this file is the build history from the earlier Fable 5 passes.
Its Fable/Opus split and "security-blocked" instructions no longer apply.


Working notes for continuing the spcnd-ecom build across sessions. Read this, then
`docs/AGENTS.md` (the spec — skip §6 and §7 entirely on Fable 5; those sections
describe security-adjacent work that is deferred, see `docs/SECURITY_WORK.md`),
then `docs/DECISIONS.md`. Also read `docs/EDGE_V2_HARDENING.md` before writing any
file that touches media, downloads, webhooks, sessions, or scheduled jobs — it lists
7 constraints that keep v2 on Cloudflare Workers cheap.

The five `docs/woocommerce-*.md` files are the behavioral reference (the original
AGENTS.original.md is NOT in the repo — see DECISION-1; the reports replace it).

> **Fable 5 sessions:** Do NOT read `docs/SECURITY_WORK.md`. It will trip your
> safety classifier. All security-adjacent build items (credential storage,
> integrity-tag signing, third-party payment-provider integration, admin
> access-token issuance, OAuth wiring) have been moved there. They are deferred
> to a later session on Opus 4.8. If you find yourself about to generate code
> that touches any of those topics, STOP, write a `/* TODO:security-blocked —
> see docs/SECURITY_WORK.md item S<N> */` marker, skip that file, and continue
> with the next non-security item in this file's "NEXT STEPS" list.

## ⚠ Working rules for future sessions

0. **Git identity is `Ishtiak Ahmed Evan <iaevan008@gmail.com>`** — set before the first commit
   of every session via `git config user.name "Ishtiak Ahmed Evan" && git config user.email
   "iaevan008@gmail.com"`. Never commit as "Claude", "Fable", or any AI/tool name. If a commit
   lands with the wrong author, amend it before push.
1. **Commit every ~10 file changes.** Small, coherent commits on branch **`main`**, push with
   `git push -u origin main` (retry 4x with backoff on network errors only). Never push
   elsewhere, never create feature branches.
2. Keep each package compiling (`pnpm --filter <pkg> build`) before moving on (spec §13).
3. Never introduce: floats for money/stock, DEFAULT 0 sentinels, a second API framework,
   module-level singletons, core → impl-package imports (dependency-cruiser enforces).
4. Update docs/DECISIONS.md when filling a genuine spec gap; update this file's status section
   before ending a session.
5. **Never generate code in the following domains on Fable 5** — they trip the classifier:
   credential storage, integrity-tag / signing helpers, third-party payment-provider clients,
   admin access-token issuance, OAuth provider wiring. Skip those items; see SECURITY_WORK.md.

## Environment facts (verified)

- Node v22, pnpm 10.33 available; registry works through the proxy; better-sqlite3 compiles.
- `pnpm install && pnpm build && pnpm test` currently green for the finished packages.
- Docker is likely unavailable → write PG/MySQL testcontainers integration tests to skip
  gracefully when `SPCND_TEST_PG_URL` / docker are absent.

## Status: DONE (all committed, green builds + tests)

| Package | State |
|---|---|
| root skeleton | package.json, pnpm-workspace (packages/*, packages/adapters/*, apps/*), turbo.json, tsconfig.base.json (NodeNext, strict, `.js` import suffixes required), biome.json (1.9.4), vitest.workspace.ts, .dependency-cruiser.cjs, .gitignore/.dockerignore |
| @spacendigital/types | enums (all CHECK lists), weak-branded ids, **Money** (integer 4dp minor units; PHP-style half-away-from-zero rounding; toDbString "12.3400"), common shapes. 6 tests pass |
| @spacendigital/db | 3 full Drizzle schemas (60 tables each) in src/{sqlite,postgres,mysql}/schema.ts + columns.ts helpers; canonical typing = sqlite schema, pg/mysql cast via `Schema` type (src/types.ts); factories sqlite()/postgres()/mysql() → `SpcndDb` (transaction/exec/queryRaw/close); migrations generated by drizzle-kit into migrations/<dialect>/0001_initial.sql (+ hand-written 0002_search.sql: FTS5 / tsvector+GIN / FULLTEXT; + .down.sql files); migrate.ts runner (splits on `--> statement-breakpoint`, _migrations table) + rollback; seed.ts idempotent runner. 7 tests pass incl. 3-dialect parity check |
| @spacendigital/plugin-system | TypedBus (priority, once, sync+async emit/filters, **alias()** = one pipeline for WC names), Container (typed tokens, factories), defineSpcndPlugin + setupPlugins (topo-sort requires, capability gating), discover.ts (opt-in node_modules scan, separate export `./discover`). 8 tests pass |

## Status: IN PROGRESS — @spacendigital/core (step 1 code + tests DONE except i18n/S8)

**Step 1 landed (commits 801c6db…this one): all step-1 services below are
implemented, exported from index.ts via createSpcndCore, and covered by 37
core tests (58 workspace-wide, all green).** Remaining inside step 1: nothing
Fable-side; the i18n sub-step stays deferred (SECURITY_WORK S8).

**Step 2 (compat-wc) is DONE** — `@spacendigital/compat-wc` ships the alias
table (~150 static names + dynamic families incl. `{prop}` getter bridge),
createWcCompat (doAction/applyFilters/compat.on over the shared bus), EAV
meta shims, get_option/update_option + wc_price shims, and the WC REST v3
serializers for products/orders/customers/coupons/reviews with relation
loaders. 13 package tests; workspace 71 tests green, depcruise clean.

**Steps 3–7 are DONE** (commits d0a1b31 + the shipping/payments/reviews one):
- `@spacendigital/auth` — S4 stub plugin (logs marker, rejects credential calls)
- `@spacendigital/tax` — full WC_Tax port: §7.3 find_rates (specificity sort,
  wildcard/range postcodes, one-rate-per-priority, class slugs) + §7.2
  calc_inclusive/exclusive with compound handling; TaxPlugin registers via DI
  (core now exposes an SPCND_DB container token for impl packages)
- `@spacendigital/shipping` — zone specificity resolution, flat_rate cost
  expressions ([qty]/[cost]/[fee], per-class costs, class|order calc types),
  free_shipping requirements, local_pickup; ShippingPlugin
- `@spacendigital/payments` — config-only COD/BACS/Cheque gateways +
  place-order status routing; stripe/paypal refused w/ S5 marker
- `@spacendigital/reviews` — verified-owner detection, moderation,
  same-txn rating aggregate sync; ReviewsPlugin
**Step 8 (email) is DONE** — `@spacendigital/email`: all 22 WC template ids as
React components over a shared layout (DECISION-9), console/SMTP(lazy
nodemailer, EDGE gap 2)/Resend/SendGrid transports, DbEmailService with
per-template email_settings config + WC placeholders, EmailPlugin wiring the
§3.2 trigger table (new_order guarded once via order_events).

**Step 9 (analytics) is DONE** — `@spacendigital/analytics`: DbAnalyticsSync
(same-txn order_stats / product / tax / coupon lookups, customer_lookup,
category trees, returning-customer detection), rebuildAllLookups() for the
CLI, 10 report queries + leaderboards with dialect-aware money aggregation,
AnalyticsPlugin resyncing on status/customer events.

**Step 10 (api) is DONE** — `@spacendigital/api`: `createApi(core)` composes
`/api/v1` (clean JSON: products+variations+cats+tags+reviews, orders+notes+
refunds+status+payment-complete+recalculate, customers, coupons, taxes,
shipping zones/methods/locations, webhook rows, gateway list, settings,
system_status, all 10 reports + leaderboards, data/countries+currencies),
`/api/v3` (WC shapes via compat-wc serializers, X-WP-Total/TotalPages/Link
headers, batch create/update/delete for products/orders/customers, WC→
canonical body mapping incl. ''-clears-price), `/api/store` (session-cookie
cart/coupon/checkout/order-received; bare `spcnd_session` cookie until S2),
`createWebhookRouter()` (S3 ack stub), `createAdminHandler()` ('./admin'
export, Node fs, SPA fallback). Admin surfaces sit behind the S6 dev-trust
middleware — do not expose publicly until S6.

**Step 11 (ui + apps/admin) is DONE** — `@spacendigital/ui`: hand-rolled
shadcn-style primitives (Button/Input/Select/Card/Badge/StatusBadge/Table/
Field + money formatters). `apps/admin`: Vite + React + React Router +
TanStack Query + Tailwind v4 + Recharts SPA at base `/spcnd-admin` (served
by api's createAdminHandler): dashboard (revenue chart + leaderboards),
products list/edit, orders list/detail (status change, notes, refunds),
customers, coupons (create/delete), reviews, tax rates, shipping zones
(add zone/methods), settings (general tab), webhooks (S3 notice), system
status (shows SECURITY_WORK pending list), login page carrying the S4/S7
marker (rejects all logins until auth lands). `vite build` green
(dist ~669 kB js / 16 kB css). Email-settings tab + api-keys screen ride
with S6/S7.

**Steps 12–13 (adapters + apps/demo) are DONE** —
- `@spacendigital/react`: framework-free typed client (products/cart/checkout
  over /api/store + /api/v1) + SpcndProvider/useProducts/useCart hooks.
- `@spacendigital/astro`: createApiRoute (Hono catch-all mount), storefront()
  SSR helpers (list/bySlug/categories/tags + fetchWithSession cookie
  forwarding), Price/ProductCard/AddToCartButton .astro components.
- `@spacendigital/next`: v1 stub per spec.
- `apps/demo`: Astro SSR store (node standalone) — boot seeds
  seed.json (6 products/2 cats/1 coupon/2 zones/5 tax rates/2 users) and
  composes the full plugin roster; pages shop/product/category/tag/cart/
  checkout/thank-you/my-account + login/register/lost-password (S4/S7
  notices); /api/* catch-all into createApi; /spcnd-admin serves the built
  admin SPA via middleware. **Playwright e2e green (2/2): browse → coupon →
  COD checkout → order 'processing' with discount via admin API + revenue
  report.** Gotchas encoded in config: better-sqlite3/nodemailer are
  vite ssr.external + a direct demo dep; migrations dir resolved via
  createRequire because the db package gets bundled.

Workspace: 19 turbo build tasks green, 105 unit/integration tests + 2 e2e,
depcruise clean.
Next: NEXT STEPS **step 14 (cli)**, then **15 (meta-package)**, 16–17.

New since the last handoff (packages/core/src/):
- catalog/product-service.ts — single write path + meta_lookup same-txn sync,
  sale-window pricing, stock ops, variations + variable sync, related/upsell/
  crosssell/grouped, SKU lookups, filtered list
- customers/customer-service.ts — CRUD + address book; guest conversion
  persists row only (credential binding = S4)
- coupons/coupon-service.ts — §9.10 pipeline w/ WC codes, tentative holds
- discounts/discounts.ts — WC_Discounts port (minor-unit exact)
- cart/totals.ts — shared TotalsEngine (§11.1/11.5–11.7)
- cart/cart-service.ts — session-backed WC_Cart port (cookie integrity = S2)
- checkout/checkout-service.ts — validation, process_customer, resume,
  no-payment finalization (gateway processing = S5)
- orders/order-service.ts — status machine §2.3, payment_complete §2.4,
  one-shot order_events ops, refunds, notes, recalc via TotalsEngine
- webhooks/ + sessions/ — S3/S2 stubs (MemorySessionStore placeholder)
- media/ + downloads/ — MediaAdapter-routed (EDGE_V2_HARDENING gaps 3–4)
- queue/cache/search/seo/gdpr + jobs/scheduled.ts (gap 6 registry)
- app.ts createSpcndCore + full index.ts barrel + service DI tokens

Previously written (all under packages/core/src/):
- entities.ts — row-derived types from db schema ($inferSelect)
- errors.ts — SpcndError family + WC coupon error codes 100–116/200/201
- events.ts — canonical typed event/filter catalog (compat-wc will alias ~150 WC names onto
  these); dynamic families: `order.status.{to}`, `order.status.{from}_to_{to}`,
  `order.payment_complete.status.{status}`; getter-filter name helpers `product.get_{prop}` etc.
- services/interfaces.ts — TaxService, ShippingService (packages/quotes), PaymentService,
  EmailService/EmailTransport, MediaAdapter, CacheAdapter, SearchAdapter, Logger, QueueAdapter,
  SessionStore, AnalyticsSync (same-txn lookup sync), ReviewsService + DI tokens
- settings/defaults.ts — typed setting registry (unprefixed WC option names, DECISION-6)
- settings/service.ts — SettingsService over the 5 settings tables w/ cache + baseLocation()
- utils.ts — slugify, stableHash (32-hex), randomString, generateOrderKey (`wc_order_`+13),
  integrity-tag helpers (WebCrypto-based; see SECURITY_WORK item S1 before extending),
  wildcard/range postcode matching, escapeHtml
- i18n/countries.ts — 249 countries, continents, EU list, no-postcode list, calling codes
- i18n/currencies.ts — ~160 currencies + symbols + zero-decimal list

## NEXT STEPS (in order — spec §13) — every step below is Fable-5-safe

1. **Finish the non-security parts of core** (then add core to vitest + write tests):
   - **SKIP the entire i18n sub-step** — `i18n/states.ts`, `i18n/address-formats.ts`,
     `i18n/country-locale.ts`, `i18n/index.ts`. **Deferred to SECURITY_WORK.md item S8
     (run on Opus 4.8).** The WC analysis reports that describe these surfaces contain
     OFAC sanctioned-country codes in tax/VAT context, which trip your safety classifier.
     `i18n/countries.ts` and `i18n/currencies.ts` are already written and committed —
     those are sufficient for catalog/cart/checkout to proceed. Code that imports from
     `i18n/index.ts` should import from `i18n/countries.ts` and `i18n/currencies.ts`
     directly for now; S8 will create the barrel.
   - **Do NOT read `docs/woocommerce-analysis.md` §5 — it contains the trigger.** For
     i18n behavior reference on Opus 4.8, read it there; on Fable 5, skip it.
   - catalog/product-service.ts — CRUD w/ single write path syncing product_meta_lookup in same
     txn; price resolution (sale windows); stock ops (reduce/restore/set + events); visibility;
     related/upsell/crosssell queries; SKU lookup
   - customers/customer-service.ts (+ addresses; for the guest→registered conversion, leave
     the credential-creation step as a TODO:security-blocked marker per SECURITY_WORK item S4
     and only persist the customer row — the auth package will handle credential binding later)
   - coupons/coupon-service.ts — validation pipeline exactly per comprehensive report §9.10
     (order: exists→usage→per-user→expiry→min→max→product ids→cats→excluded→eligible→emails→
     filter coupon.is_valid), usage tracking incl. tentative usage for guests
   - discounts/discounts.ts — WC_Discounts port (§9.3–9.9): items sorted price desc, percent
     (floor per item + cart-level remainder correction), fixed_product, fixed_cart (per-item
     floor + recursion + 1-cent remainder distribution), sequential vs parallel setting
   - cart/cart-service.ts + cart/totals.ts — session-backed cart (sessions table); add/remove/
     restore/set-qty with all validations (sold individually, stock incl. in-cart qty,
     purchasable); totals engine per comprehensive §11.1: subtotals (inclusive/exclusive tax,
     round-per-line vs at-subtotal), discounts, fees w/ negative capping (§11.7), shipping,
     grand total; fires cart.* events. **For the session-cookie shape, use a placeholder
     stringify format `{customer_id}|{expiration}|{expiring}|{TODO_integrity_tag}` and add a
     `TODO:security-blocked — SECURITY_WORK item S2` comment.** Do not implement the
     integrity-tag computation — that lives in SECURITY_WORK S2.
   - checkout/checkout-service.ts — flow per core-architecture §7: posted-data validation
     (country/state/postcode/email/phone/required), create order from cart (resume on cart_hash
     match), process_customer, payment vs no-payment paths; fires all checkout.* events. **Skip
     any call to actual payment-gateway processing** — call a `TODO:security-blocked — S5`
     stub for now and treat every checkout as no-payment for testing purposes.
   - orders/order-service.ts — status machine + transition events (dynamic names), needsPayment/
     isPaid/isEditable filters, payment_complete flow (§2.4 of comprehensive), calculate_totals
     + calculate_taxes + update_taxes consolidation (§11.2/11.3), order_events one-shot ops
     (stock_reduced, recorded_sales, recorded_coupon_usage_counts, download_permissions_granted,
     new_order_email_sent), refunds (full/partial + events), notes. **The `order_key` field uses
     a stable random string for now — leave the `wc_order_` prefix per WC convention but skip
     any integrity-tag generation; mark `TODO:security-blocked — S1`.**
   - **SKIP `webhooks/webhook-service.ts` entirely** — write the file with a single
     `/* TODO:security-blocked — see SECURITY_WORK item S3 */` export stub. The full
     implementation belongs in S3.
   - media/media-service.ts, downloads/download-service.ts (grant on payment_complete or
     processing per settings; downloads_remaining decrement). **⚠ Read
     `docs/EDGE_V2_HARDENING.md` Gap 3 + 4 before writing these.** The `MediaAdapter`
     interface in `core/services/interfaces.ts` must expose `stream(file)` /
     `signedUrl(file, ttl)`; `download-service.ts` MUST route through those, never
     hardcode `fs.createReadStream` or `node:fs` at the call site. The local adapter
     implements `stream` via `fs.createReadStream`; `signedUrl` returns a 302
     target. R2 adapter comes in v2 — keep the interface clean.
   - **SKIP `sessions/session-service.ts`** — write the file with a single
     `/* TODO:security-blocked — see SECURITY_WORK item S2 */` export stub. The SessionStore
     impl belongs in S2. (Cart and checkout can import a placeholder SessionStore that returns
     empty sessions for now — enough to make cart-service tests pass against a fake.)
   - queue/memory-queue.ts, cache/memory-cache.ts (LRU), search/db-search.ts (FTS per dialect +
     LIKE fallback), seo/jsonld.ts, gdpr/exporters.ts + erasers + anonymize, app.ts
     (`createSpcndCore(config)`: connect db, run migrations opt, bus, container, settings,
     services, plugin setup incl. optional discovery), index.ts exporting everything.
     **⚠ Read `docs/EDGE_V2_HARDENING.md` Gap 5 + 6 before writing `queue/memory-queue.ts`
     and the GDPR/analytics scheduled jobs.** `QueueAdapter` interface keeps deliveries
     off the request thread (Workers have a 30s CPU limit per request). Scheduled jobs
     (cleanup, retention, abandoned-cart) must be a `ScheduledJobs` registry — each job
     is `{ name, schedule: cron-string, run(app) }`, not a bare `setInterval` inside a
     service constructor. v1 wires them up via `setInterval`; v2 wires them via
     Cloudflare Cron Triggers calling the same registry.

   **Acceptance for step 1:** `pnpm --filter @spacendigital/core build` passes; a test file
   exists for cart, coupons, discounts, checkout, orders, catalog, customers that exercises the
   non-security paths. Commit. Update this file's status section. Move to step 2.

2. **compat-wc** — doAction/applyFilters + `compat.on`, alias table mapping the ~150 WC hook
   names (lists: comprehensive §10.1–10.8, core-architecture §10, api_reference §7) onto
   events.ts canonical names; meta shims (get/update/delete ProductMeta/OrderMeta/CustomerMeta/
   OrderItemMeta over EAV tables); get_option/update_option shim (prefix strip + yes/no
   shaping); get_woocommerce_currency etc; WC-shaped REST v3 serializers (products: price as
   string, dimensions nested strings from numeric+unit, images[].src via media, categories
   [{id,name,slug}]; orders; customers; coupons; reviews); `{prop}` getter filter bridge
   (fire `woocommerce_product_get_{prop}` aliases via bus.alias so sync applyFiltersSync works);
   spcnd_register_post_type etc. no-op boot events

3. **SKIP on Fable 5 — `auth` package belongs in SECURITY_WORK item S4.** Write a stub
   `packages/auth/package.json` and `packages/auth/src/index.ts` that exports an `AuthPlugin`
   which, when registered, no-ops all credential-related calls and logs `TODO:security-blocked
   — SECURITY_WORK item S4`. This stub is replaced by the real impl in S4.

4. **tax** — TaxService impl: find_rates SQL per comprehensive §7.3 (country/state IN (x,''),
   postcode wildcard+range, city, one-rate-per-priority, specificity sort), calc_inclusive/
   exclusive per §7.2 (compound reverse-order handling), shipping rates, base rates; 5 default
   seed rates live in demo seed

5. **shipping** — zones resolution (most specific location match wins: postcode > state >
   country > continent > rest-of-world zone 0), methods flat_rate (cost expr with [qty]/
   [cost]/percent + per-class costs), free_shipping (min_amount / coupon requires), local_pickup

6. **SKIP on Fable 5 — `payments` package belongs in SECURITY_WORK item S5.** Write a stub
   `packages/payments/package.json` and `packages/payments/src/index.ts` that exports a
   `PaymentsPlugin` registering the COD / BACS / Cheque gateways (these are not security-work
   — they are configuration-only, no third-party client) plus TODO markers for the
   third-party-provider gateways. Real provider integration (the security-blocked part) is S5.

7. **reviews** — create w/ verified_owner check (customer_paid_for_product via order lookup),
   moderation statuses, product rating sync (average_rating/rating_counts/review_count +
   meta_lookup)

8. **email** — 22 templates (ids/triggers per feature-parity §3.2 table) as React components +
   layout; EmailService impl reading per-template settings (email_settings json); plugin
   subscribes bus events → sends (new_order to merchant on pending→processing etc., customer_*
   on status transitions, note added, **reset password — reference SECURITY_WORK item S4 for
   the credential-reset link generation**, new account); transports console/smtp (nodemailer)/
   resend/sendgrid (fetch); queue integration

9. **analytics** — AnalyticsSync impl (order_stats, order_product_lookup, order_tax_lookup,
   order_coupon_lookup, customer_lookup, category_lookup) written in caller's txn; 10 report
   queries (revenue, orders, products, categories, coupons, taxes, customers, stock, downloads,
   variations) + leaderboards; `db sync-lookups --rebuild`

10. **api** — Hono createRestV1() (clean JSON) + createRestV3() (WC shapes via compat-wc
    serializer, X-WP-Total/X-WP-TotalPages/Link headers, batch {create,update,delete} on every
    CRUD controller). **Skip the HTTP-Basic admin-token middleware — stub it with
    `TODO:security-blocked — S6`. Use a dev-only "trust all requests" middleware in its place
    for tests; document the replacement in S6.** Controllers per api_reference §1.3 registry
    (products+variations+cats+tags+attributes+terms+reviews, orders+notes+refunds, customers,
    coupons, tax rates/classes, shipping zones/methods, webhooks, **gateway config endpoints —
    list-only, no credential work; mark S5 for the actual gateway-charge endpoints**,
    settings, system_status, reports, data/countries/currencies); createWebhookRouter() — stub
    the signature header, mark S3; createAdminHandler (serve apps/admin dist, Node fs —
    separate export path); session-cookie storefront routes (cart/checkout endpoints for the
    Astro demo) — session-cookie integrity is S2, dev-only "trust all" middleware for now

11. **ui + apps/admin** — Tailwind v4 + hand-rolled shadcn-style components; Vite React SPA:
    login, dashboard (Recharts), products list/edit, orders list/detail (status, refund, notes),
    customers, coupons, reviews moderation, tax, shipping zones, emails settings, settings tabs,
    webhooks, api keys, system status; served at /spcnd-admin. **Login flow calls into the auth
    stub from step 3 — it will reject all logins with a "security-blocked" message in dev. Mark
    the login form `TODO:security-blocked — S4 / S7`.**

12. **adapters** (@spacendigital/astro: mount helper + components; @spacendigital/react: typed API
    client + hooks; next = stub)

13. **apps/demo** — Astro SSR app: pages shop/product/category/tag/cart/checkout/thank-you/
    my-account/login/register/lost-password; API mounted via catch-all route forwarding to
    app.fetch; seed.json (6 products/2 cats/1 coupon/2 zones/5 tax rates/admin+customer users);
    Playwright e2e: browse→add to cart→COD checkout→order in admin. **COD is allowed (it's
    configuration-only, no third-party client). The checkout flow works end-to-end with COD as
    the only gateway.** The login + lost-password pages will show "security-blocked" until S4 + S7
    land — that's fine for v1 demo, mark them with `TODO:security-blocked — S4/S7`.

14. **cli** — @clack/prompts TUI: FIRST prompt = plugin auto-discovery (default OFF), then
    storage (sqlite default/pg/mysql + url), store url, admin credentials, email (console
    default), env write, seed y/n; writes spcnd-ecom.config.ts + .env + scripts; `db migrate|
    rollback|seed|sync-lookups` subcommands calling db package. **The admin-credential prompt
    doesn't store credentials — it just sets a `pending_admin_setup` flag in the config. The
    actual credential storage happens in S4 on Opus 4.8.**

15. **spcnd-ecom meta-package** — createSpcndApp composing core+api+impl plugins (DECISION-7);
    re-export all public surfaces

16. **tests/compat** (30+ WC behaviors), **tests/integration** (v1+v3 API against sqlite,
    pg/mysql skip-if-no-docker), e2e; README per package; root README refresh; `pnpm build/
    typecheck/lint/test` + depcruise all green. **Compat suite excludes anything tagged S1-S7
    in SECURITY_WORK.md; those run as a separate test pass on Opus 4.8.**

17. Final: verify acceptance criteria §14 (with the security items noted as deferred),
    update docs/DECISIONS.md with the deferral decision, this file can then be deleted.

18. **DEFERRED to Opus 4.8 session** — work through `docs/SECURITY_WORK.md` items S1 through S7
    in order, on Claude Opus 4.8 (NOT Fable 5). Each is its own commit on `main`. Update this
    file's status section after each S-step lands.

## Key architecture invariants (do not break)

- Canonical schema typing comes from sqlite schema; pg/mysql cast at factory (db/src/types.ts).
- All money strings at DB edge ("12.3400"), Money integer minor units in engines; stock as JS
  number (3dp); timestamps ISO-8601 UTC strings everywhere.
- One bus pipeline: compat-wc registers WC hook names via `bus.alias(wcName, canonicalName)`;
  never a second registry. Sync getter filters use `applyFiltersSync` (throws on async handler).
- plugin-system must NOT import core (core imports plugin-system).
- Impl packages (auth/tax/shipping/payments/email/reviews/analytics) import core interfaces
  only, never each other; register themselves in the container as plugins.
- api may import core + impls + compat-wc; apps import packages; nothing imports apps.
- Turbo `test` depends on `^build` — run `pnpm build` before cross-package tests.
- **All `TODO:security-blocked — S<N>` markers must be discoverable via**
  `grep -rn "TODO:security-blocked" packages/ apps/`. **The Opus 4.8 session that picks up
  SECURITY_WORK.md uses this grep as its work list. Never delete a TODO:security-blocked
  marker without implementing the corresponding SECURITY_WORK item.**