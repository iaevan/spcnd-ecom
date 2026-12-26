import { base64Url, timingSafeEqualStr } from '@spacendigital/core';

/**
 * Credential storage (DECISION-5): PBKDF2-SHA256 via WebCrypto so it runs on
 * Node and Workers alike. Stored format is versioned so a stronger algorithm
 * can replace it later: `pbkdf2$<iterations>$<salt>$<hash>` (base64url).
 */

/** OWASP 2023 recommendation for PBKDF2-HMAC-SHA256. */
export const DEFAULT_PBKDF2_ITERATIONS = 600_000;
const SALT_BYTES = 16;
const HASH_BITS = 256;

function fromBase64Url(value: string): Uint8Array {
  const b64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password.normalize('NFKC')),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    key,
    HASH_BITS,
  );
  return base64Url(new Uint8Array(bits));
}

export async function hashPassword(
  password: string,
  iterations = DEFAULT_PBKDF2_ITERATIONS,
): Promise<string> {
  const salt = new Uint8Array(SALT_BYTES);
  crypto.getRandomValues(salt);
  const hash = await derive(password, salt, iterations);
  return `pbkdf2$${iterations}$${base64Url(salt)}$${hash}`;
}

function parse(stored: string): { iterations: number; salt: Uint8Array; hash: string } | null {
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return null;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 10_000_000) return null;
  try {
    return { iterations, salt: fromBase64Url(parts[2] as string), hash: parts[3] as string };
  } catch {
    return null;
  }
}

/** Constant-time verify. Empty or malformed stored values never verify. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = stored ? parse(stored) : null;
  if (!parsed) return false;
  const candidate = await derive(password, parsed.salt, parsed.iterations);
  return timingSafeEqualStr(candidate, parsed.hash);
}

/** True when the stored hash uses fewer iterations than the current target. */
export function needsRehash(stored: string, iterations = DEFAULT_PBKDF2_ITERATIONS): boolean {
  const parsed = parse(stored);
  return !parsed || parsed.iterations < iterations;
}

/** How passwords are stored. Swap it where PBKDF2 at full strength isn't available. */
export interface PasswordHasher {
  hash(password: string): Promise<string>;
  /** Never throws: an empty or malformed stored value doesn't verify. */
  verify(password: string, stored: string): Promise<boolean>;
  /** True when `stored` is weaker than what `hash` makes now. */
  needsRehash(stored: string): boolean;
}

/** The default hasher. */
export function pbkdf2(iterations = DEFAULT_PBKDF2_ITERATIONS): PasswordHasher {
  return {
    hash: (password) => hashPassword(password, iterations),
    verify: verifyPassword,
    needsRehash: (stored) => needsRehash(stored, iterations),
  };
}
