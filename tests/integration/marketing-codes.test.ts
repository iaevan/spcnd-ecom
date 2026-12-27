import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { databases } from './databases.js';
import { later, openMarketingShop } from './marketing-shop.js';

const DAY = 24 * 60 * 60 * 1000;
const CODE = /WELCOME-[A-Z2-9]{10}/;
const OFFER = { type: 'percent', amount: '10', prefix: 'welcome' };
const HOME = {
  firstName: 'Ada',
  lastName: 'Lovelace',
  address1: '1 Analytical Way',
  city: 'San Francisco',
  state: 'CA',
  postcode: '94103',
  country: 'US',
};

for (const db of databases) {
  describe.skipIf(!db.url)(`discount codes for subscribers on ${db.name}`, () => {
    let shop: Awaited<ReturnType<typeof openMarketingShop>>;
    let display: number;

    beforeEach(async () => {
      shop = await openMarketingShop(db);
      const made = await shop.staff('POST', '/marketing/displays', {
        name: 'Welcome',
        live: true,
        offer: OFFER,
      });
      expect(made.status).toBe(201);
      display = made.body.id;
      await shop.core.settings.set('calc_taxes', false);
    });
    afterEach(() => shop.close());

    const codeIn = (text = '') => CODE.exec(text)?.[0] ?? '';

    /** Someone with a teapot of $100 in their cart. */
    async function shopper() {
      const [teapot] = (await shop.core.products.list({ search: 'Teapot' })).items;
      const { id } =
        teapot ?? (await shop.core.products.create({ name: 'Teapot', regularPrice: '100.0000' }));
      const added = await shop.request('/api/store/cart/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productId: id, quantity: 1 }),
      });
      const Cookie = added.headers.get('Set-Cookie')?.split(';')[0] ?? '';
      const send = async (path: string, body?: unknown) => {
        const response = await shop.request(`/api/store${path}`, {
          method: body ? 'POST' : 'GET',
          headers: { 'Content-Type': 'application/json', Cookie },
          body: body && JSON.stringify(body),
        });
        return { status: response.status, body: await response.json() };
      };
      return {
        Cookie,
        enter: (code: string) => send('/cart/coupons', { code }),
        total: async () => (await send('/cart')).body.totals.totalMinor / 10_000,
        checkOut: async (email: string) => {
          const billing = { ...HOME, email };
          const { status, body } = await send('/checkout', { billing, paymentMethod: 'cod' });
          expect(status).toBe(200);
          return body.orderId as number;
        },
      };
    }

    it('come after confirming, and each person gets one of their own', async () => {
      await shop.signUp('ada@example.com', { display });
      expect(shop.mails[0]?.html).not.toContain('WELCOME');
      const twice = await Promise.all([shop.press(shop.linkIn()), shop.press(shop.linkIn())]);
      const [page = '', same] = await Promise.all(twice.map((answer) => answer.text()));
      expect(page).toMatch(CODE);
      expect(codeIn(same)).toBe(codeIn(page));
      expect((await shop.person('ada@example.com')).codes).toHaveLength(1);
      expect(page).toContain('It works once.');
      expect(codeIn(await shop.join('bob@example.com', { display }))).not.toBe(codeIn(page));
      // Whoever opens the page again finds the same code.
      const again = await shop.press(shop.linkIn(shop.mails[0]));
      expect(codeIn(await again.text())).toBe(codeIn(page));
      // Someone who signed up elsewhere gets none.
      expect(await shop.join('cy@example.com')).not.toMatch(CODE);
    });

    it('are put in the cart, work for a guest, and only once', async () => {
      const ada = await shopper();
      expect(await ada.total()).toBe(100);
      const page = await shop.join('ada@example.com', { display }, { Cookie: ada.Cookie });
      expect(page).toContain("It's in your cart already.");
      expect(await ada.total()).toBe(90);

      const bob = await shopper();
      const code = codeIn(page);
      expect((await bob.enter(code.toLowerCase())).status).toBe(201);
      await ada.checkOut('ada.at.work@example.com');
      expect(await bob.total()).toBe(100);
      expect((await bob.enter(code)).body.message).toContain('usage limit');
      const link = shop.linkIn(shop.mails[0]);
      expect(await (await shop.press(link)).text()).not.toContain(code);
    });

    it("don't push out a code that is in the cart already", async () => {
      await shop.staff('POST', '/coupons', {
        code: 'SUMMER',
        discountType: 'percent',
        amount: '40',
      });
      const ada = await shopper();
      await ada.enter('summer');
      const page = await shop.join('ada@example.com', { display }, { Cookie: ada.Cookie });
      expect(page).toContain('Enter it at checkout.');
      expect(await ada.total()).toBe(60);
    });

    it('are for joining the first time, not for leaving and coming back', async () => {
      const first = codeIn(await shop.join('ada@example.com', { display }));
      const { id } = await shop.person('ada@example.com');
      await shop.staff('POST', `/marketing/people/${id}/leave`);
      later(DAY);
      const other = await shop.staff('POST', '/marketing/displays', {
        name: 'Bar',
        live: true,
        offer: OFFER,
      });
      const page = await shop.join('ada@example.com', { display: other.body.id });
      expect(codeIn(page)).toBe(first);
      const buyer = await shopper();
      await buyer.enter(first);
      await buyer.checkOut('ada@example.com');
      later(DAY);
      const last = await shop.join('ada@example.com', { display: other.body.id });
      expect(last).toContain("You're on the list");
      expect(last).not.toMatch(CODE);
    });

    it('come at once when confirming is off, whether or not the address is known', async () => {
      await shop.staff('PUT', '/marketing/settings', { confirm: false });
      const seen = new Set<string>();
      for (const email of ['ada@example.com', 'ada@example.com', 'bob@example.com']) {
        const buyer = await shopper();
        const { body } = await shop.signUp(email, { display }, { Cookie: buyer.Cookie });
        expect(body).toEqual({
          message: "You're on the list.",
          code: { code: expect.stringMatching(CODE), text: expect.any(String), inCart: true },
        });
        expect(await buyer.total()).toBe(90);
        seen.add(body.code.code);
      }
      expect(seen.size).toBe(3);
      expect((await shop.person('bob@example.com')).codes).toHaveLength(1);
    });

    it('say until when and from which amount they work', async () => {
      const offer = { type: 'fixed_cart', amount: '15.5', minimumAmount: '120', daysValid: 30 };
      await shop.staff('PUT', `/marketing/displays/${display}`, { offer });
      later(0);
      const ada = await shopper();
      const page = await shop.join('ada@example.com', { display }, { Cookie: ada.Cookie });
      const code = /\b[A-Z2-9]{10}\b/.exec(page)?.[0] ?? '';
      const until = new Date(Date.now() + 30 * DAY);
      const date = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: 'UTC' });
      expect(page).toContain(`It works once, until ${date.format(until)}.`);
      expect(page).toContain('Your order has to be at least $120.');
      expect(page).toContain('Enter it at checkout.');
      expect(await ada.total()).toBe(100);

      const bob = await shopper();
      // The last day has to be over everywhere on earth, so up to a day and a half more.
      later(32 * DAY);
      expect((await bob.enter(code)).body.message).toContain('expired');
    });

    it("don't fill the owner's list of coupons, but a search finds them", async () => {
      await shop.staff('POST', '/coupons', { code: 'SUMMER', amount: '5.0000' });
      const code = codeIn(await shop.join('ada@example.com', { display }));
      const list = async (query: string) => {
        const { body } = await shop.staff('GET', `/coupons?${query}`);
        return body.map((coupon: { code: string }) => coupon.code.toUpperCase());
      };
      expect(await list('')).toEqual(['SUMMER']);
      expect(await list(`search=${code}`)).toEqual([code]);
    });

    it('show what a display sold, as the reports count it', async () => {
      const none = await shop.staff('POST', '/marketing/displays', { name: 'Quiet', offer: OFFER });
      const orders: number[] = [];
      for (const name of ['ada', 'bob', 'cy', 'dee']) {
        const buyer = await shopper();
        const email = `${name}@example.com`;
        await shop.join(email, { display }, { Cookie: buyer.Cookie });
        orders.push(await buyer.checkOut(email));
      }
      await shop.join('eve@example.com', { display });
      const [, bob = 0, cy = 0] = orders;
      await shop.core.orders.createRefund(bob, { amount: '30.5000', reason: 'Broken' });
      await shop.core.orders.setStatus(cy, 'cancelled');

      const { body } = await shop.staff('GET', '/marketing/displays');
      expect(body).toEqual([
        expect.objectContaining({ id: none.body.id, codes: 0, orders: 0, sales: '0.0000' }),
        // Three orders of $90, less the $30.50 that went back.
        expect.objectContaining({ id: display, codes: 5, orders: 3, sales: '239.5000' }),
      ]);
      const { body: report } = await shop.staff('GET', '/reports/revenue');
      expect(report.totalSalesMinor).toBe(2_395_000);
      expect((await shop.staff('GET', `/marketing/displays/${display}`)).body).toEqual(body[1]);
    });

    it('go with a person who asks for their data, and stay without a name when it is deleted', async () => {
      const code = codeIn(await shop.join('ada@example.com', { display }));
      const { personalData } = shop.core;
      expect((await personalData.export('ada@example.com')).plugins.marketing).toMatchObject([
        { codes: [{ code, at: expect.any(String) }] },
      ]);
      await personalData.erase('ada@example.com');
      const { body } = await shop.staff('GET', `/marketing/displays/${display}`);
      expect(body.codes).toBe(1);
      expect(await shop.core.db.queryRaw('SELECT contact_id FROM marketing_codes')).toEqual([
        { contact_id: null },
      ]);
    });

    it('keep working when the owner deletes the display, or gives no more', async () => {
      const code = codeIn(await shop.join('ada@example.com', { display }));
      await shop.staff('PUT', `/marketing/displays/${display}`, { offer: null });
      expect(await shop.join('bob@example.com', { display })).not.toMatch(CODE);
      expect((await shop.staff('DELETE', `/marketing/displays/${display}`)).status).toBe(200);
      expect((await shop.staff('GET', `/marketing/displays/${display}`)).status).toBe(404);
      expect(await shop.join('cy@example.com', { display })).toContain("You're on the list");
      const buyer = await shopper();
      expect((await buyer.enter(code)).status).toBe(201);
      expect(await buyer.total()).toBe(90);
    });

    it('are not handed out while the shop takes no codes', async () => {
      await shop.core.settings.set('enable_coupons', false);
      expect(await shop.join('ada@example.com', { display })).not.toMatch(CODE);
    });

    it('belong to a display that comes back the way it was saved', async () => {
      const display = {
        name: 'Sale',
        kind: 'bar',
        place: 'article',
        live: true,
        startsAt: '2026-12-26T00:00:00.000Z',
        endsAt: '2027-01-01T00:00:00.000Z',
        words: { title: '', text: '10 % für Zoë 🎁' },
        link: '/sale?from=bar',
        color: '#720eec',
        rules: { only: ['/shop', '/blog/*'], never: [], device: 'phone' },
      };
      const { body } = await shop.staff('POST', '/marketing/displays', display);
      expect(body).toMatchObject({ ...display, offer: null });
      const changed = await shop.staff('PUT', `/marketing/displays/${body.id}`, { live: false });
      expect(changed.body).toMatchObject({ ...display, live: false });
    });

    it('refuses an offer that makes no sense', async () => {
      const wrong = [
        { ...OFFER, amount: '0' },
        { ...OFFER, amount: '101' },
        { ...OFFER, amount: 'ten' },
        { ...OFFER, type: 'gift' },
        { ...OFFER, minimumAmount: '-1' },
        { ...OFFER, daysValid: 0 },
        { ...OFFER, daysValid: 1.5 },
        { ...OFFER, prefix: 'WELCOME TO THE SHOP' },
        { ...OFFER, surprise: true },
        'ten percent',
      ];
      for (const offer of wrong) {
        const answer = await shop.staff('POST', '/marketing/displays', { name: 'Wrong', offer });
        expect({ offer, status: answer.status }).toEqual({ offer, status: 400 });
        expect(answer.body.code).toBe('invalid_display');
      }
      expect((await shop.staff('POST', '/marketing/displays', { offer: OFFER })).status).toBe(400);
    });
  });
}
