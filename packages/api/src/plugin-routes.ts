import type { SpcndCore } from '@spacendigital/core';
import { type PluginHost, createToken } from '@spacendigital/plugin-system';
import type { Context, Hono } from 'hono';
import type { ApiEnv, Shopper } from './shared.js';

export interface PluginRoutes {
  /** Under `/api/v1/{name}`, behind the same staff check as the rest of it. */
  staff?: Hono<ApiEnv>;
  /** Under `/api/store/{name}`, open to everyone. `shopperOf(c)` tells who's asking. */
  store?: Hono<ApiEnv>;
}

const PLUGIN_ROUTES = createToken<Map<string, PluginRoutes>>('PluginRoutes');

/**
 * Give the API routes of your own. Call it in a plugin's `setup()`.
 *
 * ```ts
 * setup(host) {
 *   const staff = createRouter().get('/', async (c) => c.json(await notes(c.get('core')).list()));
 *   addRoutes(host, 'gift-notes', { staff });
 * }
 * ```
 */
export function addRoutes(host: PluginHost, name: string, routes: PluginRoutes): void {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) {
    throw new Error(`"${name}" can't be part of an address: use a-z, 0-9 and hyphens.`);
  }
  const all = host.container.tryResolve(PLUGIN_ROUTES) ?? new Map<string, PluginRoutes>();
  if (all.has(name)) throw new Error(`Two plugins want to add routes under "${name}".`);
  host.container.register(PLUGIN_ROUTES, all.set(name, routes));
}

/** The visitor behind a store request, with the cart they have. Gives a new one a cookie. */
export function shopperOf(c: Context<ApiEnv>): Promise<Shopper> {
  return c.get('shopper')();
}

/**
 * Comes last in `createApi`: the staff check on `/api/v1/*` is in place by then, and
 * so are the API's own routes, which a plugin can't take over.
 */
export function mountPluginRoutes(core: SpcndCore, app: Hono<ApiEnv>): void {
  for (const [name, { staff, store }] of core.container.tryResolve(PLUGIN_ROUTES) ?? []) {
    const own = { [`/api/v1/${name}`]: staff, [`/api/store/${name}`]: store };
    for (const [address, router] of Object.entries(own)) {
      if (!router) continue;
      if (app.routes.some(({ path }) => path === address || path.startsWith(`${address}/`))) {
        throw new Error(`A plugin wants to add routes at ${address}, which the API already has.`);
      }
      app.route(address, router);
    }
  }
}
