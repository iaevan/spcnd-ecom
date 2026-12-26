import { afterEach, describe, expect, it, vi } from 'vitest';
import { type SpcndCore, orderStatusChanged } from '../src/index.js';
import { US_BILLING, createTestCore, seedProduct } from './helpers.js';

/** An order for two of the five in stock, with a coupon, waiting to be paid. */
async function unpaidOrder(core: SpcndCore) {
  const product = await seedProduct(core, { manageStock: true, stockQuantity: 5 });
  await core.coupons.create({ code: 'ten', discountType: 'percent', amount: '10' });
  const customer = await core.customers.create({ email: 'ada@example.com' });
  await core.cart.addToCart('cart', { productId: product.id, quantity: 2 });
  await core.cart.applyCoupon('cart', 'ten');
  const { id } = await core.orders.createFromCart(await core.cart.calculate('cart'), {
    billing: US_BILLING,
    customerId: customer.id,
  });
  const state = async () => ({
    status: (await core.orders.get(id)).status,
    stock: (await core.products.get(product.id)).stockQuantity,
    sold: (await core.products.get(product.id)).totalSales,
    coupon: (await core.coupons.findByCode('ten'))?.usageCount,
    spent: (await core.customers.get(customer.id)).totalSpent,
    notes: (await core.orders.getNotes(id)).length,
  });
  return { id, state };
}

const UNPAID = { status: 'pending', stock: 5, sold: 0, coupon: 0, spent: '0.0000', notes: 0 };
const PAID = { status: 'processing', stock: 3, sold: 2, coupon: 1, spent: '18.0000' };

const lost = new Error('connection lost');

describe('paying for an order is all or nothing', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const steps: [string, (core: SpcndCore) => unknown][] = [
    ['stock', (core) => vi.spyOn(core.products, 'reduceStock').mockRejectedValueOnce(lost)],
    [
      'the sales count',
      (core) => vi.spyOn(core.orders, 'maybeRecordSales').mockRejectedValueOnce(lost),
    ],
    [
      'the coupon count',
      (core) => vi.spyOn(core.coupons, 'increaseUsage').mockRejectedValueOnce(lost),
    ],
    [
      "the customer's total",
      (core) => vi.spyOn(core.customers, 'updateTotalSpent').mockRejectedValueOnce(lost),
    ],
  ];

  it.each(steps)(
    'leaves the order unpaid when %s fails, and pays on the next try',
    async (_, fail) => {
      const core = await createTestCore();
      const { id, state } = await unpaidOrder(core);
      const announced = vi.fn();
      core.bus.on(orderStatusChanged, announced);

      fail(core);
      await expect(core.orders.paymentComplete(id, 'pi_1')).rejects.toBe(lost);
      expect(await state()).toEqual(UNPAID);
      expect(announced).not.toHaveBeenCalled();

      expect(await core.orders.paymentComplete(id, 'pi_1')).toBe(true);
      expect(await state()).toMatchObject(PAID);
      expect(announced).toHaveBeenCalledTimes(1);
      await core.close();
    },
  );

  it('settles and announces once when two payment webhooks arrive together', async () => {
    const core = await createTestCore();
    const { id, state } = await unpaidOrder(core);
    const announced = vi.fn();
    core.bus.on(orderStatusChanged, announced);
    await Promise.all([
      core.orders.paymentComplete(id, 'pi_1'),
      core.orders.paymentComplete(id, 'pi_1'),
    ]);
    expect(await state()).toMatchObject(PAID);
    expect(announced).toHaveBeenCalledTimes(1);
    await core.close();
  });

  it('gives everything back when a paid order is cancelled, or nothing', async () => {
    const core = await createTestCore();
    const { id, state } = await unpaidOrder(core);
    await core.orders.paymentComplete(id);
    vi.spyOn(core.coupons, 'decreaseUsage').mockRejectedValueOnce(lost);
    await expect(core.orders.setStatus(id, 'cancelled')).rejects.toBe(lost);
    expect(await state()).toMatchObject(PAID);
    await core.orders.setStatus(id, 'cancelled');
    expect(await state()).toMatchObject({
      status: 'cancelled',
      stock: 5,
      coupon: 0,
      spent: '0.0000',
    });
    await core.close();
  });

  it('records a refund and puts its items back together, or neither', async () => {
    const core = await createTestCore();
    const { id, state } = await unpaidOrder(core);
    await core.orders.paymentComplete(id);
    const [line] = await core.orders.getItems(id, ['line_item']);
    const refund = {
      amount: '9.0000',
      restock: true,
      lineItems: [{ orderItemId: line?.id ?? 0, quantity: 1, totalMinor: 90000 }],
    };
    vi.spyOn(core.products, 'restoreStock').mockRejectedValueOnce(lost);
    await expect(core.orders.createRefund(id, refund)).rejects.toBe(lost);
    expect(await core.orders.getRefunds(id)).toEqual([]);
    expect((await state()).spent).toBe('18.0000');
    await core.orders.createRefund(id, refund);
    expect((await core.orders.getRefunds(id)).length).toBe(1);
    expect(await state()).toMatchObject({ stock: 4, spent: '9.0000' });
    await core.close();
  });
});
