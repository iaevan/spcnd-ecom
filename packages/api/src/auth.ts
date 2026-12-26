import {
  AUTH_SERVICE,
  type AuthService,
  type Capability,
  type PublicCustomer,
  can,
} from '@spacendigital/auth';
import { SpcndError } from '@spacendigital/core';
import type { ApiKeyPermission } from '@spacendigital/types';
import type { Context, MiddlewareHandler, Next } from 'hono';
import { type ApiEnv, createRouter, intParam } from './shared.js';

/**
 * Admin authentication for the REST surfaces (SECURITY_WORK S6):
 *
 * - `Authorization: Bearer <token>` — a login session from
 *   POST /api/v1/auth/login (what the admin SPA uses).
 * - `Authorization: Basic base64(ck_…:cs_…)` — a REST API key, WC style. The
 *   `consumer_key` / `consumer_secret` query parameters are accepted too, but
 *   only over HTTPS (WC rule).
 *
 * Staff roles (manage_woocommerce) pass; API keys are additionally limited by
 * their read / write / read_write permission.
 */

export interface Principal {
  customer: PublicCustomer;
  via: 'session' | 'api_key';
  permissions?: ApiKeyPermission;
}

export interface AuthEnv {
  Variables: ApiEnv['Variables'] & { principal?: Principal };
}

export function resolveAuth(c: Context<ApiEnv>): AuthService | undefined {
  return c.get('core').container.tryResolve(AUTH_SERVICE);
}

function bearerToken(c: Context): string | undefined {
  const header = c.req.header('Authorization') ?? '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : undefined;
}

function basicCredentials(c: Context): [string, string] | undefined {
  const header = c.req.header('Authorization') ?? '';
  if (header.startsWith('Basic ')) {
    try {
      const decoded = atob(header.slice(6).trim());
      const idx = decoded.indexOf(':');
      if (idx > 0) return [decoded.slice(0, idx), decoded.slice(idx + 1)];
    } catch {
      return undefined;
    }
  }
  const url = new URL(c.req.url);
  const forwardedProto = c.req.header('x-forwarded-proto');
  const https = url.protocol === 'https:' || forwardedProto === 'https';
  const ck = url.searchParams.get('consumer_key');
  const cs = url.searchParams.get('consumer_secret');
  if (https && ck && cs) return [ck, cs];
  return undefined;
}

/** Resolve the caller, if any credentials were sent. */
export async function authenticateRequest(c: Context<ApiEnv>): Promise<Principal | null> {
  const auth = resolveAuth(c);
  if (!auth) return null;
  const token = bearerToken(c);
  if (token) {
    const customer = await auth.validateSession(token);
    return customer ? { customer, via: 'session' } : null;
  }
  const basic = basicCredentials(c);
  if (basic) {
    const principal = await auth.validateApiKey(basic[0], basic[1]);
    return principal
      ? { customer: principal.customer, via: 'api_key', permissions: principal.key.permissions }
      : null;
  }
  return null;
}

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function keyAllows(permissions: ApiKeyPermission | undefined, method: string): boolean {
  if (!permissions || permissions === 'read_write') return true;
  const isRead = READ_METHODS.has(method.toUpperCase());
  return permissions === 'read' ? isRead : !isRead;
}

function deny(c: Context, status: 401 | 403, code: string, message: string) {
  return c.json({ code, message, data: { status } }, status);
}

export interface RequireStaffOptions {
  capability?: Capability;
  /** Let anyone make this request (e.g. catalog reads). `isStaff` still tells who's asking. */
  isPublic?: (c: Context<ApiEnv>) => boolean;
}

/** Whether staff make this request. Public routes show everyone else less. */
export function isStaff(c: Context<ApiEnv>): boolean {
  return c.get('staff') === true;
}

/**
 * Gate admin routes. `devTrustAll` (createApi option) replaces this for local
 * prototyping only.
 */
export function requireStaff(options: RequireStaffOptions = {}): MiddlewareHandler<ApiEnv> {
  const capability = options.capability ?? 'manage_woocommerce';
  return async (c: Context<ApiEnv>, next: Next) => {
    if (options.isPublic?.(c)) {
      const caller = await authenticateRequest(c);
      if (!caller && bearerToken(c) && resolveAuth(c)) {
        return deny(c, 401, 'spcnd_rest_login_ended', 'Please log in again.');
      }
      c.set(
        'staff',
        caller !== null &&
          can(caller.customer.role, capability) &&
          (caller.via !== 'api_key' || keyAllows(caller.permissions, c.req.method)),
      );
      return next();
    }
    if (!resolveAuth(c)) {
      return deny(
        c,
        401,
        'spcnd_rest_auth_unavailable',
        'Authentication is not configured: register @spacendigital/auth (createSpcndApp does this).',
      );
    }
    const principal = await authenticateRequest(c);
    if (!principal) {
      return deny(c, 401, 'woocommerce_rest_cannot_view', 'Sorry, you cannot list resources.');
    }
    if (!can(principal.customer.role, capability)) {
      return deny(c, 403, 'woocommerce_rest_forbidden', 'Sorry, you are not allowed to do that.');
    }
    if (principal.via === 'api_key' && !keyAllows(principal.permissions, c.req.method)) {
      return deny(
        c,
        401,
        'woocommerce_rest_authentication_error',
        'The API key provided does not have the required permissions.',
      );
    }
    (c as unknown as Context<AuthEnv>).set('principal', principal);
    c.set('staff', true);
    await next();
  };
}

export function principalOf(c: Context): Principal | undefined {
  return (c as unknown as Context<AuthEnv>).get('principal');
}

/**
 * Small in-memory login throttle: N failures per email within a window
 * locks further attempts for that window. Per process — put a shared limiter
 * in front for multi-instance deployments.
 */
export class LoginThrottle {
  private failures = new Map<string, number[]>();

  constructor(
    private readonly maxFailures = 5,
    private readonly windowMs = 15 * 60 * 1000,
  ) {}

  private recent(key: string): number[] {
    const now = Date.now();
    const list = (this.failures.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length === 0) this.failures.delete(key);
    else this.failures.set(key, list);
    return list;
  }

  blocked(key: string): boolean {
    return this.recent(key).length >= this.maxFailures;
  }

  fail(key: string): void {
    if (this.failures.size > 10_000) this.failures.clear();
    this.failures.set(key, [...this.recent(key), Date.now()]);
  }

  succeed(key: string): void {
    this.failures.delete(key);
  }
}

async function body<T>(c: Context): Promise<T> {
  try {
    return (await c.req.json()) as T;
  } catch {
    throw new SpcndError('Invalid JSON body.', 'invalid_json', 400);
  }
}

function requireAuthService(c: Context<ApiEnv>): AuthService {
  const auth = resolveAuth(c);
  if (!auth) {
    throw new SpcndError('Authentication is not configured.', 'spcnd_rest_auth_unavailable', 501);
  }
  return auth;
}

/** /api/v1/auth — token login for the admin SPA and API clients. */
export function authRoutes(throttle = new LoginThrottle()) {
  const app = createRouter();

  app.post('/login', async (c) => {
    const auth = requireAuthService(c);
    const { email, password } = await body<{ email?: string; password?: string }>(c);
    const key = (email ?? '').trim().toLowerCase();
    if (throttle.blocked(key)) {
      return c.json(
        { code: 'too_many_attempts', message: 'Too many failed login attempts. Try again later.' },
        429,
      );
    }
    const customer = await auth.authenticate(key, password ?? '');
    if (!customer) {
      throttle.fail(key);
      return c.json(
        { code: 'invalid_credentials', message: 'Incorrect email address or password.' },
        401,
      );
    }
    throttle.succeed(key);
    const session = await auth.issueSession(customer);
    return c.json({ token: session.token, expiresAt: session.expiresAt, customer });
  });

  app.post('/logout', async (c) => {
    const auth = requireAuthService(c);
    const token = bearerToken(c);
    if (token) await auth.logout(token);
    return c.json({ loggedOut: true });
  });

  app.get('/me', async (c) => {
    const principal = await authenticateRequest(c);
    if (!principal) return c.json({ code: 'not_logged_in', message: 'Not logged in.' }, 401);
    return c.json(principal.customer);
  });

  app.post('/lost-password', async (c) => {
    const auth = requireAuthService(c);
    const { email } = await body<{ email?: string }>(c);
    await auth.requestPasswordReset(email ?? '');
    // Same response whether or not the address exists.
    return c.json({
      message: 'If that email address is registered, a password reset link is on its way.',
    });
  });

  app.post('/reset-password', async (c) => {
    const auth = requireAuthService(c);
    const { id, key, password } = await body<{ id?: number; key?: string; password?: string }>(c);
    await auth.resetPassword(Number(id), key ?? '', password ?? '');
    return c.json({ reset: true });
  });

  return app;
}

/** /api/v1/api-keys — REST API key management (manage_api_keys). */
export function apiKeyRoutes() {
  const app = createRouter();
  app.use('*', requireStaff({ capability: 'manage_api_keys' }));

  app.get('/', async (c) => {
    const auth = requireAuthService(c);
    return c.json(await auth.listApiKeys());
  });

  app.post('/', async (c) => {
    const auth = requireAuthService(c);
    const principal = principalOf(c);
    const input = await body<{
      description?: string;
      permissions?: ApiKeyPermission;
      userId?: number;
    }>(c);
    // Keys act as their owner; only admins may mint keys for someone else.
    const userId =
      input.userId !== undefined && principal?.customer.role === 'admin'
        ? input.userId
        : (principal?.customer.id ?? 0);
    const created = await auth.createApiKey(userId, {
      description: input.description,
      permissions: input.permissions,
    });
    return c.json(created, 201);
  });

  app.delete('/:id', async (c) => {
    const auth = requireAuthService(c);
    const id = intParam(c, 'id');
    const caller = principalOf(c)?.customer;
    if (caller?.role !== 'admin') {
      const own = await auth.listApiKeys(caller?.id ?? 0);
      if (!own.some((key) => key.id === id)) {
        throw new SpcndError(
          'Only an admin can remove a key of someone else.',
          'woocommerce_rest_forbidden',
          403,
        );
      }
    }
    await auth.revokeApiKey(id);
    return c.json({ deleted: true });
  });

  return app;
}
