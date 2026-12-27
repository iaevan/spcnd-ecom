import { describe, expect, it } from 'vitest';
import {
  base64Url,
  hmacSha256Base64,
  hmacSha256Hex,
  randomString,
  randomToken,
  sha256Hex,
  slugify,
  stableHash,
  timingSafeEqualStr,
} from '../src/utils.js';

describe('slugify', () => {
  it.each([
    ['T-Shirt’s & Co.', 't-shirt-s-co'],
    ['Crème Brûlée', 'creme-brulee'],
    // The vowel signs are marks, and the words mean something else without them.
    ['লাল শার্ট', 'লাল-শার্ট'],
    ['हिन्दी किताब', 'हिन्दी-किताब'],
    ['قميص أحمر', 'قميص-أحمر'],
    ['Йогурт', 'йогурт'],
    ['한국 셔츠', '한국-셔츠'],
    ['赤いシャツ', '赤いシャツ'],
    ['❤️ Sale ⭐️', 'sale'],
    ['★★★', ''],
  ])('writes %s as %s', (name, slug) => {
    expect(slugify(name)).toBe(slug.normalize('NFC'));
  });

  it('never cuts a letter in half', () => {
    const slug = slugify('𠮷'.repeat(300));
    expect([...slug]).toHaveLength(200);
    expect(slug.isWellFormed()).toBe(true);
  });
});

describe('utils — crypto helpers (S1)', () => {
  it('sha256Hex matches NIST FIPS 180-2 vectors', async () => {
    expect(await sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(await sha256Hex('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(await sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
  });

  it('hmacSha256Hex matches RFC 4231 test case 2', async () => {
    expect(await hmacSha256Hex('Jefe', 'what do ya want for nothing?')).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    );
  });

  it('hmacSha256Base64 is the base64 of the same digest (WC webhook signature encoding)', async () => {
    const hex = await hmacSha256Hex('Jefe', 'what do ya want for nothing?');
    const b64 = await hmacSha256Base64('Jefe', 'what do ya want for nothing?');
    const decoded = [...atob(b64)].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0'));
    expect(decoded.join('')).toBe(hex);
    expect(b64).toBe('W9zBRr9gdU5qBCQmCJV1x1oAPwidJzmDnexYuWTsOEM=');
  });

  it('timingSafeEqualStr compares exactly', () => {
    expect(timingSafeEqualStr('abc', 'abc')).toBe(true);
    expect(timingSafeEqualStr('abc', 'abd')).toBe(false);
    expect(timingSafeEqualStr('abc', 'abcd')).toBe(false);
  });

  it('base64Url is URL-safe and unpadded', () => {
    expect(base64Url(new Uint8Array([0xfb, 0xff, 0xfe]))).toBe('-__-');
    expect(base64Url(new Uint8Array([1]))).toBe('AQ');
  });

  it('randomToken / randomString produce the requested shape', () => {
    expect(randomToken(32)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(randomToken());
    const s = randomString(500, 'ab');
    expect(s).toMatch(/^[ab]{500}$/);
    expect(s.includes('a') && s.includes('b')).toBe(true);
  });

  it('stableHash is deterministic 32-hex (cart_hash, non-crypto)', () => {
    expect(stableHash('cart')).toMatch(/^[0-9a-f]{32}$/);
    expect(stableHash('cart')).toBe(stableHash('cart'));
    expect(stableHash('cart')).not.toBe(stableHash('cart2'));
  });
});
