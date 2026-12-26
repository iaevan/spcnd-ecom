import {
  type GatewayRefund,
  type Order,
  type PaymentContext,
  type PaymentResult,
  hmacSha256Hex,
  timingSafeEqualStr,
} from '@spacendigital/core';
import { Money } from '@spacendigital/types';
import { and, eq } from 'drizzle-orm';
import {
  type GatewayDeps,
  type PaymentGateway,
  ProviderError,
  type RefundResult,
  ask,
  failedRefund,
  getOrderMeta,
  setOrderMeta,
  toSmallestUnit,
} from '../gateway.js';

/** Stripe's zero-decimal currencies (charged in whole units). */
const STRIPE_ZERO_DECIMAL = [
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'JPY',
  'KMF',
  'KRW',
  'MGA',
  'PYG',
  'RWF',
  'UGX',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF',
];

export interface StripeGatewayOptions {
  /** Secret API key (sk_live_… / sk_test_… / rk_…). Keep it out of the database. */
  secretKey: string;
  /** Publishable key returned to the client for Stripe.js confirmation. */
  publishableKey?: string;
  /** Endpoint signing secret (whsec_…) for POST /api/webhooks/stripe. */
  webhookSecret?: string;
  /** Signature timestamp tolerance; Stripe's default is 300 seconds. */
  webhookToleranceSeconds?: number;
  apiBase?: string;
  fetch?: typeof fetch;
  title?: string;
  description?: string;
}

interface StripeRefund {
  id: string;
  status: string;
  metadata?: Record<string, string>;
}

interface StripeIntent {
  id: string;
  status: string;
  amount: number;
  currency: string;
  client_secret?: string;
  payment_method?: string | null;
  metadata?: Record<string, string>;
  next_action?: { redirect_to_url?: { url?: string } } | null;
  last_payment_error?: { message?: string } | null;
}

interface StripeError {
  error?: { message?: string; code?: string };
}

const META_INTENT = '_stripe_intent_id';
const META_CUSTOMER = '_stripe_customer_id';

/** Verify a `Stripe-Signature` header (v1 scheme) against the raw body. */
export async function verifyStripeSignature(
  payload: string,
  header: string | null,
  secret: string,
  toleranceSeconds = 300,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!header) return false;
  let timestamp = '';
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const [k, v] = part.split('=', 2);
    if (k === 't' && v) timestamp = v;
    if (k === 'v1' && v) signatures.push(v);
  }
  const t = Number(timestamp);
  if (!Number.isInteger(t) || signatures.length === 0) return false;
  if (Math.abs(nowSeconds - t) > toleranceSeconds) return false;
  const expected = await hmacSha256Hex(secret, `${timestamp}.${payload}`);
  return signatures.some((sig) => timingSafeEqualStr(sig, expected));
}

/** Stripe PaymentIntents gateway (fetch client, no SDK — DECISION-8). */
export class StripeGateway implements PaymentGateway {
  readonly id = 'stripe';
  readonly methodTitle = 'Stripe';
  readonly supports = ['products', 'refunds', 'tokenization'] as const;
  readonly hasFields = true;
  readonly defaults;

  constructor(private readonly options: StripeGatewayOptions) {
    if (!options.secretKey) throw new Error('StripeGateway needs a secretKey');
    this.defaults = {
      enabled: true,
      title: options.title ?? 'Credit card',
      description: options.description ?? 'Pay securely with your card.',
      instructions: '',
    };
  }

  private async call<T>(
    path: string,
    params: Record<string, string | number | boolean | undefined>,
    idempotencyKey?: string,
    method: 'POST' | 'GET' = 'POST',
  ): Promise<T> {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) body.append(k, String(v));
    const doFetch = this.options.fetch ?? fetch;
    const url = `${this.options.apiBase ?? 'https://api.stripe.com'}${path}`;
    const res = await ask(doFetch, method === 'GET' ? `${url}?${body}` : url, {
      method,
      headers: {
        Authorization: `Bearer ${this.options.secretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Stripe-Version': '2024-06-20',
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: method === 'GET' ? undefined : body.toString(),
    });
    const json = (await res.json().catch(() => ({}))) as T & StripeError;
    if (!res.ok) {
      const message = json.error?.message ?? `Stripe request failed (${res.status})`;
      throw new ProviderError(message, res.status);
    }
    return json;
  }

  private amount(order: Order): number {
    const decimals = STRIPE_ZERO_DECIMAL.includes(order.currency.toUpperCase()) ? 0 : 2;
    return toSmallestUnit(order.total, decimals);
  }

  private async ensureCustomer(customerId: number, order: Order, deps: GatewayDeps) {
    const { db } = deps;
    const s = db.schema;
    const rows = await db.drizzle
      .select({ value: s.customerMeta.value })
      .from(s.customerMeta)
      .where(and(eq(s.customerMeta.customerId, customerId), eq(s.customerMeta.key, META_CUSTOMER)));
    if (rows[0]?.value) return rows[0].value;
    const created = await this.call<{ id: string }>(
      '/v1/customers',
      { email: order.billingEmail ?? undefined, 'metadata[spcnd_customer_id]': customerId },
      `spcnd-customer-${customerId}`,
    );
    await db.drizzle
      .insert(s.customerMeta)
      .values({ customerId, key: META_CUSTOMER, value: created.id });
    return created.id;
  }

  async process(order: Order, context: PaymentContext, deps: GatewayDeps): Promise<PaymentResult> {
    const amount = this.amount(order);
    const params: Record<string, string | number | boolean | undefined> = {
      amount,
      currency: order.currency.toLowerCase(),
      description: `Order #${order.id}`,
      'metadata[order_id]': order.id,
      'metadata[order_key]': order.orderKey,
      receipt_email: order.billingEmail || undefined,
    };

    let paymentMethod =
      typeof context.fields?.paymentMethodId === 'string'
        ? context.fields.paymentMethodId
        : undefined;
    const customerId = context.customerId ?? null;
    if (context.paymentTokenId !== undefined) {
      if (!customerId) return { result: 'failure', message: 'Log in to use a saved card.' };
      const token = await deps.tokens.getForUser(context.paymentTokenId, customerId);
      if (token.gateway !== this.id) return { result: 'failure', message: 'Invalid saved card.' };
      paymentMethod = token.token;
    }
    if (customerId && (context.savePaymentMethod || context.paymentTokenId !== undefined)) {
      params.customer = await this.ensureCustomer(customerId, order, deps);
      if (context.savePaymentMethod) {
        params.setup_future_usage = 'off_session';
        params['metadata[save_payment_method]'] = 1;
      }
    }
    if (paymentMethod) {
      params.payment_method = paymentMethod;
      params.confirm = true;
      if (context.returnUrl) params.return_url = context.returnUrl;
    } else {
      params['automatic_payment_methods[enabled]'] = true;
    }

    let intent: StripeIntent;
    try {
      intent = await this.call<StripeIntent>(
        '/v1/payment_intents',
        params,
        `spcnd-order-${order.orderKey}-${amount}-${paymentMethod ?? 'client'}`,
      );
    } catch (err) {
      deps.log.warn('stripe: create intent failed', { orderId: order.id, error: String(err) });
      await deps.orders.addNote(
        order.id,
        `Stripe payment failed: ${(err as Error).message}`,
        'system',
      );
      return { result: 'failure', message: (err as Error).message };
    }
    await setOrderMeta(deps.db, order.id, META_INTENT, intent.id);
    return this.applyIntent(order, intent, deps);
  }

  /** Map an intent's status onto the order (shared by checkout and webhooks). */
  private async applyIntent(
    order: Order,
    intent: StripeIntent,
    deps: GatewayDeps,
  ): Promise<PaymentResult> {
    const publishable = this.options.publishableKey;
    switch (intent.status) {
      case 'succeeded':
        await this.completeOrder(order, intent, deps);
        return { result: 'success' };
      case 'processing':
        await deps.orders.setStatus(order.id, 'on-hold', 'Stripe payment is processing.');
        return { result: 'success' };
      case 'requires_action':
        return {
          result: 'success',
          pending: true,
          redirect: intent.next_action?.redirect_to_url?.url,
          data: {
            clientSecret: intent.client_secret,
            intentId: intent.id,
            publishableKey: publishable,
          },
        };
      case 'requires_payment_method':
        if (intent.last_payment_error) {
          return {
            result: 'failure',
            message: intent.last_payment_error.message ?? 'Your card was declined.',
          };
        }
        return {
          result: 'success',
          pending: true,
          data: {
            clientSecret: intent.client_secret,
            intentId: intent.id,
            publishableKey: publishable,
          },
        };
      default:
        return {
          result: 'success',
          pending: true,
          data: {
            clientSecret: intent.client_secret,
            intentId: intent.id,
            publishableKey: publishable,
          },
        };
    }
  }

  private async completeOrder(
    order: Order,
    intent: StripeIntent,
    deps: GatewayDeps,
  ): Promise<void> {
    if (intent.amount !== this.amount(order) || intent.currency !== order.currency.toLowerCase()) {
      await deps.orders.setStatus(
        order.id,
        'on-hold',
        `Stripe charged ${intent.amount} ${intent.currency} which does not match the order total.`,
      );
      return;
    }
    await deps.orders.paymentComplete(order.id, intent.id);
    if (intent.metadata?.save_payment_method === '1' && order.customerId && intent.payment_method) {
      try {
        const pm = await this.call<{
          id: string;
          card?: { last4?: string; exp_month?: number; exp_year?: number; brand?: string };
        }>(
          `/v1/payment_methods/${encodeURIComponent(intent.payment_method)}`,
          {},
          undefined,
          'GET',
        );
        await deps.tokens.add({
          userId: order.customerId,
          gateway: this.id,
          token: pm.id,
          last4: pm.card?.last4 ?? null,
          expiry:
            pm.card?.exp_month && pm.card.exp_year
              ? `${String(pm.card.exp_month).padStart(2, '0')}/${pm.card.exp_year}`
              : null,
          cardType: pm.card?.brand ?? null,
        });
      } catch (err) {
        deps.log.warn('stripe: saving payment method failed', { error: String(err) });
      }
    }
  }

  async refund(
    order: Order,
    amountMinor: number,
    reason: string | undefined,
    deps: GatewayDeps,
    sent: GatewayRefund,
  ): Promise<RefundResult> {
    const intentId = order.transactionId || (await getOrderMeta(deps.db, order.id, META_INTENT));
    if (!intentId) return { ok: false, message: 'No Stripe payment found for this order.' };
    const decimals = STRIPE_ZERO_DECIMAL.includes(order.currency.toUpperCase()) ? 0 : 2;
    const amount = toSmallestUnit(Money.fromMinor(amountMinor).toDbString(), decimals);
    try {
      const refund =
        (sent.retried ? await this.findRefund(intentId, sent.key) : undefined) ??
        (await this.call<StripeRefund>(
          '/v1/refunds',
          {
            payment_intent: intentId,
            amount,
            'metadata[order_id]': order.id,
            'metadata[reason]': reason,
            'metadata[refund_key]': sent.key,
          },
          `spcnd-refund-${sent.key}`,
        ));
      const ok = refund.status !== 'failed' && refund.status !== 'canceled';
      return { ok, refundId: refund.id };
    } catch (err) {
      return failedRefund('Stripe', err, sent);
    }
  }

  /**
   * Stripe may forget an idempotency key after a day, and until then it repeats
   * a server error even if the refund was made. So look before sending again.
   */
  private async findRefund(intentId: string, key: string): Promise<StripeRefund | undefined> {
    const { data } = await this.call<{ data: StripeRefund[] }>(
      '/v1/refunds',
      { payment_intent: intentId, limit: 100 },
      undefined,
      'GET',
    );
    return data.find((refund) => refund.metadata?.refund_key === key);
  }

  async webhook(request: Request, deps: GatewayDeps): Promise<Response> {
    if (!this.options.webhookSecret)
      return new Response('Stripe webhooks are not configured', { status: 404 });
    // Read a clone so the original body stays readable downstream (EDGE gap 7).
    const payload = await request.clone().text();
    const ok = await verifyStripeSignature(
      payload,
      request.headers.get('stripe-signature'),
      this.options.webhookSecret,
      this.options.webhookToleranceSeconds,
    );
    if (!ok) return new Response('Invalid signature', { status: 400 });
    let event: { type?: string; data?: { object?: StripeIntent } };
    try {
      event = JSON.parse(payload);
    } catch {
      return new Response('Invalid payload', { status: 400 });
    }
    const intent = event.data?.object;
    const orderId = Number(intent?.metadata?.order_id);
    if (!intent || !Number.isInteger(orderId) || orderId <= 0) return new Response('ok');
    const order = await deps.orders.find(orderId);
    if (!order || order.orderKey !== intent.metadata?.order_key) return new Response('ok');
    const known = await getOrderMeta(deps.db, order.id, META_INTENT);
    if (known && known !== intent.id) return new Response('ok');

    if (event.type === 'payment_intent.succeeded') {
      await this.completeOrder(order, intent, deps);
    } else if (event.type === 'payment_intent.payment_failed') {
      if (order.status === 'pending') {
        await deps.orders.setStatus(
          order.id,
          'failed',
          `Stripe payment failed: ${intent.last_payment_error?.message ?? 'declined'}`,
        );
      }
    } else if (event.type === 'payment_intent.processing') {
      if (order.status === 'pending') {
        await deps.orders.setStatus(order.id, 'on-hold', 'Stripe payment is processing.');
      }
    }
    return new Response('ok');
  }
}
