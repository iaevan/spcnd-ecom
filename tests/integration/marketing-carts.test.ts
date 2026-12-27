import { AUTH_SERVICE, EmailRefusedError, QUEUE_ADAPTER } from 'spcnd-ecom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { databases } from './databases.js';
import { later, openMarketingShop } from './marketing-shop.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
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
  describe.skipIf(!db.url)(`carts of subscribers on ${db.name}`, () => {
    let shop: Awaited<ReturnType<typeof openMarketingShop>>;
    let teapot: number;
    let cup: number;

    beforeEach(async () => {
      shop = await openMarketingShop(db);
      const { settings, products } = shop.core;
      await settings.set('store_address', '12 Kettle Street');
      await settings.set('store_city', 'Portland');
      await settings.set('default_country', 'US:OR');
      await settings.set('calc_taxes', false);
      await shop.staff('PUT', '/marketing/settings', { welcome: false });
      ({ id: teapot } = await products.create({ name: 'Teapot <3', regularPrice: '100.0000' }));
      ({ id: cup } = await products.create({ name: 'Cup', regularPrice: '8.0000' }));
      shop.mails.length = 0;
    });
    afterEach(() => shop.close());

    /** The time passes, and what is due by then happens. */
    async function wait(ms: number) {
      later(ms);
      await shop.quiet();
    }
    const reminders = () => shop.mails.filter((mail) => mail.subject.includes('cart'));
    const reminded = () => reminders().map((mail) => mail.to);
    const linkIn = (mail = reminders().at(-1)) =>
      /https:\/\/shop\.test(\/api\/store\/marketing\/cart\?t=[\w-]+)/.exec(mail?.html ?? '')?.[1] ??
      'none';

    /** Someone who signed up in their browser and pressed the button in the email. */
    async function subscriber(email = 'ada@example.com') {
      const browser = shop.browser();
      await browser.signUp(email);
      await shop.press(shop.linkIn());
      await shop.quiet();
      return browser;
    }

    describe('a reminder', () => {
      it('comes once, four hours after they last touched it, with what is in it now', async () => {
        const ada = await subscriber();
        await ada.put(teapot, { quantity: 2 });
        await wait(3 * HOUR);
        await ada.put(cup);
        await shop.core.products.update(teapot, { regularPrice: '90.0000' });
        await wait(2 * HOUR);
        expect(reminded()).toEqual([]);
        await wait(2 * HOUR);
        expect(reminded()).toHaveLength(1);
        const [mail] = reminders();
        expect(mail?.to).toBe('ada@example.com');
        expect(mail?.html).toContain('Teapot &lt;3');
        expect(mail?.text).toContain('2 × Teapot <3, $180.00\n1 × Cup, $8.00\n');
        for (const text of [mail?.html, mail?.text]) {
          expect(text).toContain('$180.00');
          expect(text).toContain('Cup');
          expect(text).toContain('12 Kettle Street, Portland');
          expect(text).toContain('/api/store/marketing/leave?t=');
        }
        expect(mail?.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');

        await wait(DAY + HOUR);
        expect(reminded()).toHaveLength(1);
        const { emails } = await shop.person('ada@example.com');
        expect(emails).toMatchObject([{ email: expect.stringMatching(/^cart-/), status: 'sent' }]);
      });

      it('also comes for what was in the cart before they signed up', async () => {
        const ada = shop.browser();
        await ada.put(teapot);
        await ada.signUp('ada@example.com');
        await wait(2 * HOUR);
        await shop.press(shop.linkIn());
        await wait(3 * HOUR);
        expect(reminded()).toEqual([]);
        await wait(2 * HOUR);
        expect(reminded()).toHaveLength(1);
      });

      it('waits after every change, not only when something is added', async () => {
        const code = { code: 'SUMMER', discountType: 'percent', amount: '10' };
        await shop.staff('POST', '/coupons', code);
        const ada = await subscriber();
        await ada.put(cup);
        const { key } = (await ada.put(teapot)).body;
        for (const change of [
          () => ada.ask(`/cart/items/${key}`, { quantity: 2 }, 'PATCH'),
          () => ada.ask('/cart/coupons', { code: 'summer' }),
          () => ada.ask(`/cart/items/${key}`, undefined, 'DELETE'),
        ]) {
          await wait(3 * HOUR);
          expect(reminded()).toEqual([]);
          expect((await change()).status).toBeLessThan(300);
        }
        await wait(3 * HOUR);
        expect(reminded()).toEqual([]);
        await wait(2 * HOUR);
        expect(reminded()).toHaveLength(1);
      });

      it('says which kind it is, and leaves out what is sold out', async () => {
        const { products } = shop.core;
        const { id } = await products.create({
          name: 'Tea',
          type: 'variable',
          attributes: [
            {
              name: 'Kind',
              options: ['Green', 'Black'],
              position: 0,
              visible: true,
              variation: true,
            },
          ],
        });
        const { id: green } = await products.createVariation(id, {
          attributes: { Kind: 'Green' },
          regularPrice: '5.0000',
        });
        const ada = await subscriber();
        await ada.put(id, { variationId: green });
        await ada.put(cup);
        await products.update(cup, { stockStatus: 'outofstock' });
        await wait(5 * HOUR);
        const [mail] = reminders();
        expect(mail?.text).toContain('1 × Tea (Kind: Green), $5.00');
        expect(mail?.text).not.toContain('Cup');

        const bob = await subscriber('bob@example.com');
        await products.update(cup, { stockStatus: 'instock' });
        await bob.put(cup);
        await products.update(cup, { status: 'draft' });
        await wait(5 * HOUR);
        expect(reminded()).toHaveLength(1);
      });

      it('goes only to confirmed subscribers, about a cart that is theirs', async () => {
        const visitor = shop.browser();
        await visitor.put(teapot);
        await visitor.ask('/checkout/preview', { billing: { ...HOME, email: 'cy@example.com' } });
        const waiting = shop.browser();
        await waiting.put(teapot);
        await waiting.signUp('bob@example.com');
        await subscriber();
        // Someone else types Ada's address. She doesn't press the button.
        later(HOUR);
        const mallory = shop.browser();
        await mallory.put(teapot);
        await mallory.signUp('ada@example.com');
        await mallory.put(cup);
        // Eve leaves before the time is up.
        const eve = await subscriber('eve@example.com');
        await eve.put(teapot);
        const { id } = await shop.person('eve@example.com');
        await shop.staff('POST', `/marketing/people/${id}/leave`);
        await wait(DAY);
        expect(reminded()).toEqual([]);
        // What she does from now on is none of our business.
        await eve.put(cup);
        expect((await shop.person('eve@example.com')).emails).toEqual([]);
      });

      it('goes to whoever signed up last, when two people share a browser', async () => {
        const browser = await subscriber('bob@example.com');
        await browser.put(teapot);
        later(HOUR);
        await browser.signUp('ada@example.com');
        await shop.press(shop.linkIn());
        await browser.put(cup);
        await wait(5 * HOUR);
        expect(reminded()).toEqual(['ada@example.com']);
      });

      it('goes out when nobody has to confirm, and to nobody if the owner switched it off', async () => {
        await shop.staff('PUT', '/marketing/settings', { confirm: false });
        const ada = shop.browser();
        await ada.signUp('ada@example.com');
        await ada.put(teapot);
        await wait(5 * HOUR);
        expect(reminded()).toHaveLength(1);

        const cy = shop.browser();
        await cy.signUp('cy@example.com');
        await cy.put(teapot);
        await shop.staff('PUT', '/marketing/settings', { cartReminders: 0 });
        const bob = shop.browser();
        await bob.signUp('bob@example.com');
        await bob.put(teapot);
        await wait(5 * HOUR);
        expect(reminded()).toHaveLength(1);
      });

      it('does not come when they ordered since, also on another device, or emptied it', async () => {
        const order = { billing: { ...HOME, email: 'Ada@example.com' }, paymentMethod: 'cod' };
        const ada = await subscriber();
        await ada.put(teapot);
        await wait(HOUR);
        const phone = shop.browser();
        await phone.put(teapot);
        expect((await phone.ask('/checkout', order)).status).toBe(200);
        const bob = await subscriber('bob@example.com');
        const { key } = (await bob.put(cup)).body;
        expect((await bob.ask(`/cart/items/${key}`, undefined, 'DELETE')).status).toBe(200);
        await wait(5 * HOUR);
        expect(reminded()).toEqual([]);
        // The next cart is a new one.
        await ada.put(cup);
        await wait(5 * HOUR);
        expect(reminded()).toHaveLength(1);
      });

      it('comes when they stopped at paying, but not once the money is there', async () => {
        const { orders } = shop.core;
        const start = async (email: string) => {
          const browser = await subscriber(email);
          await browser.put(teapot);
          const order = await orders.create({ billing: { ...HOME, email } });
          await browser.put(cup);
          return order;
        };
        await start('ada@example.com');
        const { id } = await start('bob@example.com');
        // His bank says so later, without his browser.
        await wait(HOUR);
        await orders.setStatus(id, 'processing');
        await wait(4 * HOUR);
        expect(reminded()).toEqual(['ada@example.com']);
      });

      it('knows a signed-in customer by their address, and the cart they brought along', async () => {
        const auth = shop.core.container.resolve(AUTH_SERVICE);
        const login = { email: 'ada@example.com', password: 'a-long-password' };
        await auth.register(login);
        await subscriber();
        await wait(3 * DAY);
        const work = shop.browser();
        await work.put(teapot);
        expect((await work.ask('/login', login)).status).toBe(200);
        await wait(5 * HOUR);
        expect(reminded()).toEqual(['ada@example.com']);
        // And at home, days later, without signing up again.
        await wait(3 * DAY);
        const home = shop.browser();
        await home.ask('/login', login);
        await home.put(cup);
        await wait(5 * HOUR);
        expect(reminded()).toHaveLength(2);
        expect(reminders()[1]?.text).toContain('Cup');
        expect(reminders()[1]?.text).not.toContain('Teapot');
      });

      it('follows someone who signed up and then signs in to an account with another address', async () => {
        const auth = shop.core.container.resolve(AUTH_SERVICE);
        const login = { email: 'ada.at.work@example.com', password: 'a-long-password' };
        await auth.register(login);
        const ada = await subscriber();
        await ada.put(teapot);
        await ada.ask('/login', login);
        await wait(5 * HOUR);
        expect(reminded()).toEqual(['ada@example.com']);

        // An order in that account counts, whatever address is on it.
        await wait(DAY);
        await ada.put(cup);
        const customer = await shop.core.customers.findByEmail(login.email);
        const billing = { ...HOME, email: login.email };
        const { id } = await shop.core.orders.create({ customerId: customer?.id, billing });
        await shop.core.orders.setStatus(id, 'processing');
        await wait(5 * HOUR);
        expect(reminded()).toHaveLength(1);
      });

      it('comes for the next cart, also when one got lost', async () => {
        const auth = shop.core.container.resolve(AUTH_SERVICE);
        const login = { email: 'ada@example.com', password: 'a-long-password' };
        await auth.register(login);
        const ada = await subscriber();
        await ada.ask('/login', login);
        await ada.put(teapot);
        // As if the queue had given up on it.
        const { drizzle, schema } = shop.core.db;
        await drizzle.delete(schema.queueJobs);
        await wait(3 * DAY);
        await ada.ask('/login', login);
        await ada.put(cup);
        await wait(5 * HOUR);
        expect(reminded()).toHaveLength(1);
      });

      it('comes at most once in 24 hours, whatever they do meanwhile', async () => {
        const ada = await subscriber();
        await ada.put(teapot);
        await wait(5 * HOUR);
        await ada.put(cup);
        await wait(5 * HOUR);
        expect(reminded()).toHaveLength(1);
        await wait(DAY);
        await ada.put(cup);
        await wait(5 * HOUR);
        expect(reminded()).toHaveLength(2);
        expect(reminders()[1]?.text).toContain('2 × Cup');
      });

      it('comes again after a day if the owner wants two, unless the cart was touched', async () => {
        await shop.staff('PUT', '/marketing/settings', { cartReminders: 2, cartHours: 1 });
        const ada = await subscriber();
        const bob = await subscriber('bob@example.com');
        const cy = await subscriber('cy@example.com');
        for (const browser of [ada, bob, cy]) await browser.put(teapot);
        await wait(2 * HOUR);
        expect(reminded()).toHaveLength(3);
        await bob.put(cup);
        const billing = { ...HOME, email: 'cy@example.com' };
        await cy.ask('/checkout', { billing, paymentMethod: 'cod' });
        await wait(DAY - HOUR);
        expect(reminded()).toHaveLength(3);
        await wait(2 * HOUR);
        expect(reminded().slice(3)).toEqual(['ada@example.com']);
        await wait(2 * DAY);
        expect(reminded()).toHaveLength(4);
      });

      it('comes a second time at the very moment it is due, and not if the owner changed their mind', async () => {
        await shop.staff('PUT', '/marketing/settings', { cartReminders: 2 });
        /** Lets the time pass until the next job, as an alarm would. */
        const next = async () => {
          const due = await shop.core.container.resolve(QUEUE_ADAPTER).nextDue?.();
          await wait(Date.parse(due ?? '') - Date.now());
        };
        const ada = await subscriber();
        await ada.put(teapot);
        await next();
        expect(reminded()).toHaveLength(1);
        await next();
        expect(reminded()).toHaveLength(2);

        const bob = await subscriber('bob@example.com');
        await bob.put(teapot);
        await next();
        expect(reminded()).toHaveLength(3);
        await shop.staff('PUT', '/marketing/settings', { cartReminders: 1 });
        await next();
        expect(reminded()).toHaveLength(3);
      });

      it('and the welcome email do not get in the way of each other', async () => {
        const ada = await subscriber();
        await ada.put(teapot);
        await wait(5 * HOUR);
        await shop.staff('PUT', '/marketing/settings', { welcome: true });
        const { id } = await shop.person('ada@example.com');
        await shop.staff('POST', `/marketing/people/${id}/leave`);
        await subscriber();
        const bob = await subscriber('bob@example.com');
        await bob.put(teapot);
        await wait(5 * HOUR);
        const got = (email: string) =>
          shop.mails
            .filter((mail) => mail.to === email)
            .map((mail) => mail.subject)
            .filter((subject) => !subject.startsWith('Do you want'));
        const [welcome, reminder] = ['Welcome to Tea & Co', 'You left something in your cart'];
        expect(got('ada@example.com')).toEqual([reminder, welcome]);
        expect(got('bob@example.com')).toEqual([welcome, reminder]);
      });

      it('may have arrived when nobody knows, so there is no other one that day', async () => {
        const ada = await subscriber();
        await ada.put(teapot);
        let tries = 0;
        shop.sender.before = () => {
          tries++;
          throw new TypeError('fetch failed');
        };
        await wait(5 * HOUR);
        await ada.put(cup);
        await wait(5 * HOUR);
        expect(tries).toBe(1);
      });

      it('is tried again when the mail service says no, and goes out once', async () => {
        const ada = await subscriber();
        await ada.put(teapot);
        const keys: unknown[] = [];
        shop.sender.before = ({ idempotencyKey }) => {
          keys.push(idempotencyKey);
          if (keys.length === 1) throw new EmailRefusedError('503 Try again later');
        };
        await wait(5 * HOUR);
        expect(keys).toEqual([expect.stringMatching(/^[\da-f]{64}$/), keys[0]]);
        expect(reminded()).toHaveLength(1);
      });
    });

    describe('the link in a reminder', () => {
      /** Ada left two teapots, with a code, and has the email. */
      async function leftCart() {
        await shop.staff('POST', '/coupons', {
          code: 'SUMMER',
          discountType: 'percent',
          amount: '10',
        });
        const ada = await subscriber();
        await ada.put(teapot, { quantity: 2 });
        expect((await ada.ask('/cart/coupons', { code: 'summer' })).status).toBe(201);
        await wait(5 * HOUR);
        return ada;
      }

      it('brings the cart to any device, at the price of the day', async () => {
        await leftCart();
        await wait(3 * DAY);
        await shop.core.products.update(teapot, { regularPrice: '50.0000' });
        const phone = shop.browser();
        await phone.put(cup);
        const response = await phone.go(linkIn());
        expect(response.status).toBe(303);
        expect(response.headers.get('Location')).toBe('https://shop.test/cart');
        expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
        expect(await phone.cart()).toEqual(['1 Cup', '2 Teapot <3']);
        const { totals, coupons } = (await phone.ask('/cart')).body;
        expect(coupons).toEqual(['summer']);
        expect(totals.totalMinor / 10_000).toBeCloseTo(97.2);

        // A code that they entered themselves stays.
        const code = { code: 'MINE', discountType: 'percent', amount: '20' };
        await shop.staff('POST', '/coupons', code);
        const tablet = shop.browser();
        await tablet.put(cup);
        await tablet.ask('/cart/coupons', { code: 'mine' });
        await tablet.go(linkIn());
        expect((await tablet.ask('/cart')).body.coupons).toEqual(['mine']);
      });

      it('doubles nothing, and changes nothing that they changed since', async () => {
        const ada = await leftCart();
        const { items } = (await ada.ask('/cart')).body;
        await ada.ask(`/cart/items/${items[0].key}`, { quantity: 3 }, 'PATCH');
        await ada.go(linkIn());
        await ada.go(linkIn());
        expect(await ada.cart()).toEqual(['3 Teapot <3']);
      });

      it('does not count as touching the cart', async () => {
        const auth = shop.core.container.resolve(AUTH_SERVICE);
        const login = { email: 'ada@example.com', password: 'a-long-password' };
        await auth.register(login);
        await leftCart();
        await wait(3 * DAY);
        const phone = shop.browser();
        await phone.ask('/login', login);
        await phone.go(linkIn());
        expect(await phone.cart()).toEqual(['2 Teapot <3']);
        await wait(DAY);
        expect(reminded()).toHaveLength(1);
      });

      it("doesn't make the cart of a friend who opens it hers", async () => {
        await leftCart();
        await wait(3 * DAY);
        const friend = shop.browser();
        await friend.go(linkIn());
        await friend.put(cup);
        await wait(DAY);
        expect(reminded()).toHaveLength(1);
      });

      it('says so when nothing can be brought back', async () => {
        await leftCart();
        await shop.core.products.update(teapot, { stockStatus: 'outofstock' });
        const phone = shop.browser();
        const gone = await phone.go(linkIn());
        expect(gone.status).toBe(410);
        expect(await gone.text()).toContain("We couldn't bring this cart back.");
        expect((await phone.go('/api/store/marketing/cart?t=nobody')).status).toBe(410);
        // It works for 30 days.
        await shop.core.products.update(teapot, { stockStatus: 'instock' });
        const link = linkIn();
        await wait(29 * DAY);
        await shop.core.jobs.run('marketing.forget-carts');
        expect((await shop.browser().go(link)).status).toBe(303);
        await wait(2 * DAY);
        await shop.core.jobs.run('marketing.forget-carts');
        expect((await shop.browser().go(link)).status).toBe(410);
      });

      it('leads to what the shop shows a person who asks for their data, until they want it deleted', async () => {
        await leftCart();
        const record = await shop.person('ada@example.com');
        expect(record.carts).toEqual([
          { at: expect.any(String), items: [{ name: 'Teapot <3', quantity: 2, variation: {} }] },
        ]);
        const { MAILING_LIST } = await import('@spacendigital/marketing');
        await shop.core.container.resolve(MAILING_LIST).erase('ada@example.com');
        expect((await shop.browser().go(linkIn())).status).toBe(410);
      });
    });

    it('are mentioned beside the address, for as long as reminders are on', async () => {
      const promise = async () => {
        const { body } = await shop.staff('POST', '/marketing/displays', {
          name: 'Footer',
          live: true,
          words: { promise: 'Post from {shop}.' },
        });
        const answer = await shop.browser().ask('/marketing/displays');
        const { html } = answer.body.displays.find(({ id }: { id: number }) => id === body.id);
        return [html, answer.body.tick].map((text) => text.replace(/<[^>]+>/g, ' ').trim());
      };
      const sentence = 'This includes a reminder when something is left in the cart.';
      for (const text of await promise()) expect(text).toContain(sentence);
      await shop.signUp('ada@example.com');
      const { log } = await shop.person('ada@example.com');
      expect(log[0].words).toBe(
        `Offers and news from Tea & Co, about twice a month. You can leave at any time. ${sentence}`,
      );
      await shop.staff('PUT', '/marketing/settings', { cartReminders: 0 });
      for (const text of await promise()) expect(text).not.toContain('reminder');
    });

    it('have settings that make sense', async () => {
      const save = async (settings: unknown) =>
        (await shop.staff('PUT', '/marketing/settings', settings)).status;
      expect((await shop.staff('GET', '/marketing/settings')).body).toMatchObject({
        cartReminders: 1,
        cartHours: 4,
      });
      for (const cartReminders of [-1, 3, 1.5, '1', true]) {
        expect(await save({ cartReminders })).toBe(400);
      }
      for (const cartHours of [0, 21, 2.5, '4']) expect(await save({ cartHours })).toBe(400);
      expect(await save({ cartReminders: 2, cartHours: 20 })).toBe(200);
    });
  });
}
