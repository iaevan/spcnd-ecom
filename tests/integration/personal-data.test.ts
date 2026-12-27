import {
  AUTH_SERVICE,
  createSpcndApp,
  customerDeleted,
  defineSpcndPlugin,
  filterPersonalData,
  personalDataErased,
} from 'spcnd-ecom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { databases, freshDatabase } from './databases.js';

const HOME = {
  firstName: 'Ada',
  lastName: 'Lovelace',
  address1: '1 Analytical Way',
  city: 'San Francisco',
  state: 'CA',
  postcode: '94103',
  country: 'US',
  phone: '415 555 0100',
};

for (const db of databases) {
  describe.skipIf(!db.url)(`personal data on ${db.name}`, () => {
    let app: Awaited<ReturnType<typeof createSpcndApp>>;
    let database: Awaited<ReturnType<typeof freshDatabase>>;
    /** What a plugin keeps about people, by their address. */
    let notes: Map<string, string>;
    let ada: number;

    beforeEach(async () => {
      notes = new Map([
        ['ada@example.com', 'Likes blue'],
        ['grace@example.com', 'Likes red'],
      ]);
      const plugin = defineSpcndPlugin({
        id: 'acme/gift-notes',
        version: '1.0.0',
        setup({ bus }) {
          bus.filter(filterPersonalData, (data, { email }) => ({
            ...data,
            giftNotes: notes.has(email) ? [{ note: notes.get(email) }] : [],
          }));
          bus.on(personalDataErased, ({ email }) => void notes.delete(email));
        },
      });
      database = await freshDatabase(db);
      app = await createSpcndApp({
        db: database.config,
        secret: 'personal-data-secret-01234',
        email: { send: async () => {} },
        auth: { passwordIterations: 1000 },
        plugins: [plugin],
      });
      const { core } = app;
      const auth = core.container.resolve(AUTH_SERVICE);
      for (const role of ['admin', 'shop_manager'] as const) {
        await auth.register({ email: `${role}@example.com`, password: `${role}-password`, role });
      }
      ada = (await core.customers.create({ email: 'ada@example.com', ...HOME, billing: HOME })).id;
      await core.orders.create({ billing: { ...HOME, email: 'Ada@Example.com' } });
      await core.orders.create({
        billing: { ...HOME, email: 'office@example.com' },
        customerId: ada,
      });
      await core.orders.create({ billing: { ...HOME, email: 'adaline@example.com' } });
    });
    afterEach(async () => {
      await app.close();
      await database.drop();
    });

    async function ask(what: 'export' | 'erase', email: string, role = 'admin') {
      const auth = app.core.container.resolve(AUTH_SERVICE);
      const { token } = await auth.login(`${role}@example.com`, `${role}-password`);
      const response = await app.api.app.request(`/api/v1/personal-data/${what}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ email }),
      });
      return { status: response.status, body: await response.json() };
    }

    it('finds everything about a person, however they typed their address', async () => {
      const { status, body } = await ask('export', ' ADA@example.com');
      expect(status).toBe(200);
      expect(body).toMatchObject({
        customer: { id: ada, email: 'ada@example.com' },
        addresses: [{ address1: HOME.address1 }],
        orders: [{ billingEmail: 'Ada@Example.com' }, { billingEmail: 'office@example.com' }],
        downloads: [],
        reviews: [],
        plugins: { giftNotes: [{ note: 'Likes blue' }] },
      });
      expect(JSON.stringify(body)).not.toMatch(/password/i);
    });

    it('deletes the person, and keeps what the shop has to account for', async () => {
      const { core } = app;
      const gone: number[] = [];
      core.bus.on(customerDeleted, ({ id }) => void gone.push(id));
      const erased = await ask('erase', 'Ada@example.com');
      expect(erased).toMatchObject({
        status: 200,
        body: { customerErased: true, ordersAnonymized: 0 },
      });
      expect(gone).toEqual([ada]);
      expect([...notes.keys()]).toEqual(['grace@example.com']);
      const left = (await ask('export', 'ada@example.com')).body;
      expect(left).toMatchObject({ customer: null, addresses: [], plugins: { giftNotes: [] } });
      expect(left.orders).toHaveLength(1);
    });

    it('takes the name off the orders too, if the owner chose that', async () => {
      const { core } = app;
      await core.settings.set('erasure_request_removes_order_data', true);
      expect((await ask('erase', 'ada@example.com')).body).toMatchObject({ ordersAnonymized: 2 });
      expect((await ask('export', 'ada@example.com')).body.orders).toEqual([]);
      expect((await ask('export', 'office@example.com')).body.orders).toEqual([]);
      const { items } = await core.orders.list({ perPage: 10 });
      expect(items.map((order) => order.billingEmail).sort()).toEqual([
        'adaline@example.com',
        'deleted@site.invalid',
        'deleted@site.invalid',
      ]);
    });

    it('deletes nothing when a plugin fails to delete its part', async () => {
      app.core.bus.on(personalDataErased, () => {
        throw new Error('The mail service is down');
      });
      expect((await ask('erase', 'ada@example.com')).status).toBe(500);
      const { body } = await ask('export', 'ada@example.com');
      expect(body).toMatchObject({ customer: { id: ada }, addresses: [{}], orders: [{}, {}] });
    });

    it('is for admins, and not about staff or nobody', async () => {
      for (const what of ['export', 'erase'] as const) {
        expect((await ask(what, 'ada@example.com', 'shop_manager')).status).toBe(403);
        expect((await ask(what, '')).status).toBe(400);
        expect((await ask(what, 'ada')).status).toBe(400);
      }
      expect(await ask('erase', 'shop_manager@example.com')).toMatchObject({
        status: 409,
        body: { code: 'is_staff' },
      });
      expect((await ask('erase', 'nobody@example.com')).body).toMatchObject({
        customerErased: false,
      });
    });
  });
}
