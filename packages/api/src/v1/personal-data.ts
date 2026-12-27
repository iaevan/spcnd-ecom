import { can } from '@spacendigital/auth';
import { SpcndError } from '@spacendigital/core';
import { principalOf } from '../auth.js';
import { createRouter } from '../shared.js';

/**
 * /api/v1/personal-data: what the shop knows about a person, by their address.
 * The address is in the body, because servers keep the addresses of pages in logs.
 */
export function personalDataRoutes() {
  const app = createRouter();

  app.use('/personal-data/*', async (c, next) => {
    const caller = principalOf(c);
    // No caller at all: the login is switched off (devTrustAll).
    if (caller && !can(caller.customer.role, 'delete_users')) {
      const message = "Only an admin can take out or delete a person's data.";
      throw new SpcndError(message, 'woocommerce_rest_forbidden', 403);
    }
    await next();
  });

  app.post('/personal-data/export', async (c) => {
    const { email } = (await c.req.json()) as { email?: string };
    return c.json(await c.get('core').personalData.export(email ?? ''));
  });

  app.post('/personal-data/erase', async (c) => {
    const { email } = (await c.req.json()) as { email?: string };
    return c.json(await c.get('core').personalData.erase(email ?? ''));
  });

  return app;
}
