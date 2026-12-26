/**
 * spcnd-ecom — a free and open source commerce engine for JavaScript.
 *
 * One install re-exporting the public surfaces of the sub-packages. Power users
 * can depend on `@spacendigital/*` packages directly. Node-only helpers (admin
 * static handler) live at `spcnd-ecom/node`.
 */
export { createSpcndApp, type SpcndApp, type SpcndAppConfig } from './app.js';

export * from '@spacendigital/core';
export {
  describeTables,
  migrate,
  mysql,
  postgres,
  rollback,
  runSeed,
  sqlite,
} from '@spacendigital/db';
export type { DbConfig, DbDialect, SeedData, SpcndDb } from '@spacendigital/db';
export { defineSpcndPlugin, type SpcndPlugin } from '@spacendigital/plugin-system';
export {
  addRoutes,
  createApi,
  createRestV1,
  createRestV3,
  createRouter,
  createWebhookRouter,
  requireStaff,
  shopperOf,
  type CreateApiOptions,
} from '@spacendigital/api';
export {
  AUTH_SERVICE,
  AuthService,
  can,
  createAuthPlugin,
  hashPassword,
  isStaff,
  verifyPassword,
  type Capability,
} from '@spacendigital/auth';
export {
  PAYMENT_TOKENS,
  PayPalGateway,
  StripeGateway,
  createPaymentsPlugin,
  type PaymentGateway,
} from '@spacendigital/payments';
export {
  ConsoleTransport,
  ResendTransport,
  SendGridTransport,
  SmtpTransport,
} from '@spacendigital/email/transports';
export { createWcCompat } from '@spacendigital/compat-wc';
