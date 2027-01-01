import { AUTH_SERVICE, type AuthService } from '@spacendigital/auth';
import {
  type CalculatedCart,
  type CheckoutData,
  PAYMENT_SERVICE,
  SessionCookieCodec,
  type SpcndCore,
  SpcndError,
  cartMoved,
  isGuestKey,
  migrateSession,
  randomString,
} from '@spacendigital/core';
import { PAYMENT_TOKENS, toPublicToken } from '@spacendigital/payments';
import type { Context } from 'hono';
import type { LoginThrottle } from './auth.js';
import { type ApiEnv, type Shopper, createRouter } from './shared.js';

/**
 * Session-cookie storefront routes (cart, checkout, customer login).
 *
 * The `spcnd_session` cookie carries `{customer_id}|{expiration}|{expiring}|{tag}`
 * (core SessionCookieCodec, SECURITY_WORK S2): a `t_…` guest key or the
 * logged-in customer's id, integrity-tagged with the app secret. A cookie that
 * fails verification is ignored and a fresh guest session is issued. The
 * session key doubles as the cart id.
 */

const COOKIE = 'spcnd_session';

export interface StorefrontOptions {
  /** Cookie integrity secret (≥16 chars). Random per process when omitted. */
  secret?: string;
  /** Add `Secure` to the cookie (default: true unless NODE_ENV=development/test). */
  secureCookies?: boolean;
  throttle?: LoginThrottle;
}

interface StoreSession {
  key: string;
  customerId: number | null;
}

function readCookie(c: Context, name: string): string | undefined {
  const header = c.req.header('Cookie') ?? '';
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return rest.join('=');
  }
  return undefined;
}

function defaultSecure(): boolean {
  const env = typeof process !== 'undefined' ? process.env?.NODE_ENV : undefined;
  return env !== 'development' && env !== 'test';
}

function authOf(c: Context<ApiEnv>): AuthService {
  const auth = c.get('core').container.tryResolve(AUTH_SERVICE);
  if (!auth) {
    throw new SpcndError('Customer accounts are not enabled.', 'spcnd_auth_unavailable', 501);
  }
  return auth;
}

export function storefrontRoutes(options: StorefrontOptions = {}) {
  const app = createRouter();
  let warned = false;
  const codec = new SessionCookieCodec(options.secret ?? randomString(48));
  const secure = options.secureCookies ?? defaultSecure();

  async function setCookie(c: Context, customerKey: string): Promise<void> {
    const { value, cookie } = await codec.issue(customerKey);
    const maxAge = cookie.expiration - Math.floor(Date.now() / 1000);
    c.header(
      'Set-Cookie',
      `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${
        secure ? '; Secure' : ''
      }`,
    );
  }

  /** Current session; issues (or refreshes) the cookie when needed. */
  async function session(c: Context<ApiEnv>): Promise<StoreSession> {
    if (!options.secret && !warned) {
      warned = true;
      c.get('core').log.warn(
        'storefront: no session secret configured — carts will not survive a restart',
      );
    }
    const decoded = await codec.decode(readCookie(c, COOKIE));
    if (!decoded) {
      const { cookie } = await codec.issue();
      await setCookie(c, cookie.customerKey);
      return { key: cookie.customerKey, customerId: null };
    }
    if (codec.needsRefresh(decoded)) await setCookie(c, decoded.customerKey);
    return {
      key: decoded.customerKey,
      customerId: isGuestKey(decoded.customerKey) ? null : Number(decoded.customerKey),
    };
  }

  async function logIn(c: Context<ApiEnv>, current: StoreSession, customerId: number) {
    const core = c.get('core');
    const cartId = String(customerId);
    const hasCart = await migrateSession(core.sessions, current.key, cartId);
    await setCookie(c, cartId);
    if (hasCart) await core.bus.emit(cartMoved, { from: current.key, cartId });
  }

  async function publicCustomer(core: SpcndCore, id: number) {
    const customer = await core.customers.find(id);
    if (!customer) return null;
    const { passwordHash: _ph, ...rest } = customer;
    return rest;
  }

  // For the routes of plugins. Not before they ask: it can set a cookie.
  app.use('*', async (c, next) => {
    let shopper: Promise<Shopper> | undefined;
    c.set('shopper', () => {
      shopper ??= session(c).then(({ key, customerId }) => ({ cartId: key, customerId }));
      return shopper;
    });
    await next();
  });

  // --- Customer session -----------------------------------------------------

  app.get('/me', async (c) => {
    const current = await session(c);
    const customer =
      current.customerId !== null ? await publicCustomer(c.get('core'), current.customerId) : null;
    if (!customer) return c.json({ code: 'not_logged_in', message: 'Not logged in.' }, 401);
    return c.json(customer);
  });

  app.post('/login', async (c) => {
    const auth = authOf(c);
    const current = await session(c);
    const { email, password } = (await c.req.json()) as { email?: string; password?: string };
    const key = (email ?? '').trim().toLowerCase();
    if (options.throttle?.blocked(key)) {
      return c.json(
        { code: 'too_many_attempts', message: 'Too many failed login attempts. Try again later.' },
        429,
      );
    }
    const customer = await auth.authenticate(key, password ?? '');
    if (!customer) {
      options.throttle?.fail(key);
      return c.json(
        { code: 'invalid_credentials', message: 'Incorrect email address or password.' },
        401,
      );
    }
    options.throttle?.succeed(key);
    await logIn(c, current, customer.id);
    return c.json(customer);
  });

  app.post('/register', async (c) => {
    const auth = authOf(c);
    const current = await session(c);
    const body = (await c.req.json()) as {
      email?: string;
      password?: string;
      firstName?: string;
      lastName?: string;
    };
    const customer = await auth.register({
      email: body.email ?? '',
      password: body.password ?? '',
      firstName: body.firstName,
      lastName: body.lastName,
    });
    await logIn(c, current, customer.id);
    return c.json(customer, 201);
  });

  app.post('/logout', async (c) => {
    await session(c);
    // The customer's cart stays on their key; the browser gets a new guest session.
    await setCookie(c, (await codec.issue()).cookie.customerKey);
    return c.json({ loggedOut: true });
  });

  app.post('/lost-password', async (c) => {
    const { email } = (await c.req.json()) as { email?: string };
    await authOf(c).requestPasswordReset(email ?? '');
    return c.json({
      message: 'If that email address is registered, a password reset link is on its way.',
    });
  });

  app.post('/reset-password', async (c) => {
    const body = (await c.req.json()) as { id?: number; key?: string; password?: string };
    await authOf(c).resetPassword(Number(body.id), body.key ?? '', body.password ?? '');
    return c.json({ reset: true });
  });

  app.get('/account/orders', async (c) => {
    const current = await session(c);
    if (current.customerId === null) {
      return c.json({ code: 'not_logged_in', message: 'Not logged in.' }, 401);
    }
    const result = await c
      .get('core')
      .orders.list({ customerId: current.customerId, perPage: 50, orderBy: 'date', order: 'desc' });
    return c.json(
      result.items.map((o) => ({
        id: o.id,
        status: o.status,
        total: o.total,
        currency: o.currency,
        dateCreated: o.dateCreated,
        orderKey: o.orderKey,
      })),
    );
  });

  // --- Cart -----------------------------------------------------------------

  app.get('/cart', async (c) => {
    const { key } = await session(c);
    return c.json(await readCart(c.get('core'), key));
  });

  app.post('/cart/items', async (c) => {
    const core = c.get('core');
    const { key: cartId } = await session(c);
    const body = (await c.req.json()) as {
      productId: number;
      quantity?: number;
      variationId?: number;
      variation?: Record<string, string>;
    };
    const key = await core.cart.addToCart(cartId, body);
    return c.json({ key, cart: await readCart(core, cartId) }, 201);
  });

  app.patch('/cart/items/:key', async (c) => {
    const core = c.get('core');
    const { key: cartId } = await session(c);
    const body = (await c.req.json()) as { quantity: number };
    await core.cart.setQuantity(cartId, c.req.param('key'), body.quantity);
    return c.json(await readCart(core, cartId));
  });

  app.delete('/cart/items/:key', async (c) => {
    const core = c.get('core');
    const { key: cartId } = await session(c);
    await core.cart.removeItem(cartId, c.req.param('key'));
    return c.json(await readCart(core, cartId));
  });

  app.post('/cart/coupons', async (c) => {
    const core = c.get('core');
    const { key: cartId } = await session(c);
    const body = (await c.req.json()) as { code: string };
    await core.cart.applyCoupon(cartId, body.code);
    return c.json(await readCart(core, cartId), 201);
  });

  app.delete('/cart/coupons/:code', async (c) => {
    const core = c.get('core');
    const { key: cartId } = await session(c);
    await core.cart.removeCoupon(cartId, c.req.param('code'));
    return c.json(await readCart(core, cartId));
  });

  // --- Checkout ---------------------------------------------------------------

  async function signedIn(core: SpcndCore, { customerId }: StoreSession) {
    return customerId === null ? null : ((await core.customers.find(customerId)) ?? null);
  }

  /** What an order to this address would cost, and the ways to ship it there. */
  app.post('/checkout/preview', async (c) => {
    const core = c.get('core');
    const current = await session(c);
    const data = { billing: {}, ...((await c.req.json()) as Partial<CheckoutData>) };
    const customer = await signedIn(core, current);
    const { cart, shippingProblem } = await core.checkout.preview(current.key, data, customer);
    return c.json({
      ...(await cartJson(core, cart)),
      shippingRates: cart.shippingRates.map(({ rateId, label, costMinor }) => ({
        rateId,
        label,
        costMinor,
      })),
      shippingRateId: cart.totals.shipping[0]?.rateId ?? null,
      shippingProblem,
    });
  });

  app.post('/checkout', async (c) => {
    const core = c.get('core');
    const current = await session(c);
    const data = (await c.req.json()) as CheckoutData;
    data.customerIpAddress =
      c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? data.customerIpAddress;
    data.customerUserAgent = c.req.header('user-agent') ?? data.customerUserAgent;
    const sessionCustomer = await signedIn(core, current);
    const result = await core.checkout.processCheckout(current.key, data, sessionCustomer);

    // Account created at checkout (WC): sign the shopper in and email a link to
    // set their password, since no password was collected.
    if (!sessionCustomer && result.orderId) {
      const order = await core.orders.find(result.orderId);
      if (order?.customerId) {
        await logIn(c, current, order.customerId);
        const auth = core.container.tryResolve(AUTH_SERVICE);
        if (auth && data.billing?.email) await auth.requestPasswordReset(data.billing.email);
      }
    }
    return c.json({
      result: result.result,
      orderId: result.orderId,
      orderKey: result.orderKey,
      redirect: result.redirect,
      paymentRedirect: result.paymentRedirect,
      paymentData: result.paymentData,
      removedCoupons: result.removedCoupons,
    });
  });

  // --- Payments ---------------------------------------------------------------

  app.get('/payment-methods', async (c) => {
    const payments = c.get('core').container.tryResolve(PAYMENT_SERVICE);
    return c.json(payments ? await payments.availableGateways() : []);
  });

  /** Gateway follow-up after an off-site step, e.g. PayPal `capture`. */
  app.post('/orders/:id/payment/:action', async (c) => {
    const core = c.get('core');
    const body = (await c.req.json().catch(() => ({}))) as { key?: string } & Record<
      string,
      unknown
    >;
    const order = await core.orders.find(Number(c.req.param('id')));
    if (!order || !body.key || order.orderKey !== body.key) {
      return c.json({ code: 'invalid_order_key', message: 'Invalid order key' }, 403);
    }
    const payments = core.container.tryResolve(PAYMENT_SERVICE);
    if (!payments?.handleAction) {
      return c.json({ code: 'unsupported', message: 'Payments are not configured.' }, 400);
    }
    const result = await payments.handleAction(
      order.paymentMethod,
      c.req.param('action'),
      order,
      body,
    );
    if (result.result !== 'success') {
      return c.json({ code: 'payment_failed', message: result.message ?? 'Payment failed.' }, 400);
    }
    const current = await session(c);
    await core.cart.emptyCart(current.key);
    const fresh = await core.orders.get(order.id);
    return c.json({ result: 'success', orderId: fresh.id, status: fresh.status });
  });

  /** Saved payment methods of the logged-in customer (WC my-account). */
  app.get('/account/payment-methods', async (c) => {
    const current = await session(c);
    const tokens = c.get('core').container.tryResolve(PAYMENT_TOKENS);
    if (current.customerId === null) {
      return c.json({ code: 'not_logged_in', message: 'Not logged in.' }, 401);
    }
    return c.json(tokens ? (await tokens.list(current.customerId)).map(toPublicToken) : []);
  });

  app.post('/account/payment-methods/:id/default', async (c) => {
    const current = await session(c);
    const tokens = c.get('core').container.tryResolve(PAYMENT_TOKENS);
    if (current.customerId === null || !tokens) {
      return c.json({ code: 'not_logged_in', message: 'Not logged in.' }, 401);
    }
    await tokens.setDefault(Number(c.req.param('id')), current.customerId);
    return c.json({ updated: true });
  });

  app.delete('/account/payment-methods/:id', async (c) => {
    const current = await session(c);
    const tokens = c.get('core').container.tryResolve(PAYMENT_TOKENS);
    if (current.customerId === null || !tokens) {
      return c.json({ code: 'not_logged_in', message: 'Not logged in.' }, 401);
    }
    await tokens.delete(Number(c.req.param('id')), current.customerId);
    return c.json({ deleted: true });
  });

  app.get('/order-received/:id', async (c) => {
    const core = c.get('core');
    const order = await core.orders.find(Number(c.req.param('id')));
    if (!order || order.orderKey !== c.req.query('key')) {
      return c.json({ code: 'invalid_order_key', message: 'Invalid order key' }, 403);
    }
    const items = await core.orders.getItems(order.id);
    // What an item cost the shop is not for shoppers.
    return c.json({ ...order, items: items.map(({ cost: _cost, ...item }) => item) });
  });

  return app;
}

async function readCart(core: SpcndCore, cartId: string) {
  return cartJson(core, await core.cart.calculate(cartId));
}

async function cartJson(core: SpcndCore, calculated: CalculatedCart) {
  return {
    items: calculated.lines.map((line) => ({
      key: line.key,
      productId: line.productId,
      variationId: line.variationId,
      name: line.product.name,
      variation: line.variation,
      quantity: line.quantity,
      unitPriceMinor: line.unitPriceMinor,
      totalMinor: line.totalMinor,
    })),
    coupons: calculated.coupons.map((coupon) => coupon.code),
    removedCoupons: calculated.removedCoupons,
    totals: {
      subtotalMinor: calculated.totals.subtotalMinor,
      discountTotalMinor: calculated.totals.discountTotalMinor,
      shippingTotalMinor: calculated.totals.shippingTotalMinor,
      totalTaxMinor: calculated.totals.totalTaxMinor,
      totalMinor: calculated.totals.totalMinor,
    },
    needsShipping: calculated.needsShipping,
    needsPayment: calculated.needsPayment,
    currency: await core.settings.priceFormat(),
  };
}
