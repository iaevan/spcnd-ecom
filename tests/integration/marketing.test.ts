import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { databases } from './databases.js';
import { later, openMarketingShop } from './marketing-shop.js';

const DAY = 24 * 60 * 60 * 1000;
const ANSWER = {
  message: "Almost done. Press the button in the email we've just sent you.",
  code: null,
};

for (const db of databases) {
  describe.skipIf(!db.url)(`the email list on ${db.name}`, () => {
    let shop: Awaited<ReturnType<typeof openMarketingShop>>;
    beforeEach(async () => {
      shop = await openMarketingShop(db);
    });
    afterEach(() => shop.close());

    it('takes someone on once they press the button, and not when the link is only opened', async () => {
      await shop.signUp(' Ada@Example.com', { form: 'footer' });
      expect(shop.mails).toHaveLength(1);
      expect(shop.mails[0]).toMatchObject({ to: 'ada@example.com', fromName: 'Tea & Co' });

      // Mail programs open links by themselves, to look for viruses.
      for (let i = 0; i < 2; i++) {
        const page = await shop.request(shop.linkIn());
        expect(page.status).toBe(200);
        expect(await page.text()).toContain('Tea &amp; Co');
      }
      expect(await shop.people()).toEqual({ 'ada@example.com': 'waiting' });

      const answer = await shop.press(shop.linkIn());
      expect(answer.status).toBe(200);
      expect(await answer.text()).toContain("You're on the list");
      await Promise.all([shop.press(shop.linkIn()), shop.press(shop.linkIn())]);
      expect(await shop.people()).toEqual({ 'ada@example.com': 'subscribed' });

      const words = expect.stringContaining('You can leave at any time');
      expect((await shop.person('ada@example.com')).log).toEqual([
        { action: 'asked', form: 'footer', words, at: expect.any(String) },
        { action: 'agreed', form: 'footer', words, at: expect.any(String) },
      ]);
    });

    it('answers the same, whether or not an address is on the list', async () => {
      await shop.join('ada@example.com');
      await shop.join('bob@example.com');
      await shop.staff(
        'POST',
        `/marketing/people/${(await shop.person('bob@example.com')).id}/leave`,
      );
      await shop.signUp('cy@example.com');

      const answers = [];
      for (const name of ['ada', 'bob', 'cy', 'new']) {
        answers.push(await shop.signUp(`${name}@example.com`));
      }
      // Each gets a cart of their own, whether or not we know them.
      for (const { headers } of answers) {
        expect(headers['set-cookie']).toMatch(/^spcnd_session=t_/);
        headers['set-cookie'] = '';
      }
      for (const answer of answers) {
        expect(answer).toEqual(answers[0]);
        expect(answer).toMatchObject({ status: 200, body: ANSWER });
      }
      // Without reminders, nobody needs to know whose cart it is.
      await shop.staff('PUT', '/marketing/settings', { cartReminders: 0 });
      const { headers } = await shop.signUp('dee@example.com');
      expect(headers['set-cookie']).toBeUndefined();
    });

    it("takes someone off with Gmail's own button, which sends no cookie", async () => {
      await shop.join('ada@example.com');
      const { headers = {} } = shop.mails[0] ?? {};
      expect(headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
      const link = headers['List-Unsubscribe']?.slice(1, -1) ?? '';

      expect((await shop.request(link)).status).toBe(200);
      expect(await shop.people()).toEqual({ 'ada@example.com': 'subscribed' });
      for (let i = 0; i < 2; i++) {
        const answer = await shop.request(link, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'List-Unsubscribe=One-Click',
          redirect: 'manual',
        });
        expect(answer.status).toBe(200);
      }
      expect(await shop.people()).toEqual({ 'ada@example.com': 'left' });
      const { log } = await shop.person('ada@example.com');
      expect(log.map((entry: { action: string }) => entry.action)).toEqual([
        'asked',
        'agreed',
        'left',
      ]);
    });

    it('leaves someone off who left, until they sign up and agree again', async () => {
      await shop.join('ada@example.com');
      const old = shop.linkIn();
      const leave = shop.mails[0]?.headers?.['List-Unsubscribe']?.slice(1, -1) ?? '';
      await shop.press(leave);

      expect((await shop.press(old)).status).toBe(410);
      expect(await shop.people()).toEqual({ 'ada@example.com': 'left' });
      later(10 * 60 * 1000);
      await shop.signUp('ada@example.com');
      expect(await shop.people()).toEqual({ 'ada@example.com': 'left' });
      await shop.press(shop.linkIn());
      expect(await shop.people()).toEqual({ 'ada@example.com': 'subscribed' });
    });

    it('sends one address no more than three emails a day, and not two at once', async () => {
      for (let i = 0; i < 6; i++) {
        await shop.signUp('ada@example.com');
        await shop.signUp('ADA@example.com');
        expect(shop.mails).toHaveLength(Math.min(i + 1, 3));
        later(10 * 60 * 1000);
      }
      expect(shop.mails).toHaveLength(3);
      later(DAY);
      await shop.signUp('ada@example.com');
      expect(shop.mails).toHaveLength(4);
      // Any of those links will do.
      await shop.press(shop.linkIn(shop.mails[1]));
      expect(await shop.people()).toEqual({ 'ada@example.com': 'subscribed' });
    });

    it('sends the email after all when the sender was busy, and asks once', async () => {
      shop.sender.refuse = 1;
      await shop.request('/api/store/marketing/signups', {
        method: 'POST',
        body: new URLSearchParams({ email: 'ada@example.com' }),
      });
      await vi.waitFor(() => expect(shop.sender.refuse).toBe(0), 10_000);
      later(5000);
      await shop.core.queue.runPending?.();
      await shop.quiet();
      expect(shop.mails).toHaveLength(1);
      await shop.press(shop.linkIn());
      expect((await shop.person('ada@example.com')).log).toHaveLength(2);
    });

    it('forgets an address after 30 days, if nobody confirmed it', async () => {
      await shop.signUp('ada@example.com');
      const link = shop.linkIn();
      await shop.join('bob@example.com');
      later(20 * DAY);
      await shop.signUp('cy@example.com');
      await shop.app.runJobs();
      expect(Object.keys(await shop.people()).sort()).toEqual([
        'ada@example.com',
        'bob@example.com',
        'cy@example.com',
      ]);

      later(11 * DAY);
      expect((await shop.press(link)).status).toBe(410);
      await shop.app.runJobs();
      expect(await shop.people()).toEqual({
        'bob@example.com': 'subscribed',
        'cy@example.com': 'waiting',
      });
    });

    it('takes people on at once when the owner switched confirming off', async () => {
      await shop.staff('PUT', '/marketing/settings', { confirm: false });
      expect((await shop.signUp('ada@example.com')).body).toEqual({
        message: "You're on the list.",
        code: null,
      });
      await shop.signUp('ada@example.com');
      expect(shop.mails).toEqual([]);
      const { status, log } = await shop.person('ada@example.com');
      expect(status).toBe('subscribed');
      expect(log).toHaveLength(1);
    });

    it('hands over what it knows about a person, or deletes it', async () => {
      await shop.join('ada@example.com');
      await shop.join('bob@example.com');
      const { personalData } = shop.core;
      expect((await personalData.export('Ada@example.com')).plugins.marketing).toMatchObject([
        { email: 'ada@example.com', status: 'subscribed', log: [{ action: 'asked' }, {}] },
      ]);
      await personalData.erase('ada@example.com');
      expect((await personalData.export('ada@example.com')).plugins.marketing).toEqual([]);
      expect(await shop.people()).toEqual({ 'bob@example.com': 'subscribed' });
      const { db } = shop.core;
      expect(await db.queryRaw('SELECT id FROM marketing_consents')).toHaveLength(2);
    });

    it('lists people for staff, and lets them take someone off', async () => {
      await shop.join('ada@example.com');
      await shop.join('bob@example.com');
      await shop.signUp('cy_1@example.com');
      const list = async (query: string) =>
        (await shop.staff('GET', `/marketing/people?${query}`)).body.map(
          (p: { email: string }) => p.email,
        );
      expect(await list('')).toEqual(['cy_1@example.com', 'bob@example.com', 'ada@example.com']);
      expect(await list('status=subscribed&per_page=1&page=2')).toEqual(['ada@example.com']);
      expect(await list('search=cy_')).toEqual(['cy_1@example.com']);
      expect(await list('search=%25')).toEqual([]);

      const { id } = await shop.person('bob@example.com');
      expect((await shop.staff('POST', `/marketing/people/${id}/leave`)).status).toBe(200);
      expect((await shop.person('bob@example.com')).log.at(-1)).toMatchObject({
        action: 'left',
        form: 'staff',
      });
      expect((await shop.staff('GET', '/marketing/people/99999')).status).toBe(404);
      expect((await shop.request('/api/v1/marketing/people')).status).toBe(401);
    });
  });
}
