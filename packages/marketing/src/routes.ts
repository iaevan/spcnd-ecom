import {
  LoginThrottle,
  type PluginRoutes,
  createRouter,
  intParam,
  pageQuery,
  setListHeaders,
} from '@spacendigital/api';
import { type QueueAdapter, type SettingsService, isEmail, randomToken } from '@spacendigital/core';
import type { Context } from 'hono';
import { page } from './html.js';
import type { MailingList, SignUp } from './mailing-list.js';
import type { MarketingSettingsStore } from './settings.js';

export const SIGN_UPS = 'marketing.sign-up';

/** Sign-ups that one visitor may send in ten minutes. */
const TRIES = 10;
const WINDOW = 10 * 60 * 1000;

interface Deps {
  list: MailingList;
  marketing: MarketingSettingsStore;
  settings: SettingsService;
  queue: QueueAdapter;
}

export function marketingRoutes(deps: Deps): PluginRoutes {
  return { store: storeRoutes(deps), staff: staffRoutes(deps) };
}

/** /api/store/marketing: for the shop's pages, and for the links in emails. */
function storeRoutes({ list, marketing, settings, queue }: Deps) {
  const app = createRouter();
  const visitors = new LoginThrottle(TRIES, WINDOW);

  const showPage = async (c: Context, status: 200 | 400 | 404 | 410 | 429, content: PageText) => {
    // The address of the page holds the token, so no other page gets to see it.
    c.header('Referrer-Policy', 'strict-origin');
    c.header('Cache-Control', 'no-store');
    c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    return c.html(await page(settings, await marketing.words(), content), status);
  };
  type PageText = Parameters<typeof page>[2];

  /**
   * An address from a form. Whoever sends it learns nothing about it: the answer comes
   * before anyone looked whether it's on the list, and is the same for each.
   */
  app.post('/signups', async (c) => {
    const isJson = c.req.header('content-type')?.includes('json') ?? false;
    const input: Record<string, unknown> =
      (isJson ? await c.req.json() : await c.req.parseBody()) ?? {};
    const words = await marketing.words();
    // A form that works without JavaScript gets a page.
    const answer = (message: string, status: 200 | 400 | 429 = 200) =>
      isJson ? c.json({ message }, status) : showPage(c, status, { text: message });

    const visitor = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
    if (visitor && visitors.blocked(visitor)) return answer(words.tooOften, 429);
    if (visitor) visitors.fail(visitor);

    const email = String(input.email ?? '')
      .trim()
      .toLowerCase();
    if (!isEmail(email) || email.length > 254) return answer(words.wrongAddress, 400);

    // People don't see this field, so whoever fills it in is a machine.
    if (!input.website) {
      const form = String(input.form ?? '');
      const signUp: SignUp = {
        email,
        form: /^[\w-]{1,50}$/.test(form) ? form : '',
        words: words.promise,
        token: randomToken(),
      };
      await queue.enqueue(SIGN_UPS, { ...signUp });
      // The email shouldn't have to wait for the shop's next round of jobs.
      queue.runPending?.().catch((error) => {
        c.get('core').log.error('marketing: the queue stopped', { error: String(error) });
      });
    }
    const { confirm } = await marketing.get();
    return answer(confirm ? words.almostDone : words.onTheList);
  });

  // Mail programs open links by themselves, so a link only leads to a button.
  app.get('/confirm', async (c) => {
    const { confirmSubject, confirmButton } = await marketing.words();
    return showPage(c, 200, { text: confirmSubject, button: confirmButton });
  });
  app.post('/confirm', async (c) => {
    const { confirmed, linkTooOld } = await marketing.words();
    const done = await list.confirm(c.req.query('t') ?? '');
    return done ? showPage(c, 200, { text: confirmed }) : showPage(c, 410, { text: linkTooOld });
  });

  app.get('/leave', async (c) => {
    const { leaveQuestion, leaveButton } = await marketing.words();
    return showPage(c, 200, { text: leaveQuestion, button: leaveButton });
  });
  // Also what Gmail and Yahoo send when someone presses their button. They bring no
  // cookie, and don't follow a redirect.
  app.post('/leave', async (c) => {
    const { left, linkUnknown } = await marketing.words();
    const done = await list.leave(c.req.query('t') ?? '');
    return done ? showPage(c, 200, { text: left }) : showPage(c, 404, { text: linkUnknown });
  });

  return app;
}

/** /api/v1/marketing: for staff. */
function staffRoutes({ list, marketing }: Deps) {
  const app = createRouter();

  app.get('/people', async (c) => {
    const { page, perPage } = pageQuery(c);
    const { status, search } = c.req.query();
    const found = await list.people({ status, search, page, perPage });
    setListHeaders(c, found.total, found.totalPages, page);
    return c.json(found.items);
  });
  app.get('/people/:id', async (c) => c.json(await list.person(intParam(c, 'id'))));
  app.post('/people/:id/leave', async (c) => {
    const id = intParam(c, 'id');
    await list.remove(id);
    return c.json(await list.person(id));
  });

  app.get('/settings', async (c) => c.json(await marketing.get()));
  app.put('/settings', async (c) => c.json(await marketing.save(await c.req.json())));

  return app;
}
