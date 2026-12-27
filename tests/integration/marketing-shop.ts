import { MarketingPlugin } from '@spacendigital/marketing';
import { AUTH_SERVICE, type EmailMessage, QUEUE_ADAPTER, createSpcndApp } from 'spcnd-ecom';
import { expect, vi } from 'vitest';
import { type Database, freshDatabase } from './databases.js';

const SHOP = 'https://shop.test';
const MINUTE = 60 * 1000;

/** An empty shop with the marketing package, and people who sign up and read their email. */
export async function openMarketingShop(kind: Database) {
  const database = await freshDatabase(kind);
  const mails: EmailMessage[] = [];
  const sender: { refuse: number; before?: (mail: EmailMessage) => void } = { refuse: 0 };
  const app = await createSpcndApp({
    db: database.config,
    secret: 'marketing-secret-0123456789',
    email: { send: async () => {} },
    marketingEmail: {
      send: async (mail) => {
        if (sender.refuse-- > 0) throw new Error('Try again later');
        sender.before?.(mail);
        mails.push(mail);
      },
    },
    auth: { passwordIterations: 1000 },
    plugins: [MarketingPlugin],
  });
  await app.core.settings.set('store_name', 'Tea & Co');
  await app.core.settings.set('store_url', `${SHOP}/`);

  /**
   * Until nothing in the queue runs, is due or is tried again soon. One job can leave
   * another behind.
   */
  const quiet = () =>
    vi.waitFor(async () => {
      await app.core.container.resolve(QUEUE_ADAPTER).runPending?.();
      const jobs = await app.core.db.drizzle.select().from(app.core.db.schema.queueJobs);
      const soon = new Date(Date.now() + MINUTE).toISOString();
      expect(jobs.filter((job) => job.reservedAt || job.availableAt < soon)).toEqual([]);
    }, 10_000);

  const request = (path: string, init?: RequestInit) =>
    app.api.createHandler()(new Request(new URL(path, SHOP), init));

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

  /** The link in an email, the newest if none is given. */
  const linkIn = (mail = mails.at(-1)) =>
    /https:\/\/shop\.test\/[^"\s]+/.exec(mail?.html ?? '')?.[0] ?? '';
  /** Presses the button on the page behind a link. */
  const press = (link: string, headers = {}) => request(link, { method: 'POST', headers });
  /** Signs up and presses the button. Returns the page that comes then. */
  async function join(email: string, extra = {}, headers = {}) {
    await signUp(email, extra);
    return (await press(linkIn(), headers)).text();
  }

  /** Someone's browser, with a cookie of its own. */
  function browser() {
    let Cookie = '';
    async function go(path: string, body?: unknown, method = body ? 'POST' : 'GET') {
      const headers = { 'Content-Type': 'application/json', Cookie };
      const response = await request(path, { method, headers, body: JSON.stringify(body) });
      Cookie = response.headers.get('Set-Cookie')?.split(';')[0] ?? Cookie;
      return response;
    }
    /** For what answers in JSON, under /api/store. */
    async function ask(path: string, body?: unknown, method?: string) {
      const response = await go(`/api/store${path}`, body, method);
      return { status: response.status, body: await response.json() };
    }
    return {
      go,
      ask,
      async signUp(email: string) {
        await ask('/marketing/signups', { email });
        await quiet();
      },
      put: (productId: number, extra = {}) => ask('/cart/items', { productId, ...extra }),
      /** What's in the cart, like `2 Teapot`. */
      async cart(): Promise<string[]> {
        const { items } = (await ask('/cart')).body;
        return items.map((item: { quantity: number; name: string }) =>
          [item.quantity, item.name].join(' '),
        );
      },
    };
  }

  let token: string | undefined;
  /** Asks for something under /api/v1 as the owner of the shop. */
  async function staff(method: string, path: string, body?: unknown) {
    if (!token) {
      const auth = app.core.container.resolve(AUTH_SERVICE);
      const login = { email: 'owner@example.com', password: 'owner-password' };
      await auth.register({ ...login, role: 'admin' });
      ({ token } = await auth.login(login.email, login.password));
    }
    const response = await request(`/api/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  /** Everyone's status, by address. */
  async function people() {
    const { body } = await staff('GET', '/marketing/people');
    return Object.fromEntries(
      body.map((person: { email: string; status: string }) => [person.email, person.status]),
    );
  }
  async function person(email: string) {
    const { body } = await staff('GET', `/marketing/people?search=${encodeURIComponent(email)}`);
    return (await staff('GET', `/marketing/people/${body[0]?.id}`)).body;
  }

  async function close() {
    // By the clock of the test, or a job from its future is never due.
    await quiet();
    vi.useRealTimers();
    await app.close();
    await database.drop();
  }

  return {
    app,
    core: app.core,
    mails,
    sender,
    quiet,
    request,
    signUp,
    linkIn,
    press,
    join,
    browser,
    staff,
    people,
    person,
    close,
  };
}

/** The clock goes on, but not the timers of the database. */
export function later(ms: number) {
  const now = Date.now() + ms;
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ['Date'], now });
}
