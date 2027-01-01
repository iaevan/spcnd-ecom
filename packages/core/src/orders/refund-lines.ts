import { Money } from '@spacendigital/types';
import type { OrderItem, OrderRefund } from '../entities.js';
import { SpcndError } from '../errors.js';

/** What to give back of one line of an order: an item, a fee or the shipping. */
export interface RefundLineInput {
  orderItemId: number;
  /** How many of an item. Without `totalMinor`, their share of what was paid is worked out. */
  quantity?: number;
  /** Without tax. */
  totalMinor?: number;
  taxMinor?: number;
}

export interface RefundLine {
  orderItemId: number;
  quantity: number;
  totalMinor: number;
  taxMinor: number;
  /** Whether the items went back on the shelf. */
  restocked: boolean;
}

export type RefundedAmounts = Pick<RefundLine, 'quantity' | 'totalMinor' | 'taxMinor'>;

const REFUNDABLE: readonly OrderItem['type'][] = ['line_item', 'fee', 'shipping'];
const minor = (amount: string | null) => Money.fromDb(amount).minor;
const refuse = (what: string) => new SpcndError(what, 'invalid_refund_line');

export function linesOf(refund: OrderRefund): RefundLine[] {
  return refund.lineItems as RefundLine[];
}

/** What was given back of each line so far, by the line's id. */
export function refundedByLine(refunds: OrderRefund[]): Map<number, RefundedAmounts> {
  const sums = new Map<number, RefundedAmounts>();
  for (const line of refunds.flatMap(linesOf)) {
    const sum = sums.get(line.orderItemId) ?? { quantity: 0, totalMinor: 0, taxMinor: 0 };
    sums.set(line.orderItemId, {
      quantity: sum.quantity + line.quantity,
      totalMinor: sum.totalMinor + line.totalMinor,
      taxMinor: sum.taxMinor + (line.taxMinor ?? 0),
    });
  }
  return sums;
}

/** Works out each line, and throws when one asks for more than is left of it. */
export function planLines(
  items: OrderItem[],
  refunds: OrderRefund[],
  wanted: RefundLineInput[],
  { decimals, restock }: { decimals: number; restock: boolean },
): { lines: RefundLine[]; shippingMinor: number; nothingLeft: boolean } {
  const refunded = refundedByLine(refunds);
  const left = new Map(
    items
      .filter((item) => REFUNDABLE.includes(item.type))
      .map((item) => {
        const gone = refunded.get(item.id);
        const amounts = {
          quantity: (item.quantity ?? 0) - (gone?.quantity ?? 0),
          totalMinor: minor(item.total) - (gone?.totalMinor ?? 0),
          taxMinor: minor(item.totalTax) - (gone?.taxMinor ?? 0),
        };
        return [item.id, { item, ...amounts }];
      }),
  );
  const unit = 10 ** Math.max(0, 4 - decimals);
  /** `part` of `whole` parts of an amount, in full cents. All the parts are all of the amount. */
  const share = (amount: number, part: number, whole: number) => {
    if (part === whole) return amount;
    return Math.min(amount, Math.round((amount * part) / whole / unit) * unit);
  };
  const within = (amount: number, most: number, what: string) => {
    if (Number.isInteger(amount) && amount >= 0 && amount <= most) return;
    throw refuse(
      `From 0 to ${Money.fromMinor(most).toFixed(decimals)} can still be refunded for ${what}.`,
    );
  };

  let shippingMinor = 0;
  const lines = wanted.map((want) => {
    const rest = left.get(want.orderItemId);
    if (!rest) throw refuse(`There is no line ${want.orderItemId} to refund on this order.`);
    const { item } = rest;
    const sold = item.type === 'line_item';
    const quantity = sold ? (want.quantity ?? 0) : 0;
    if (!Number.isInteger(quantity) || quantity < 0) {
      throw refuse(`The quantity of "${item.name}" has to be a whole number.`);
    }
    if (sold && quantity === 0 && want.totalMinor === undefined) {
      throw refuse(`Say how many of "${item.name}" to refund, or how much.`);
    }
    if (quantity > rest.quantity) {
      throw refuse(`Only ${rest.quantity} of "${item.name}" can still be refunded.`);
    }
    const totalMinor =
      want.totalMinor ?? (sold ? share(rest.totalMinor, quantity, rest.quantity) : rest.totalMinor);
    const taxMinor = want.taxMinor ?? share(rest.taxMinor, totalMinor, rest.totalMinor);
    within(totalMinor, rest.totalMinor, `"${item.name}"`);
    within(taxMinor, rest.taxMinor, `the tax of "${item.name}"`);
    if (item.type === 'shipping') shippingMinor += totalMinor;
    // A second entry for the same line gets what this one leaves.
    rest.quantity -= quantity;
    rest.totalMinor -= totalMinor;
    rest.taxMinor -= taxMinor;
    return {
      orderItemId: item.id,
      quantity,
      totalMinor,
      taxMinor,
      restocked: restock && quantity > 0,
    };
  });
  const nothingLeft = [...left.values()].every((rest) => rest.totalMinor + rest.taxMinor === 0);
  return { lines, shippingMinor, nothingLeft };
}
