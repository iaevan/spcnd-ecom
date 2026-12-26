import { NotFoundError, SpcndError, nowIso } from '@spacendigital/core';
import type { SpcndDb } from '@spacendigital/db';
import { Money } from '@spacendigital/types';
import { type SQL, and, desc, eq, inArray, sql } from 'drizzle-orm';
import { type Offer, tables } from './tables.js';

/** What the shop shows to get people on the list, with what its codes sold. */
export interface Display {
  id: number;
  name: string;
  offer: Offer | null;
  createdAt: string;
  changedAt: string;
  /** Codes given out. */
  codes: number;
  /** Orders in which one of them was used, and what those came to after refunds. */
  orders: number;
  sales: string;
}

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

  async create(input: unknown): Promise<Display> {
    const { name, offer = null } = readDisplay(input);
    if (name === undefined) throw wrong('A display needs a name.');
    const now = nowIso();
    const id = await this.db.transaction(async (tx) => {
      const { displays } = tables(tx);
      await tx.drizzle.insert(displays).values({ name, offer, createdAt: now, changedAt: now });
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
    await this.get(id);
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

function readDisplay(input: unknown): { name?: string; offer?: Offer | null } {
  const { name, offer } = readObject(input, 'A display', ['name', 'offer']);
  const changes: { name?: string; offer?: Offer | null } = {};
  if (name !== undefined) {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 50) {
      throw wrong('The name of a display has 1 to 50 letters.');
    }
    changes.name = name.trim();
  }
  if (offer !== undefined) changes.offer = offer === null ? null : readOffer(offer);
  return changes;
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
