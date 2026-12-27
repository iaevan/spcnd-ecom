import { describe, expect, it } from 'vitest';
import { changePrice } from '../src/index.js';

describe('changePrice', () => {
  it.each([
    // [from, change, decimals, expected]
    ['20.0000', '+10%', 2, '22.0000'],
    ['20.0000', '-10%', 2, '18.0000'],
    ['9.9900', '-20%', 2, '7.9900'], // 7.992
    ['9.9900', '+12.5%', 2, '11.2400'], // 11.23875
    ['0.0100', '-50%', 2, '0.0100'], // 0.005, half goes up
    ['1250.0000', '+7.5%', 0, '1344.0000'], // 1343.75, a shop without cents
    ['19.9900', '-100%', 2, '0.0000'],
    ['20.0000', '+2.50', 2, '22.5000'],
    ['20.0000', '-2.50', 2, '17.5000'],
    ['20.0000', '15', 2, '15.0000'],
    ['99999999999.9900', '-0.01%', 2, '99989999999.9900'], // 99,989,999,999.990001
    // 7.994996 rounds once: by way of 7.9950 it would become 8.00.
    ['7.9949', '+0.0012%', 2, '7.9900'],
  ])('%s with %s, to %i decimals, is %s', (from, change, decimals, expected) => {
    expect(changePrice(from, change, decimals)).toBe(expected);
  });

  it('can set a price where there was none, but not raise or lower it', () => {
    expect(changePrice(null, '15', 2)).toBe('15.0000');
    expect(changePrice(null, '+10%', 2)).toBeNull();
    expect(changePrice(null, '-1', 2)).toBeNull();
  });

  it.each(['10%', '+', '%', '-', 'abc', '+-5', '1e3', '-1.23456', '', '+ 5'])(
    'does not understand "%s"',
    (change) => {
      expect(() => changePrice('20.0000', change, 2)).toThrow(TypeError);
    },
  );

  it('does not go below zero', () => {
    expect(() => changePrice('20.0000', '-20.01', 2)).toThrow(RangeError);
    expect(() => changePrice('20.0000', '-101%', 2)).toThrow(RangeError);
  });
});
