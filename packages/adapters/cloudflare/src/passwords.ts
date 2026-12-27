import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { type PasswordHasher, pbkdf2 } from '@spacendigital/auth';

/**
 * Workers refuse PBKDF2 above 100,000 rounds, a sixth of what OWASP asks for.
 * They do have scrypt, and these are OWASP's settings for it: as strong as the
 * PBKDF2 that spcnd-ecom uses elsewhere, in 16 MB of the object's 128.
 */
const COST = { N: 2 ** 14, r: 8, p: 5 };

function derive(password: string, salt: Buffer, cost: typeof COST): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password.normalize('NFKC'),
      salt,
      32,
      { ...cost, maxmem: 64 * 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key)),
    );
  });
}

function parse(stored: string) {
  const [kind, N, r, p, salt, hash] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !hash) return null;
  return {
    cost: { N: Number(N), r: Number(r), p: Number(p) },
    salt: Buffer.from(salt, 'base64url'),
    hash: Buffer.from(hash, 'base64url'),
  };
}

/** Stored as `scrypt$<N>$<r>$<p>$<salt>$<hash>` (base64url). */
export const scryptPasswords: PasswordHasher = {
  async hash(password) {
    const salt = randomBytes(16);
    const hash = await derive(password, salt, COST);
    return [
      'scrypt',
      COST.N,
      COST.r,
      COST.p,
      salt.toString('base64url'),
      hash.toString('base64url'),
    ].join('$');
  },
  async verify(password, stored) {
    const parsed = parse(stored);
    // Accounts that came from a Node shop; above 100,000 rounds they need a password reset.
    if (!parsed)
      return pbkdf2()
        .verify(password, stored)
        .catch(() => false);
    const candidate = await derive(password, parsed.salt, parsed.cost);
    return candidate.length === parsed.hash.length && timingSafeEqual(candidate, parsed.hash);
  },
  needsRehash(stored) {
    const cost = parse(stored)?.cost;
    return !cost || cost.N < COST.N || cost.r < COST.r || cost.p < COST.p;
  },
};
