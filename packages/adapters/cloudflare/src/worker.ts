import type { SpcndShop } from './shop.js';

export interface ShopBindings {
  SHOP: DurableObjectNamespace<SpcndShop>;
  /** Static files, with the admin in /spcnd-admin. */
  ASSETS: Fetcher;
}

const ADMIN = '/spcnd-admin';

export interface ShopWorkerOptions {
  /**
   * Where the shop should live, e.g. `apac` or `weur`. Cloudflare looks at it
   * once, when the shop is first opened, and never moves the shop afterwards.
   */
  location?: DurableObjectLocationHint;
}

/** The Worker in front of the shop: admin pages, the API and the nightly jobs. */
export function shopWorker<Env extends ShopBindings>(
  options: ShopWorkerOptions = {},
): ExportedHandler<Env> {
  const shopOf = (env: Env) =>
    env.SHOP.get(env.SHOP.idFromName('shop'), { locationHint: options.location });
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      // Files were already served before the Worker ran; the rest are the admin's own pages.
      if (url.pathname.startsWith(`${ADMIN}/`)) {
        return env.ASSETS.fetch(new URL(`${ADMIN}/`, url));
      }
      const forwarded = new Request(request);
      // A shopper can send any x-forwarded-for; Cloudflare's own header is the real address.
      const address = request.headers.get('CF-Connecting-IP');
      if (address) forwarded.headers.set('x-forwarded-for', address);
      return shopOf(env).fetch(forwarded);
    },
    async scheduled(_event, env) {
      await shopOf(env).runJobs();
    },
  };
}
