import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SpcndCore } from '../src/index.js';
import { PAYMENT_SERVICE, type PaymentResult, type PaymentService } from '../src/index.js';
import { US_BILLING, createTestCore, seedProduct } from './helpers.js';

/** A core whose gateway answers every charge with `answer.next`. */
async function coreWithGateway() {
  const answer: { next: PaymentResult } = { next: { result: 'success', pending: true } };
  const payments: PaymentService = {
    availableGateways: async () => [
      {
        id: 'test',
        title: 'Test',
        description: '',
        methodTitle: 'Test',
        enabled: true,
        supports: ['products'],
        hasFields: false,
      },
    ],
    processPayment: async () => answer.next,
    processRefund: async () => ({ ok: false }),
    supports: async () => false,
  };
  const core = await createTestCore({
    plugins: [
      {
        id: 'test/payments',
        version: '0.0.0',
        setup({ container }) {
          container.register(PAYMENT_SERVICE, payments);
        },
      },
    ],
  });
  return { core, answer };
}

const checkout = (core: SpcndCore, cartId: string) =>
  core.checkout.processCheckout(cartId, { billing: US_BILLING, paymentMethod: 'test' });

const lastItem = (core: SpcndCore) => seedProduct(core, { manageStock: true, stockQuantity: 1 });

describe('stock while an order is being paid', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('refuses a second shopper the last item once the first is paying for it', async () => {
    const { core } = await coreWithGateway();
    const product = await lastItem(core);
    await core.cart.addToCart('first', { productId: product.id });
    await core.cart.addToCart('second', { productId: product.id });

    const { orderId } = await checkout(core, 'first');
    await expect(checkout(core, 'second')).rejects.toMatchObject({ code: 'out_of_stock' });
    expect((await core.orders.list({})).total).toBe(1);

    await core.orders.paymentComplete(orderId);
    expect((await core.products.get(product.id)).stockQuantity).toBe(0);
    await expect(checkout(core, 'second')).rejects.toMatchObject({ code: 'out_of_stock' });
    await core.close();
  });

  it('lets exactly one of two simultaneous checkouts have the last item', async () => {
    const core = await createTestCore();
    const product = await lastItem(core);
    await core.cart.addToCart('first', { productId: product.id });
    await core.cart.addToCart('second', { productId: product.id });
    const outcomes = await Promise.allSettled([checkout(core, 'first'), checkout(core, 'second')]);
    expect(outcomes.map((o) => o.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await core.products.get(product.id)).stockQuantity).toBe(0);
    await core.close();
  });

  it('frees the item when the order is cancelled', async () => {
    const { core } = await coreWithGateway();
    const product = await lastItem(core);
    await core.cart.addToCart('first', { productId: product.id });
    await core.cart.addToCart('second', { productId: product.id });
    const { orderId } = await checkout(core, 'first');
    await core.orders.setStatus(orderId, 'cancelled');
    expect((await checkout(core, 'second')).result).toBe('success');
    await core.close();
  });

  it('frees the item when an unpaid order outlives hold_stock_minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { core } = await coreWithGateway();
    await core.settings.set('hold_stock_minutes', 10);
    const product = await lastItem(core);
    await core.cart.addToCart('first', { productId: product.id });
    await core.cart.addToCart('second', { productId: product.id });
    await checkout(core, 'first');
    vi.setSystemTime(Date.now() + 9 * 60_000);
    await expect(checkout(core, 'second')).rejects.toMatchObject({ code: 'out_of_stock' });
    vi.setSystemTime(Date.now() + 2 * 60_000);
    expect((await checkout(core, 'second')).result).toBe('success');
    await core.close();
  });

  it("does not count a shopper's own declined attempt against them", async () => {
    const { core, answer } = await coreWithGateway();
    const product = await lastItem(core);
    const other = await seedProduct(core, { name: 'Other' });
    await core.cart.addToCart('retry', { productId: product.id });
    answer.next = { result: 'failure', message: 'Card declined' };
    await expect(checkout(core, 'retry')).rejects.toThrow('Card declined');
    await expect(checkout(core, 'retry')).rejects.toThrow('Card declined');
    // A changed cart starts a new order, which takes the hold over.
    await core.cart.addToCart('retry', { productId: other.id });
    answer.next = { result: 'success', pending: true };
    expect((await checkout(core, 'retry')).result).toBe('success');
    await core.close();
  });

  it('allows backorders and products without tracked stock', async () => {
    const { core } = await coreWithGateway();
    const backorder = await seedProduct(core, {
      name: 'Backorder',
      manageStock: true,
      stockQuantity: 1,
      backorders: 'yes',
    });
    const untracked = await seedProduct(core, { name: 'Untracked' });
    for (const cartId of ['first', 'second']) {
      await core.cart.addToCart(cartId, { productId: backorder.id });
      await core.cart.addToCart(cartId, { productId: untracked.id, quantity: 50 });
      expect((await checkout(core, cartId)).result).toBe('success');
    }
    await core.close();
  });
});

describe('stock changes that arrive together', () => {
  it('all count, on products and on variations', async () => {
    const core = await createTestCore();
    const product = await seedProduct(core, { manageStock: true, stockQuantity: 10 });
    await Promise.all([
      core.products.reduceStock(product.id, 1),
      core.products.reduceStock(product.id, 2),
      core.products.restoreStock(product.id, 4),
    ]);
    expect((await core.products.get(product.id)).stockQuantity).toBe(11);

    const parent = await seedProduct(core, { name: 'V', type: 'variable', regularPrice: null });
    const variation = await core.products.createVariation(parent.id, {
      regularPrice: '8.0000',
      attributes: { size: 'S' },
      manageStock: 'yes',
      stockQuantity: 2,
    });
    await Promise.all([
      core.products.reduceStock(parent.id, 1, variation.id),
      core.products.reduceStock(parent.id, 1, variation.id),
    ]);
    const after = await core.products.getVariation(variation.id);
    expect(after).toMatchObject({ stockQuantity: 0, stockStatus: 'outofstock' });
    await core.close();
  });

  it('count once when checkout and a payment webhook settle the same order together', async () => {
    const { core } = await coreWithGateway();
    const product = await seedProduct(core, { manageStock: true, stockQuantity: 5 });
    await core.cart.addToCart('paid', { productId: product.id, quantity: 2 });
    const { orderId } = await checkout(core, 'paid');
    await Promise.all([core.orders.paymentComplete(orderId), core.orders.paymentComplete(orderId)]);
    expect((await core.orders.get(orderId)).status).toBe('processing');
    expect((await core.products.get(product.id)).stockQuantity).toBe(3);
    await core.close();
  });
});
