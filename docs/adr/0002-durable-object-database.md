# On Cloudflare, a shop lives in a Durable Object

An order writes its lines, stock, coupon and payment in one transaction, and the services read,
decide and write inside it. D1 can't do that: it only takes a fixed list of statements at once
(`batch`) and refuses `BEGIN`. So on Cloudflare the whole shop (engine, API and SQLite database)
runs inside one Durable Object, whose storage has real transactions. The services need no change,
and the engine runs beside its data, so a query costs no network trip.

We considered rewriting the order code as D1 batches. Every rule that now reads and then writes
(stock, coupon limits, refunds, payment webhooks) would have to become a single SQL statement with
its own check, on Cloudflare only. We also considered Postgres through Hyperdrive: it works with
the engine as it is, but the shop owner then runs and pays for a database elsewhere.

## Consequences

- One shop handles one request at a time. Work that keeps the processor busy, such as hashing a
  password, holds up the other shoppers, so sign-ins are limited per address.
- Cloudflare picks the shop's place when it is first opened and never moves it.
- A shop's database can grow to 10 GB on the paid plan.
- Many shops on one account are many objects, each with its own database, not one shared table.
