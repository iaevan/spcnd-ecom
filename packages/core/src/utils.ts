/** Edge-safe utilities — no Node imports (docs/AGENTS.md non-negotiable #8). */

/** A name as it goes in a web address, in whatever alphabet it's written. */
export function slugify(input: string): string {
  const words = input
    .toLowerCase()
    .normalize('NFKD')
    // é becomes e. Other alphabets need their marks: they are vowels in Bangla.
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu);
  return [...(words ?? []).join('-')].slice(0, 200).join('');
}

/** Stable non-cryptographic 32-hex-char hash (FNV-1a based, md5-shaped). */
export function stableHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  let h3 = 0xdeadbeef;
  let h4 = 0xcafebabe;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c, 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ (c << (i % 8)), 0xc2b2ae35) >>> 0;
    h4 = (Math.imul(h4, 31) + c) >>> 0;
  }
  const hex = (n: number) => n.toString(16).padStart(8, '0');
  return hex(h1) + hex(h2) + hex(h3) + hex(h4);
}

const KEY_ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/**
 * Cryptographically-random string (WebCrypto, edge-safe). Uses rejection
 * sampling so every alphabet character is equally likely (no modulo bias).
 */
export function randomString(length: number, alphabet = KEY_ALPHABET): string {
  const limit = 256 - (256 % alphabet.length);
  let out = '';
  while (out.length < length) {
    const bytes = new Uint8Array(Math.max(16, (length - out.length) * 2));
    crypto.getRandomValues(bytes);
    for (const b of bytes) {
      if (b >= limit) continue;
      out += alphabet[b % alphabet.length];
      if (out.length === length) break;
    }
  }
  return out;
}

/** WC order keys look like `wc_order_` + 13 random chars (22 total). */
export function generateOrderKey(): string {
  return `wc_order_${randomString(13)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

const encoder = new TextEncoder();

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** URL-safe base64 without padding (RFC 4648 §5). */
export function base64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** `n` cryptographically-random bytes, URL-safe base64 encoded (session/reset tokens). */
export function randomToken(n = 32): string {
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

async function hmacKey(
  secret: string,
): Promise<Awaited<ReturnType<typeof crypto.subtle.importKey>>> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

/**
 * HMAC-SHA256 of `payload` keyed with `secret`, base64 encoded. This is the
 * exact `X-WC-Webhook-Signature` encoding (`base64_encode(hash_hmac('sha256',
 * $payload, $secret, true))`) and the session-cookie integrity tag.
 */
export async function hmacSha256Base64(secret: string, payload: string): Promise<string> {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(payload));
  return bytesToBase64(new Uint8Array(sig));
}

/** HMAC-SHA256, lowercase hex (Stripe-style signatures, WC `hash_hmac` default). */
export async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(payload));
  return bytesToHex(new Uint8Array(sig));
}

/** SHA-256, lowercase hex (api-key and token storage at rest). */
export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  return bytesToHex(new Uint8Array(digest));
}

/**
 * Constant-time string comparison. Length differences return false
 * immediately (lengths are not secret for fixed-format tags/hashes).
 */
export function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * WC wildcard postcode expansion: for '90210' produce ['90210', '9021*',
 * '902*', ...] so stored wildcard rates match (wc_get_wildcard_postcodes).
 */
export function wildcardPostcodes(postcode: string): string[] {
  const clean = normalizePostcode(postcode);
  const results = [clean, '*'];
  for (let i = clean.length - 1; i > 0; i--) {
    results.push(`${clean.slice(0, i)}*`);
  }
  return results;
}

export function normalizePostcode(postcode: string): string {
  return postcode.replace(/[\s-]/g, '').toUpperCase();
}

/** WC postcode range notation: '12345...12400' matches numerically. */
export function postcodeInRange(postcode: string, range: string): boolean {
  const [min, max] = range.split('...');
  if (min === undefined || max === undefined) return false;
  const p = Number.parseInt(postcode.replace(/\D/g, ''), 10);
  const lo = Number.parseInt(min.replace(/\D/g, ''), 10);
  const hi = Number.parseInt(max.replace(/\D/g, ''), 10);
  if (Number.isNaN(p) || Number.isNaN(lo) || Number.isNaN(hi)) return false;
  return p >= lo && p <= hi;
}

/** Match a customer postcode against a stored location code (exact, wildcard or range). */
export function postcodeLocationMatches(postcode: string, locationCode: string): boolean {
  const clean = normalizePostcode(postcode);
  const code = normalizePostcode(locationCode);
  if (locationCode.includes('...')) return postcodeInRange(clean, locationCode);
  if (code.endsWith('*')) return clean.startsWith(code.slice(0, -1));
  return clean === code;
}

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
