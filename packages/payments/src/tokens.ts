import { NotFoundError, SpcndError, nowIso } from '@spacendigital/core';
import type { Schema, SpcndDb } from '@spacendigital/db';
import { and, asc, eq } from 'drizzle-orm';

export type PaymentToken = Schema['paymentTokens']['$inferSelect'];

/** What the storefront may see of a saved method (never the gateway token). */
export interface PublicPaymentToken {
  id: number;
  gateway: string;
  type: string;
  last4: string | null;
  expiry: string | null;
  cardType: string | null;
  isDefault: boolean;
}

export function toPublicToken(token: PaymentToken): PublicPaymentToken {
  return {
    id: token.id,
    gateway: token.gateway,
    type: token.type,
    last4: token.last4,
    expiry: token.expiry,
    cardType: token.cardType,
    isDefault: token.isDefault,
  };
}

/**
 * Saved payment methods (WC_Payment_Tokens over `payment_tokens`): list, add,
 * set default, delete. Every read/write is scoped to the owning customer.
 */
export class PaymentTokenService {
  constructor(private readonly db: SpcndDb) {}

  async list(userId: number, gateway?: string): Promise<PaymentToken[]> {
    const s = this.db.schema;
    const where = gateway
      ? and(eq(s.paymentTokens.userId, userId), eq(s.paymentTokens.gateway, gateway))
      : eq(s.paymentTokens.userId, userId);
    return this.db.drizzle
      .select()
      .from(s.paymentTokens)
      .where(where)
      .orderBy(asc(s.paymentTokens.id));
  }

  /** Owner-checked fetch; a token belonging to someone else is "not found". */
  async getForUser(id: number, userId: number): Promise<PaymentToken> {
    const s = this.db.schema;
    const rows = await this.db.drizzle
      .select()
      .from(s.paymentTokens)
      .where(and(eq(s.paymentTokens.id, id), eq(s.paymentTokens.userId, userId)));
    const row = rows[0];
    if (!row) throw new NotFoundError('Payment method', id);
    return row;
  }

  async add(input: {
    userId: number;
    gateway: string;
    token: string;
    type?: string;
    last4?: string | null;
    expiry?: string | null;
    cardType?: string | null;
    isDefault?: boolean;
  }): Promise<PaymentToken> {
    const s = this.db.schema;
    if (!input.token) throw new SpcndError('Missing gateway token', 'invalid_payment_token', 400);
    const existing = await this.list(input.userId, input.gateway);
    const duplicate = existing.find((t) => t.token === input.token);
    if (duplicate) return duplicate;
    const makeDefault = input.isDefault ?? existing.length === 0;
    return this.db.transaction(async (tx) => {
      if (makeDefault) {
        await tx.drizzle
          .update(s.paymentTokens)
          .set({ isDefault: false })
          .where(eq(s.paymentTokens.userId, input.userId));
      }
      await tx.drizzle.insert(s.paymentTokens).values({
        userId: input.userId,
        gateway: input.gateway,
        token: input.token,
        type: input.type ?? 'CC',
        last4: input.last4 ?? null,
        expiry: input.expiry ?? null,
        cardType: input.cardType ?? null,
        isDefault: makeDefault,
        dateCreated: nowIso(),
      });
      const rows = await tx.drizzle
        .select()
        .from(s.paymentTokens)
        .where(
          and(eq(s.paymentTokens.userId, input.userId), eq(s.paymentTokens.token, input.token)),
        );
      const row = rows[0];
      if (!row) throw new SpcndError('Saving payment method failed', 'payment_token_failed', 500);
      return row;
    });
  }

  async setDefault(id: number, userId: number): Promise<void> {
    const s = this.db.schema;
    await this.getForUser(id, userId);
    await this.db.transaction(async (tx) => {
      await tx.drizzle
        .update(s.paymentTokens)
        .set({ isDefault: false })
        .where(eq(s.paymentTokens.userId, userId));
      await tx.drizzle
        .update(s.paymentTokens)
        .set({ isDefault: true })
        .where(eq(s.paymentTokens.id, id));
    });
  }

  async delete(id: number, userId: number): Promise<void> {
    const s = this.db.schema;
    const token = await this.getForUser(id, userId);
    await this.db.drizzle.delete(s.paymentTokens).where(eq(s.paymentTokens.id, id));
    if (token.isDefault) {
      const rest = await this.list(userId);
      if (rest[0]) await this.setDefault(rest[0].id, userId);
    }
  }
}
