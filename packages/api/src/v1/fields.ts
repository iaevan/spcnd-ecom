import { InvalidFieldError, SpcndError } from '@spacendigital/core';
import type { Context } from 'hono';

/**
 * Reads a request body field by field: what isn't listed is refused, and an
 * error names the field, so that a form can show it in the right place.
 */

/** Turns what was sent into what is saved, or throws an InvalidFieldError. */
export type Reader = (value: unknown, field: string) => unknown;
export type Rules = Record<string, Reader>;

const refuse = (field: string, what: string) => new InvalidFieldError(field, `"${field}" ${what}`);
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** For fields that come with a product but can't be set. Sending them back does nothing. */
export const readOnly: Reader = () => undefined;

export async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  const body: unknown = await c.req.json();
  if (!isObject(body)) throw new SpcndError('The body has to be a JSON object.', 'invalid_json');
  return body;
}

export function readFields(body: Record<string, unknown>, rules: Rules): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(body)) {
    const read = Object.hasOwn(rules, field) ? rules[field] : undefined;
    if (!read) throw refuse(field, "isn't a field you can set here.");
    const clean = value === undefined ? undefined : read(value, field);
    if (clean !== undefined) out[field] = clean;
  }
  return out;
}

/** Words, up to a length. */
export const text =
  (max = 100_000): Reader =>
  (value, field) => {
    if (typeof value !== 'string') throw refuse(field, 'has to be text.');
    if (value.length > max) throw refuse(field, `can have ${max} characters at most.`);
    return value;
  };

/** Words that can't be left empty. */
export const name =
  (max: number): Reader =>
  (value, field) => {
    const clean = String(text(max)(value, field)).trim();
    if (!clean) throw refuse(field, "can't be empty.");
    return clean;
  };

/** `null` or nothing between the quotes means there is none. */
export const optional =
  (read: Reader): Reader =>
  (value, field) =>
    value === null || (typeof value === 'string' && value.trim() === '')
      ? null
      : read(typeof value === 'string' ? value.trim() : value, field);

export const flag: Reader = (value, field) => {
  if (typeof value !== 'boolean') throw refuse(field, 'has to be true or false.');
  return value;
};

export const oneOf =
  (allowed: readonly string[]): Reader =>
  (value, field) => {
    if (typeof value === 'string' && allowed.includes(value)) return value;
    throw refuse(field, `has to be one of ${allowed.join(', ')}.`);
  };

/** A price as a decimal string. The shop's currency is a setting, never part of it. */
export const price: Reader = (value, field) => {
  const amount = typeof value === 'number' ? String(value) : value;
  if (typeof amount === 'string' && /^\d{1,11}(\.\d{1,4})?$/.test(amount)) return amount;
  throw refuse(field, 'has to be a number like 19.99.');
};

export const number =
  ({ min = -999_999_999, max = 999_999_999, whole = false } = {}): Reader =>
  (value, field) => {
    const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    const fits = typeof n === 'number' && n >= min && n <= max && (!whole || Number.isInteger(n));
    if (!fits) {
      const kind = whole ? 'a whole number' : 'a number';
      throw refuse(field, `has to be ${kind}${min > -999_999_999 ? ` from ${min} up` : ''}.`);
    }
    return n;
  };

export const id: Reader = number({ min: 1, max: Number.MAX_SAFE_INTEGER, whole: true });

export const date: Reader = (value, field) => {
  const at = typeof value === 'string' ? new Date(value) : null;
  if (!at || Number.isNaN(at.getTime())) {
    throw refuse(field, 'has to be a date like 2027-01-31T09:00:00Z.');
  }
  return at.toISOString();
};

export const link: Reader = (value, field) => {
  const address = String(text(500)(value, field));
  if (URL.canParse(address) && /^https?:$/.test(new URL(address).protocol)) return address;
  throw refuse(field, 'has to be a web address that starts with https:// or http://.');
};

export const list =
  (read: Reader, max = 1000): Reader =>
  (value, field) => {
    if (!Array.isArray(value)) throw refuse(field, 'has to be a list.');
    if (value.length > max) throw refuse(field, `can have ${max} entries at most.`);
    return value.map((entry) => read(entry, field));
  };

/** The ones to do something to: from 1 to 100 of them. */
export const someIds: Reader = (value, field) => {
  const ids = list(id, 100)(value ?? [], field) as number[];
  if (ids.length === 0) throw refuse(field, 'has to name at least one.');
  return ids;
};

/** An entry in a list, or a query. Fields that aren't listed are left out. */
export const entry =
  (rules: Rules): Reader =>
  (value, field) => {
    if (!isObject(value)) throw refuse(field, "has an entry that can't be read.");
    const known = Object.entries(value).filter(([key]) => Object.hasOwn(rules, key));
    return readFields(Object.fromEntries(known), rules);
  };

/** Option names with the value chosen for each. */
export const valuesByName: Reader = (value, field) => {
  if (!isObject(value) || Object.values(value).some((v) => typeof v !== 'string')) {
    throw refuse(field, 'has to give each option a value.');
  }
  return value;
};
