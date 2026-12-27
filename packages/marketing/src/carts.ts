import {
  type CalculatedLine,
  type CartService,
  type CustomerService,
  type EmailMessage,
  type ProductService,
  type SettingsService,
  SpcndError,
  nowIso,
  randomToken,
} from '@spacendigital/core';
import type { SpcndDb } from '@spacendigital/db';
import { formatMinor } from '@spacendigital/types';
import { and, desc, eq, gte, inArray, lt, or, sql } from 'drizzle-orm';
import { type Contact, lock } from './contacts.js';
import { cartEmail } from './emails.js';
import { DAY, type Letter, type Send, type Sends } from './sends.js';
import type { MarketingSettingsStore, Words } from './settings.js';
import { tables } from './tables.js';

const HOUR = 60 * 60;
/** How long a cart lives. */
const LIFE = 2 * DAY;
/** How long the link in a reminder works. */
const KEPT = 30 * DAY;

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

type LeftCart = ReturnType<typeof tables>['carts']['$inferSelect'];

/**
 * The carts of people on the list. We know whose one is from the browser in which they
 * signed up, or from the account they're signed in to. Nothing is kept about other carts.
 */
export class Carts implements Letter {
  /** Those that a link is filling right now. That's no reason for another reminder. */
  private readonly filling = new Set<string>();

  constructor(
    private readonly deps: {
      db: SpcndDb;
      /** The shop makes it after its plugins. */
      cart: () => CartService;
      products: ProductService;
      customers: CustomerService;
      settings: SettingsService;
      marketing: MarketingSettingsStore;
      sends: Sends;
    },
  ) {}

  /** Someone joined the list, with this cart in the browser where they typed their address. */
  async belongsTo(contactId: number, cartKey: string): Promise<void> {
    if (!(await this.deps.marketing.get()).cartReminders) return;
    const known = await this.newest(cartKey);
    if (known?.contactId !== contactId) await this.add(contactId, cartKey);
    if (!(await this.deps.cart().isEmpty(cartKey))) await this.touched(cartKey);
  }

  /** Someone changed what's in a cart. If we know who, the reminder waits from now on. */
  async touched(cartKey: string): Promise<void> {
    const { db, marketing, sends } = this.deps;
    const { cartReminders, cartHours } = await marketing.get();
    if (!cartReminders || this.filling.has(cartKey)) return;
    const contactId = (await this.ownerOf(cartKey)) ?? (await this.newest(cartKey))?.contactId;
    if (!contactId) return;
    await db.transaction(async (tx) => {
      const { contacts, carts } = tables(tx);
      const contact = await lock(tx, eq(contacts.id, contactId));
      if (contact?.status !== 'subscribed') return;
      const known = await this.newest(cartKey);
      // One with content had its reminder, and one from long ago never will.
      const isSame =
        known?.contactId === contactId && !known.content && known.touchedAt > ago(LIFE);
      const cartId = isSame ? known.id : await this.add(contactId, cartKey);
      await tx.drizzle.update(carts).set({ touchedAt: nowIso() }).where(eq(carts.id, cartId));
      await sends.plan({ contactId, email: `cart-${cartId}`, cartId }, cartHours * HOUR);
    });
  }

  /** A guest signed in, and the cart is now in their account. */
  async moved(from: string, to: string): Promise<void> {
    await this.deps.db.transaction(async (tx) => {
      const { carts } = tables(tx);
      await tx.drizzle.update(carts).set({ cartKey: to }).where(eq(carts.cartKey, from));
    });
    await this.touched(to);
  }

  /** The reminder was planned when they first touched the cart, but counts from the last time. */
  async wait({ cartId }: Send): Promise<number> {
    const left = await this.find(cartId);
    if (!left) return 0;
    const { cartHours } = await this.deps.marketing.get();
    return cartHours * HOUR - (Date.now() - Date.parse(left.touchedAt)) / 1000;
  }

  async write(
    contact: Contact,
    { cartId, email }: Send,
    { address, words }: { address: string; words: Words },
  ): Promise<EmailMessage | null> {
    const { db, cart, settings, marketing, sends } = this.deps;
    const left = await this.find(cartId);
    const { cartReminders } = await marketing.get();
    const second = `cart-${cartId}-again`;
    if (!left || cartReminders < (email === second ? 2 : 1)) return null;
    if ((await this.newest(left.cartKey))?.id !== left.id) return null;
    if (await this.orderedSince(contact, left)) return null;

    const { lines, state } = await cart().calculate(left.cartKey);
    const buyable = await this.buyable(lines);
    if (buyable.length === 0) return null;
    const content = {
      items: buyable.map((line) => {
        const { key, productId, variationId, variation, quantity, cartItemData, product } = line;
        const { name } = product;
        return { key, productId, variationId, variation, quantity, cartItemData, name };
      }),
      coupons: state.coupons,
    };
    const { carts } = tables(db);
    await db.drizzle.update(carts).set({ content }).where(eq(carts.id, left.id));
    if (cartReminders === 2 && email !== second) {
      // A minute more than a day, because nobody gets two in one day.
      await sends.plan({ contactId: contact.id, email: second, cartId }, DAY + 60);
    }
    const format = await settings.priceFormat();
    return cartEmail(settings, words, {
      to: contact.email,
      leaveToken: contact.token,
      address,
      cartToken: left.token,
      items: buyable.map(({ product, variation, quantity, unitPriceMinor }) => {
        const kind = Object.entries(variation).map((option) => option.join(': '));
        const name = kind.length ? `${product.name} (${kind.join(', ')})` : product.name;
        return {
          name: `${quantity} × ${name}`,
          price: formatMinor(unitPriceMinor * quantity, format),
        };
      }),
    });
  }

  /**
   * Puts what was in a cart into the one that the visitor has, at today's prices. What they
   * have already stays as it is. False when nothing of it can be bought any more. It doesn't
   * make the visitor the person who got the email, because they may have passed it on.
   */
  async bringBack(token: string, cartKey: string): Promise<boolean> {
    const { db } = this.deps;
    const cart = this.deps.cart();
    const { carts } = tables(db);
    const [left] = await db.drizzle.select().from(carts).where(eq(carts.token, token));
    if (!left?.content) return false;
    const { items, coupons } = left.content;
    const inCart = async () => {
      const { items: there } = await cart.getState(cartKey);
      return items.filter(({ key }) => there.some((line) => line.key === key));
    };
    this.filling.add(cartKey);
    try {
      const { coupons: theirs } = await cart.getState(cartKey);
      const there = await inCart();
      for (const item of items) {
        if (there.includes(item)) continue;
        const variationId = item.variationId ?? undefined;
        await ifPossible(() => cart.addToCart(cartKey, { ...item, variationId }));
      }
      // One of ours could push out theirs.
      if (theirs.length === 0) {
        for (const code of coupons) await ifPossible(() => cart.applyCoupon(cartKey, code));
      }
    } finally {
      this.filling.delete(cartKey);
    }
    return (await inCart()).length > 0;
  }

  /** Every night: what nobody came back for. */
  async forget(): Promise<void> {
    await this.deps.db.transaction(async (tx) => {
      const { carts } = tables(tx);
      await tx.drizzle.delete(carts).where(lt(carts.touchedAt, ago(KEPT)));
    });
  }

  private async add(contactId: number, cartKey: string): Promise<number> {
    const { drizzle } = this.deps.db;
    const { carts } = tables(this.deps.db);
    const token = randomToken();
    await drizzle.insert(carts).values({ contactId, cartKey, token, touchedAt: nowIso() });
    const [added] = await drizzle.select().from(carts).where(eq(carts.token, token));
    if (!added) throw new Error('The new cart could not be read back.');
    return added.id;
  }

  private async find(id = 0): Promise<LeftCart | undefined> {
    const { carts } = tables(this.deps.db);
    const [cart] = await this.deps.db.drizzle.select().from(carts).where(eq(carts.id, id));
    return cart;
  }

  private async newest(cartKey: string): Promise<LeftCart | undefined> {
    const { carts } = tables(this.deps.db);
    const [cart] = await this.deps.db.drizzle
      .select()
      .from(carts)
      .where(eq(carts.cartKey, cartKey))
      .orderBy(desc(carts.id))
      .limit(1);
    return cart;
  }

  /** Who on the list has the account that a cart belongs to. */
  private async ownerOf(cartKey: string): Promise<number | null> {
    const customer = isAccount(cartKey) && (await this.deps.customers.find(Number(cartKey)));
    if (!customer) return null;
    const { contacts } = tables(this.deps.db);
    const [contact] = await this.deps.db.drizzle
      .select({ id: contacts.id })
      .from(contacts)
      .where(
        and(eq(contacts.email, customer.email.toLowerCase()), eq(contacts.status, 'subscribed')),
      );
    return contact?.id ?? null;
  }

  /** On any device. An order that still waits for its payment doesn't count. */
  private async orderedSince({ email }: Contact, { cartKey, touchedAt }: LeftCart) {
    const { drizzle, schema } = this.deps.db;
    // Payment can come after the order, and what they did in between. Older ones needn't be read.
    const recent = new Date(Date.parse(touchedAt) - LIFE * 1000).toISOString();
    const { orders } = schema;
    const theirs = [eq(sql`lower(${orders.billingEmail})`, email)];
    if (isAccount(cartKey)) theirs.push(eq(orders.customerId, Number(cartKey)));
    const found = await drizzle
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          inArray(orders.status, ['on-hold', 'processing', 'completed', 'refunded']),
          gte(orders.dateCreated, recent),
          or(gte(orders.dateCreated, touchedAt), gte(orders.datePaid, touchedAt)),
          or(...theirs),
        ),
      )
      .limit(1);
    return found.length > 0;
  }

  private async buyable(lines: CalculatedLine[]): Promise<CalculatedLine[]> {
    const buyable: CalculatedLine[] = [];
    for (const line of lines) {
      const { stockStatus } = line.variationRow ?? line.product;
      if (stockStatus === 'outofstock') continue;
      if (await this.deps.products.isPurchasable(line.product)) buyable.push(line);
    }
    return buyable;
  }
}

/** A guest's cart has a key that starts with a letter. */
const isAccount = (cartKey: string) => /^\d+$/.test(cartKey);

/** Something sold out, or a code that is used up, is no reason to leave out the rest. */
async function ifPossible(work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    if (!(error instanceof SpcndError)) throw error;
  }
}
