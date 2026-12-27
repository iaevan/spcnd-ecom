import {
  loadOrderRelations,
  loadProductRelations,
  serializeCoupon,
  serializeCustomer,
  serializeOrder,
  serializeProduct,
} from '@spacendigital/compat-wc';
import { INBOUND_WEBHOOKS, type SpcndCore } from '@spacendigital/core';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { LoginThrottle, apiKeyRoutes, authRoutes, requireStaff } from './auth.js';
import { mountPluginRoutes } from './plugin-routes.js';
import { type ApiEnv, createRouter, devTrustAllAuth, errorHandler } from './shared.js';
import { type StorefrontOptions, storefrontRoutes } from './storefront.js';
import { catalogRoutes } from './v1/catalog.js';
import { mediaRoutes, pictureFiles } from './v1/media.js';
import { orderRoutes } from './v1/orders.js';
import { reviewRoutes } from './v1/reviews.js';
import { storeAdminRoutes } from './v1/store-admin.js';
import { taxonomyRoutes } from './v1/taxonomies.js';
import { createRestV3, ctxFor } from './v3.js';

export { createRestV3 } from './v3.js';
export { storefrontRoutes, type StorefrontOptions } from './storefront.js';
export { addRoutes, shopperOf, type PluginRoutes } from './plugin-routes.js';
export {
  createRouter,
  devTrustAllAuth,
  errorHandler,
  intParam,
  pageQuery,
  setListHeaders,
} from './shared.js';
export type { ApiEnv, Shopper } from './shared.js';
export {
  LoginThrottle,
  apiKeyRoutes,
  authRoutes,
  authenticateRequest,
  isStaff,
  principalOf,
  requireStaff,
  type Principal,
} from './auth.js';

export interface CreateApiOptions {
  /**
   * Secret for the storefront session cookie's integrity tag (≥16 chars).
   * Without one a random per-process secret is used, so carts don't survive a
   * restart — always set it in production.
   */
  secret?: string;
  /** Mark storefront cookies `Secure` (default: true unless NODE_ENV=development). */
  secureCookies?: boolean;
  /**
   * DEV ONLY: skip admin authentication on /api/v1 and /api/v3. Never enable
   * on a reachable server.
   */
  devTrustAll?: boolean;
}

/**
 * Catalog reads anyone may make (the storefront and React client use them).
 * The routes leave out what only staff may see.
 */
const PUBLIC_V1_GET = [
  /^\/products(\/\d+(\/(variations|choices|related))?)?\/?$/,
  /^\/products-categories\/?$/,
  /^\/products-tags\/?$/,
  /^\/products-brands\/?$/,
  /^\/products-reviews\/?$/,
  /^\/data\/(countries|currencies(\/current)?)\/?$/,
];

function v1Path(c: Context): string {
  const path = new URL(c.req.url).pathname;
  const idx = path.indexOf('/api/v1');
  return idx >= 0 ? path.slice(idx + '/api/v1'.length) || '/' : path;
}

function isPublicV1(c: Context): boolean {
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return false;
  const status = c.req.query('status');
  if (status && status !== 'publish') return false;
  const path = v1Path(c);
  return PUBLIC_V1_GET.some((re) => re.test(path));
}

/**
 * /api/v1 — the clean JSON surface (spec §6.1). Catalog reads are public;
 * everything else needs a staff login session or an API key.
 */
export function createRestV1(options: { devTrustAll?: boolean; throttle?: LoginThrottle } = {}) {
  const app = createRouter();
  app.route('/auth', authRoutes(options.throttle));
  app.route('/api-keys', apiKeyRoutes());
  app.use('*', options.devTrustAll ? devTrustAllAuth() : requireStaff({ isPublic: isPublicV1 }));
  app.route('/', catalogRoutes());
  app.route('/', taxonomyRoutes());
  app.route('/', reviewRoutes());
  app.route('/', mediaRoutes());
  app.route('/', orderRoutes());
  app.route('/', storeAdminRoutes());
  return app;
}

/**
 * Inbound webhook receiver mount. Payment-provider webhooks (Stripe, PayPal)
 * are mounted here by @spacendigital/payments via `registerInbound`.
 */
export function createWebhookRouter() {
  const app = createRouter();
  app.post('/:provider', async (c) => {
    const core = c.get('core');
    const handler = core.container.tryResolve(INBOUND_WEBHOOKS)?.get(c.req.param('provider'));
    if (!handler) {
      return c.json({ code: 'unknown_provider', message: 'Unknown webhook provider' }, 404);
    }
    return handler(c.req.raw);
  });
  return app;
}

/** Wire the WC v3 serializers into outbound webhook payloads. */
function useWcWebhookPayloads(core: SpcndCore): void {
  core.webhooks.setPayloadBuilder(async (resource, id) => {
    const ctx = await ctxFor(core);
    switch (resource) {
      case 'product': {
        const product = await core.products.get(id);
        return serializeProduct(product, await loadProductRelations(core, product), ctx);
      }
      case 'order': {
        const order = await core.orders.get(id);
        return serializeOrder(order, await loadOrderRelations(core, order), ctx);
      }
      case 'customer': {
        const customer = await core.customers.get(id);
        return serializeCustomer(
          customer,
          await core.customers.getAddress(id, 'billing'),
          await core.customers.getAddress(id, 'shipping'),
        );
      }
      case 'coupon':
        return serializeCoupon(await core.coupons.get(id), ctx);
      default:
        return undefined;
    }
  });
}

/**
 * The composed HTTP app: v1 + v3 + storefront + webhooks, with the core
 * kernel injected per request. `app.fetch` is a WinterCG fetch handler —
 * mount it in Node servers, Astro catch-alls, or (v2) Workers.
 */
export function createApi(core: SpcndCore, options: CreateApiOptions = {}): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();
  if (options.devTrustAll) {
    core.log.warn('createApi: devTrustAll is ON — admin routes accept unauthenticated requests');
  }
  useWcWebhookPayloads(core);
  const throttle = new LoginThrottle();
  app.use('*', async (c, next) => {
    c.set('core', core);
    await next();
  });
  app.onError(errorHandler(core));
  app.route('/api/v1', createRestV1({ devTrustAll: options.devTrustAll, throttle }));
  const v3 = new Hono<ApiEnv>();
  v3.use('*', options.devTrustAll ? devTrustAllAuth() : requireStaff());
  v3.route('/', createRestV3());
  app.route('/api/v3', v3);
  const storefrontOptions: StorefrontOptions = {
    secret: options.secret,
    secureCookies: options.secureCookies,
    throttle,
  };
  app.route('/api/store', storefrontRoutes(storefrontOptions));
  app.route('/api/media', pictureFiles());
  app.route('/api/webhooks', createWebhookRouter());
  app.get('/api/health', (c) => c.json({ ok: true }));
  mountPluginRoutes(core, app);
  return app;
}
