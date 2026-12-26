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

  it('adds up what a customer has spent', async () => {
    const core = await createTestCore();
    const customer = await core.customers.create({ email: 'regular@example.com' });
    const product = await seedProduct(core, { regularPrice: '20.0000' });
    for (const cartId of ['first', 'second']) {
      await core.cart.addToCart(cartId, { productId: product.id });
      const order = await core.orders.createFromCart(await core.cart.calculate(cartId), {
        customerId: customer.id,
        billing: US_BILLING,
      });
      await core.orders.paymentComplete(order.id);
    }
    const { totalSpent, orderCount } = await core.customers.get(customer.id);
    expect({ totalSpent, orderCount }).toEqual({ totalSpent: '40.0000', orderCount: 2 });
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
