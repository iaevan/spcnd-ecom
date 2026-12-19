import { createMetaShims, createOptionsShim } from '@spacendigital/compat-wc';
import { describe, expect, it } from 'vitest';
import { BILLING, placeOrder, product, world } from './helpers.js';

/**
 * WooCommerce plugin behaviours exercised through the compat-wc layer
 * (docs/AGENTS.md §14: "at least 30 documented WC plugin behaviours"). Each
 * test registers a handler under the WC hook name, exactly as a ported PHP
 * plugin would, and drives the engine through its public services.
 */

describe('product hooks', () => {
  it('1. woocommerce_new_product fires with the new product', async () => {
    const w = await world();
    const seen: number[] = [];
    w.wc.addAction('woocommerce_new_product', (p: { id: number }) => {
      seen.push(p.id);
    });
    const p = await product(w);
    expect(seen).toEqual([p.id]);
  });

  it('2. woocommerce_update_product fires on save', async () => {
    const w = await world();
    const p = await product(w);
    let fired = 0;
    w.wc.addAction('woocommerce_update_product', () => {
      fired++;
    });
    await w.app.core.products.update(p.id, { name: 'Renamed' } as never);
    expect(fired).toBeGreaterThan(0);
  });

  it('3. woocommerce_delete_product fires on permanent delete', async () => {
    const w = await world();
    const p = await product(w);
    const deleted: number[] = [];
    w.wc.addAction('woocommerce_delete_product', (payload: { id: number }) => {
      deleted.push(payload.id);
    });
    await w.app.core.products.delete(p.id, true);
    expect(deleted).toEqual([p.id]);
  });

  it('4. woocommerce_product_set_stock fires when stock changes', async () => {
    const w = await world();
    const p = await product(w, { manageStock: true, stockQuantity: 5 });
    const quantities: (number | null)[] = [];
    w.wc.addAction('woocommerce_product_set_stock', (payload: { quantity: number | null }) => {
      quantities.push(payload.quantity);
    });
    await w.app.core.products.setStock(p.id, 3);
    expect(quantities).toEqual([3]);
  });

  it('5. woocommerce_product_get_price getter filter changes the cart price', async () => {
    const w = await world();
    const p = await product(w, { regularPrice: '20.0000' });
    w.wc.addFilter('woocommerce_product_get_price', (price: string) =>
      price === '20.0000' ? '15.0000' : price,
    );
    await w.app.core.cart.addToCart('c5', { productId: p.id });
    const cart = await w.app.core.cart.calculate('c5');
    expect(cart.totals.subtotalMinor).toBe(150000);
  });

  it('6. woocommerce_is_purchasable = false blocks add to cart', async () => {
    const w = await world();
    const p = await product(w);
    w.wc.addFilter('woocommerce_is_purchasable', () => false);
    await expect(w.app.core.cart.addToCart('c6', { productId: p.id })).rejects.toThrow();
  });
});

describe('cart hooks', () => {
  it('7. woocommerce_add_to_cart fires with the cart item key', async () => {
    const w = await world();
    const p = await product(w);
    const keys: string[] = [];
    w.wc.addAction('woocommerce_add_to_cart', (payload: { key: string }) => {
      keys.push(payload.key);
    });
    const key = await w.app.core.cart.addToCart('c7', { productId: p.id });
    expect(keys).toEqual([key]);
  });

  it('8. woocommerce_add_to_cart_quantity filter rewrites the quantity', async () => {
    const w = await world();
    const p = await product(w);
    w.wc.addFilter('woocommerce_add_to_cart_quantity', (qty: number) => qty * 3);
    await w.app.core.cart.addToCart('c8', { productId: p.id, quantity: 2 });
    expect(await w.app.core.cart.contentsCount('c8')).toBe(6);
  });

  it('9. woocommerce_cart_item_removed fires on removal', async () => {
    const w = await world();
    const p = await product(w);
    const key = await w.app.core.cart.addToCart('c9', { productId: p.id });
    const removed: string[] = [];
    w.wc.addAction('woocommerce_cart_item_removed', (payload: { key: string }) => {
      removed.push(payload.key);
    });
    await w.app.core.cart.removeItem('c9', key);
    expect(removed).toEqual([key]);
  });

  it('10. woocommerce_cart_calculate_fees lets a plugin add a fee', async () => {
    const w = await world();
    const p = await product(w);
    w.wc.addAction(
      'woocommerce_cart_calculate_fees',
      (payload: { fees: { addFee(f: { name: string; amountMinor: number }): void } }) => {
        payload.fees.addFee({ name: 'Gift wrap', amountMinor: 25000 });
      },
    );
    await w.app.core.cart.addToCart('c10', { productId: p.id });
    const cart = await w.app.core.cart.calculate('c10');
    expect(cart.totals.feeTotalMinor).toBe(25000);
    expect(cart.totals.totalMinor).toBeGreaterThanOrEqual(125000);
  });

  it('11. woocommerce_before/after_calculate_totals wrap every calculation', async () => {
    const w = await world();
    const p = await product(w);
    const order: string[] = [];
    w.wc.addAction('woocommerce_before_calculate_totals', () => {
      order.push('before');
    });
    w.wc.addAction('woocommerce_after_calculate_totals', () => {
      order.push('after');
    });
    await w.app.core.cart.addToCart('c11', { productId: p.id });
    order.length = 0;
    await w.app.core.cart.calculate('c11');
    expect(order).toEqual(['before', 'after']);
  });

  it('12. woocommerce_cart_contents_count filter', async () => {
    const w = await world();
    const p = await product(w);
    w.wc.addFilter('woocommerce_cart_contents_count', (count: number) => count + 100);
    await w.app.core.cart.addToCart('c12', { productId: p.id, quantity: 2 });
    expect(await w.app.core.cart.contentsCount('c12')).toBe(102);
  });

  it('13. woocommerce_cart_emptied fires when the cart is emptied', async () => {
    const w = await world();
    const p = await product(w);
    await w.app.core.cart.addToCart('c13', { productId: p.id });
    let emptied = false;
    w.wc.addAction('woocommerce_cart_emptied', () => {
      emptied = true;
    });
    await w.app.core.cart.emptyCart('c13');
    expect(emptied).toBe(true);
  });
});

describe('coupon hooks', () => {
  it('14. woocommerce_applied_coupon / woocommerce_removed_coupon', async () => {
    const w = await world();
    const p = await product(w);
    await w.app.core.coupons.create({
      code: 'save',
      discountType: 'percent',
      amount: '10',
    } as never);
    await w.app.core.cart.addToCart('c14', { productId: p.id });
    const events: string[] = [];
    w.wc.addAction('woocommerce_applied_coupon', (payload: { code: string }) => {
      events.push(`applied:${payload.code}`);
    });
    w.wc.addAction('woocommerce_removed_coupon', (payload: { code: string }) => {
      events.push(`removed:${payload.code}`);
    });
    await w.app.core.cart.applyCoupon('c14', 'save');
    await w.app.core.cart.removeCoupon('c14', 'save');
    expect(events).toEqual(['applied:save', 'removed:save']);
  });

  it('15. woocommerce_coupon_is_valid = false rejects the coupon', async () => {
    const w = await world();
    const p = await product(w);
    await w.app.core.coupons.create({
      code: 'nope',
      discountType: 'percent',
      amount: '10',
    } as never);
    await w.app.core.cart.addToCart('c15', { productId: p.id });
    w.wc.addFilter('woocommerce_coupon_is_valid', () => false);
    await expect(w.app.core.cart.applyCoupon('c15', 'nope')).rejects.toThrow();
  });

  it('16. woocommerce_new_coupon fires on create', async () => {
    const w = await world();
    const codes: string[] = [];
    w.wc.addAction('woocommerce_new_coupon', (c: { code: string }) => {
      codes.push(c.code);
    });
    await w.app.core.coupons.create({
      code: 'hello',
      discountType: 'fixed_cart',
      amount: '5',
    } as never);
    expect(codes).toEqual(['hello']);
  });
});

describe('checkout hooks', () => {
  it('17. woocommerce_checkout_process runs before validation', async () => {
    const w = await world();
    let ran = false;
    w.wc.addAction('woocommerce_checkout_process', () => {
      ran = true;
    });
    await placeOrder(w);
    expect(ran).toBe(true);
  });

  it('18. woocommerce_after_checkout_validation can add an error', async () => {
    const w = await world();
    w.wc.addAction('woocommerce_after_checkout_validation', (payload: { errors: string[] }) => {
      payload.errors.push('We are closed today.');
    });
    await expect(placeOrder(w)).rejects.toThrow('We are closed today.');
  });

  it('19. woocommerce_checkout_posted_data filter rewrites posted data', async () => {
    const w = await world();
    w.wc.addFilter('woocommerce_checkout_posted_data', (data: { customerNote?: string }) => ({
      ...data,
      customerNote: 'Added by plugin',
    }));
    const result = await placeOrder(w);
    expect(result.order.customerNote).toBe('Added by plugin');
  });

  it('20. woocommerce_checkout_order_processed fires with the order id', async () => {
    const w = await world();
    const ids: number[] = [];
    w.wc.addAction('woocommerce_checkout_order_processed', (payload: { orderId: number }) => {
      ids.push(payload.orderId);
    });
    const result = await placeOrder(w);
    expect(ids).toEqual([result.orderId]);
  });

  it('21. woocommerce_payment_gateways lists COD through the gateway API', async () => {
    const w = await world();
    const gateways = await w.app.core.container
      .resolve((await import('spcnd-ecom')).PAYMENT_SERVICE)
      .availableGateways();
    expect(gateways.map((g) => g.id)).toContain('cod');
  });
});

describe('order hooks', () => {
  it('22. woocommerce_new_order fires once per order', async () => {
    const w = await world();
    const ids: number[] = [];
    w.wc.addAction('woocommerce_new_order', (o: { id: number }) => {
      ids.push(o.id);
    });
    const result = await placeOrder(w);
    expect(ids).toEqual([result.orderId]);
  });

  it('23. woocommerce_order_status_pending_to_processing fires for COD', async () => {
    const w = await world();
    const ids: number[] = [];
    w.wc.addAction('woocommerce_order_status_pending_to_processing', (p: { orderId: number }) => {
      ids.push(p.orderId);
    });
    const result = await placeOrder(w);
    expect(ids).toEqual([result.orderId]);
  });

  it('24. woocommerce_order_status_changed carries from/to', async () => {
    const w = await world();
    const result = await placeOrder(w);
    const transitions: string[] = [];
    w.wc.addAction('woocommerce_order_status_changed', (p: { from: string; to: string }) => {
      transitions.push(`${p.from}>${p.to}`);
    });
    await w.app.core.orders.setStatus(result.orderId, 'completed');
    expect(transitions).toEqual(['processing>completed']);
  });

  it('25. woocommerce_payment_complete fires with the transaction id', async () => {
    const w = await world();
    const order = await w.app.core.orders.create({ billing: BILLING } as never);
    const seen: (string | undefined)[] = [];
    w.wc.addAction('woocommerce_payment_complete', (p: { transactionId?: string }) => {
      seen.push(p.transactionId);
    });
    await w.app.core.orders.paymentComplete(order.id, 'txn_123');
    expect(seen).toEqual(['txn_123']);
  });

  it('26. woocommerce_payment_complete_order_status filter picks the paid status', async () => {
    const w = await world();
    const order = await w.app.core.orders.create({ billing: BILLING } as never);
    w.wc.addFilter('woocommerce_payment_complete_order_status', () => 'on-hold');
    await w.app.core.orders.paymentComplete(order.id);
    expect((await w.app.core.orders.get(order.id)).status).toBe('on-hold');
  });

  it('27. woocommerce_order_note_added fires for notes', async () => {
    const w = await world();
    const result = await placeOrder(w);
    const notes: string[] = [];
    w.wc.addAction('woocommerce_order_note_added', (p: { note: { note: string } }) => {
      notes.push(p.note.note);
    });
    await w.app.core.orders.addNote(result.orderId, 'Packed', 'private' as never);
    expect(notes).toContain('Packed');
  });

  it('28. woocommerce_order_partially_refunded then fully refunded', async () => {
    const w = await world();
    const result = await placeOrder(w);
    const events: string[] = [];
    w.wc.addAction('woocommerce_order_partially_refunded', () => {
      events.push('partial');
    });
    w.wc.addAction('woocommerce_order_fully_refunded', () => {
      events.push('full');
    });
    const total = (await w.app.core.orders.get(result.orderId)).total;
    await w.app.core.orders.createRefund(result.orderId, { amount: '1.0000' });
    const remaining = (Number(total) - 1).toFixed(4);
    await w.app.core.orders.createRefund(result.orderId, { amount: remaining });
    expect(events).toEqual(['partial', 'full']);
  });

  it('29. woocommerce_order_is_paid filter', async () => {
    const w = await world();
    const order = await w.app.core.orders.create({ billing: BILLING } as never);
    w.wc.addFilter('woocommerce_order_is_paid', () => true);
    expect(await w.app.core.orders.isPaid(order.id)).toBe(true);
  });

  it('30. stock is reduced once when the order is paid (order_events one-shot)', async () => {
    const w = await world();
    const p = await product(w, { manageStock: true, stockQuantity: 10 });
    await w.app.core.cart.addToCart('c30', { productId: p.id, quantity: 3 });
    const result = await w.app.core.checkout.processCheckout('c30', {
      billing: BILLING,
      paymentMethod: 'cod',
    });
    await w.app.core.orders.setStatus(result.orderId, 'completed');
    expect((await w.app.core.products.get(p.id)).stockQuantity).toBe(7);
  });
});

describe('customer, tax, shipping and platform hooks', () => {
  it('31. woocommerce_created_customer fires on registration', async () => {
    const w = await world();
    const emails: string[] = [];
    w.wc.addAction('woocommerce_created_customer', (c: { email: string }) => {
      emails.push(c.email);
    });
    await w.app.auth.register({ email: 'new@example.com', password: 'long-password' });
    expect(emails).toEqual(['new@example.com']);
  });

  it('32. woocommerce_reset_password_notification carries the reset key', async () => {
    const w = await world();
    await w.app.auth.register({ email: 'r@example.com', password: 'long-password' });
    const keys: string[] = [];
    w.wc.addAction('woocommerce_reset_password_notification', (p: { resetKey: string }) => {
      keys.push(p.resetKey);
    });
    await w.app.auth.requestPasswordReset('r@example.com');
    expect(keys).toHaveLength(1);
  });

  it('33. woocommerce_find_rates filter can zero-rate a location', async () => {
    const w = await world();
    await w.app.core.settings.set('calc_taxes', true);
    await w.app.core.db.drizzle.insert(w.app.core.db.schema.taxRates).values({
      country: 'US',
      state: 'CA',
      name: 'CA',
      rate: '10.0000',
      priority: 1,
      compound: false,
      shipping: true,
      order: 0,
    } as never);
    const p = await product(w);
    w.wc.addFilter('woocommerce_find_rates', () => []);
    await w.app.core.cart.addToCart('c33', { productId: p.id });
    const cart = await w.app.core.cart.calculate('c33', {
      taxLocation: { country: 'US', state: 'CA', postcode: '94103', city: '' },
    } as never);
    expect(cart.totals.totalTaxMinor).toBe(0);
  });

  it('34. get_option / update_option use WC names and yes/no booleans', async () => {
    const w = await world();
    const options = createOptionsShim(w.app.core.settings);
    expect(await options.getOption('woocommerce_currency')).toBe('USD');
    await options.updateOption('woocommerce_calc_taxes', 'yes');
    expect(await w.app.core.settings.getBool('calc_taxes')).toBe(true);
    expect(await options.getOption('woocommerce_calc_taxes')).toBe('yes');
  });

  it('35. update_post_meta / get_post_meta round-trip on products', async () => {
    const w = await world();
    const p = await product(w);
    const meta = createMetaShims(w.app.core.db);
    await meta.product.update(p.id, '_custom_badge', { label: 'Hot' });
    expect(await meta.product.get(p.id, '_custom_badge', true)).toEqual({ label: 'Hot' });
  });

  it('36. remove_action stops a handler and priorities order the chain', async () => {
    const w = await world();
    const calls: string[] = [];
    const late = () => {
      calls.push('late');
    };
    w.wc.addAction('woocommerce_new_product', late, 20);
    w.wc.addAction(
      'woocommerce_new_product',
      () => {
        calls.push('early');
      },
      5,
    );
    await product(w);
    expect(calls).toEqual(['early', 'late']);
    w.wc.off('woocommerce_new_product', late);
    await product(w);
    expect(calls).toEqual(['early', 'late', 'early']);
  });

  it('37. custom hooks round-trip do_action / apply_filters', async () => {
    const w = await world();
    w.wc.addFilter('my_plugin_label', (label: string, suffix: string) => `${label}${suffix}`);
    expect(await w.wc.applyFilters('my_plugin_label', 'Sale', '!')).toBe('Sale!');
  });
});
