import { eq } from 'drizzle-orm';
import { getTableConfig as mysqlConfig } from 'drizzle-orm/mysql-core';
import { getTableConfig as pgConfig } from 'drizzle-orm/pg-core';
import { getTableConfig as sqliteConfig } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import { migrate, rollback } from '../src/migrate.js';
import * as mysqlSchema from '../src/mysql/schema.js';
import * as pgSchema from '../src/postgres/schema.js';
import { runSeed } from '../src/seed.js';
import { sqlite } from '../src/sqlite/connect.js';
import * as sqliteSchema from '../src/sqlite/schema.js';
import type { SpcndDb } from '../src/types.js';

async function freshDb() {
  const db = await sqlite(':memory:').connect();
  await migrate(db);
  return db;
}

describe('sqlite migrations', () => {
  it('applies every migration once', async () => {
    const db = await freshDb();
    const again = await migrate(db);
    expect(again).toEqual([]);
    const tables = await db.queryRaw<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
    );
    const names = tables.map((t) => t.name);
    expect(names).toContain('products');
    expect(names).toContain('orders');
    expect(names).toContain('order_events');
    expect(names).toContain('settings_json');
    expect(names).toContain('products_fts');
    await db.close();
  });

  it('rolls back to 0 with down migrations', async () => {
    const db = await freshDb();
    const rolled = await rollback(db, 0);
    expect(rolled).toEqual([
      '0005_refund_lines',
      '0004_product_extras',
      '0003_sale_dates',
      '0002_search',
      '0001_initial',
    ]);
    const tables = await db.queryRaw<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name = 'products'",
    );
    expect(tables).toHaveLength(0);
    await db.close();
  });

  it('keeps concurrent transactions apart, so one rollback cannot undo another', async () => {
    const db = await freshDb();
    const s = db.schema;
    const set = (key: string) => db.drizzle.insert(s.settingsGeneral).values({ key, value: '1' });
    let started = () => {};
    const underWay = new Promise<void>((resolve) => {
      started = resolve;
    });
    const failing = db.transaction(async () => {
      await set('failing');
      started();
      await new Promise((resolve) => setTimeout(resolve, 5));
      throw new Error('undo me');
    });
    await underWay;
    const working = db.transaction(async (tx) => {
      // A nested call still joins the transaction it is made in.
      await tx.transaction(async () => {
        await set('working');
      });
    });
    const outcomes = await Promise.allSettled([failing, working]);
    expect(outcomes.map((o) => o.status)).toEqual(['rejected', 'fulfilled']);
    const keys = (await db.drizzle.select().from(s.settingsGeneral)).map((row) => row.key);
    expect(keys).toContain('working');
    expect(keys).not.toContain('failing');
    await db.close();
  });

  it('exposes money as fixed 4-decimal strings and timestamps as ISO strings', async () => {
    const db = await freshDb();
    const s = db.schema;
    const iso = new Date().toISOString();
    await db.drizzle.insert(s.products).values({
      name: 'Test',
      slug: 'test',
      regularPrice: '12.34',
      price: '12.34',
      galleryImageIds: [],
      ratingCounts: {},
      defaultAttributes: [],
      attributes: [],
      downloads: [],
      dateCreated: iso,
      dateModified: iso,
    });
    const row = (await db.drizzle.select().from(s.products).where(eq(s.products.slug, 'test')))[0]!;
    expect(row.regularPrice).toBe('12.3400');
    expect(row.dateCreated).toBe(iso);
    expect(row.featured).toBe(false);
    expect(row.galleryImageIds).toEqual([]);
    await db.close();
  });

  it('enforces CHECK constraints and FKs', async () => {
    const db = await freshDb();
    await expect(
      db.exec(`INSERT INTO orders (status, currency, prices_include_tax, date_created, date_modified, order_key)
               VALUES ('bogus', 'USD', 0, '2026-01-01', '2026-01-01', 'wc_order_x')`),
    ).rejects.toThrow();
    await expect(
      db.exec(`INSERT INTO order_items (order_id, name, type) VALUES (99999, 'x', 'line_item')`),
    ).rejects.toThrow();
    await db.close();
  });

  it('order_events UNIQUE(order_id, event_type) prevents double-fire', async () => {
    const db = await freshDb();
    const s = db.schema;
    const iso = new Date().toISOString();
    await db.drizzle.insert(s.orders).values({
      status: 'pending',
      currency: 'USD',
      pricesIncludeTax: false,
      dateCreated: iso,
      dateModified: iso,
      orderKey: 'wc_order_test1',
    });
    const order = (await db.drizzle.select().from(s.orders))[0]!;
    await db.drizzle
      .insert(s.orderEvents)
      .values({ orderId: order.id, eventType: 'stock_reduced', createdAt: iso });
    await expect(
      db.drizzle
        .insert(s.orderEvents)
        .values({ orderId: order.id, eventType: 'stock_reduced', createdAt: iso }),
    ).rejects.toThrow();
    await db.close();
  });
});

describe('dialect parity', () => {
  it('all three schemas expose identical tables and columns', () => {
    const tableNames = Object.keys(sqliteSchema).sort();
    expect(Object.keys(pgSchema).sort()).toEqual(tableNames);
    expect(Object.keys(mysqlSchema).sort()).toEqual(tableNames);

    for (const key of tableNames) {
      const sq = sqliteConfig((sqliteSchema as Record<string, any>)[key]);
      const pgc = pgConfig((pgSchema as Record<string, any>)[key]);
      const myc = mysqlConfig((mysqlSchema as Record<string, any>)[key]);
      const cols = (c: {
        columns: { name: string; notNull: boolean; hasDefault: boolean; primary: boolean }[];
      }) =>
        c.columns
          .map((col) => {
            // SQLite fills in every integer primary key, so those always differ.
            const filledIn = col.hasDefault && !col.primary;
            return `${col.name}:${col.notNull ? 'nn' : 'null'}${filledIn ? ':default' : ''}`;
          })
          .sort();
      expect(pgc.name).toBe(sq.name);
      expect(myc.name).toBe(sq.name);
      expect(cols(pgc)).toEqual(cols(sq));
      expect(cols(myc)).toEqual(cols(sq));
    }
  });

  it('keeps every MySQL name within the 64 characters MySQL allows', () => {
    const names = Object.values(mysqlSchema).flatMap((table) => {
      const { foreignKeys, indexes, checks } = mysqlConfig(table);
      return [
        ...foreignKeys.map((key) => key.getName()),
        ...indexes.map((index) => index.config.name),
        ...checks.map((check) => check.name),
      ];
    });
    expect(names.filter((name) => name.length > 64)).toEqual([]);
  });

  it('sends MySQL its migrations one statement at a time', async () => {
    const sent: string[] = [];
    const recorder = {
      dialect: 'mysql',
      exec: async (statement: string) => void sent.push(statement),
      queryRaw: async () => [],
    } as unknown as SpcndDb;
    await migrate(recorder);
    expect(sent.length).toBeGreaterThan(100);
    // MySQL reads drizzle-kit's `--> statement-breakpoint` as a syntax error.
    expect(sent.filter((statement) => statement.includes('-->'))).toEqual([]);
  });
});

describe('seed runner', () => {
  it('seeds idempotently', async () => {
    const db = await freshDb();
    const seed = {
      settings: { string: { store_name: 'Test Store' } },
      users: [{ email: 'admin@example.com', passwordHash: 'x', role: 'admin' }],
      categories: [{ name: 'Hoodies', slug: 'hoodies' }],
      products: [
        {
          name: 'Logo Hoodie',
          slug: 'logo-hoodie',
          regularPrice: '45.0000',
          sku: 'HOOD-1',
          categories: ['hoodies'],
        },
      ],
      coupons: [{ code: 'save10', discountType: 'percent', amount: '10' }],
      taxRates: [{ country: 'US', state: 'CA', name: 'CA Tax', rate: '7.2500' }],
      shippingZones: [
        {
          name: 'Domestic',
          locations: [{ type: 'country', code: 'US' }],
          methods: [{ methodId: 'flat_rate', settings: { cost: '5.00' } }],
        },
      ],
    };
    await runSeed(db, seed);
    await runSeed(db, seed);
    const products = await db.drizzle.select().from(db.schema.products);
    expect(products).toHaveLength(1);
    const zones = await db.drizzle.select().from(db.schema.shippingZones);
    expect(zones).toHaveLength(1);
    const rates = await db.drizzle.select().from(db.schema.taxRates);
    expect(rates).toHaveLength(1);
    await db.close();
  });
});
