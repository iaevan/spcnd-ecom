import { describe, expect, it } from 'vitest';
import { US_BILLING, createTestCore, seedProduct } from './helpers.js';

describe('CustomerService', () => {
  it('creates customers, rejects duplicate emails, stores addresses', async () => {
    const core = await createTestCore();
    const customer = await core.customers.create({
      email: 'Jo@Example.com',
      firstName: 'Jo',
      lastName: 'Doe',
      billing: { firstName: 'Jo', country: 'US', city: 'NYC' },
    });
    expect(customer.email).toBe('jo@example.com');
    expect(customer.displayName).toBe('Jo Doe');
    await expect(core.customers.create({ email: 'jo@example.com' })).rejects.toThrow(
      /already registered/,
    );
    const billing = await core.customers.getAddress(customer.id, 'billing');
    expect(billing.country).toBe('US');
    // Upsert, not duplicate (unique per customer+type).
    await core.customers.setAddress(customer.id, 'billing', { country: 'DE', city: 'Berlin' });
    const updated = await core.customers.getAddress(customer.id, 'billing');
    expect(updated.country).toBe('DE');
    await core.close();
  });

  it('guest conversion persists the row without a credential', async () => {
    const core = await createTestCore();
    const customer = await core.customers.registerFromGuest({
      email: 'guest@example.com',
      firstName: 'G',
    });
    expect(customer.passwordHash).toBe('');
    expect(customer.role).toBe('customer');
    await core.close();
  });

  it('keeps the total spent in step with orders that change or go', async () => {
    const core = await createTestCore();
    const customer = await core.customers.create({ email: 'regular@example.com' });
    const product = await seedProduct(core, { regularPrice: '20.0000' });
    const spent = async () => (await core.customers.get(customer.id)).totalSpent;
    const placed = [];
    for (const cartId of ['first', 'second']) {
      await core.cart.addToCart(cartId, { productId: product.id });
      const order = await core.orders.createFromCart(await core.cart.calculate(cartId), {
        customerId: customer.id,
        billing: US_BILLING,
      });
      placed.push(order.id);
    }
    const [first = 0, second = 0] = placed;
    expect(await spent()).toBe('0.0000');
    await core.orders.paymentComplete(first);
    await core.orders.setStatus(second, 'on-hold');
    expect(await spent()).toBe('20.0000');
    await core.orders.setStatus(second, 'completed');
    expect(await spent()).toBe('40.0000');

    await core.orders.addProduct(second, product.id, 2);
    await core.orders.calculateTotals(second);
    expect(await spent()).toBe('80.0000');
    await core.orders.delete(second);
    expect(await spent()).toBe('20.0000');
    await core.close();
  });

  it('updates and deletes', async () => {
    const core = await createTestCore();
    const customer = await core.customers.create({ email: 'a@b.co' });
    const updated = await core.customers.update(customer.id, { firstName: 'New' });
    expect(updated.firstName).toBe('New');
    await core.customers.delete(customer.id);
    expect(await core.customers.find(customer.id)).toBeUndefined();
    await core.close();
  });
});
