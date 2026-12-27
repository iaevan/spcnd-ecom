import type { ManyChanged, SpcndCore } from '@spacendigital/core';
import { InvalidFieldError, SpcndError } from '@spacendigital/core';
import type { Context, Next } from 'hono';
import { Hono } from 'hono';

export interface Shopper {
  /** Their cart, for `core.cart`. */
  cartId: string;
  /** Null for a guest. */
  customerId: number | null;
}

/** Shared context: every router receives the core kernel. */
export interface ApiEnv {
  Variables: {
    /** On store routes; read it with `shopperOf`. */
    shopper: () => Promise<Shopper>;
    core: SpcndCore;
    /** Set by the auth middleware; read it with `isStaff` (auth.ts). */
    staff?: boolean;
  };
}

export function createRouter(): Hono<ApiEnv> {
  return new Hono<ApiEnv>();
}

/**
 * DEV ONLY: trusts every request. Used when `createApi(core, { devTrustAll:
 * true })` is set for local prototyping; the default is `requireStaff()`
 * (auth.ts). Never enable on a reachable server.
 */
export function devTrustAllAuth() {
  return async (c: Context<ApiEnv>, next: Next) => {
    c.set('staff', true);
    await next();
  };
}

/** What an error tells the caller. One that isn't ours is logged, and says nothing of itself. */
export function errorAnswer(err: unknown, core?: SpcndCore) {
  if (err instanceof SpcndError) {
    const field = err instanceof InvalidFieldError ? { field: err.field } : {};
    return { status: err.status, body: { code: err.code, message: err.message, ...field } };
  }
  if (err instanceof SyntaxError) {
    return { status: 400, body: { code: 'invalid_json', message: 'Invalid JSON body.' } };
  }
  const { message, stack } = err as Error;
  core?.log.error('unhandled api error', { message, stack });
  return { status: 500, body: { code: 'internal_error', message: 'Internal server error' } };
}

/** The ones that were changed, and for each of the others why it wasn't. */
export function manyAnswer({ changed, failed }: ManyChanged, core: SpcndCore) {
  return {
    changed,
    failed: failed.map(({ id, error }) => ({ id, ...errorAnswer(error, core).body })),
  };
}

export function errorHandler(core?: SpcndCore) {
  return (err: Error, c: Context) => {
    const { status, body } = errorAnswer(err, core);
    return c.json(body, status as 400);
  };
}

export function intParam(c: Context, name: string): number {
  const value = Number(c.req.param(name));
  if (!Number.isInteger(value) || value <= 0) {
    throw new SpcndError(`Invalid ${name}`, 'invalid_id', 404);
  }
  return value;
}

export function pageQuery(c: Context): { page: number; perPage: number } {
  return {
    page: Math.max(1, Number(c.req.query('page') ?? 1) || 1),
    perPage: Math.min(100, Math.max(1, Number(c.req.query('per_page') ?? 10) || 10)),
  };
}

/** WC pagination headers: X-WP-Total / X-WP-TotalPages + RFC5988 Link. */
export function setListHeaders(c: Context, total: number, totalPages: number, page: number): void {
  c.header('X-WP-Total', String(total));
  c.header('X-WP-TotalPages', String(totalPages));
  const links: string[] = [];
  const url = new URL(c.req.url);
  if (page > 1) {
    url.searchParams.set('page', String(page - 1));
    links.push(`<${url.toString()}>; rel="prev"`);
  }
  if (page < totalPages) {
    url.searchParams.set('page', String(page + 1));
    links.push(`<${url.toString()}>; rel="next"`);
  }
  if (links.length > 0) c.header('Link', links.join(', '));
}
