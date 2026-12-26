import { describe, expect, it } from 'vitest';
import { type PriceFormat, formatMinor, formatPrice, inCurrency } from '../src/price.js';

const DOLLAR: PriceFormat = {
  currency: 'USD',
  symbol: '$',
  position: 'left',
  decimals: 2,
  decimalSeparator: '.',
  thousandSeparator: ',',
};
const EURO: PriceFormat = {
  ...DOLLAR,
  currency: 'EUR',
  symbol: '€',
  position: 'right_space',
  decimalSeparator: ',',
  thousandSeparator: '.',
};

describe('writing prices', () => {
  it.each([
    ['5.0000', '$5.00', '5,00 €'],
    ['1234567.8900', '$1,234,567.89', '1.234.567,89 €'],
    ['999.9950', '$1,000.00', '1.000,00 €'],
    ['-12.5000', '-$12.50', '-12,50 €'],
    ['0.0000', '$0.00', '0,00 €'],
    ['', '', ''],
    [null, '', ''],
  ])('writes %s as %s and as %s', (value, dollar, euro) => {
    expect(formatPrice(value, DOLLAR)).toBe(dollar);
    expect(formatPrice(value, EURO)).toBe(euro);
  });

  it('puts the sign where the shop wants it', () => {
    const at = (position: PriceFormat['position']) =>
      formatMinor(50_000, { ...DOLLAR, symbol: 'kr', position });
    expect(at('left')).toBe('kr5.00');
    expect(at('left_space')).toBe('kr 5.00');
    expect(at('right')).toBe('5.00kr');
    expect(at('right_space')).toBe('5.00 kr');
  });

  it('leaves out cents only when there are none', () => {
    const taka = { ...DOLLAR, symbol: '৳', decimals: 0 };
    expect(formatPrice('1250.0000', taka)).toBe('৳1,250');
    expect(formatPrice('1250.5000', taka)).toBe('৳1,250.50');
    const dinar = { ...DOLLAR, symbol: 'KD', decimals: 3 };
    expect(formatPrice('1.1250', dinar)).toBe('KD1.125');
  });

  it('says which currency an older order was in', () => {
    expect(inCurrency(EURO, 'EUR')).toBe(EURO);
    expect(formatPrice('12.5000', inCurrency(EURO, 'USD'))).toBe('12,50 USD');
  });
});
