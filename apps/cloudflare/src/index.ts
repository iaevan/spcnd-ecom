import { type ShopBindings, SpcndShop, shopWorker } from '@spacendigital/cloudflare';
import seed from '../../demo/seed.json';

interface Env extends ShopBindings {
  /** Both are secrets: `wrangler secret put <NAME>`, or .dev.vars on your computer. */
  SPCND_SECRET: string;
  ADMIN_PASSWORD: string;
  ADMIN_EMAIL: string;
  STORE_URL: string;
}

export class Shop extends SpcndShop<Env> {
  configure(env: Env) {
    return {
      secret: env.SPCND_SECRET,
      // Fills a new shop once. After that, change these in the admin.
      seed: {
        ...seed,
        settings: {
          ...seed.settings,
          string: { ...seed.settings.string, store_url: env.STORE_URL },
        },
        users: [{ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD, role: 'admin' }],
      },
    };
  }
}

export default shopWorker<Env>();
