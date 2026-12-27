import type { SpcndDb } from '@spacendigital/db';
import { eq, inArray, lt } from 'drizzle-orm';
import type { SessionStore } from '../services/interfaces.js';
import { hmacSha256Base64, randomString, timingSafeEqualStr } from '../utils.js';

/**
 * Sessions (WC_Session_Handler, docs/woocommerce-analysis.md §5 session
 * lifecycle). Two pieces:
 *
 * - `DbSessionStore` — the `sessions` table: key → JSON value + expiry
 *   (unix seconds), batched expiry cleanup.
 * - `SessionCookieCodec` — the cookie that carries the session key:
 *   `{customer_id}|{expiration}|{expiring}|{integrity_tag}` where the tag is
 *   HMAC-SHA256(secret, `{customer_id}|{expiration}`) base64url. A cookie whose
 *   tag doesn't verify, or that has expired, is treated as absent.
 *
 * Guest keys are `t_` + 30 random chars (WC's `t_` + generate_customer_id);
 * logged-in sessions are keyed by the numeric customer id, and
 * `migrateSession` moves a guest's data onto the customer key at login.
 */

/** Session lifetime and refresh threshold (WC: 48h, refresh after 47h). */
export const SESSION_TTL_SECONDS = 60 * 60 * 48;
export const SESSION_EXPIRING_SECONDS = 60 * 60 * 47;

export interface SessionCookie {
  /** Numeric customer id as a string, or a `t_…` guest key. */
  customerKey: string;
  /** Unix seconds after which the cookie is invalid. */
  expiration: number;
  /** Unix seconds after which the cookie should be re-issued. */
  expiring: number;
}

export function newGuestKey(): string {
  return `t_${randomString(30)}`;
}

export function isGuestKey(key: string): boolean {
  return key.startsWith('t_');
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Encodes/verifies the integrity-tagged session cookie value. */
export class SessionCookieCodec {
  constructor(
    private readonly secret: string,
    private readonly ttlSeconds = SESSION_TTL_SECONDS,
    private readonly expiringSeconds = SESSION_EXPIRING_SECONDS,
  ) {
    if (!secret || secret.length < 16) {
      throw new Error('SessionCookieCodec needs a secret of at least 16 characters');
    }
  }

  private async tag(customerKey: string, expiration: number): Promise<string> {
    const b64 = await hmacSha256Base64(this.secret, `${customerKey}|${expiration}`);
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  /** Fresh cookie for `customerKey` (new guest key when omitted). */
  async issue(
    customerKey: string = newGuestKey(),
  ): Promise<{ cookie: SessionCookie; value: string }> {
    const now = nowSeconds();
    const cookie: SessionCookie = {
      customerKey,
      expiration: now + this.ttlSeconds,
      expiring: now + this.expiringSeconds,
    };
    return { cookie, value: await this.encode(cookie) };
  }

  async encode(cookie: SessionCookie): Promise<string> {
    if (cookie.customerKey.includes('|')) throw new Error('Invalid session customer key');
    const tag = await this.tag(cookie.customerKey, cookie.expiration);
    return `${cookie.customerKey}|${cookie.expiration}|${cookie.expiring}|${tag}`;
  }

  /** Parse and verify; returns null for malformed, forged or expired values. */
  async decode(value: string | undefined | null): Promise<SessionCookie | null> {
    if (!value) return null;
    let raw: string;
    try {
      raw = decodeURIComponent(value);
    } catch {
      return null;
    }
    const parts = raw.split('|');
    if (parts.length !== 4) return null;
    const [customerKey, expirationRaw, expiringRaw, tag] = parts as [
      string,
      string,
      string,
      string,
    ];
    if (!/^(\d+|t_[A-Za-z0-9]+)$/.test(customerKey)) return null;
    const expiration = Number(expirationRaw);
    const expiring = Number(expiringRaw);
    if (!Number.isInteger(expiration) || !Number.isInteger(expiring)) return null;
    if (expiration < nowSeconds()) return null;
    const expected = await this.tag(customerKey, expiration);
    if (!timingSafeEqualStr(expected, tag)) return null;
    return { customerKey, expiration, expiring };
  }

  /** True once the cookie is past its refresh point (re-issue on next response). */
  needsRefresh(cookie: SessionCookie): boolean {
    return cookie.expiring < nowSeconds();
  }
}

/** SessionStore over the `sessions` table (portable across all 3 dialects). */
export class DbSessionStore implements SessionStore {
  constructor(private readonly db: SpcndDb) {}

  async get(key: string): Promise<Record<string, unknown> | undefined> {
    const s = this.db.schema;
    const rows = await this.db.drizzle
      .select()
      .from(s.sessions)
      .where(eq(s.sessions.sessionKey, key));
    const row = rows[0];
    if (!row) return undefined;
    if (row.sessionExpiry < nowSeconds()) {
      await this.destroy(key);
      return undefined;
    }
    try {
      const value = JSON.parse(row.sessionValue) as unknown;
      return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  }

  async set(key: string, value: Record<string, unknown>, expirySeconds: number): Promise<void> {
    const s = this.db.schema;
    const sessionValue = JSON.stringify(value);
    const sessionExpiry = nowSeconds() + expirySeconds;
    await this.db.transaction(async (tx) => {
      const existing = await tx.drizzle
        .select({ id: s.sessions.id })
        .from(s.sessions)
        .where(eq(s.sessions.sessionKey, key));
      if (existing[0]) {
        await tx.drizzle
          .update(s.sessions)
          .set({ sessionValue, sessionExpiry })
          .where(eq(s.sessions.id, existing[0].id));
      } else {
        await tx.drizzle
          .insert(s.sessions)
          .values({ sessionKey: key, sessionValue, sessionExpiry });
      }
    });
  }

  async destroy(key: string): Promise<void> {
    const s = this.db.schema;
    await this.db.drizzle.delete(s.sessions).where(eq(s.sessions.sessionKey, key));
  }

  /**
   * Delete expired rows in batches (WC cleanup_sessions). Returns the number
   * of rows removed.
   */
  async cleanupExpired(batchSize = 1000): Promise<number> {
    const s = this.db.schema;
    let removed = 0;
    for (;;) {
      const rows = await this.db.drizzle
        .select({ id: s.sessions.id })
        .from(s.sessions)
        .where(lt(s.sessions.sessionExpiry, nowSeconds()))
        .limit(batchSize);
      if (rows.length === 0) break;
      await this.db.drizzle.delete(s.sessions).where(
        inArray(
          s.sessions.id,
          rows.map((r) => r.id),
        ),
      );
      removed += rows.length;
      if (rows.length < batchSize) break;
    }
    return removed;
  }
}

/**
 * Process-local store for tests and throwaway scripts. Not shared between
 * processes and lost on restart; `createSpcndCore` uses `DbSessionStore` by
 * default.
 */
export class MemorySessionStore implements SessionStore {
  private readonly store = new Map<string, { value: Record<string, unknown>; expiresAt: number }>();

  async get(key: string): Promise<Record<string, unknown> | undefined> {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt < Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  async set(key: string, value: Record<string, unknown>, expirySeconds: number): Promise<void> {
    this.store.set(key, { value, expiresAt: Date.now() + expirySeconds * 1000 });
  }

  async destroy(key: string): Promise<void> {
    this.store.delete(key);
  }
}

/**
 * Guest → logged-in migration (WC: the guest session's data is carried onto
 * the customer's session at login, then the guest row is removed). A
 * non-empty guest cart replaces the customer's saved cart; otherwise the
 * customer's saved session is kept. Returns whether a cart went along.
 */
export async function migrateSession(
  store: SessionStore,
  fromKey: string,
  toKey: string,
  expirySeconds = SESSION_TTL_SECONDS,
): Promise<boolean> {
  if (fromKey === toKey) return false;
  const guest = await store.get(fromKey);
  const items = (guest as { items?: unknown[] } | undefined)?.items;
  const hasCart = Array.isArray(items) && items.length > 0;
  if (guest && (hasCart || !(await store.get(toKey)))) {
    await store.set(toKey, guest, expirySeconds);
  }
  await store.destroy(fromKey);
  return hasCart;
}
