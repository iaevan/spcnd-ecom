import { join } from 'node:path';
import { AUTH_SERVICE, type EmailMessage, QUEUE_ADAPTER, createSpcndApp, sqlite } from 'spcnd-ecom';
import { expect, vi } from 'vitest';
import { MarketingPlugin } from '../src/index.js';

/** A shop in memory, called "Tea $& Co <3" to see what goes wrong with such a name. */
export async function openShop() {
  const mails: EmailMessage[] = [];
  const app = await createSpcndApp({
    db: sqlite(':memory:'),
    // In jsdom, a URL isn't one that Node could turn into this path by itself.
    migrate: { dir: join(import.meta.dirname, '../../db/migrations/sqlite') },
    secret: 'marketing-secret-0123456789',
    email: { send: async () => {} },
    marketingEmail: { send: async (mail) => void mails.push(mail) },
    auth: { passwordIterations: 1000 },
    plugins: [MarketingPlugin],
  });
  const { core } = app;
  await core.settings.set('store_name', 'Tea $& Co <3');
  await core.settings.set('store_url', 'https://shop.test');
  const auth = core.container.resolve(AUTH_SERVICE);
  const login = { email: 'owner@example.com', password: 'owner-password' };
  await auth.register({ ...login, role: 'admin' });
  const Authorization = `Bearer ${(await auth.login(login.email, login.password)).token}`;

  const request = (path: string, init?: RequestInit) =>
    app.api.createHandler()(new Request(new URL(path, 'https://shop.test').href, init));
  /** Asks for something under /api/v1/marketing as the owner. */
  const staff = async (method: string, path: string, body?: unknown) => {
    const response = await request(`/api/v1/marketing${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  /** Until nothing waits in the queue. One job can leave another behind. */
  const quiet = () =>
    vi.waitFor(async () => {
      await core.container.resolve(QUEUE_ADAPTER).runPending?.();
      expect(await core.db.drizzle.select().from(core.db.schema.queueJobs)).toEqual([]);
    });
  const close = async () => {
    await quiet();
    await app.close();
  };
  return { app, core, mails, request, staff, quiet, close };
}
