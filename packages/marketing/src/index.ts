import { addRoutes } from '@spacendigital/api';
import {
  COUPON_SERVICE,
  MARKETING_EMAIL_TRANSPORT,
  QUEUE_ADAPTER,
  SCHEDULED_JOBS,
  SETTINGS_SERVICE,
  SPCND_DB,
  type SpcndCore,
  filterCouponList,
  filterPersonalData,
  personalDataErased,
} from '@spacendigital/core';
import { createToken, defineSpcndPlugin } from '@spacendigital/plugin-system';
import { eq, notExists } from 'drizzle-orm';
import { Codes } from './codes.js';
import { Displays } from './displays.js';
import { CSS, formHtml } from './forms.js';
import { MailingList, type SignUp } from './mailing-list.js';
import { SIGN_UPS, marketingRoutes } from './routes.js';
import { MarketingSettingsStore } from './settings.js';
import { migrations, tables } from './tables.js';

export type { Display, Displays } from './displays.js';
export type { LogEntry, MailingList, Person, PersonRecord } from './mailing-list.js';
export type { Offer } from './tables.js';
export { DEFAULT_WORDS, type MarketingSettings, type Words } from './settings.js';

export const MAILING_LIST = createToken<MailingList>('MailingList');
export const DISPLAYS = createToken<Displays>('Displays');
const SIGN_UP_FORM = createToken<(place: string) => Promise<string>>('SignUpForm');

/**
 * The form that the shop shows at a place now, for a page that the server makes. Empty when
 * there is none, or when the shop doesn't use this package.
 */
export async function signUpForm(core: SpcndCore, place: string): Promise<string> {
  return (await core.container.tryResolve(SIGN_UP_FORM)?.(place)) ?? '';
}

/** An email list that people join and leave by themselves. */
export const MarketingPlugin = defineSpcndPlugin({
  id: 'spacendigital/marketing',
  version: '0.1.0',
  requires: ['spacendigital/email'],
  migrations,
  setup(host) {
    const { bus, container } = host;
    const db = container.resolve(SPCND_DB);
    const settings = container.resolve(SETTINGS_SERVICE);
    const queue = container.resolve(QUEUE_ADAPTER);
    const marketing = new MarketingSettingsStore(settings);
    const codes = new Codes({ db, settings, coupons: container.resolve(COUPON_SERVICE) });
    const displays = new Displays(db);
    const transport = () => container.resolve(MARKETING_EMAIL_TRANSPORT);
    const list = new MailingList({ db, settings, marketing, codes, transport });
    container.register(MAILING_LIST, list);
    container.register(DISPLAYS, displays);
    container.register(SIGN_UP_FORM, async (place) => {
      const form = (await displays.shown()).find((display) => display.place === place);
      if (!form) return '';
      return `<style>${CSS}</style>${await formHtml(settings, await marketing.words(), form)}`;
    });

    queue.process(SIGN_UPS, ({ payload }) => list.signUp(payload as unknown as SignUp));
    container.resolve(SCHEDULED_JOBS).register({
      name: 'marketing.forget-unconfirmed',
      schedule: '40 3 * * *',
      run: () => list.forgetUnconfirmed(),
    });
    addRoutes(
      host,
      'marketing',
      marketingRoutes({ list, displays, codes, marketing, settings, queue }),
    );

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
