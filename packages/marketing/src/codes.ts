import {
  type CouponService,
  type SettingsService,
  nowIso,
  randomString,
} from '@spacendigital/core';
import type { SpcndDb } from '@spacendigital/db';
import { Money, formatMinor } from '@spacendigital/types';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { Words } from './settings.js';
import { type Offer, tables } from './tables.js';

/** Without those that look alike: 0 and O, 1, I and L. */
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** A code that works, and what goes with it. */
export interface Code {
  id: number;
  code: string;
  expires: string | null;
  minimumAmount: string | null;
}

/** Discount codes that work once. Each is a coupon, so checkout needs nothing new. */
export class Codes {
  constructor(
    private readonly deps: { db: SpcndDb; settings: SettingsService; coupons: CouponService },
  ) {}

  /**
   * The code of a person on the list. They get one for joining, and later the same one, as
   * long as it works. Whoever leaves and comes back gets no second one. The caller has
   * locked their contact, so that two requests can't both make one.
   */
  async codeOf(contactId: number, displayId: number | null): Promise<Code | null> {
    const { db, coupons } = this.deps;
    const { codes } = tables(db);
    const [given] = await db.drizzle
      .select()
      .from(codes)
      .where(eq(codes.contactId, contactId))
      .orderBy(desc(codes.id))
      .limit(1);
    if (!given) return displayId === null ? null : this.make(displayId, contactId);
    const coupon = await coupons.findByCode(given.code);
    if (!coupon || coupon.usageCount > 0) return null;
    if (coupon.dateExpires && coupon.dateExpires < nowIso()) return null;
    const { dateExpires: expires, minimumAmount } = coupon;
    return { id: given.id, code: given.code, expires, minimumAmount };
  }

  /** A new code from what a display offers now. Null when it offers nothing. */
  async make(displayId: number, contactId: number | null = null): Promise<Code | null> {
    const { db, settings, coupons } = this.deps;
    if (!(await settings.getBool('enable_coupons'))) return null;
    return db.transaction(async (tx) => {
      const { displays, codes } = tables(tx);
      const [display] = await tx.drizzle.select().from(displays).where(eq(displays.id, displayId));
      if (!display?.offer) return null;
      const { offer, name } = display;
      const code = [offer.prefix, randomString(10, LETTERS)].filter(Boolean).join('-');
      const expires = endOf(offer);
      const coupon = await coupons.create({
        code,
        description: name,
        discountType: offer.type,
        amount: offer.amount,
        freeShipping: offer.freeShipping,
        minimumAmount: offer.minimumAmount,
        excludeSaleItems: offer.excludeSaleItems,
        individualUse: !offer.combines,
        usageLimit: 1,
        dateExpires: expires,
      });
      const { id: couponId } = coupon;
      await tx.drizzle
        .insert(codes)
        .values({ contactId, displayId, couponId, code, createdAt: nowIso() });
      const [made] = await tx.drizzle.select().from(codes).where(eq(codes.couponId, couponId));
      return { id: made?.id ?? 0, code, expires, minimumAmount: offer.minimumAmount };
    });
  }

  /** Says whose a code is that was made before anyone knew. */
  async assign(id: number, contactId: number): Promise<void> {
    const { drizzle } = this.deps.db;
    const { codes } = tables(this.deps.db);
    await drizzle
      .update(codes)
      .set({ contactId })
      .where(and(eq(codes.id, id), isNull(codes.contactId)));
  }

  /** The small print: how often, until when, from which amount. */
  async conditions({ expires, minimumAmount }: Code, words: Words): Promise<string> {
    const sentences = [words.codeOnce];
    if (expires) {
      // It works for half a day longer, so that the day has ended for everyone.
      const day = new Date(Date.parse(expires) - 12 * HOUR - 1);
      const date = new Intl.DateTimeFormat(words.language, { dateStyle: 'long', timeZone: 'UTC' });
      sentences[0] = words.codeUntil.replaceAll('{date}', () => date.format(day));
    }
    const least = Money.fromDb(minimumAmount).minor;
    if (least > 0) {
      const amount = formatMinor(least, await this.deps.settings.priceFormat());
      sentences.push(words.codeMinimum.replaceAll('{amount}', () => amount));
    }
    return sentences.join(' ');
  }
}

/** When the last day is over everywhere on earth. */
function endOf({ daysValid }: Offer): string | null {
  if (daysValid === null) return null;
  const lastDay = Math.floor((Date.now() + daysValid * DAY) / DAY) * DAY;
  return new Date(lastDay + DAY + 12 * HOUR).toISOString();
}
