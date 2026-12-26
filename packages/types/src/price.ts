import { Money } from './money.js';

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
