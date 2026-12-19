import {
  INBOUND_WEBHOOKS,
  LOGGER,
  ORDER_SERVICE,
  PAYMENT_SERVICE,
  SETTINGS_SERVICE,
  SPCND_DB,
} from '@spacendigital/core';
import { createToken, defineSpcndPlugin } from '@spacendigital/plugin-system';
import type { GatewayDeps, PaymentGateway } from './gateway.js';
import { OFFLINE_GATEWAYS } from './gateways/offline.js';
import { GatewayPaymentService } from './service.js';
import { PaymentTokenService } from './tokens.js';

export * from './gateway.js';
export * from './gateways/offline.js';
export { PayPalGateway, type PayPalGatewayOptions } from './gateways/paypal.js';
export {
  StripeGateway,
  type StripeGatewayOptions,
  verifyStripeSignature,
} from './gateways/stripe.js';
export { GatewayPaymentService } from './service.js';
export * from './tokens.js';

/** DI token for saved payment methods (payment_tokens). */
export const PAYMENT_TOKENS = createToken<PaymentTokenService>('PaymentTokenService');

export interface PaymentsPluginOptions {
  /**
   * Extra gateways (e.g. `new StripeGateway({ secretKey })`). COD, BACS and
   * Cheque are always registered unless `offline: false`.
   */
  gateways?: PaymentGateway[];
  offline?: boolean;
}

/** Registers the PaymentService, the token service and gateway webhooks. */
export function createPaymentsPlugin(options: PaymentsPluginOptions = {}) {
  return defineSpcndPlugin({
    id: 'spacendigital/payments',
    version: '0.1.0',
    setup({ container }) {
      const gateways = [
        ...(options.offline === false ? [] : OFFLINE_GATEWAYS),
        ...(options.gateways ?? []),
      ];
      const deps = (): GatewayDeps => ({
        db: container.resolve(SPCND_DB),
        orders: container.resolve(ORDER_SERVICE),
        settings: container.resolve(SETTINGS_SERVICE),
        tokens: container.resolve(PAYMENT_TOKENS),
        log: container.resolve(LOGGER),
      });
      container.registerFactory(
        PAYMENT_TOKENS,
        (c) => new PaymentTokenService(c.resolve(SPCND_DB)),
      );
      container.registerFactory(PAYMENT_SERVICE, () => new GatewayPaymentService(gateways, deps()));
      const inbound = container.tryResolve(INBOUND_WEBHOOKS);
      for (const gateway of gateways) {
        if (gateway.webhook && inbound) {
          const handle = gateway.webhook.bind(gateway);
          inbound.set(gateway.id, (request) => handle(request, deps()));
        }
      }
    },
  });
}

/** Offline gateways only (COD enabled; BACS / Cheque off by default). */
export const PaymentsPlugin = createPaymentsPlugin();

export default PaymentsPlugin;
