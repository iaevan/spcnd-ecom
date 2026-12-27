import {
  type ApiEnv,
  LoginThrottle,
  type PluginRoutes,
  createRouter,
  intParam,
  pageQuery,
  setListHeaders,
  shopperOf,
} from '@spacendigital/api';
import {
  type QueueAdapter,
  type SettingsService,
  SpcndError,
  isEmail,
  randomToken,
} from '@spacendigital/core';
import type { Context } from 'hono';
import { barHtml } from './bars.js';
import type { Carts } from './carts.js';
import { tickHtml } from './checkout.js';
import type { Code, Codes } from './codes.js';
import type { Displays } from './displays.js';
import { postalAddress } from './emails.js';
import { formHtml, wordsOf } from './forms.js';
import { type PageContent, page, shopUrl } from './html.js';
import { CSS } from './look.js';
import type { MailingList, SignUp } from './mailing-list.js';
import { popUpHtml } from './pop-ups.js';
import { over, script } from './script.generated.js';
import { type MarketingSettingsStore, agreement } from './settings.js';

export const SIGN_UPS = 'marketing.sign-up';

/** Sign-ups that one visitor may send in ten minutes. */
const TRIES = 10;
const WINDOW = 10 * 60 * 1000;

interface Deps {
  list: MailingList;
  displays: Displays;
  codes: Codes;
  carts: Carts;
  marketing: MarketingSettingsStore;
  settings: SettingsService;
  queue: QueueAdapter;
}

export function marketingRoutes(deps: Deps): PluginRoutes {
  return { store: storeRoutes(deps), staff: staffRoutes(deps) };
}

/** /api/store/marketing: for the shop's pages, and for the links in emails. */
function storeRoutes({ list, displays, codes, carts, marketing, settings, queue }: Deps) {
  const app = createRouter();
  const visitors = new LoginThrottle(TRIES, WINDOW);

  const showPage = async (
    c: Context,
    status: 200 | 400 | 404 | 410 | 429,
    content: PageContent,
  ) => {
    // The address of the page holds the token, so no other page gets to see it.
    c.header('Referrer-Policy', 'strict-origin');
    c.header('Cache-Control', 'no-store');
    c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    return c.html(await page(settings, await marketing.words(), content), status);
  };

  /** An email shouldn't have to wait for the shop's next round of jobs. */
  const sendSoon = (c: Context<ApiEnv>) =>
    queue.runPending?.().catch((error) => {
      c.get('core').log.error('marketing: the queue stopped', { error: String(error) });
    });

  /** Puts a new code in the visitor's cart if it can, and says how it works. */
  const handOver = async (c: Context<ApiEnv>, code: Code) => {
    const words = await marketing.words();
    const inCart = await putInCart(c, code.code);
    const conditions = await codes.conditions(code, words);
    const text = `${conditions} ${inCart ? words.codeInCart : words.codeEnter}`;
    return { code: code.code, text, inCart };
  };

  // The same for everyone, so browsers and servers in between may keep it for a while.
  app.get('/displays', async (c) => {
    const words = await marketing.words();
    const all = { ...(await marketing.get()), words };
    const shown = await Promise.all(
      (await displays.shown()).map(async (display) => {
        const { id, kind, place, rules } = display;
        if (kind === 'form') {
          return { id, kind, place, rules, html: await formHtml(settings, words, display) };
        }
        if (kind === 'bar') {
          return { id, kind, place, rules, html: await barHtml(settings, all, display) };
        }
        const never = [...(rules?.never ?? []), ...all.quietPages];
        const html = await popUpHtml(settings, all, display);
        return { id, kind, place, rules: { ...rules, never }, html };
      }),
    );
    c.header('Cache-Control', 'public, max-age=300');
    return c.json({ css: CSS, tick: tickHtml(words), displays: shown });
  });
  // The first one asks for the second by this name, beside itself.
  for (const [name, code] of Object.entries({ 'script.js': script, 'over.js': over })) {
    app.get(`/${name}`, (c) => {
      c.header('Cache-Control', 'public, max-age=3600');
      return c.body(code, 200, { 'Content-Type': 'text/javascript; charset=utf-8' });
    });
  }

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
    const answer = (
      message: string,
      status: 200 | 400 | 429 = 200,
      code: PageContent['code'] = null,
    ) =>
      isJson ? c.json({ message, code }, status) : showPage(c, status, { text: message, code });

    const visitor = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
    if (visitor && visitors.blocked(visitor)) return answer(words.tooOften, 429);
    if (visitor) visitors.fail(visitor);

    const email = String(input.email ?? '')
      .trim()
      .toLowerCase();
    if (!isEmail(email) || email.length > 254) return answer(words.wrongAddress, 400);

    // People don't see this field, so whoever fills it in is a machine.
    const { confirm, cartReminders } = await marketing.get();
    let code: Code | null = null;
    if (!input.website) {
      const display = await displays.seen(Number(input.display) || 0);
      const shop = await settings.getString('store_name');
      // Each time a new one, because nobody may see from it whether the address is known.
      if (display && !confirm) code = await codes.make(display.id);
      const form = String(input.form ?? '');
      const signUp: SignUp = {
        email,
        form: display?.name ?? (/^[\w-]{1,50}$/.test(form) ? form : ''),
        words: display ? wordsOf(display, words, shop).promise : agreement(words.promise, words),
        token: randomToken(),
        displayId: display?.id ?? null,
        codeId: code?.id,
        cartKey: cartReminders ? (await shopperOf(c)).cartId : undefined,
      };
      await queue.enqueue(SIGN_UPS, { ...signUp });
      sendSoon(c);
    }
    if (confirm) return answer(words.almostDone);
    return answer(words.onTheList, 200, code && (await handOver(c, code)));
  });

  // Mail programs open links by themselves, so a link only leads to a button.
  app.get('/confirm', async (c) => {
    const { confirmSubject, confirmButton } = await marketing.words();
    return showPage(c, 200, { text: confirmSubject, button: confirmButton });
  });
  app.post('/confirm', async (c) => {
    const { confirmed, linkTooOld } = await marketing.words();
    const joined = await list.confirm(c.req.query('t') ?? '');
    if (!joined) return showPage(c, 410, { text: linkTooOld });
    sendSoon(c);
    const code = joined.code && (await handOver(c, joined.code));
    return showPage(c, 200, { text: confirmed, code });
  });

  // Not behind a button: whoever opens it only puts something in their own cart.
  app.get('/cart', async (c) => {
    const { cartId } = await shopperOf(c);
    if (!(await carts.bringBack(c.req.query('t') ?? '', cartId))) {
      return showPage(c, 410, { text: (await marketing.words()).cartGone });
    }
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Cache-Control', 'no-store');
    return c.redirect(`${await shopUrl(settings)}/cart`, 303);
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

/**
 * Tries to put a code in the visitor's cart. One that has a code already keeps it, because
 * the new one might push it out.
 */
async function putInCart(c: Context<ApiEnv>, code: string): Promise<boolean> {
  const { cart, log } = c.get('core');
  try {
    const { cartId } = await shopperOf(c);
    const { coupons } = await cart.getState(cartId);
    if (coupons.length === 0) await cart.applyCoupon(cartId, code);
    return coupons.length === 0 || coupons.includes(code.toLowerCase());
  } catch (error) {
    // An amount that the cart doesn't reach yet is nothing unusual.
    if (!(error instanceof SpcndError)) log.error('marketing: no cart', { error: String(error) });
    return false;
  }
}

/** /api/v1/marketing: for staff. */
function staffRoutes({ list, displays, marketing, settings }: Deps) {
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

  app.get('/displays', async (c) => c.json(await displays.list()));
  app.post('/displays', async (c) => c.json(await displays.create(await c.req.json()), 201));
  app.get('/displays/:id', async (c) => c.json(await displays.get(intParam(c, 'id'))));
  app.put('/displays/:id', async (c) =>
    c.json(await displays.update(intParam(c, 'id'), await c.req.json())),
  );
  app.delete('/displays/:id', async (c) => {
    await displays.delete(intParam(c, 'id'));
    return c.json({ deleted: true });
  });

  /** Without the address, which is a setting of the shop, no advertising goes out. */
  const all = async () => ({
    ...(await marketing.get()),
    postalAddress: await postalAddress(settings),
  });
  app.get('/settings', async (c) => c.json(await all()));
  app.put('/settings', async (c) => {
    await marketing.save(await c.req.json());
    return c.json(await all());
  });

  return app;
}
