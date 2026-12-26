import { NotFoundError, SpcndError, nowIso } from '@spacendigital/core';
import type { SpcndDb } from '@spacendigital/db';
import { Money } from '@spacendigital/types';
import { type SQL, and, desc, eq, inArray, sql } from 'drizzle-orm';
import { isHex } from './html.js';
import { isPages } from './settings.js';
import { type DisplayWords, type Kind, type Offer, type Rules, tables } from './tables.js';

/** What the shop shows to get people on the list, with what its codes sold. */
export interface Display {
  id: number;
  name: string;
  kind: Kind;
  /** Which place in the shop's pages it's for. */
  place: string;
  live: boolean;
  startsAt: string | null;
  endsAt: string | null;
  words: DisplayWords | null;
  link: string | null;
  color: string | null;
  rules: Rules | null;
  offer: Offer | null;
  createdAt: string;
  changedAt: string;
  /** Codes given out. */
  codes: number;
  /** Orders in which one of them was used, and what those came to after refunds. */
  orders: number;
  sales: string;
}

type Row = Omit<Display, 'codes' | 'orders' | 'sales'>;
type Fields = Omit<Row, 'id' | 'createdAt' | 'changedAt'>;

const NEW: Omit<Fields, 'name'> = {
  kind: 'form',
  place: 'footer',
  live: false,
  startsAt: null,
  endsAt: null,
  words: null,
  link: null,
  color: null,
  rules: null,
  offer: null,
};

/** Someone may still have a page open that shows what ended a moment ago. */
const GRACE = 24 * 60 * 60 * 1000;

/** The orders that the shop's reports count as sales. */
const SOLD = ['processing', 'completed', 'on-hold'] as const;

/** The bars, forms and pop-ups of a shop. */
export class Displays {
  constructor(private readonly db: SpcndDb) {}

  async list(): Promise<Display[]> {
    return this.read();
  }

  async get(id: number): Promise<Display> {
    const display = await this.find(id);
    if (!display) throw new NotFoundError('Display', id);
    return display;
  }

  async find(id: number): Promise<Display | undefined> {
    return (await this.read(eq(tables(this.db).displays.id, id)))[0];
  }

  /** What shoppers see now, the newest first. */
  async shown(): Promise<Row[]> {
    const { displays } = tables(this.db);
    const rows = await this.db.drizzle
      .select()
      .from(displays)
      .where(eq(displays.live, true))
      .orderBy(desc(displays.id));
    return rows.filter((row) => isOn(row, 0));
  }

  /** The display that a sign-up came from, unless it's one that nobody can have seen. */
  async seen(id: number): Promise<Row | undefined> {
    const { displays } = tables(this.db);
    const [row] = await this.db.drizzle.select().from(displays).where(eq(displays.id, id));
    return row && isOn(row, GRACE) ? row : undefined;
  }

  async create(input: unknown): Promise<Display> {
    const { name, ...fields } = readDisplay(input);
    if (name === undefined) throw wrong('A display needs a name.');
    const now = nowIso();
    const values = { ...NEW, ...fields, name, createdAt: now, changedAt: now };
    checkWhole(values);
    const id = await this.db.transaction(async (tx) => {
      const { displays } = tables(tx);
      await tx.drizzle.insert(displays).values(values);
      const [made] = await tx.drizzle
        .select({ id: displays.id })
        .from(displays)
        .where(and(eq(displays.name, name), eq(displays.createdAt, now)))
        .orderBy(desc(displays.id))
        .limit(1);
      return made?.id ?? 0;
    });
    return this.get(id);
  }

  /** Changes what is given and leaves the rest. */
  async update(id: number, input: unknown): Promise<Display> {
    const changes = readDisplay(input);
    checkWhole({ ...(await this.get(id)), ...changes });
    const { displays } = tables(this.db);
    await this.db.drizzle
      .update(displays)
      .set({ ...changes, changedAt: nowIso() })
      .where(eq(displays.id, id));
    return this.get(id);
  }

  /** The codes it gave out keep working. */
  async delete(id: number): Promise<void> {
    await this.get(id);
    const { displays } = tables(this.db);
    await this.db.drizzle.delete(displays).where(eq(displays.id, id));
  }

  private async read(where?: SQL): Promise<Display[]> {
    const { drizzle } = this.db;
    const { displays, codes } = tables(this.db);
    const rows = await drizzle.select().from(displays).where(where).orderBy(desc(displays.id));
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const given = await drizzle
      .select({ displayId: codes.displayId, count: sql<number>`count(*)` })
      .from(codes)
      .where(inArray(codes.displayId, ids))
      .groupBy(codes.displayId);
    const sold = await this.sold(ids);
    return rows.map((row) => ({
      ...row,
      codes: Number(given.find(({ displayId }) => displayId === row.id)?.count ?? 0),
      ...(sold.get(row.id) ?? { orders: 0, sales: Money.ZERO.toDbString() }),
    }));
  }

  /** What was bought with the codes of each display. */
  private async sold(ids: number[]): Promise<Map<number, { orders: number; sales: string }>> {
    const { drizzle, schema: s } = this.db;
    const { codes } = tables(this.db);
    // An order with two codes of the same display counts once.
    const used = drizzle
      .selectDistinct({ displayId: codes.displayId, orderId: s.couponUsage.orderId })
      .from(codes)
      .innerJoin(s.couponUsage, eq(s.couponUsage.couponId, codes.couponId))
      .where(inArray(codes.displayId, ids))
      .as('used');
    const orders = await drizzle
      .select({
        displayId: used.displayId,
        count: sql<number>`count(*)`,
        // Read back like a price: SQLite keeps those as whole numbers.
        total: sql<string>`sum(${s.orders.total})`.mapWith(s.orders.total),
      })
      .from(used)
      .innerJoin(s.orders, eq(s.orders.id, used.orderId))
      .where(inArray(s.orders.status, [...SOLD]))
      .groupBy(used.displayId);
    const refunds = await drizzle
      .select({
        displayId: used.displayId,
        total: sql<string>`sum(${s.orderRefunds.amount})`.mapWith(s.orderRefunds.amount),
      })
      .from(used)
      .innerJoin(s.orders, eq(s.orders.id, used.orderId))
      .innerJoin(s.orderRefunds, eq(s.orderRefunds.orderId, s.orders.id))
      .where(inArray(s.orders.status, [...SOLD]))
      .groupBy(used.displayId);
    return new Map(
      orders.map(({ displayId, count, total }) => {
        const back = refunds.find((refund) => refund.displayId === displayId)?.total ?? '0';
        const sales = Money.fromDb(total).sub(Money.fromDb(back)).toDbString();
        return [displayId, { orders: Number(count), sales }];
      }),
    );
  }
}

const wrong = (message: string) => new SpcndError(message, 'invalid_display', 400);

function readObject<T extends string>(input: unknown, what: string, keys: readonly T[]) {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw wrong(`${what} is an object.`);
  }
  for (const key of Object.keys(input)) {
    if (!(keys as readonly string[]).includes(key)) throw wrong(`${what} has no "${key}".`);
  }
  return input as Partial<Record<T, unknown>>;
}

const FIELDS = [
  'name',
  'kind',
  'place',
  'live',
  'startsAt',
  'endsAt',
  'words',
  'link',
  'color',
  'rules',
  'offer',
] as const;

const KINDS: readonly unknown[] = ['form', 'bar', 'popup'] satisfies Kind[];

/** Only what is there, so that a change leaves the rest as it was. */
function readDisplay(input: unknown): Partial<Fields> {
  const given = readObject(input, 'A display', FIELDS);
  const fields: Partial<Fields> = {};
  if (given.name !== undefined) {
    fields.name = readText(given.name, 'The name of a display', 50);
    if (!fields.name) throw wrong('A display needs a name.');
  }
  if (given.kind !== undefined) {
    if (!KINDS.includes(given.kind)) throw wrong(`The kind of a display is ${KINDS.join(', ')}.`);
    fields.kind = given.kind as Kind;
  }
  if (given.place !== undefined) {
    if (typeof given.place !== 'string' || !/^[a-z0-9-]{1,50}$/.test(given.place)) {
      throw wrong('A place is a word like "footer", with a-z, 0-9 and hyphens.');
    }
    fields.place = given.place;
  }
  if (given.live !== undefined) {
    if (typeof given.live !== 'boolean') throw wrong('live is true or false.');
    fields.live = given.live;
  }
  if (given.startsAt !== undefined) fields.startsAt = readMoment(given.startsAt, 'startsAt');
  if (given.endsAt !== undefined) fields.endsAt = readMoment(given.endsAt, 'endsAt');
  if (given.words !== undefined) {
    const words = readObject(given.words ?? {}, 'words', ['title', 'text', 'button', 'promise']);
    fields.words = Object.fromEntries(
      Object.entries(words).map(([key, text]) => [key, readText(text, `"${key}"`, 1000)]),
    );
  }
  if (given.link !== undefined) {
    const link = given.link === null ? '' : readText(given.link, 'link', 500);
    // Nothing that runs, like `javascript:`.
    if (link && !/^(\/|#|https?:\/\/|mailto:|tel:)/i.test(link)) {
      throw wrong('A link starts with / or https://.');
    }
    fields.link = link || null;
  }
  if (given.color !== undefined) {
    if (given.color !== null && !(typeof given.color === 'string' && isHex(given.color))) {
      throw wrong('A color is one like "#720eec".');
    }
    fields.color = given.color;
  }
  if (given.rules !== undefined)
    fields.rules = given.rules === null ? null : readRules(given.rules);
  if (given.offer !== undefined)
    fields.offer = given.offer === null ? null : readOffer(given.offer);
  return fields;
}

function readRules(input: unknown): Rules {
  const keys = ['only', 'never', 'device', 'page', 'wait', 'leaving'] as const;
  const { only, never, device, page, wait, leaving } = readObject(input, 'rules', keys);
  const rules: Rules = {};
  for (const [key, pages] of Object.entries({ only, never })) {
    if (pages === undefined) continue;
    if (!isPages(pages)) {
      throw wrong(`"${key}" is a list of at most 50 pages like "/shop" or "/blog/*".`);
    }
    rules[key as 'only' | 'never'] = pages;
  }
  if (device !== undefined) {
    if (device !== 'phone' && device !== 'computer') {
      throw wrong('device is "phone" or "computer". Leave it out for both.');
    }
    rules.device = device;
  }
  if (page !== undefined) {
    if (page !== 1 && page !== 2 && page !== 3) throw wrong('page is 1, 2 or 3.');
    rules.page = page;
  }
  if (wait !== undefined) {
    if (!Number.isInteger(wait) || !within(wait, 0, 600)) {
      throw wrong('wait is a whole number of seconds, 600 at most.');
    }
    rules.wait = Number(wait);
  }
  if (leaving !== undefined) {
    if (typeof leaving !== 'boolean') throw wrong('leaving is true or false.');
    rules.leaving = leaving;
  }
  return rules;
}

function readText(value: unknown, what: string, most: number): string {
  const text = typeof value === 'string' ? value.trim() : null;
  if (text === null || text.length > most) throw wrong(`${what} has at most ${most} letters.`);
  return text;
}

function readMoment(value: unknown, name: string): string | null {
  if (value === null) return null;
  const isMoment = typeof value === 'string' && /^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:\d\d)$/.test(value);
  const time = isMoment ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(time)) throw wrong(`${name} is a moment like "2026-12-31T23:59:00Z", or null.`);
  return new Date(time).toISOString();
}

/** What only shows once everything is there. */
function checkWhole({ kind, words, link, startsAt, endsAt }: Omit<Fields, 'name'>) {
  if (startsAt && endsAt && endsAt <= startsAt) throw wrong('A display ends after it starts.');
  if (kind === 'bar' && !words?.text) throw wrong('A bar needs a text.');
  if (kind === 'popup') {
    // It's how a screen reader names it.
    if (words?.title === '') throw wrong('A pop-up needs a title.');
    // The usual words are for the form.
    if (link && !(words?.title && words.button)) {
      throw wrong('A pop-up with a link needs a title and a button.');
    }
  }
}

function isOn({ live, startsAt, endsAt }: Row, grace: number): boolean {
  const now = Date.now();
  if (!live || (startsAt && Date.parse(startsAt) > now)) return false;
  return !endsAt || Date.parse(endsAt) + grace > now;
}

const OFFER_KEYS = [
  'type',
  'amount',
  'freeShipping',
  'minimumAmount',
  'daysValid',
  'excludeSaleItems',
  'combines',
  'prefix',
] as const;

function readOffer(input: unknown): Offer {
  const offer = readObject(input, 'An offer', OFFER_KEYS);
  const { type, daysValid = null, prefix = '' } = offer;
  const yesOrNo = (key: 'freeShipping' | 'excludeSaleItems' | 'combines') => {
    const value = offer[key] ?? false;
    if (typeof value !== 'boolean') throw wrong(`${key} is true or false.`);
    return value;
  };
  const freeShipping = yesOrNo('freeShipping');
  if (type !== 'percent' && type !== 'fixed_cart') {
    throw wrong('The type of an offer is "percent" or "fixed_cart".');
  }
  const amount = readAmount(offer.amount ?? 0, 'amount');
  if (amount.minor === 0 && !freeShipping) throw wrong('An offer has to give something.');
  if (type === 'percent' && amount.minor > Money.fromDecimal(100).minor) {
    throw wrong('An offer gives 100 percent at most.');
  }
  if (daysValid !== null && !(Number.isInteger(daysValid) && within(daysValid, 1, 3650))) {
    throw wrong('daysValid is a whole number from 1 to 3650, or null for ever.');
  }
  if (typeof prefix !== 'string' || !/^[a-z0-9]{0,15}$/i.test(prefix)) {
    throw wrong('What a code starts with has at most 15 letters from A to Z, or numbers.');
  }
  const { minimumAmount = null } = offer;
  return {
    type,
    amount: amount.toDbString(),
    freeShipping,
    minimumAmount:
      minimumAmount === null ? null : readAmount(minimumAmount, 'minimumAmount').toDbString(),
    daysValid: daysValid as number | null,
    excludeSaleItems: yesOrNo('excludeSaleItems'),
    combines: yesOrNo('combines'),
    prefix: prefix.toUpperCase(),
  };
}

const within = (value: unknown, least: number, most: number) =>
  Number(value) >= least && Number(value) <= most;

function readAmount(value: unknown, name: string): Money {
  const isText = typeof value === 'string' || typeof value === 'number';
  if (!isText || !/^\d{1,9}(\.\d{1,4})?$/.test(String(value))) {
    throw wrong(`${name} is an amount like 10 or "12.50".`);
  }
  return Money.fromDecimal(value);
}
