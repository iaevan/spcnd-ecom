import { describe, expect, it } from 'vitest';
import { TotalsEngine, type TotalsItem } from '../src/cart/totals.js';
import type { MatchedTaxRate, TaxService } from '../src/services/interfaces.js';

/** Flat single-rate tax service (exclusive/inclusive), unrounded like WC_Tax. */
function flatTax(ratePercent: number): TaxService {
  const rate: MatchedTaxRate = {
    id: 1,
    rate: ratePercent,
    label: 'Tax',
    shipping: true,
    compound: false,
  };
  return {
    findRates: async () => [rate],
    findShippingRates: async () => [rate],
    getBaseRates: async () => [rate],
    calcTax: (price: number, _rates: MatchedTaxRate[], inclusive: boolean) => {
      const tax = inclusive ? price - price / (1 + ratePercent / 100) : (price * ratePercent) / 100;
      return new Map([[1, tax]]);
    },
  } as unknown as TaxService;
}

const line = (key: string, unitPriceMinor: number, quantity = 1): TotalsItem => ({
  key,
  productId: 1,
  variationId: null,
  parentProductId: null,
  quantity,
  unitPriceMinor,
  taxable: true,
  taxClass: '',
  onSale: false,
  categoryIds: [],
});

const config = {
  calcTaxes: true,
  pricesIncludeTax: false,
  roundAtSubtotal: false,
  sequentialDiscounts: false,
  taxLocation: { country: 'US', state: 'CA', postcode: '', city: '' },
  shippingTaxClass: '',
};

describe('TotalsEngine cent rounding (WC_Cart_Totals)', () => {
  it('rounds line taxes and the grand total to whole cents', async () => {
    const engine = new TotalsEngine(flatTax(7.25));
    const totals = await engine.calculate({
      items: [line('tee', 250000, 2)],
      coupons: [],
      fees: [],
      shippingLines: [
        {
          rateId: 'flat_rate:1',
          methodId: 'flat_rate',
          instanceId: 1,
          label: 'Flat',
          costMinor: 50000,
          taxable: true,
        },
      ],
      config,
    });
    // 50.00 × 7.25% = 3.625 → 3.63; shipping 5.00 × 7.25% = 0.3625 → 0.36.
    expect(totals.itemsTaxMinor).toBe(36300);
    expect(totals.shippingTaxMinor).toBe(3600);
    expect(totals.totalMinor).toBe(589900);
    expect(totals.totalMinor % 100).toBe(0);
  });

  it('round-at-subtotal keeps line precision but still totals to cents', async () => {
    const engine = new TotalsEngine(flatTax(7.25));
    const totals = await engine.calculate({
      items: [line('a', 10000), line('b', 10000), line('c', 10000)],
      coupons: [],
      fees: [],
      shippingLines: [],
      config: { ...config, roundAtSubtotal: true },
    });
    // 3 × 0.0725 = 0.2175 → 0.22 (per-line rounding would give 3 × 0.07 = 0.21).
    expect(totals.itemsTaxMinor).toBe(2200);
    const perLine = await engine.calculate({
      items: [line('a', 10000), line('b', 10000), line('c', 10000)],
      coupons: [],
      fees: [],
      shippingLines: [],
      config,
    });
    expect(perLine.itemsTaxMinor).toBe(2100);
  });
});
