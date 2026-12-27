import {
  EMAIL_SERVICE,
  EMAIL_TRANSPORT,
  type EmailTransport,
  LOGGER,
  MARKETING_EMAIL_TRANSPORT,
  ORDER_SERVICE,
  SETTINGS_SERVICE,
  customerCreated,
  newCustomerNote,
  orderFullyRefunded,
  orderPartiallyRefunded,
  orderStatusChanged,
  resetPasswordNotification,
} from '@spacendigital/core';
import { defineSpcndPlugin } from '@spacendigital/plugin-system';
import { DbEmailService } from './service.js';
import type { EmailTemplateId } from './templates/definitions.js';
import { ConsoleTransport } from './transports.js';

export { EMAIL_TEMPLATES, type EmailTemplateId } from './templates/definitions.js';
export { DbEmailService, type TemplateSettings } from './service.js';
export {
  ConsoleTransport,
  ResendTransport,
  SendGridTransport,
  SmtpTransport,
} from './transports.js';

/**
 * Email plugin (RESUME step 8): registers the EmailService (console transport
 * unless one is already in the container) and subscribes the §3.2 trigger
 * table onto bus events. new_order fires once per order, guarded by the
 * new_order_email_sent row in order_events.
 *
 * An email that can't be sent is logged, and noted on its order, but never
 * thrown: the bus awaits its handlers, so a throw here would stop the
 * checkout, refund or sign-up that the email only reports on.
 *
 * Triggers wired here cover the events that exist in v1; review-request,
 * abandoned-cart, fulfillment and POS templates send via
 * sendTransactional() from their features when those land.
 */
export const EmailPlugin = defineSpcndPlugin({
  id: 'spacendigital/email',
  version: '0.1.0',
  setup({ bus, container }) {
    if (!container.has(EMAIL_TRANSPORT)) {
      container.register(EMAIL_TRANSPORT, new ConsoleTransport(container.tryResolve(LOGGER)));
    }
    if (!container.has(MARKETING_EMAIL_TRANSPORT)) {
      container.registerFactory(MARKETING_EMAIL_TRANSPORT, (c) => c.resolve(EMAIL_TRANSPORT));
    }
    container.registerFactory(EMAIL_SERVICE, (c) => {
      return new DbEmailService({
        settings: c.resolve(SETTINGS_SERVICE),
        orders: c.resolve(ORDER_SERVICE),
        transport: () => c.resolve(EMAIL_TRANSPORT),
      });
    });
    const emails = () => container.resolve(EMAIL_SERVICE);
    const orders = () => container.resolve(ORDER_SERVICE);
    const settings = () => container.resolve(SETTINGS_SERVICE);

    const send = async (templateId: EmailTemplateId, payload: Record<string, unknown>) => {
      try {
        await emails().sendTransactional(templateId, payload);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        const { orderId } = payload;
        const log = container.tryResolve(LOGGER);
        log?.error(`Email "${templateId}" was not sent: ${reason}`, { orderId });
        if (typeof orderId !== 'number') return;
        try {
          await orders().addNote(
            orderId,
            `The "${templateId}" email could not be sent. The reason is in the server log.`,
            'system',
          );
        } catch (noteError) {
          log?.error(`Order ${orderId}: the unsent email could not be noted.`, { noteError });
        }
      }
    };

    bus.on(orderStatusChanged, async ({ orderId, from, to, order }) => {
      // Nobody has had an email about a checkout that was never paid for, so
      // nobody needs to hear that it's gone.
      const unheardOf = from === 'pending' && order.createdVia === 'checkout';
      // Merchant "new order": pending/failed → processing|completed|on-hold, once.
      if (
        ['pending', 'failed'].includes(from) &&
        ['processing', 'completed', 'on-hold'].includes(to)
      ) {
        if (await orders().recordEvent(orderId, 'new_order_email_sent')) {
          await send('new_order', { orderId });
        }
      }
      if (to === 'cancelled' && ['pending', 'on-hold'].includes(from) && !unheardOf) {
        await send('cancelled_order', { orderId });
      }
      if (to === 'failed') {
        await send('failed_order', { orderId });
        await send('customer_failed_order', { orderId });
      }
      if (to === 'on-hold') await send('customer_on_hold_order', { orderId });
      if (to === 'processing') {
        await send('customer_processing_order', { orderId });
      }
      if (to === 'completed') await send('customer_completed_order', { orderId });
      if (to === 'cancelled' && !unheardOf) await send('customer_cancelled_order', { orderId });
    });

    bus.on(orderFullyRefunded, async ({ orderId }) => {
      await send('customer_refunded_order', { orderId });
    });
    bus.on(orderPartiallyRefunded, async ({ orderId }) => {
      await send('customer_partially_refunded_order', { orderId });
    });
    bus.on(newCustomerNote, async ({ orderId, customerNote }) => {
      await send('customer_note', { orderId, note: customerNote });
    });
    bus.on(customerCreated, async (customer) => {
      await send('customer_new_account', {
        to: customer.email,
        customerName: customer.firstName || customer.displayName,
      });
    });
    bus.on(resetPasswordNotification, async ({ customer, resetKey }) => {
      // The auth package generates the key; the link points at the store's
      // lost-password page, which posts it back to /api/v1/auth/reset-password.
      const storeUrl = (await settings().getString('store_url')).replace(/\/+$/, '');
      const resetUrl = `${storeUrl}/lost-password?key=${encodeURIComponent(resetKey)}&id=${customer.id}`;
      await send('customer_reset_password', {
        to: customer.email,
        customerName: customer.firstName || customer.displayName,
        extra: { resetUrl },
      });
    });
  },
});

/** Pre-register a non-default transport before EmailPlugin runs, and one for advertising. */
export function provideTransport(transport?: EmailTransport, marketing?: EmailTransport) {
  return defineSpcndPlugin({
    id: 'spacendigital/email-transport',
    version: '0.1.0',
    setup({ container }) {
      if (transport) container.register(EMAIL_TRANSPORT, transport);
      if (marketing) container.register(MARKETING_EMAIL_TRANSPORT, marketing);
    },
  });
}

export default EmailPlugin;
