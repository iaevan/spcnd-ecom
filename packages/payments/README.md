# @spacendigital/payments

Payment gateways and saved payment methods.

```ts
import { createPaymentsPlugin, StripeGateway, PayPalGateway } from '@spacendigital/payments';

createPaymentsPlugin({
  gateways: [
    new StripeGateway({ secretKey: process.env.STRIPE_SECRET_KEY!, webhookSecret: process.env.STRIPE_WEBHOOK_SECRET }),
    new PayPalGateway({ clientId, clientSecret, sandbox: true, webhookId }),
  ],
});
```

- Offline: Cash on delivery (processing), Bank transfer and Cheque (on hold).
- Stripe: PaymentIntents, saved cards on a Stripe customer, refunds, and
  `POST /api/webhooks/stripe` with signature checks (5 minute tolerance).
- PayPal: Orders v2 with approve and capture, amount checks, refunds, and webhook
  verification through PayPal's API.

Gateways call the providers with `fetch` only, so they run on Workers too.
Saved tokens are scoped to their owner.

Part of [spcnd-ecom](../../README.md).
