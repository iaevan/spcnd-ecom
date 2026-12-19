import { type SpcndCore, createSpcndCore, resetPasswordNotification } from '@spacendigital/core';
import { migrate, sqlite } from '@spacendigital/db';
import { describe, expect, it } from 'vitest';
import {
  AUTH_SERVICE,
  type AuthService,
  can,
  createAuthPlugin,
  hashPassword,
  isStaff,
  needsRehash,
  verifyPassword,
} from '../src/index.js';

async function setup(): Promise<{ core: SpcndCore; auth: AuthService }> {
  const db = await sqlite(':memory:').connect();
  await migrate(db);
  const core = await createSpcndCore({
    db,
    plugins: [createAuthPlugin({ passwordIterations: 1000 })],
  });
  return { core, auth: core.container.resolve(AUTH_SERVICE) };
}

describe('passwords (S4)', () => {
  it('round-trips with a versioned pbkdf2 format and unique salts', async () => {
    const a = await hashPassword('correct horse battery', 1000);
    const b = await hashPassword('correct horse battery', 1000);
    expect(a).toMatch(/^pbkdf2\$1000\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
    expect(await verifyPassword('correct horse battery', a)).toBe(true);
    expect(await verifyPassword('correct horse batterz', a)).toBe(false);
    expect(await verifyPassword('anything', '')).toBe(false);
    expect(await verifyPassword('anything', 'md5$abc')).toBe(false);
    expect(needsRehash(a, 600_000)).toBe(true);
    expect(needsRehash(a, 1000)).toBe(false);
  });

  it('matches a known PBKDF2-HMAC-SHA256 vector (RFC 7914 §11)', async () => {
    // P="passwd", S="salt", c=1, dkLen=32 → 55ac046e56e3089fec1691c22544b605…
    const salt = btoa('salt').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    const expected = Uint8Array.from(
      '55ac046e56e3089fec1691c22544b605f94185216dde0465e68b9d57c20dacbc'
        .match(/../g)
        ?.map((h) => Number.parseInt(h, 16)) ?? [],
    );
    let bin = '';
    for (const b of expected) bin += String.fromCharCode(b);
    const hash = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    expect(await verifyPassword('passwd', `pbkdf2$1$${salt}$${hash}`)).toBe(true);
  });
});

describe('roles & capabilities (S4)', () => {
  it('maps the WC role matrix', () => {
    expect(can('customer', 'read')).toBe(true);
    expect(can('customer', 'edit_shop_orders')).toBe(false);
    expect(can('shop_manager', 'edit_shop_orders')).toBe(true);
    expect(can('shop_manager', 'manage_options')).toBe(false);
    expect(can('admin', 'manage_options')).toBe(true);
    expect(isStaff('customer')).toBe(false);
    expect(isStaff('shop_manager')).toBe(true);
    expect(can(undefined, 'read')).toBe(false);
  });
});

describe('AuthService (S4)', () => {
  it('registers, logs in with a hashed-at-rest token, validates and logs out', async () => {
    const { core, auth } = await setup();
    const customer = await auth.register({ email: 'Ada@Example.com', password: 'longpassword1' });
    expect(customer.email).toBe('ada@example.com');
    expect('passwordHash' in customer).toBe(false);

    await expect(auth.login('ada@example.com', 'wrong-password')).rejects.toThrow(/Incorrect/);
    await expect(auth.login('nobody@example.com', 'whatever123')).rejects.toThrow(/Incorrect/);

    const session = await auth.login('ADA@example.com', 'longpassword1');
    expect(session.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const rows = await core.db.drizzle.select().from(core.db.schema.authSessions);
    expect(rows[0]?.token).not.toBe(session.token);
    expect(rows[0]?.token).toMatch(/^[0-9a-f]{64}$/);

    expect((await auth.validateSession(session.token))?.id).toBe(customer.id);
    expect(await auth.validateSession('nope')).toBeNull();
    await auth.logout(session.token);
    expect(await auth.validateSession(session.token)).toBeNull();
  });

  it('rejects weak passwords and duplicate / guest-claimed emails', async () => {
    const { core, auth } = await setup();
    await expect(auth.register({ email: 'a@example.com', password: 'short' })).rejects.toThrow(
      /at least 8/,
    );
    await core.customers.registerFromGuest({ email: 'guest@example.com' });
    await expect(
      auth.register({ email: 'guest@example.com', password: 'longpassword1' }),
    ).rejects.toThrow(/already registered/);
    // A guest row has no credential and can never log in directly.
    await expect(auth.login('guest@example.com', '')).rejects.toThrow();
  });

  it('runs the emailed password-reset flow and revokes sessions', async () => {
    const { core, auth } = await setup();
    const customer = await auth.register({ email: 'b@example.com', password: 'longpassword1' });
    const session = await auth.login('b@example.com', 'longpassword1');
    let resetKey = '';
    core.bus.on(resetPasswordNotification, async ({ resetKey: key }) => {
      resetKey = key;
    });
    await auth.requestPasswordReset('unknown@example.com'); // silent
    await auth.requestPasswordReset('b@example.com');
    expect(resetKey).not.toBe('');
    await expect(auth.resetPassword(customer.id, 'bad-key', 'newpassword22')).rejects.toThrow(
      /invalid/,
    );
    await auth.resetPassword(customer.id, resetKey, 'newpassword22');
    expect(await auth.validateSession(session.token)).toBeNull();
    await expect(auth.resetPassword(customer.id, resetKey, 'another-pass-3')).rejects.toThrow();
    expect((await auth.login('b@example.com', 'newpassword22')).customer.id).toBe(customer.id);
  });

  it('issues ck_/cs_ API keys shown once and stored hashed', async () => {
    const { core, auth } = await setup();
    const admin = await auth.register({
      email: 'admin@example.com',
      password: 'longpassword1',
      role: 'admin',
    });
    const key = await auth.createApiKey(admin.id, {
      description: 'ERP',
      permissions: 'read_write',
    });
    expect(key.consumerKey).toMatch(/^ck_[0-9a-f]{40}$/);
    expect(key.consumerSecret).toMatch(/^cs_[0-9a-f]{40}$/);
    expect(key.truncatedKey).toBe(key.consumerKey.slice(-7));
    const row = (await core.db.drizzle.select().from(core.db.schema.apiKeys))[0];
    expect(row?.consumerKey).not.toContain('ck_');
    expect(row?.consumerSecret).not.toContain('cs_');

    const principal = await auth.validateApiKey(key.consumerKey, key.consumerSecret);
    expect(principal?.customer.id).toBe(admin.id);
    expect(principal?.key.permissions).toBe('read_write');
    expect(await auth.validateApiKey(key.consumerKey, 'cs_wrong')).toBeNull();
    expect((await auth.listApiKeys(admin.id))[0]).not.toHaveProperty('consumerSecret');
    await auth.revokeApiKey(key.id);
    expect(await auth.validateApiKey(key.consumerKey, key.consumerSecret)).toBeNull();
  });

  it('links verified external identities and refuses unverified ones', async () => {
    const { auth } = await setup();
    await expect(
      auth.loginWithIdentity({
        provider: 'github',
        providerUserId: '1',
        email: 'x@example.com',
        emailVerified: false,
      }),
    ).rejects.toThrow(/did not confirm/);
    const first = await auth.loginWithIdentity({
      provider: 'github',
      providerUserId: '42',
      email: 'gh@example.com',
      emailVerified: true,
    });
    const again = await auth.loginWithIdentity({
      provider: 'github',
      providerUserId: '42',
      email: 'changed@example.com',
      emailVerified: false,
    });
    expect(again.customer.id).toBe(first.customer.id);
  });
});
