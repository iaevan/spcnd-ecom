import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpcndCore } from '../src/index.js';
import { US_BILLING, createTestCore, seedProduct } from './helpers.js';

const MINUTE = 60_000;

describe('orders nobody paid for', () => {
  let core: SpcndCore;
  let productId: number;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    core = await createTestCore();
    const product = await seedProduct(core, { manageStock: true, stockQuantity: 5 });
    productId = product.id;
  });
  afterEach(async () => {
    vi.useRealTimers();
    await core.close();
  });

  /** An order as checkout leaves it while the shopper is at the bank or at PayPal. */
  async function checkoutOrder(cartId: string): Promise<number> {
    await core.cart.addToCart(cartId, { productId, quantity: 2 });
    const cart = await core.cart.calculate(cartId);
    const order = await core.orders.createFromCart(cart, {
      billing: US_BILLING,
      createdVia: 'checkout',
    });
    return order.id;
  }
  const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * MINUTE);
  const statusOf = async (id: number) => (await core.orders.get(id)).status;
  const runJob = () => core.jobs.run('orders.cancel-unpaid');

  it('are cancelled after hold_stock_minutes, not before', async () => {
    const id = await checkoutOrder('a');
    later(59);
    await runJob();
    expect(await statusOf(id)).toBe('pending');
    later(2);
    await runJob();
    expect(await statusOf(id)).toBe('cancelled');
    const notes = (await core.orders.getNotes(id)).map((note) => note.content);
    expect(notes.join()).toContain('Nobody paid for it in time');
  });

  it('are kept when hold_stock_minutes is 0', async () => {
    await core.settings.set('hold_stock_minutes', 0);
    const id = await checkoutOrder('a');
    later(24 * 60);
    await runJob();
    expect(await statusOf(id)).toBe('pending');
  });

  it('are left alone when the shopper is still at it, or staff made them', async () => {
    const retried = await checkoutOrder('a');
    const byStaff = await core.orders.create({ billing: US_BILLING });
    later(50);
    // Paying again carries on with the same order.
    await core.orders.createFromCart(await core.cart.calculate('a'), {
      billing: US_BILLING,
      createdVia: 'checkout',
      resumeOrderId: retried,
    });
    later(50);
    await runJob();
    expect(await statusOf(retried)).toBe('pending');
    expect(await statusOf(byStaff.id)).toBe('pending');
  });

  it('are not touched once paid or waiting for a bank transfer', async () => {
    const paid = await checkoutOrder('a');
    await core.orders.paymentComplete(paid);
    const transfer = await checkoutOrder('b');
    await core.orders.setStatus(transfer, 'on-hold');
    later(24 * 60);
    await runJob();
    expect(await statusOf(paid)).toBe('processing');
    expect(await statusOf(transfer)).toBe('on-hold');
  });

  it('still count when the payment comes in late', async () => {
    const id = await checkoutOrder('a');
    later(61);
    await runJob();
    expect(await core.orders.paymentComplete(id, 'pi_late')).toBe(true);
    expect(await statusOf(id)).toBe('processing');
    expect((await core.products.get(productId)).stockQuantity).toBe(3);
  });
});
