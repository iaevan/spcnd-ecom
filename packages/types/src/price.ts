import { MONEY_DECIMALS, Money } from './money.js';

/** How a shop writes its prices: its currency settings, with the sign looked up. */
export interface PriceFormat {
  /** Three letters, such as 'USD'. */
  currency: string;
  symbol: string;
  position: 'left' | 'right' | 'left_space' | 'right_space';
  decimals: number;
  decimalSeparator: string;
  thousandSeparator: string;
}

/** An amount in integer minor units, as a cart gives it, in the shop's own way. */
export function formatMinor(minor: number, format: PriceFormat): string {
  const { symbol, position, decimalSeparator, thousandSeparator } = format;
  const money = Money.fromMinor(Math.abs(minor));
  // A shop without cents still sees the ones that will be charged.
  const hidden = money.round(format.decimals).minor !== money.round(2).minor;
  const decimals = hidden ? Math.max(format.decimals, 2) : format.decimals;
  const [whole = '0', fraction] = money.toFixed(decimals).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, () => thousandSeparator);
  const number = fraction ? `${grouped}${decimalSeparator}${fraction}` : grouped;
  const space = position.endsWith('_space') ? ' ' : '';
  const price = position.startsWith('right')
    ? `${number}${space}${symbol}`
    : `${symbol}${space}${number}`;
  return minor < 0 ? `-${price}` : price;
}

/** A stored amount, such as '25.0000', in the shop's own way. Empty without one. */
export function formatPrice(value: string | null, format: PriceFormat): string {
  return value ? formatMinor(Money.fromDb(value).minor, format) : '';
}

/** The format for an order, which keeps the currency it was placed in: "12.50 EUR". */
export function inCurrency(format: PriceFormat, currency: string): PriceFormat {
  if (currency === format.currency) return format;
  return { ...format, currency, symbol: currency, position: 'right_space' };
}

const PRICE_CHANGE = /^([+-]?)(\d{1,11}(?:\.\d{1,4})?)(%?)$/;

/**
 * A stored price after a change: '15' sets it, '+2.50' and '-2.50' move it, and
 * '+10%' and '-10%' move it by a part of itself, rounded to the shop's decimals.
 * Null when there is no price to move.
 */
export function changePrice(from: string | null, change: string, decimals: number): string | null {
  const [, sign, number, percent] = PRICE_CHANGE.exec(change) ?? [];
  if (!number || (percent && !sign)) {
    throw new TypeError(`"${change}" isn't a change of price like 15, -2.50 or +10%.`);
  }
  const amount = Money.fromDecimal(number);
  if (!sign) return amount.toDbString();
  if (from === null) return null;
  const price = Money.fromDb(from);
  const step = sign === '-' ? amount.neg() : amount;
  const changed = percent ? addPercent(price, step, decimals) : price.add(step);
  if (changed.isNegative()) throw new RangeError("A price can't go below zero.");
  return changed.toDbString();
}

/** In whole numbers, and rounded once: 7.994996 is 7.99, not 8.00 by way of 7.9950. */
function addPercent(price: Money, percent: Money, decimals: number): Money {
  const hundred = BigInt(Money.fromDecimal(100).minor);
  const cent = 10n ** BigInt(MONEY_DECIMALS - Math.min(decimals, MONEY_DECIMALS));
  const whole = BigInt(price.minor) * (hundred + BigInt(percent.minor));
  const half = (hundred * cent) / 2n;
  const cents = (whole < 0n ? whole - half : whole + half) / (hundred * cent);
  return Money.fromMinor(Number(cents * cent));
}
