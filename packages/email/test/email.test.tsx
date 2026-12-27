import {
  EMAIL_TRANSPORT,
  type EmailTransport,
  type Logger,
  type SpcndCore,
  createSpcndCore,
  resetPasswordNotification,
} from '@spacendigital/core';
import { migrate, sqlite } from '@spacendigital/db';
import { describe, expect, it } from 'vitest';
import EmailPlugin, { EMAIL_TEMPLATES } from '../src/index.js';
import { ConsoleTransport } from '../src/transports.js';

async function createCore(transport: EmailTransport, logger?: Logger): Promise<SpcndCore> {
  const db = await sqlite(':memory:').connect();
  await migrate(db);
  return createSpcndCore({
    db,
    logger,
    plugins: [
      {
        id: 'test/transport',
        version: '0.0.0',
        setup({ container }) {
          container.register(EMAIL_TRANSPORT, transport);
        },
      },
      EmailPlugin,
    ],
  });
}

/** An email provider that is down. */
const DOWN: EmailTransport = {
  async send() {
    throw new Error('provider said: 503 for ada@example.com');
  },
};

function recordingLogger() {
  const errors: string[] = [];
  const quiet = () => {};
  const logger: Logger = {
    log: quiet,
    debug: quiet,
    info: quiet,
    warn: quiet,
    error: (message) => {
      errors.push(message);
    },
  };
  return { logger, errors };
}

const BILLING = {
  firstName: 'Ada',
  lastName: 'Lovelace',
  address1: '1 Way',
  city: 'SF',
  state: 'CA',
  postcode: '94103',
  country: 'US',
  email: 'ada@example.com',
  phone: '',
};

describe('email package', () => {
  it('declares all 22 WC template ids', () => {
    expect(Object.keys(EMAIL_TEMPLATES)).toHaveLength(22);
    expect(EMAIL_TEMPLATES.new_order.customerFacing).toBe(false);
    expect(EMAIL_TEMPLATES.customer_processing_order.customerFacing).toBe(true);
  });

  it("is sent in the shop's name, or in one the owner chose for emails", async () => {
    const transport = new ConsoleTransport();
    const core = await createCore(transport);
    await core.settings.set('store_name', 'Mugs & Co');
    const signUp = (email: string) => core.customers.create({ email });
    await signUp('ada@example.com');
    await core.settings.set('email_from_name', 'Rita from Mugs & Co');
    await signUp('grace@example.com');
    expect(transport.sent.map((message) => message.fromName)).toEqual([
      'Mugs & Co',
      'Rita from Mugs & Co',
    ]);
    await core.close();
  });

  it('checkout sends new_order to the merchant and processing email to the customer', async () => {
    const transport = new ConsoleTransport();
    const core = await createCore(transport);
    await core.settings.set('merchant_email', 'owner@store.test');
    const product = await core.products.create({ name: 'Widget', regularPrice: '25.0000' });
    await core.cart.addToCart('e1', { productId: product.id, quantity: 2 });
    await core.checkout.processCheckout('e1', { billing: BILLING, paymentMethod: 'cod' });

    const to = transport.sent.map((m) => m.to);
    expect(to).toContain('owner@store.test');
    expect(to).toContain(BILLING.email);
    const newOrder = transport.sent.find((m) => m.to === 'owner@store.test');
    expect(newOrder?.subject).toMatch(/New order #\d+/);
    expect(newOrder?.html).toContain('Widget');
    expect(newOrder?.html).toContain('$50.00');
    const processing = transport.sent.find((m) => m.to === BILLING.email);
    expect(processing?.html).toContain('Ada');
    await core.close();
  });

  it('writes amounts the way the shop does', async () => {
    const transport = new ConsoleTransport();
    const core = await createCore(transport);
    await core.settings.set('currency', 'EUR');
    await core.settings.set('currency_pos', 'right_space');
    await core.settings.set('price_decimal_sep', ',');
    await core.settings.set('price_thousand_sep', '.');
    const product = await core.products.create({ name: 'Sofa', regularPrice: '1250.0000' });
    await core.cart.addToCart('e1', { productId: product.id });
    await core.checkout.processCheckout('e1', { billing: BILLING, paymentMethod: 'cod' });
    const processing = transport.sent.find((m) => m.to === BILLING.email);
    expect(processing?.html).toContain('1.250,00 €');
    await core.close();
  });

  it('fires the merchant new_order only once per order (order_events guard)', async () => {
    const transport = new ConsoleTransport();
    const core = await createCore(transport);
    await core.settings.set('merchant_email', 'owner@store.test');
    const order = await core.orders.create({ billing: { email: 'x@y.z' } });
    await core.orders.setStatus(order.id, 'processing');
    await core.orders.setStatus(order.id, 'on-hold');
    await core.orders.setStatus(order.id, 'processing');
    const merchantMails = transport.sent.filter(
      (m) => m.to === 'owner@store.test' && m.subject.includes('New order'),
    );
    expect(merchantMails).toHaveLength(1);
    await core.close();
  });

  it('says nothing about a checkout that was never paid for', async () => {
    const transport = new ConsoleTransport();
    const core = await createCore(transport);
    await core.settings.set('merchant_email', 'owner@store.test');
    const product = await core.products.create({ name: 'Widget', regularPrice: '25.0000' });
    await core.cart.addToCart('e1', { productId: product.id });
    const order = await core.orders.createFromCart(await core.cart.calculate('e1'), {
      billing: BILLING,
      createdVia: 'checkout',
    });
    await core.orders.setStatus(order.id, 'cancelled');
    expect(transport.sent).toHaveLength(0);

    // An order the owner has heard about.
    await core.orders.setStatus(order.id, 'on-hold');
    transport.sent.length = 0;
    await core.orders.setStatus(order.id, 'cancelled');
    expect(transport.sent.map((m) => m.to)).toEqual(['owner@store.test']);
    await core.close();
  });

  it('respects per-template enabled config and placeholder overrides', async () => {
    const transport = new ConsoleTransport();
    const core = await createCore(transport);
    await core.settings.set('email_settings', {
      customer_processing_order: { enabled: false },
      customer_completed_order: { subject: 'Done! {site_title} #{order_number}' },
    });
    await core.settings.set('store_name', 'Acme');
    const order = await core.orders.create({ billing: { email: 'c@u.st' } });
    await core.orders.setStatus(order.id, 'processing');
    expect(transport.sent.filter((m) => m.to === 'c@u.st')).toHaveLength(0);
    await core.orders.setStatus(order.id, 'completed');
    const done = transport.sent.find((m) => m.to === 'c@u.st');
    expect(done?.subject).toBe(`Done! Acme #${order.id}`);
    await core.close();
  });

  it('sends the new-account email on customer creation', async () => {
    const transport = new ConsoleTransport();
    const core = await createCore(transport);
    await core.customers.create({ email: 'new@user.io', firstName: 'Nia' });
    const mail = transport.sent.find((m) => m.to === 'new@user.io');
    expect(mail?.html).toContain('Nia');
    expect(mail?.subject).toMatch(/account has been created/);
    await core.close();
  });

  describe('when the email provider is down', () => {
    it('checkout still finishes: stock, sales and cart are all settled', async () => {
      const { logger, errors } = recordingLogger();
      const core = await createCore(DOWN, logger);
      await core.settings.set('merchant_email', 'owner@store.test');
      const product = await core.products.create({
        name: 'Widget',
        regularPrice: '25.0000',
        manageStock: true,
        stockQuantity: 5,
      });
      await core.cart.addToCart('down1', { productId: product.id, quantity: 2 });

      const { result, order } = await core.checkout.processCheckout('down1', {
        billing: BILLING,
        paymentMethod: 'cod',
      });

      expect(result).toBe('success');
      expect(order.status).toBe('processing');
      const after = await core.products.get(product.id);
      expect(after.stockQuantity).toBe(3);
      expect(after.totalSales).toBe(2);
      expect(await core.cart.isEmpty('down1')).toBe(true);
      expect(errors.some((line) => line.includes('customer_processing_order'))).toBe(true);
      await core.close();
    });

    it('leaves a system note on the order without the provider error', async () => {
      const core = await createCore(DOWN, recordingLogger().logger);
      const order = await core.orders.create({ billing: { email: 'x@y.z' } });
      await core.orders.setStatus(order.id, 'processing');
      const notes = await core.orders.getNotes(order.id);
      const unsent = notes.find((n) => n.note.includes('"customer_processing_order"'));
      expect(unsent?.type).toBe('system');
      expect(unsent?.note).toContain('could not be sent');
      expect(notes.some((n) => n.note.includes('503'))).toBe(false);
      await core.close();
    });

    it('a refund is recorded once and does not fail', async () => {
      const core = await createCore(DOWN, recordingLogger().logger);
      const product = await core.products.create({ name: 'Widget', regularPrice: '25.0000' });
      await core.cart.addToCart('down2', { productId: product.id });
      const { order } = await core.checkout.processCheckout('down2', {
        billing: BILLING,
        paymentMethod: 'cod',
      });
      await core.orders.createRefund(order.id, { amount: '10.0000' });
      await core.orders.createRefund(order.id, { amount: '15.0000' });
      expect(await core.orders.getRefunds(order.id)).toHaveLength(2);
      expect((await core.orders.get(order.id)).status).toBe('refunded');
      await core.close();
    });

    it('sign-up and password reset do not fail', async () => {
      const core = await createCore(DOWN, recordingLogger().logger);
      const customer = await core.customers.create({ email: 'new@user.io', firstName: 'Nia' });
      expect(customer.id).toBeGreaterThan(0);
      await expect(
        core.bus.emit(resetPasswordNotification, { customer, resetKey: 'k' }),
      ).resolves.toBeUndefined();
      await core.close();
    });
  });
});
