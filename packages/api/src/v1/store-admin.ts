import {
  type ReportRange,
  categoriesReport,
  couponsReport,
  customersReport,
  downloadsReport,
  leaderboards,
  ordersReport,
  productsReport,
  revenueReport,
  stockReport,
  taxesReport,
  variationsReport,
} from '@spacendigital/analytics';
import { AUTH_SERVICE } from '@spacendigital/auth';
import {
  COUNTRIES,
  CURRENCIES,
  type CreateWebhookInput,
  PAYMENT_SERVICE,
  SETTING_DEFINITIONS,
  SpcndError,
  type UpdateCustomerInput,
  type Webhook,
} from '@spacendigital/core';
import { asc, eq } from 'drizzle-orm';
import type { Context } from 'hono';
import {
  assertMayCreateAccount,
  assertMayDeleteAccount,
  assertMayEditAccount,
} from '../accounts.js';
import { principalOf } from '../auth.js';
import { createRouter, intParam, pageQuery, setListHeaders } from '../shared.js';
import { date, entry } from './fields.js';
import { personalDataRoutes } from './personal-data.js';

/**
 * /api/v1 admin surfaces: customers, coupons, tax rates/classes, shipping
 * zones/methods, webhooks, gateway config, settings, system status, reports,
 * and the data endpoints (countries/currencies).
 */
/** Whitelist customer fields an admin may set; never a raw credential hash. */
function customerInput(body: Record<string, unknown>): UpdateCustomerInput & {
  password?: string;
} {
  const pick = <K extends string>(k: K) =>
    typeof body[k] === 'string' ? (body[k] as string) : undefined;
  const role = pick('role');
  return {
    email: pick('email'),
    firstName: pick('firstName'),
    lastName: pick('lastName'),
    displayName: pick('displayName'),
    username: pick('username'),
    role: role as UpdateCustomerInput['role'],
    billing: body.billing as UpdateCustomerInput['billing'],
    shipping: body.shipping as UpdateCustomerInput['shipping'],
    password: pick('password'),
  };
}

export function storeAdminRoutes() {
  const app = createRouter();

  app.route('/', personalDataRoutes());

  // --- Customers ------------------------------------------------------------
  app.get('/customers', async (c) => {
    const { page, perPage } = pageQuery(c);
    const result = await c
      .get('core')
      .customers.list({ page, perPage, search: c.req.query('search') });
    setListHeaders(c, result.total, result.totalPages, result.page);
    return c.json(result.items.map(({ passwordHash: _ph, ...rest }) => rest));
  });

  app.post('/customers', async (c) => {
    const core = c.get('core');
    const { password, ...input } = customerInput(await c.req.json());
    assertMayCreateAccount(c, input.role);
    const auth = core.container.tryResolve(AUTH_SERVICE);
    const created = await core.customers.create({
      ...input,
      email: String(input.email ?? ''),
      passwordHash: password && auth ? await auth.passwords.hash(password) : undefined,
    });
    const { passwordHash: _ph, ...customer } = created;
    return c.json(customer, 201);
  });

  app.get('/customers/:id', async (c) => {
    const core = c.get('core');
    const id = intParam(c, 'id');
    const { passwordHash: _ph, ...customer } = await core.customers.get(id);
    return c.json({
      ...customer,
      billing: await core.customers.getAddress(id, 'billing'),
      shipping: await core.customers.getAddress(id, 'shipping'),
    });
  });

  app.put('/customers/:id', async (c) => {
    const core = c.get('core');
    const id = intParam(c, 'id');
    const { password, ...input } = customerInput(await c.req.json());
    await assertMayEditAccount(c, id, input.role);
    const auth = core.container.tryResolve(AUTH_SERVICE);
    if (password) {
      if (!auth) throw new SpcndError('Authentication is not configured.', 'auth_unavailable', 501);
      await auth.setPassword(id, password);
    }
    const { passwordHash: _ph, ...customer } = await core.customers.update(id, input);
    return c.json(customer);
  });

  app.delete('/customers/:id', async (c) => {
    assertMayDeleteAccount(c);
    await c.get('core').customers.delete(intParam(c, 'id'));
    return c.json({ deleted: true });
  });

  // --- Coupons --------------------------------------------------------------
  app.get('/coupons', async (c) => {
    const { page, perPage } = pageQuery(c);
    const result = await c
      .get('core')
      .coupons.list({ page, perPage, search: c.req.query('search') });
    setListHeaders(c, result.total, result.totalPages, result.page);
    return c.json(result.items);
  });

  app.post('/coupons', async (c) => {
    return c.json(await c.get('core').coupons.create(await c.req.json()), 201);
  });

  app.get('/coupons/:id', async (c) => c.json(await c.get('core').coupons.get(intParam(c, 'id'))));

  app.put('/coupons/:id', async (c) => {
    return c.json(await c.get('core').coupons.update(intParam(c, 'id'), await c.req.json()));
  });

  app.delete('/coupons/:id', async (c) => {
    await c.get('core').coupons.delete(intParam(c, 'id'));
    return c.json({ deleted: true });
  });

  // --- Tax rates & classes ---------------------------------------------------
  app.get('/taxes/classes', async (c) => {
    const core = c.get('core');
    return c.json(await core.db.drizzle.select().from(core.db.schema.taxClasses));
  });

  app.get('/taxes', async (c) => {
    const core = c.get('core');
    return c.json(await core.db.drizzle.select().from(core.db.schema.taxRates));
  });

  app.post('/taxes', async (c) => {
    const core = c.get('core');
    const s = core.db.schema;
    const body = await c.req.json();
    await core.db.drizzle.insert(s.taxRates).values(body);
    const rows = await core.db.drizzle.select().from(s.taxRates).orderBy(asc(s.taxRates.id));
    return c.json(rows.at(-1), 201);
  });

  app.delete('/taxes/:id', async (c) => {
    const core = c.get('core');
    await core.db.drizzle
      .delete(core.db.schema.taxRates)
      .where(eq(core.db.schema.taxRates.id, intParam(c, 'id')));
    return c.json({ deleted: true });
  });

  // --- Shipping zones & methods ----------------------------------------------
  app.get('/shipping/zones', async (c) => {
    const core = c.get('core');
    const s = core.db.schema;
    const zones = await core.db.drizzle
      .select()
      .from(s.shippingZones)
      .orderBy(asc(s.shippingZones.zoneOrder));
    const locations = await core.db.drizzle.select().from(s.shippingZoneLocations);
    const methods = await core.db.drizzle.select().from(s.shippingZoneMethods);
    return c.json(
      zones.map((zone) => ({
        ...zone,
        locations: locations.filter((l) => l.zoneId === zone.id),
        methods: methods.filter((m) => m.zoneId === zone.id),
      })),
    );
  });

  app.post('/shipping/zones', async (c) => {
    const core = c.get('core');
    const s = core.db.schema;
    const body = (await c.req.json()) as { zoneName: string; zoneOrder?: number };
    await core.db.drizzle
      .insert(s.shippingZones)
      .values({ zoneName: body.zoneName, zoneOrder: body.zoneOrder ?? 0 });
    const rows = await core.db.drizzle
      .select()
      .from(s.shippingZones)
      .orderBy(asc(s.shippingZones.id));
    return c.json(rows.at(-1), 201);
  });

  app.post('/shipping/zones/:id/methods', async (c) => {
    const core = c.get('core');
    const s = core.db.schema;
    const body = await c.req.json();
    await core.db.drizzle
      .insert(s.shippingZoneMethods)
      .values({ ...body, zoneId: intParam(c, 'id') });
    const rows = await core.db.drizzle
      .select()
      .from(s.shippingZoneMethods)
      .orderBy(asc(s.shippingZoneMethods.id));
    return c.json(rows.at(-1), 201);
  });

  app.post('/shipping/zones/:id/locations', async (c) => {
    const core = c.get('core');
    const s = core.db.schema;
    const body = await c.req.json();
    await core.db.drizzle
      .insert(s.shippingZoneLocations)
      .values({ ...body, zoneId: intParam(c, 'id') });
    return c.json({ ok: true }, 201);
  });

  // --- Webhooks (delivery: core WebhookService) -------------------------------
  const publicHook = ({ secret: _secret, ...hook }: Webhook) => hook;

  app.get('/webhooks', async (c) => {
    return c.json((await c.get('core').webhooks.list()).map(publicHook));
  });

  app.get('/webhooks/:id', async (c) => {
    return c.json(publicHook(await c.get('core').webhooks.get(intParam(c, 'id'))));
  });

  app.post('/webhooks', async (c) => {
    const core = c.get('core');
    const body = (await c.req.json()) as CreateWebhookInput;
    const hook = await core.webhooks.create({
      name: body.name,
      topic: body.topic,
      deliveryUrl: body.deliveryUrl,
      secret: body.secret,
      status: body.status,
      userId: principalOf(c)?.customer.id ?? null,
    });
    // The secret is returned once, at creation, so the receiver can verify signatures.
    return c.json(hook, 201);
  });

  app.put('/webhooks/:id', async (c) => {
    const body = (await c.req.json()) as Partial<CreateWebhookInput>;
    const hook = await c.get('core').webhooks.update(intParam(c, 'id'), {
      name: body.name,
      topic: body.topic,
      deliveryUrl: body.deliveryUrl,
      secret: body.secret,
      status: body.status,
    });
    return c.json(publicHook(hook));
  });

  app.delete('/webhooks/:id', async (c) => {
    await c.get('core').webhooks.delete(intParam(c, 'id'));
    return c.json({ deleted: true });
  });

  app.post('/webhooks/:id/ping', async (c) => {
    return c.json(await c.get('core').webhooks.ping(intParam(c, 'id')));
  });

  // --- Payment gateway config (list-only; charges are S5) --------------------
  app.get('/payment-gateways', async (c) => {
    const payments = c.get('core').container.tryResolve(PAYMENT_SERVICE);
    return c.json(payments ? await payments.availableGateways() : []);
  });

  // --- Settings ---------------------------------------------------------------
  app.get('/settings', async (c) => {
    const core = c.get('core');
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(SETTING_DEFINITIONS)) out[key] = await core.settings.get(key);
    return c.json(out);
  });

  app.put('/settings', async (c) => {
    const core = c.get('core');
    const body = (await c.req.json()) as Record<string, unknown>;
    for (const [key, value] of Object.entries(body)) await core.settings.set(key, value);
    return c.json({ updated: Object.keys(body).length });
  });

  // --- System status ----------------------------------------------------------
  app.get('/system_status', async (c) => {
    const core = c.get('core');
    return c.json({
      environment: {
        dialect: core.db.dialect,
        node: typeof process !== 'undefined' ? process.version : 'edge',
      },
      database: { migrated: true },
      security: {
        auth: core.container.tryResolve(AUTH_SERVICE) ? 'enabled' : 'not configured',
        pending: [],
      },
    });
  });

  // --- Reports ----------------------------------------------------------------
  app.get('/reports/revenue', async (c) =>
    c.json(await revenueReport(c.get('core').db, rangeQuery(c))),
  );
  app.get('/reports/orders', async (c) =>
    c.json(await ordersReport(c.get('core').db, rangeQuery(c))),
  );
  app.get('/reports/products', async (c) =>
    c.json(await productsReport(c.get('core').db, rangeQuery(c))),
  );
  app.get('/reports/categories', async (c) =>
    c.json(await categoriesReport(c.get('core').db, rangeQuery(c))),
  );
  app.get('/reports/coupons', async (c) =>
    c.json(await couponsReport(c.get('core').db, rangeQuery(c))),
  );
  app.get('/reports/taxes', async (c) =>
    c.json(await taxesReport(c.get('core').db, rangeQuery(c))),
  );
  app.get('/reports/customers', async (c) => c.json(await customersReport(c.get('core').db)));
  app.get('/reports/stock', async (c) => {
    const { db, settings } = c.get('core');
    return c.json(await stockReport(db, await settings.getInt('notify_low_stock_amount')));
  });
  app.get('/reports/downloads', async (c) => c.json(await downloadsReport(c.get('core').db)));
  app.get('/reports/variations', async (c) =>
    c.json(await variationsReport(c.get('core').db, rangeQuery(c))),
  );
  app.get('/reports/leaderboards', async (c) =>
    c.json(await leaderboards(c.get('core').db, rangeQuery(c))),
  );

  // --- Data -------------------------------------------------------------------
  app.get('/data/countries', (c) => c.json(COUNTRIES));
  app.get('/data/currencies', (c) => c.json(CURRENCIES));
  /** The shop's own, and how it writes its prices. */
  app.get('/data/currencies/current', async (c) =>
    c.json(await c.get('core').settings.priceFormat()),
  );

  return app;
}

const readRange = entry({ after: date, before: date });

function rangeQuery(c: Context): ReportRange {
  return readRange(c.req.query(), 'query') as ReportRange;
}
