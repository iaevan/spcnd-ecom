/** Small demo catalog for `spcnd-ecom init` (mirrors apps/demo/seed.json, no users). */
export function DEMO_SEED(storeUrl: string) {
  return {
    settings: {
      string: {
        store_name: 'My spcnd store',
        store_url: storeUrl,
        default_country: 'US:CA',
        currency: 'USD',
      },
      boolean: { calc_taxes: true, enable_coupons: true, enable_guest_checkout: true },
    },
    categories: [
      { name: 'Apparel', slug: 'apparel', description: 'Things you wear' },
      { name: 'Accessories', slug: 'accessories', description: 'Things you carry' },
    ],
    tags: [{ name: 'New', slug: 'new' }],
    products: [
      {
        name: 'Nebula Tee',
        slug: 'nebula-tee',
        shortDescription: 'Soft cotton tee with the nebula print.',
        sku: 'TEE-NEB',
        regularPrice: '25.0000',
        categories: ['apparel'],
        tags: ['new'],
        manageStock: true,
        stockQuantity: 40,
      },
      {
        name: 'Orbit Cap',
        slug: 'orbit-cap',
        shortDescription: 'Six-panel cap with an embroidered orbit.',
        sku: 'CAP-ORB',
        regularPrice: '18.0000',
        categories: ['accessories'],
      },
      {
        name: 'Comet Tote',
        slug: 'comet-tote',
        shortDescription: 'Canvas tote for everything else.',
        sku: 'TOTE-COM',
        regularPrice: '14.0000',
        salePrice: '11.0000',
        categories: ['accessories'],
      },
    ],
    coupons: [{ code: 'welcome10', discountType: 'percent', amount: '10', description: '10% off' }],
    taxRates: [{ country: 'US', state: 'CA', name: 'CA Sales Tax', rate: '7.2500' }],
    shippingZones: [
      {
        name: 'United States',
        order: 0,
        locations: [{ type: 'country', code: 'US' }],
        methods: [{ methodId: 'flat_rate', settings: { title: 'Flat rate', cost: '5' } }],
      },
    ],
  };
}
