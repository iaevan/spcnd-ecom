import { MAILING_LIST } from '@spacendigital/marketing';
import { EmailRefusedError } from 'spcnd-ecom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { databases } from './databases.js';
import { later, openMarketingShop } from './marketing-shop.js';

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
  describe.skipIf(!db.url)(`emails to subscribers on ${db.name}`, () => {
    let shop: Awaited<ReturnType<typeof openMarketingShop>>;

    beforeEach(async () => {
      shop = await openMarketingShop(db);
      await moveIn();
    });
    afterEach(() => shop.close());

    /** Gives the shop a postal address, which every advertising email needs. */
    async function moveIn(street = '12 Kettle Street') {
      const { settings } = shop.core;
      await settings.set('store_address', street);
      await settings.set('store_city', 'Portland');
      await settings.set('store_postcode', '97201');
      await settings.set('default_country', 'US:OR');
    }
    const subjects = () => shop.mails.map((mail) => mail.subject);
    it('welcome whoever confirms, once, with their code and a way out', async () => {
      const { body } = await shop.staff('POST', '/marketing/displays', {
        name: 'Footer',
        live: true,
        offer: { type: 'percent', amount: '10', prefix: 'WELCOME', daysValid: 30 },
      });
      const page = await shop.join('ada@example.com', { display: body.id });
      await shop.quiet();
      expect(subjects()).toEqual(['Do you want emails from Tea & Co?', 'Welcome to Tea & Co']);
      const mail = shop.mails[1];
      const code = /WELCOME-\w{10}/.exec(page)?.[0] ?? 'none';
      const leave = /<(.*)>/.exec(mail?.headers?.['List-Unsubscribe'] ?? '')?.[1] ?? 'none';
      expect(mail?.to).toBe('ada@example.com');
      for (const text of [mail?.html, mail?.text]) {
        expect(text).toContain(code);
        expect(text).toContain('It works once, until');
        expect(text).toContain(leave);
        expect(text).toMatch(/Tea &(amp;)? Co, 12 Kettle Street, Portland, OR 97201/);
      }
      expect(mail?.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');

      const { emails } = await shop.person('ada@example.com');
      expect(emails).toEqual([{ email: 'welcome', status: 'sent', at: expect.any(String) }]);
      // Pressing again, or leaving and coming back, brings no second one.
      await shop.press(leave);
      expect(await shop.people()).toEqual({ 'ada@example.com': 'left' });
      await shop.core.settings.set('marketing', { confirm: false });
      await shop.signUp('ada@example.com');
      expect(await shop.people()).toEqual({ 'ada@example.com': 'subscribed' });
      await shop.quiet();
      expect(shop.mails).toHaveLength(2);
    });

    it('also welcome people when nobody has to confirm, but not if the owner says no', async () => {
      await shop.staff('PUT', '/marketing/settings', { confirm: false });
      await shop.signUp('ada@example.com');
      await shop.quiet();
      expect(subjects()).toEqual(['Welcome to Tea & Co']);
      expect(shop.mails[0]?.html).not.toContain('Your discount code');
      await shop.staff('PUT', '/marketing/settings', { welcome: false });
      await shop.signUp('bob@example.com');
      await shop.quiet();
      expect(shop.mails).toHaveLength(1);
    });

    it('stay here while the shop has no postal address', async () => {
      await moveIn('');
      const settings = () => shop.staff('GET', '/marketing/settings');
      expect((await settings()).body.postalAddress).toBeNull();
      await shop.join('ada@example.com');
      await shop.quiet();
      expect(subjects()).toEqual(['Do you want emails from Tea & Co?']);
      expect((await shop.person('ada@example.com')).emails).toEqual([]);
      await moveIn();
      expect((await settings()).body.postalAddress).toBe(
        'Tea & Co, 12 Kettle Street, Portland, OR 97201, United States',
      );
    });

    it('are tried again when the mail service says no, with the same key', async () => {
      await shop.staff('PUT', '/marketing/settings', { confirm: false });
      const keys: unknown[] = [];
      shop.sender.before = ({ idempotencyKey }) => {
        keys.push(idempotencyKey);
        if (keys.length === 1) throw new EmailRefusedError('503 Try again later');
      };
      await shop.signUp('ada@example.com');
      expect(subjects()).toEqual(['Welcome to Tea & Co']);
      expect(keys).toEqual([expect.stringMatching(/^[\da-f]{64}$/), keys[0]]);
      expect((await shop.person('ada@example.com')).emails[0].status).toBe('sent');
    });

    it('are not sent again when nobody knows whether one went out', async () => {
      await shop.staff('PUT', '/marketing/settings', { confirm: false });
      let tries = 0;
      shop.sender.before = () => {
        tries++;
        throw new TypeError('fetch failed');
      };
      await shop.signUp('ada@example.com');
      await shop.quiet();
      await shop.quiet();
      expect(tries).toBe(1);
      expect((await shop.person('ada@example.com')).emails[0].status).toBe('sending');
    });

    it('go to nobody who left meanwhile, or whose data was deleted', async () => {
      await shop.staff('PUT', '/marketing/settings', { confirm: false });
      const list = shop.core.container.resolve(MAILING_LIST);
      const join = (email: string) =>
        list.signUp({ email, form: 'footer', words: '', token: email, displayId: null });
      await join('ada@example.com');
      const ada = await shop.person('ada@example.com');
      expect(ada.emails).toMatchObject([{ email: 'welcome', status: 'waiting' }]);
      await list.remove(ada.id);
      await join('bob@example.com');
      await list.erase('bob@example.com');
      await shop.quiet();
      expect(shop.mails).toEqual([]);
      // Ada comes back, and never had a welcome.
      await join('ada@example.com');
      await shop.quiet();
      expect(subjects()).toEqual(['Welcome to Tea & Co']);
    });

    describe('and the box to tick at checkout', () => {
      /** Orders a teapot, as the form of a shop sends it. */
      async function order(email: string, extra = {}) {
        const [teapot] = (await shop.core.products.list({ search: 'Teapot' })).items;
        const { id } =
          teapot ?? (await shop.core.products.create({ name: 'Teapot', regularPrice: '100.0000' }));
        const post = (path: string, body: unknown, Cookie = '') =>
          shop.request(`/api/store${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie },
            body: JSON.stringify(body),
          });
        const added = await post('/cart/items', { productId: id, quantity: 1 });
        const cookie = added.headers.get('Set-Cookie')?.split(';')[0];
        const billing = { ...HOME, email };
        const answer = await post('/checkout', { billing, paymentMethod: 'cod', ...extra }, cookie);
        expect(answer.status).toBe(200);
        await shop.quiet();
      }

      it('asks whoever ticked it to confirm, and nobody else', async () => {
        await order('ada@example.com');
        await order('ada@example.com', { marketing: false });
        await order('ada@example.com', { marketing: 'no' });
        expect(await shop.people()).toEqual({});
        await order('Ada@Example.com', { marketing: 'yes' });
        expect(await shop.people()).toEqual({ 'ada@example.com': 'waiting' });
        expect(subjects()).toEqual(['Do you want emails from Tea & Co?']);
        const { log } = await shop.person('ada@example.com');
        expect(log).toMatchObject([
          {
            action: 'asked',
            form: 'checkout',
            words:
              'Email me offers and news from Tea & Co, about twice a month. I can leave at any time. This includes a reminder when something is left in the cart.',
          },
        ]);
      });

      it('leaves alone who is on the list already', async () => {
        await shop.join('ada@example.com');
        await shop.quiet();
        const before = shop.mails.length;
        // Long enough for another email.
        later(24 * 60 * 60 * 1000);
        await order('ada@example.com', { marketing: true });
        expect(shop.mails).toHaveLength(before);
        expect(await shop.people()).toEqual({ 'ada@example.com': 'subscribed' });
      });
    });
  });
}
