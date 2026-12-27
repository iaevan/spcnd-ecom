import { migrate, sqlite } from '@spacendigital/db';
import { describe, expect, it, vi } from 'vitest';
import {
  DbSessionStore,
  SessionCookieCodec,
  isGuestKey,
  migrateSession,
  newGuestKey,
} from '../src/sessions/session-service.js';

const SECRET = 'test-secret-0123456789abcdef';

async function store() {
  const db = await sqlite(':memory:').connect();
  await migrate(db);
  return { db, store: new DbSessionStore(db) };
}

describe('SessionCookieCodec (S2)', () => {
  it('issues a {customer_id}|{expiration}|{expiring}|{tag} cookie that round-trips', async () => {
    const codec = new SessionCookieCodec(SECRET);
    const { cookie, value } = await codec.issue('42');
    expect(value.split('|')).toHaveLength(4);
    expect(value.startsWith('42|')).toBe(true);
    expect(cookie.expiring).toBeLessThan(cookie.expiration);
    expect(await codec.decode(value)).toEqual(cookie);
  });

  it('rejects forged ids, tags and another secret', async () => {
    const codec = new SessionCookieCodec(SECRET);
    const { value } = await codec.issue('42');
    const [, exp, expiring, tag] = value.split('|');
    expect(await codec.decode(`43|${exp}|${expiring}|${tag}`)).toBeNull();
    expect(await codec.decode(`42|${exp}|${expiring}|${tag}x`)).toBeNull();
    expect(await codec.decode(`42|${Number(exp) + 1}|${expiring}|${tag}`)).toBeNull();
    expect(await new SessionCookieCodec('another-secret-0123456789').decode(value)).toBeNull();
    expect(await codec.decode('garbage')).toBeNull();
    expect(await codec.decode(undefined)).toBeNull();
  });

  it('rejects expired cookies and flags refresh after the expiring point', async () => {
    const codec = new SessionCookieCodec(SECRET, 10, 5);
    const { value } = await codec.issue('7');
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 6_000);
    const decoded = await codec.decode(value);
    expect(decoded && codec.needsRefresh(decoded)).toBe(true);
    vi.setSystemTime(Date.now() + 10_000);
    expect(await codec.decode(value)).toBeNull();
    vi.useRealTimers();
  });

  it('requires a real secret', () => {
    expect(() => new SessionCookieCodec('short')).toThrow();
  });

  it('guest keys are t_-prefixed and random', () => {
    const a = newGuestKey();
    expect(isGuestKey(a)).toBe(true);
    expect(a).toMatch(/^t_[A-Za-z0-9]{30}$/);
    expect(a).not.toBe(newGuestKey());
    expect(isGuestKey('12')).toBe(false);
  });
});

describe('DbSessionStore (S2)', () => {
  it('sets, updates, reads and destroys rows', async () => {
    const { store: s } = await store();
    await s.set('t_abc', { items: [1] }, 60);
    expect(await s.get('t_abc')).toEqual({ items: [1] });
    await s.set('t_abc', { items: [1, 2] }, 60);
    expect(await s.get('t_abc')).toEqual({ items: [1, 2] });
    await s.destroy('t_abc');
    expect(await s.get('t_abc')).toBeUndefined();
  });

  it('expires rows and cleans them up in batches', async () => {
    const { db, store: s } = await store();
    for (let i = 0; i < 5; i++) await s.set(`t_old${i}`, { i }, -10);
    await s.set('t_live', { live: true }, 600);
    expect(await s.get('t_old0')).toBeUndefined();
    expect(await s.cleanupExpired(2)).toBe(4);
    const rows = await db.drizzle.select().from(db.schema.sessions);
    expect(rows.map((r) => r.sessionKey)).toEqual(['t_live']);
  });

  it('migrates a guest cart onto the customer session at login', async () => {
    const { store: s } = await store();
    await s.set('t_guest', { items: [{ key: 'a' }] }, 600);
    await s.set('9', { items: [{ key: 'old' }] }, 600);
    expect(await migrateSession(s, 't_guest', '9')).toBe(true);
    expect(await s.get('9')).toEqual({ items: [{ key: 'a' }] });
    expect(await s.get('t_guest')).toBeUndefined();

    await s.set('t_empty', { items: [] }, 600);
    expect(await migrateSession(s, 't_empty', '9')).toBe(false);
    expect(await s.get('9')).toEqual({ items: [{ key: 'a' }] });
  });
});
