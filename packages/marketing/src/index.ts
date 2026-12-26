import { addRoutes } from '@spacendigital/api';
import {
  MARKETING_EMAIL_TRANSPORT,
  QUEUE_ADAPTER,
  SCHEDULED_JOBS,
  SETTINGS_SERVICE,
  SPCND_DB,
  filterPersonalData,
  personalDataErased,
} from '@spacendigital/core';
import { createToken, defineSpcndPlugin } from '@spacendigital/plugin-system';
import { MailingList, type SignUp } from './mailing-list.js';
import { SIGN_UPS, marketingRoutes } from './routes.js';
import { MarketingSettingsStore } from './settings.js';
import { migrations } from './tables.js';

export type { LogEntry, MailingList, Person } from './mailing-list.js';
export { DEFAULT_WORDS, type MarketingSettings, type Words } from './settings.js';

export const MAILING_LIST = createToken<MailingList>('MailingList');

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
    const transport = () => container.resolve(MARKETING_EMAIL_TRANSPORT);
    const list = new MailingList({ db, settings, marketing, transport });
    container.register(MAILING_LIST, list);

    queue.process(SIGN_UPS, ({ payload }) => list.signUp(payload as unknown as SignUp));
    container.resolve(SCHEDULED_JOBS).register({
      name: 'marketing.forget-unconfirmed',
      schedule: '40 3 * * *',
      run: () => list.forgetUnconfirmed(),
    });
    addRoutes(host, 'marketing', marketingRoutes({ list, marketing, settings, queue }));

    bus.filter(filterPersonalData, async (data, { email }) => ({
      ...data,
      marketing: await list.export(email),
    }));
    bus.on(personalDataErased, ({ email }) => list.erase(email));
  },
});

export default MarketingPlugin;
