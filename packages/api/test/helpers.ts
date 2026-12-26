import AnalyticsPlugin from '@spacendigital/analytics';
import { AUTH_SERVICE, createAuthPlugin } from '@spacendigital/auth';
import { type SpcndCoreConfig, createSpcndCore } from '@spacendigital/core';
import { migrate, sqlite } from '@spacendigital/db';
import type { SpcndPlugin } from '@spacendigital/plugin-system';
import { createApi } from '../src/index.js';

export const SECRET = 'api-test-secret-0123456789';

/**
 * App with auth wired; `app.request` sends an admin bearer token, `raw` sends
 * nothing (storefront / public calls).
 */
export async function createApp(
  plugins: SpcndPlugin[] = [],
  config: Partial<SpcndCoreConfig> = {},
) {
  const db = await sqlite(':memory:').connect();
  await migrate(db);
  const core = await createSpcndCore({
    ...config,
    db,
    plugins: [AnalyticsPlugin, createAuthPlugin({ passwordIterations: 1000 }), ...plugins],
  });
  const raw = createApi(core, { secret: SECRET, secureCookies: false });
  const auth = core.container.resolve(AUTH_SERVICE);
  await auth.register({ email: 'admin@example.com', password: 'admin-password', role: 'admin' });
  const { token } = await auth.login('admin@example.com', 'admin-password');
  const app = {
    request(path: string, init: RequestInit = {}) {
      const headers = new Headers(init.headers);
      if (!headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
      return raw.request(path, { ...init, headers });
    },
  };
  return { core, app, raw, auth };
}

export const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
