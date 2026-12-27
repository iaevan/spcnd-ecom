import {
  type Customer,
  type CustomerService,
  SpcndError,
  nowIso,
  randomToken,
  resetPasswordNotification,
  sha256Hex,
  timingSafeEqualStr,
} from '@spacendigital/core';
import type { SpcndDb } from '@spacendigital/db';
import type { TypedBus } from '@spacendigital/plugin-system';
import type { ApiKeyPermission, CustomerRole } from '@spacendigital/types';
import { API_KEY_PERMISSIONS } from '@spacendigital/types';
import { and, eq, inArray, lt } from 'drizzle-orm';
import { type PasswordHasher, pbkdf2 } from './passwords.js';

/**
 * The auth service (SECURITY_WORK S4):
 *
 * - Passwords: PBKDF2-SHA256 (passwords.ts), minimum length enforced here.
 * - Login sessions: 32 random bytes, base64url, returned to the client once;
 *   only SHA-256(token) is stored in `auth_sessions.token`.
 * - Password reset: random key emailed via `resetPasswordNotification`; only
 *   its hash + expiry live in customer_meta. Requesting a reset never reveals
 *   whether the email exists.
 * - API keys (WC "REST API keys"): `ck_` + 40 hex / `cs_` + 40 hex. Both are
 *   shown once at creation. The consumer key is stored as SHA-256 (WC stores
 *   wc_api_hash(ck) too) and so is the secret — unlike WC, which keeps the
 *   secret in plaintext (DECISION-11).
 * - External identities (OAuth via Arctic or any provider): `loginWithIdentity`
 *   links a verified provider account to a customer; wiring a provider is the
 *   app's job, so no OAuth dependency ships by default.
 */

export interface AuthServiceDeps {
  db: SpcndDb;
  bus: TypedBus;
  customers: CustomerService;
  /** PBKDF2 iterations for new hashes (tests may lower it). */
  passwordIterations?: number;
  /** Replaces PBKDF2 altogether; `passwordIterations` is then ignored. */
  passwords?: PasswordHasher;
  /** Login session lifetime; default 14 days (WC "remember me"). */
  sessionTtlSeconds?: number;
  /** Password-reset key lifetime; default 24 hours (WC). */
  resetTtlSeconds?: number;
  minPasswordLength?: number;
}

export interface AuthSession {
  token: string;
  expiresAt: string;
  customer: PublicCustomer;
}

/** Customer row without credential material — the only shape auth returns. */
export type PublicCustomer = Omit<Customer, 'passwordHash'>;

export interface CreatedApiKey {
  id: number;
  description: string | null;
  permissions: ApiKeyPermission;
  consumerKey: string;
  consumerSecret: string;
  truncatedKey: string;
}

export interface ApiKeyInfo {
  id: number;
  userId: number;
  description: string | null;
  permissions: ApiKeyPermission;
  truncatedKey: string;
  lastAccess: string | null;
}

export interface ApiKeyPrincipal {
  key: ApiKeyInfo;
  customer: PublicCustomer;
}

const RESET_KEY_META = '_password_reset_key';
const RESET_EXPIRES_META = '_password_reset_expires';
const identityMetaKey = (provider: string) => `_identity_${provider}`;

export function toPublicCustomer(customer: Customer): PublicCustomer {
  const { passwordHash: _omit, ...rest } = customer;
  return rest;
}

function hex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export class AuthService {
  /** Precomputed hash used to keep login timing uniform for unknown emails. */
  private dummyHash: Promise<string> | undefined;

  readonly passwords: PasswordHasher;

  constructor(private readonly deps: AuthServiceDeps) {
    this.passwords = deps.passwords ?? pbkdf2(deps.passwordIterations);
  }

  private assertPassword(password: string): void {
    const min = this.deps.minPasswordLength ?? 8;
    if (typeof password !== 'string' || password.length < min) {
      throw new SpcndError(
        `Password must be at least ${min} characters.`,
        'registration-error-weak-password',
        400,
      );
    }
    if (password.length > 1024) {
      throw new SpcndError('Password is too long.', 'registration-error-weak-password', 400);
    }
  }

  // --- Registration & passwords ---------------------------------------------

  async register(input: {
    email: string;
    password: string;
    firstName?: string;
    lastName?: string;
    role?: CustomerRole;
  }): Promise<PublicCustomer> {
    this.assertPassword(input.password);
    const existing = await this.deps.customers.findByEmail(input.email);
    if (existing) {
      // Rows created at guest checkout have no credential; claiming one must go
      // through the emailed reset flow so ownership of the address is proven.
      throw new SpcndError(
        'An account is already registered with your email address. Please log in or reset your password.',
        'registration-error-email-exists',
        400,
      );
    }
    const passwordHash = await this.passwords.hash(input.password);
    const customer = await this.deps.customers.create({
      email: input.email,
      firstName: input.firstName,
      lastName: input.lastName,
      role: input.role ?? 'customer',
      passwordHash,
    });
    return toPublicCustomer(customer);
  }

  async setPassword(customerId: number, password: string): Promise<void> {
    this.assertPassword(password);
    const passwordHash = await this.passwords.hash(password);
    await this.deps.customers.update(customerId, { passwordHash });
  }

  async changePassword(customerId: number, current: string, next: string): Promise<void> {
    const customer = await this.deps.customers.get(customerId);
    if (!(await this.passwords.verify(current, customer.passwordHash))) {
      throw new SpcndError('Your current password is incorrect.', 'incorrect_password', 400);
    }
    await this.setPassword(customerId, next);
    await this.logoutAll(customerId);
  }

  /** Email + password check. Returns null on any failure (no user enumeration). */
  async authenticate(email: string, password: string): Promise<PublicCustomer | null> {
    const customer = await this.deps.customers.findByEmail(email ?? '');
    if (!customer || !customer.passwordHash) {
      this.dummyHash ??= this.passwords.hash('spcnd-dummy-password');
      await this.passwords.verify(password ?? '', await this.dummyHash);
      return null;
    }
    if (!(await this.passwords.verify(password ?? '', customer.passwordHash))) return null;
    if (this.passwords.needsRehash(customer.passwordHash)) {
      await this.deps.customers.update(customer.id, {
        passwordHash: await this.passwords.hash(password),
      });
    }
    return toPublicCustomer(customer);
  }

  // --- Login sessions --------------------------------------------------------

  async login(email: string, password: string): Promise<AuthSession> {
    const customer = await this.authenticate(email, password);
    if (!customer) {
      throw new SpcndError('Incorrect email address or password.', 'invalid_credentials', 401);
    }
    return this.issueSession(customer);
  }

  async issueSession(customer: PublicCustomer): Promise<AuthSession> {
    const { db } = this.deps;
    const token = randomToken(32);
    const now = new Date();
    const expiresAt = new Date(
      now.getTime() + (this.deps.sessionTtlSeconds ?? 60 * 60 * 24 * 14) * 1000,
    ).toISOString();
    await db.drizzle.insert(db.schema.authSessions).values({
      customerId: customer.id,
      token: await sha256Hex(token),
      expiresAt,
      createdAt: now.toISOString(),
    });
    return { token, expiresAt, customer };
  }

  async validateSession(token: string | undefined | null): Promise<PublicCustomer | null> {
    if (!token || token.length > 200) return null;
    const { db } = this.deps;
    const s = db.schema;
    const rows = await db.drizzle
      .select()
      .from(s.authSessions)
      .where(eq(s.authSessions.token, await sha256Hex(token)));
    const row = rows[0];
    if (!row) return null;
    if (row.expiresAt < nowIso()) {
      await db.drizzle.delete(s.authSessions).where(eq(s.authSessions.id, row.id));
      return null;
    }
    const customer = await this.deps.customers.find(row.customerId);
    return customer ? toPublicCustomer(customer) : null;
  }

  async logout(token: string): Promise<void> {
    const { db } = this.deps;
    await db.drizzle
      .delete(db.schema.authSessions)
      .where(eq(db.schema.authSessions.token, await sha256Hex(token)));
  }

  async logoutAll(customerId: number): Promise<void> {
    const { db } = this.deps;
    await db.drizzle
      .delete(db.schema.authSessions)
      .where(eq(db.schema.authSessions.customerId, customerId));
  }

  /** Remove expired login sessions; returns how many were deleted. */
  async cleanupExpired(): Promise<number> {
    const { db } = this.deps;
    const s = db.schema;
    const expired = await db.drizzle
      .select({ id: s.authSessions.id })
      .from(s.authSessions)
      .where(lt(s.authSessions.expiresAt, nowIso()));
    if (expired.length === 0) return 0;
    await db.drizzle.delete(s.authSessions).where(
      inArray(
        s.authSessions.id,
        expired.map((r) => r.id),
      ),
    );
    return expired.length;
  }

  // --- Password reset -----------------------------------------------------

  /**
   * WC retrieve_password: emails a reset key when the account exists. The
   * caller always gets the same response, so this never reveals whether an
   * address is registered.
   */
  async requestPasswordReset(email: string): Promise<void> {
    const customer = await this.deps.customers.findByEmail(email ?? '');
    if (!customer) return;
    const key = randomToken(24);
    const expires = new Date(
      Date.now() + (this.deps.resetTtlSeconds ?? 60 * 60 * 24) * 1000,
    ).toISOString();
    await this.writeMeta(customer.id, RESET_KEY_META, await sha256Hex(key));
    await this.writeMeta(customer.id, RESET_EXPIRES_META, expires);
    await this.deps.bus.emit(resetPasswordNotification, { customer, resetKey: key });
  }

  async resetPassword(customerId: number, key: string, password: string): Promise<void> {
    const stored = await this.readMeta(customerId, RESET_KEY_META);
    const expires = await this.readMeta(customerId, RESET_EXPIRES_META);
    const valid =
      stored !== null &&
      expires !== null &&
      expires > nowIso() &&
      timingSafeEqualStr(stored, await sha256Hex(key ?? ''));
    if (!valid) {
      throw new SpcndError(
        'This password reset link is invalid or has expired.',
        'invalid_key',
        400,
      );
    }
    await this.setPassword(customerId, password);
    await this.deleteMeta(customerId, [RESET_KEY_META, RESET_EXPIRES_META]);
    await this.logoutAll(customerId);
  }

  // --- External identities (OAuth) ---------------------------------------

  /**
   * Sign in with a provider identity the app has already verified (e.g. via
   * Arctic). Links by provider user id first; otherwise by a provider-verified
   * email, creating a customer when none exists.
   */
  async loginWithIdentity(input: {
    provider: string;
    providerUserId: string;
    email: string;
    emailVerified: boolean;
    firstName?: string;
    lastName?: string;
  }): Promise<AuthSession> {
    const { db, customers } = this.deps;
    const s = db.schema;
    const metaKey = identityMetaKey(input.provider);
    const linked = await db.drizzle
      .select({ customerId: s.customerMeta.customerId })
      .from(s.customerMeta)
      .where(and(eq(s.customerMeta.key, metaKey), eq(s.customerMeta.value, input.providerUserId)));
    let customer = linked[0] ? await customers.find(linked[0].customerId) : undefined;
    if (!customer) {
      if (!input.emailVerified) {
        throw new SpcndError(
          'The identity provider did not confirm this email address.',
          'unverified_identity',
          401,
        );
      }
      customer =
        (await customers.findByEmail(input.email)) ??
        (await customers.create({
          email: input.email,
          firstName: input.firstName,
          lastName: input.lastName,
          role: 'customer',
        }));
      await this.writeMeta(customer.id, metaKey, input.providerUserId);
    }
    return this.issueSession(toPublicCustomer(customer));
  }

  // --- API keys -------------------------------------------------------------

  async createApiKey(
    userId: number,
    input: { description?: string; permissions?: ApiKeyPermission },
  ): Promise<CreatedApiKey> {
    const { db, customers } = this.deps;
    await customers.get(userId);
    const permissions = input.permissions ?? 'read';
    if (!(API_KEY_PERMISSIONS as readonly string[]).includes(permissions)) {
      throw new SpcndError('Invalid permissions.', 'invalid_permissions', 400);
    }
    const consumerKey = `ck_${hex(20)}`;
    const consumerSecret = `cs_${hex(20)}`;
    const truncatedKey = consumerKey.slice(-7);
    const keyHash = await sha256Hex(consumerKey);
    await db.drizzle.insert(db.schema.apiKeys).values({
      userId,
      description: input.description ?? null,
      permissions,
      consumerKey: keyHash,
      consumerSecret: await sha256Hex(consumerSecret),
      truncatedKey,
    });
    const rows = await db.drizzle
      .select({ id: db.schema.apiKeys.id })
      .from(db.schema.apiKeys)
      .where(eq(db.schema.apiKeys.consumerKey, keyHash));
    return {
      id: rows[0]?.id ?? 0,
      description: input.description ?? null,
      permissions,
      consumerKey,
      consumerSecret,
      truncatedKey,
    };
  }

  async listApiKeys(userId?: number): Promise<ApiKeyInfo[]> {
    const { db } = this.deps;
    const s = db.schema;
    const base = db.drizzle
      .select({
        id: s.apiKeys.id,
        userId: s.apiKeys.userId,
        description: s.apiKeys.description,
        permissions: s.apiKeys.permissions,
        truncatedKey: s.apiKeys.truncatedKey,
        lastAccess: s.apiKeys.lastAccess,
      })
      .from(s.apiKeys);
    return userId === undefined ? base : base.where(eq(s.apiKeys.userId, userId));
  }

  async revokeApiKey(id: number): Promise<void> {
    const { db } = this.deps;
    await db.drizzle.delete(db.schema.apiKeys).where(eq(db.schema.apiKeys.id, id));
  }

  /** Validate a consumer key/secret pair (HTTP Basic or query params). */
  async validateApiKey(
    consumerKey: string,
    consumerSecret: string,
  ): Promise<ApiKeyPrincipal | null> {
    if (!consumerKey?.startsWith('ck_') || !consumerSecret?.startsWith('cs_')) return null;
    const { db, customers } = this.deps;
    const s = db.schema;
    const rows = await db.drizzle
      .select()
      .from(s.apiKeys)
      .where(eq(s.apiKeys.consumerKey, await sha256Hex(consumerKey)));
    const row = rows[0];
    if (!row) return null;
    if (!timingSafeEqualStr(row.consumerSecret, await sha256Hex(consumerSecret))) return null;
    const customer = await customers.find(row.userId);
    if (!customer) return null;
    const lastAccess = nowIso();
    await db.drizzle.update(s.apiKeys).set({ lastAccess }).where(eq(s.apiKeys.id, row.id));
    return {
      key: {
        id: row.id,
        userId: row.userId,
        description: row.description,
        permissions: row.permissions,
        truncatedKey: row.truncatedKey,
        lastAccess,
      },
      customer: toPublicCustomer(customer),
    };
  }

  // --- customer_meta helpers --------------------------------------------------

  private async readMeta(customerId: number, key: string): Promise<string | null> {
    const { db } = this.deps;
    const s = db.schema;
    const rows = await db.drizzle
      .select({ value: s.customerMeta.value })
      .from(s.customerMeta)
      .where(and(eq(s.customerMeta.customerId, customerId), eq(s.customerMeta.key, key)));
    return rows[0]?.value ?? null;
  }

  private async writeMeta(customerId: number, key: string, value: string): Promise<void> {
    const { db } = this.deps;
    const s = db.schema;
    await db.transaction(async (tx) => {
      await tx.drizzle
        .delete(s.customerMeta)
        .where(and(eq(s.customerMeta.customerId, customerId), eq(s.customerMeta.key, key)));
      await tx.drizzle.insert(s.customerMeta).values({ customerId, key, value });
    });
  }

  private async deleteMeta(customerId: number, keys: string[]): Promise<void> {
    const { db } = this.deps;
    const s = db.schema;
    await db.drizzle
      .delete(s.customerMeta)
      .where(and(eq(s.customerMeta.customerId, customerId), inArray(s.customerMeta.key, keys)));
  }
}
