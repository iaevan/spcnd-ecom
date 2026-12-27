import { addRoutes } from '@spacendigital/api';
import {
  CART_SERVICE,
  COUPON_SERVICE,
  CUSTOMER_SERVICE,
  MARKETING_EMAIL_TRANSPORT,
  PRODUCT_SERVICE,
  QUEUE_ADAPTER,
  SCHEDULED_JOBS,
  SETTINGS_SERVICE,
  SPCND_DB,
  type SpcndCore,
  cartCouponApplied,
  cartItemAdded,
  cartItemQuantityUpdated,
  cartItemRemoved,
  cartItemRestored,
  cartMoved,
  checkoutOrderProcessed,
  filterCouponList,
  filterPersonalData,
  isEmail,
  personalDataErased,
  randomToken,
} from '@spacendigital/core';
import { createToken, defineSpcndPlugin } from '@spacendigital/plugin-system';
import { eq, notExists } from 'drizzle-orm';
import { barHtml, closedBefore } from './bars.js';
import { Carts } from './carts.js';
import { isTicked, tickHtml } from './checkout.js';
import { newest } from './client/over.js';
import { Codes } from './codes.js';
import { Displays } from './displays.js';
import { formHtml } from './forms.js';
import { CSS } from './look.js';
import { MailingList, type SignUp } from './mailing-list.js';
import { SIGN_UPS, marketingRoutes } from './routes.js';
import { type Letter, SENDS, type Send, Sends } from './sends.js';
import { MarketingSettingsStore, agreement } from './settings.js';
import { type Rules, migrations, tables } from './tables.js';

export type { Display, Displays } from './displays.js';
export type { LogEntry, MailingList, Person, PersonRecord } from './mailing-list.js';
export type { Offer } from './tables.js';
export { DEFAULT_WORDS, type MarketingSettings, type Words } from './settings.js';

export const MAILING_LIST = createToken<MailingList>('MailingList');
export const DISPLAYS = createToken<Displays>('Displays');
const PAGES = createToken<{
  form: (place: string) => Promise<string>;
  top: (path: string) => Promise<string>;
  tick: () => Promise<string>;
}>('MarketingPages');

/**
 * The form that the shop shows at a place now, for a page that the server makes. Empty when
 * there is none, or when the shop doesn't use this package.
 */
export async function signUpForm(core: SpcndCore, place: string): Promise<string> {
  return (await core.container.tryResolve(PAGES)?.form(place)) ?? '';
}

/** What goes at the top of a page: the bar, or nothing. `path` is the page's address in the shop. */
export async function marketingHtml(core: SpcndCore, path: string): Promise<string> {
  return (await core.container.tryResolve(PAGES)?.top(path)) ?? '';
}

/** The box to tick at checkout, as `marketing` in the form. Send it along with the order. */
export async function checkoutTick(core: SpcndCore): Promise<string> {
  return (await core.container.tryResolve(PAGES)?.tick()) ?? '';
}

/** An email list that people join and leave by themselves. */
export const MarketingPlugin = defineSpcndPlugin({
  id: 'spacendigital/marketing',
  version: '0.1.0',
  requires: ['spacendigital/email'],
  migrations,
  setup(host) {
    const { bus, container, log } = host;
    const db = container.resolve(SPCND_DB);
    const settings = container.resolve(SETTINGS_SERVICE);
    const queue = container.resolve(QUEUE_ADAPTER);
    const marketing = new MarketingSettingsStore(settings);
    const codes = new Codes({ db, settings, coupons: container.resolve(COUPON_SERVICE) });
    const displays = new Displays(db);
    const transport = () => container.resolve(MARKETING_EMAIL_TRANSPORT);
    const sends: Sends = new Sends({
      db,
      settings,
      marketing,
      codes,
      queue,
      log,
      transport,
      cartLetter: (): Letter => carts,
    });
    const carts = new Carts({
      db,
      cart: () => container.resolve(CART_SERVICE),
      products: container.resolve(PRODUCT_SERVICE),
      customers: container.resolve(CUSTOMER_SERVICE),
      settings,
      marketing,
      sends,
    });
    const list = new MailingList({ db, settings, marketing, codes, sends, carts, transport });
    container.register(MAILING_LIST, list);
    container.register(DISPLAYS, displays);
    const style = `<style>${CSS}</style>`;
    container.register(PAGES, {
      async form(place) {
        const form = (await displays.shown()).find(
          (display) => display.kind === 'form' && display.place === place,
        );
        return form ? style + (await formHtml(settings, await marketing.words(), form)) : '';
      },
      async top(path) {
        const shown = await displays.shown();
        const phone = newest(shown, 'bar', path, 'phone');
        const computer = newest(shown, 'bar', path, 'computer');
        const all = { ...(await marketing.get()), words: await marketing.words() };
        const html = async (bar: typeof phone, device?: Rules['device']) =>
          bar ? (await barHtml(settings, all, bar, device)) + closedBefore(bar.id) : '';
        const bars =
          phone?.id === computer?.id
            ? await html(phone)
            : (await html(phone, 'phone')) + (await html(computer, 'computer'));
        // Without one, the script has nothing to ask for.
        const popUps = shown.some(({ kind }) => kind === 'popup');
        return (bars && style + bars) + (popUps ? '<i hidden data-spcnd-pop-ups></i>' : '');
      },
      tick: async () => style + tickHtml(await marketing.words()),
    });

    queue.process(SENDS, ({ payload }) => sends.send(payload as unknown as Send));
    queue.process(SIGN_UPS, ({ payload }) => list.signUp(payload as unknown as SignUp));
    container.resolve(SCHEDULED_JOBS).register({
      name: 'marketing.forget-unconfirmed',
      schedule: '40 3 * * *',
      run: () => list.forgetUnconfirmed(),
    });
    container.resolve(SCHEDULED_JOBS).register({
      name: 'marketing.forget-carts',
      schedule: '50 3 * * *',
      run: () => carts.forget(),
    });
    addRoutes(
      host,
      'marketing',
      marketingRoutes({ list, displays, codes, carts, marketing, settings, queue }),
    );

    /** Shopping matters more than a reminder. */
    const quietly = async (work: Promise<void>) => {
      try {
        await work;
      } catch (error) {
        log('error', 'marketing: a cart got lost', { error: String(error) });
      }
    };
    const touched = ({ cartId }: { cartId: string }) => quietly(carts.touched(cartId));
    bus.on(cartItemAdded, touched);
    bus.on(cartItemRemoved, touched);
    bus.on(cartItemRestored, touched);
    bus.on(cartItemQuantityUpdated, touched);
    bus.on(cartCouponApplied, touched);
    bus.on(cartMoved, ({ from, cartId }) => quietly(carts.moved(from, cartId)));

    bus.on(checkoutOrderProcessed, async ({ postedData }) => {
      if (!isTicked(postedData)) return;
      const { email } = postedData.billing as { email?: string };
      const address = (email ?? '').trim().toLowerCase();
      if (!isEmail(address)) return;
      const words = await marketing.words();
      const signUp: SignUp = {
        email: address,
        form: 'checkout',
        words: agreement(words.checkoutTick, words),
        token: randomToken(),
        displayId: null,
        atCheckout: true,
      };
      try {
        await queue.enqueue(SIGN_UPS, { ...signUp });
      } catch (error) {
        // The order matters more.
        log('error', 'marketing: a sign-up at checkout got lost', { error: String(error) });
      }
    });

    // Thousands of codes that work once would bury the owner's own coupons.
    bus.filter(filterCouponList, (conditions) => {
      const { codes: given } = tables(db);
      const theirs = eq(given.couponId, db.schema.coupons.id);
      const one = db.drizzle.select({ id: given.id }).from(given).where(theirs);
      return [...conditions, notExists(one)];
    });

    bus.filter(filterPersonalData, async (data, { email }) => ({
      ...data,
      marketing: await list.export(email),
    }));
    bus.on(personalDataErased, ({ email }) => list.erase(email));
  },
});

export default MarketingPlugin;
