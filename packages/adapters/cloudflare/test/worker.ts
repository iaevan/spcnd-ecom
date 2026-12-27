import { MarketingPlugin } from '@spacendigital/marketing';
import { type EmailMessage, StripeGateway, defineSpcndPlugin } from 'spcnd-ecom';
import { type ShopBindings, SpcndShop, shopWorker } from '../src/index.js';

/** Stands in for the internet: Stripe takes every charge, anything else answers 200. */
export const internet = {
  status: 'succeeded',
  requests: [] as { url: string; body: string }[],
  mails: [] as EmailMessage[],
  /** How many of the next emails the mail service turns down. */
  refusedMails: 0,
  fetch: (async (url: string, init: RequestInit = {}) => {
    const body = String(init.body ?? '');
    internet.requests.push({ url, body });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const sent = new URLSearchParams(body);
    return Response.json({
      id: `pi_${sent.get('metadata[order_id]')}`,
      status: internet.status,
      amount: Number(sent.get('amount')),
      currency: sent.get('currency'),
      client_secret: 'secret',
    });
  }) as unknown as typeof fetch,
};

export const WEBHOOK_SECRET = 'whsec_test';
const quiet = () => {};

const notes = defineSpcndPlugin({
  id: 'acme/notes',
  version: '1.0.0',
  migrations: {
    sqlite: [{ name: '0001_initial', sql: 'CREATE TABLE acme_notes (note TEXT NOT NULL)' }],
    postgres: [],
    mysql: [],
  },
  setup() {},
});

export class Shop extends SpcndShop<ShopBindings> {
  declare app: SpcndShop['app'];

  configure() {
    return {
      secret: 'cloudflare-test-secret',
      plugins: [notes, MarketingPlugin],
      seed: {
        settings: { boolean: { calc_taxes: false } },
        users: [{ email: 'owner@example.com', password: 'owner-password', role: 'admin' }],
      },
      logger: { log: quiet, debug: quiet, info: quiet, warn: quiet, error: quiet },
      email: { send: async () => {} },
      marketingEmail: {
        send: async (mail: EmailMessage) => {
          if (internet.refusedMails-- > 0) throw new Error('Try again later');
          internet.mails.push(mail);
        },
      },
      webhooks: { fetch: internet.fetch },
      payments: {
        gateways: [
          new StripeGateway({
            secretKey: 'sk_test',
            webhookSecret: WEBHOOK_SECRET,
            fetch: internet.fetch,
          }),
        ],
      },
    };
  }
}

export default shopWorker<ShopBindings>();
