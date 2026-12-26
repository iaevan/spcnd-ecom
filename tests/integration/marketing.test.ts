import { MarketingPlugin } from '@spacendigital/marketing';
import { AUTH_SERVICE, type EmailMessage, createSpcndApp } from 'spcnd-ecom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { databases, freshDatabase } from './databases.js';

const DAY = 24 * 60 * 60 * 1000;
const ANSWER = { message: "Almost done. Press the button in the email we've just sent you." };

for (const db of databases) {
  describe.skipIf(!db.url)(`the email list on ${db.name}`, () => {
    let app: Awaited<ReturnType<typeof createSpcndApp>>;
    let database: Awaited<ReturnType<typeof freshDatabase>>;
    let mails: EmailMessage[];
    let refuse: number;

    beforeEach(async () => {
      mails = [];
      refuse = 0;
      database = await freshDatabase(db);
      app = await createSpcndApp({
        db: database.config,
        secret: 'marketing-secret-0123456789',
        email: { send: async () => {} },
        marketingEmail: {
          send: async (mail) => {
            if (refuse-- > 0) throw new Error('Try again later');
            mails.push(mail);
          },
        },
        auth: { passwordIterations: 1000 },
        plugins: [MarketingPlugin],
      });
      const { settings } = app.core;
      await settings.set('store_name', 'Tea & Co');
      await settings.set('store_url', 'https://shop.test/');
    });
    afterEach(async () => {
      vi.useRealTimers();
      await quiet();
      await app.close();
      await database.drop();
    });

    /** Until nothing waits in the queue. */
    const quiet = () =>
      vi.waitFor(async () => {
        const jobs = await app.core.db.drizzle.select().from(app.core.db.schema.queueJobs);
        expect(jobs).toEqual([]);
      }, 10_000);

    const request = (path: string, init?: RequestInit) =>
      app.api.createHandler()(new Request(new URL(path, 'https://shop.test'), init));

    async function signUp(email: string, extra = {}, headers = {}) {
      const response = await request('/api/store/marketing/signups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ email, ...extra }),
      });
      const answer = {
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: await response.json(),
      };
      await quiet();
      return answer;
    }

    /** What a person does with the newest email: open the link, press the button. */
    const linkIn = (mail = mails.at(-1)) =>
      /https:\/\/shop\.test\/[^"\s]+/.exec(mail?.html ?? '')?.[0] ?? '';
    const press = (link: string) => request(link, { method: 'POST' });
    async function join(email: string) {
      await signUp(email);
      await press(linkIn());
    }

    async function staff(method: string, path: string, body?: unknown) {
      const auth = app.core.container.resolve(AUTH_SERVICE);
      const login = { email: 'owner@example.com', password: 'owner-password' };
      await auth.register({ ...login, role: 'admin' }).catch(() => {});
      const { token } = await auth.login(login.email, login.password);
      const response = await request(`/api/v1/marketing${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    }
    const people = async () => {
      const { body } = await staff('GET', '/people');
      return Object.fromEntries(
        body.map((person: { email: string; status: string }) => [person.email, person.status]),
      );
    };
    const person = async (email: string) => {
      const { body } = await staff('GET', `/people?search=${encodeURIComponent(email)}`);
      return (await staff('GET', `/people/${body[0]?.id}`)).body;
    };

    it('takes someone on once they press the button, and not when the link is only opened', async () => {
      await signUp(' Ada@Example.com', { form: 'footer' });
      expect(mails).toHaveLength(1);
      expect(mails[0]).toMatchObject({ to: 'ada@example.com', fromName: 'Tea & Co' });

      // Mail programs open links by themselves, to look for viruses.
      for (let i = 0; i < 2; i++) {
        const page = await request(linkIn());
        expect(page.status).toBe(200);
        expect(await page.text()).toContain('Tea &amp; Co');
      }
      expect(await people()).toEqual({ 'ada@example.com': 'waiting' });

      const answer = await press(linkIn());
      expect(answer.status).toBe(200);
      expect(await answer.text()).toContain("You're on the list");
      await Promise.all([press(linkIn()), press(linkIn())]);
      expect(await people()).toEqual({ 'ada@example.com': 'subscribed' });

      const words = expect.stringContaining('You can leave at any time');
      expect((await person('ada@example.com')).log).toEqual([
        { action: 'asked', form: 'footer', words, at: expect.any(String) },
        { action: 'agreed', form: 'footer', words, at: expect.any(String) },
      ]);
    });

    it('answers the same, whether or not an address is on the list', async () => {
      await join('ada@example.com');
      await join('bob@example.com');
      await staff('POST', `/people/${(await person('bob@example.com')).id}/leave`);
      await signUp('cy@example.com');

      const answers = [];
      for (const name of ['ada', 'bob', 'cy', 'new']) {
        answers.push(await signUp(`${name}@example.com`));
      }
      for (const answer of answers) {
        expect(answer).toEqual(answers[0]);
        expect(answer).toMatchObject({ status: 200, body: ANSWER });
      }
      expect(answers[0]?.headers['set-cookie']).toBeUndefined();
    });

    it("takes someone off with Gmail's own button, which sends no cookie", async () => {
      await join('ada@example.com');
      const { headers = {} } = mails[0] ?? {};
      expect(headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
      const link = headers['List-Unsubscribe']?.slice(1, -1) ?? '';

      expect((await request(link)).status).toBe(200);
      expect(await people()).toEqual({ 'ada@example.com': 'subscribed' });
      for (let i = 0; i < 2; i++) {
        const answer = await request(link, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'List-Unsubscribe=One-Click',
          redirect: 'manual',
        });
        expect(answer.status).toBe(200);
      }
      expect(await people()).toEqual({ 'ada@example.com': 'left' });
      const { log } = await person('ada@example.com');
      expect(log.map((entry: { action: string }) => entry.action)).toEqual([
        'asked',
        'agreed',
        'left',
      ]);
    });

    it('leaves someone off who left, until they sign up and agree again', async () => {
      await join('ada@example.com');
      const old = linkIn();
      const leave = mails[0]?.headers?.['List-Unsubscribe']?.slice(1, -1) ?? '';
      await press(leave);

      expect((await press(old)).status).toBe(410);
      expect(await people()).toEqual({ 'ada@example.com': 'left' });
      later(10 * 60 * 1000);
      await signUp('ada@example.com');
      expect(await people()).toEqual({ 'ada@example.com': 'left' });
      await press(linkIn());
      expect(await people()).toEqual({ 'ada@example.com': 'subscribed' });
    });

    it('sends one address no more than three emails a day, and not two at once', async () => {
      for (let i = 0; i < 6; i++) {
        await signUp('ada@example.com');
        await signUp('ADA@example.com');
        expect(mails).toHaveLength(Math.min(i + 1, 3));
        later(10 * 60 * 1000);
      }
      expect(mails).toHaveLength(3);
      later(DAY);
      await signUp('ada@example.com');
      expect(mails).toHaveLength(4);
      // Any of those links will do.
      await press(linkIn(mails[1]));
      expect(await people()).toEqual({ 'ada@example.com': 'subscribed' });
    });

    it('sends the email after all when the sender was busy, and asks once', async () => {
      refuse = 1;
      await request('/api/store/marketing/signups', {
        method: 'POST',
        body: new URLSearchParams({ email: 'ada@example.com' }),
      });
      await vi.waitFor(() => expect(refuse).toBe(0), 10_000);
      later(5000);
      await app.core.queue.runPending?.();
      await quiet();
      expect(mails).toHaveLength(1);
      await press(linkIn());
      expect((await person('ada@example.com')).log).toHaveLength(2);
    });

    it('forgets an address after 30 days, if nobody confirmed it', async () => {
      await signUp('ada@example.com');
      const link = linkIn();
      await join('bob@example.com');
      later(20 * DAY);
      await signUp('cy@example.com');
      await app.runJobs();
      expect(Object.keys(await people()).sort()).toEqual([
        'ada@example.com',
        'bob@example.com',
        'cy@example.com',
      ]);

      later(11 * DAY);
      expect((await press(link)).status).toBe(410);
      await app.runJobs();
      expect(await people()).toEqual({
        'bob@example.com': 'subscribed',
        'cy@example.com': 'waiting',
      });
    });

    it('takes people on at once when the owner switched confirming off', async () => {
      await staff('PUT', '/settings', { confirm: false });
      expect((await signUp('ada@example.com')).body).toEqual({ message: "You're on the list." });
      await signUp('ada@example.com');
      expect(mails).toEqual([]);
      const { status, log } = await person('ada@example.com');
      expect(status).toBe('subscribed');
      expect(log).toHaveLength(1);
    });

    it('hands over what it knows about a person, or deletes it', async () => {
      await join('ada@example.com');
      await join('bob@example.com');
      const { personalData } = app.core;
      expect((await personalData.export('Ada@example.com')).plugins.marketing).toMatchObject([
        { email: 'ada@example.com', status: 'subscribed', log: [{ action: 'asked' }, {}] },
      ]);
      await personalData.erase('ada@example.com');
      expect((await personalData.export('ada@example.com')).plugins.marketing).toEqual([]);
      expect(await people()).toEqual({ 'bob@example.com': 'subscribed' });
      const { db } = app.core;
      expect(await db.queryRaw('SELECT id FROM marketing_consents')).toHaveLength(2);
    });

    it('lists people for staff, and lets them take someone off', async () => {
      await join('ada@example.com');
      await join('bob@example.com');
      await signUp('cy_1@example.com');
      const list = async (query: string) =>
        (await staff('GET', `/people?${query}`)).body.map((p: { email: string }) => p.email);
      expect(await list('')).toEqual(['cy_1@example.com', 'bob@example.com', 'ada@example.com']);
      expect(await list('status=subscribed&per_page=1&page=2')).toEqual(['ada@example.com']);
      expect(await list('search=cy_')).toEqual(['cy_1@example.com']);
      expect(await list('search=%25')).toEqual([]);

      const { id } = await person('bob@example.com');
      expect((await staff('POST', `/people/${id}/leave`)).status).toBe(200);
      expect((await person('bob@example.com')).log.at(-1)).toMatchObject({
        action: 'left',
        form: 'staff',
      });
      expect((await staff('GET', '/people/99999')).status).toBe(404);
      expect((await request('/api/v1/marketing/people')).status).toBe(401);
    });

    /** The clock goes on, but not the timers of the database. */
    function later(ms: number) {
      const now = Date.now() + ms;
      vi.useRealTimers();
      vi.useFakeTimers({ toFake: ['Date'], now });
    }
  });
}
