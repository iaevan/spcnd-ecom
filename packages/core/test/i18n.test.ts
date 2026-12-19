import { describe, expect, it } from 'vitest';
import {
  COUNTRIES_WITHOUT_STATES,
  STATES,
  formatAddress,
  getAddressFields,
  getCountryLocale,
  getStates,
  isValidPostcode,
  normalizeState,
  requiredAddressFields,
  stateName,
} from '../src/i18n/index.js';

describe('states (S8)', () => {
  it('covers the WC core lists', () => {
    expect(Object.keys(STATES.US ?? {})).toHaveLength(54);
    expect(STATES.CA?.QC).toBe('Quebec');
    expect(STATES.AU?.NSW).toBe('New South Wales');
    expect(Object.keys(STATES.JP ?? {})).toHaveLength(47);
    expect(STATES.JP?.JP13).toBe('Tokyo');
    expect(Object.keys(STATES.IT ?? {}).length).toBeGreaterThan(100);
    for (const c of ['BR', 'MX', 'IN', 'IE', 'NZ', 'ES', 'ZA']) expect(getStates(c)).toBeDefined();
    expect(COUNTRIES_WITHOUT_STATES).toContain('DE');
  });

  it('normalises codes and names like WC checkout', () => {
    expect(normalizeState('US', 'ca')).toBe('CA');
    expect(normalizeState('US', 'California')).toBe('CA');
    expect(normalizeState('US', 'Atlantis')).toBeUndefined();
    expect(normalizeState('GB', 'Kent')).toBe('Kent');
    expect(stateName('CA', 'ON')).toBe('Ontario');
    expect(stateName('GB', 'Kent')).toBe('Kent');
  });
});

describe('address formats (S8)', () => {
  const base = {
    firstName: 'Ada',
    lastName: 'Lovelace',
    company: '',
    address1: '1 Analytical Way',
    address2: '',
  };

  it('formats US with city, state code and ZIP on one line', () => {
    expect(
      formatAddress({
        ...base,
        city: 'San Francisco',
        state: 'CA',
        postcode: '94103',
        country: 'US',
      }),
    ).toBe('Ada Lovelace\n1 Analytical Way\nSan Francisco, CA 94103\nUnited States (US)');
  });

  it('formats JP postcode-first with family name first', () => {
    expect(
      formatAddress({
        ...base,
        city: 'Chiyoda',
        state: 'JP13',
        postcode: '100-0001',
        country: 'JP',
      }),
    ).toBe('100-0001\nTokyo Chiyoda 1 Analytical Way\nLovelace Ada\nJapan');
  });

  it('uses the default format and hides the base country', () => {
    expect(
      formatAddress(
        { ...base, city: 'London', state: '', postcode: 'SW1A 1AA', country: 'GB' },
        { baseCountry: 'GB' },
      ),
    ).toBe('Ada Lovelace\n1 Analytical Way\nLondon\nSW1A 1AA');
    expect(formatAddress({ ...base, city: 'Paris', postcode: '75001', country: 'FR' })).toBe(
      'Ada Lovelace\n1 Analytical Way\n75001 PARIS\nFrance',
    );
  });
});

describe('country locale (S8)', () => {
  it('reorders JP and HU name fields', () => {
    const jp = getAddressFields('JP').map((f) => f.key);
    expect(jp.indexOf('last_name')).toBeLessThan(jp.indexOf('first_name'));
    expect(jp.indexOf('postcode')).toBeLessThan(jp.indexOf('state'));
    expect(getCountryLocale('HU').last_name?.priority).toBe(10);
  });

  it('hides the state for AT / BE / FR / NL / DE', () => {
    for (const c of ['AT', 'BE', 'FR', 'NL', 'DE']) {
      expect(requiredAddressFields(c)).not.toContain('state');
      expect(getAddressFields(c).find((f) => f.key === 'state')?.hidden).toBe(true);
    }
  });

  it('applies label overrides', () => {
    const us = getAddressFields('US');
    expect(us.find((f) => f.key === 'state')?.label).toBe('State');
    expect(us.find((f) => f.key === 'postcode')?.label).toBe('ZIP Code');
    const ca = getAddressFields('CA');
    expect(ca.find((f) => f.key === 'state')?.label).toBe('Province');
    expect(ca.find((f) => f.key === 'postcode')?.label).toBe('Postal code');
    expect(requiredAddressFields('IE')).not.toContain('postcode');
  });

  it('validates postcodes per WC_Validation::is_postcode', () => {
    expect(isValidPostcode('94103', 'US')).toBe(true);
    expect(isValidPostcode('94103-1234', 'US')).toBe(true);
    expect(isValidPostcode('9410', 'US')).toBe(false);
    expect(isValidPostcode('K1A 0B1', 'CA')).toBe(true);
    expect(isValidPostcode('SW1A 1AA', 'GB')).toBe(true);
    expect(isValidPostcode('1012 AB', 'NL')).toBe(true);
    expect(isValidPostcode('10115', 'DE')).toBe(true);
    expect(isValidPostcode('1011', 'DE')).toBe(false);
    expect(isValidPostcode('1212', 'BD')).toBe(true);
  });
});
