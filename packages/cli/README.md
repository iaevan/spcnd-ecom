# @spacendigital/cli

The `spcnd-ecom` command line.

```
spcnd-ecom init                      interactive setup
spcnd-ecom init --yes [--db url] [--store-url url] [--email console|smtp|resend|sendgrid]
                      [--no-seed] [--discover] [--admin-email you@x.com] [--skip-db]
spcnd-ecom db migrate | rollback --to <N> | seed --file seed.json | sync-lookups --rebuild
spcnd-ecom admin create --email you@example.com
```

`init` asks about plugin auto-discovery first (default off), then the database,
store URL, admin account, email transport and seed data. It writes
`spcnd-ecom.config.mjs`, `spcnd-server.mjs` (a small Node server for the API and
admin), `.env` (mode 600, never overwritten, with a random `SPCND_SECRET`),
`.env.example`, `.gitignore` entries and `package.json` scripts. For SQLite it
also migrates, seeds and creates the admin.

Admin passwords come from a hidden prompt or `SPCND_ADMIN_PASSWORD` and are never
written to disk. The database URL comes from `--db`, `SPCND_DB_URL` or `.env`.

Part of [spcnd-ecom](../../README.md).
