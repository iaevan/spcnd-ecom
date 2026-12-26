import type { GatewayRefund, Order, PaymentContext, PaymentResult } from '@spacendigital/core';
import { Money } from '@spacendigital/types';
import {
  type GatewayDeps,
  type PaymentGateway,
  ProviderError,
  type RefundResult,
  ask,
  failedRefund,
  getOrderMeta,
  minorToDecimalString,
  setOrderMeta,
} from '../gateway.js';

/** How long a refund can be repeated with the same PayPal-Request-Id. */
const PAYPAL_REMEMBERS_MS = 45 * 86_400_000;

/** PayPal's zero-decimal currencies. */
const PAYPAL_ZERO_DECIMAL = ['HUF', 'JPY', 'TWD'];

export interface PayPalGatewayOptions {
  clientId: string;
  clientSecret: string;
  /** Use the sandbox API (api-m.sandbox.paypal.com). */
  sandbox?: boolean;
  /** Webhook id from the PayPal dashboard, for signature verification. */
  webhookId?: string;
  apiBase?: string;
  fetch?: typeof fetch;
  title?: string;
  description?: string;
}

interface PayPalLink {
  href: string;
  rel: string;
}

interface PayPalOrder {
  id: string;
  status: string;
  links?: PayPalLink[];
  purchase_units?: {
    custom_id?: string;
    invoice_id?: string;
    amount?: { currency_code: string; value: string };
    payments?: {
      captures?: { id: string; status: string; amount: { currency_code: string; value: string } }[];
    };
  }[];
}

const META_ORDER = '_paypal_order_id';
const META_CAPTURE = '_paypal_capture_id';

/** PayPal Orders v2 gateway (fetch client, no SDK — DECISION-8). */
export class PayPalGateway implements PaymentGateway {
  readonly id = 'paypal';
  readonly methodTitle = 'PayPal';
  readonly supports = ['products', 'refunds'] as const;
  readonly hasFields = false;
  readonly defaults;
  private token: { value: string; expiresAt: number } | undefined;

  constructor(private readonly options: PayPalGatewayOptions) {
    if (!options.clientId || !options.clientSecret) {
      throw new Error('PayPalGateway needs clientId and clientSecret');
    }
    this.defaults = {
      enabled: true,
      title: options.title ?? 'PayPal',
      description: options.description ?? 'Pay via PayPal.',
      instructions: '',
    };
  }

  private get base(): string {
    return (
      this.options.apiBase ??
      (this.options.sandbox ? 'https://api-m.sandbox.paypal.com' : 'https://api-m.paypal.com')
    );
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) return this.token.value;
    const doFetch = this.options.fetch ?? fetch;
    const res = await doFetch(`${this.base}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${btoa(`${this.options.clientId}:${this.options.clientSecret}`)}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });
    const json = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!res.ok || !json.access_token) throw new Error(`PayPal auth failed (${res.status})`);
    this.token = {
      value: json.access_token,
      expiresAt: Date.now() + (json.expires_in ?? 300) * 1000,
    };
    return json.access_token;
  }

  private async call<T>(path: string, body?: unknown, requestId?: string): Promise<T> {
    const doFetch = this.options.fetch ?? fetch;
    const token = await this.accessToken();
    const res = await ask(doFetch, `${this.base}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(requestId ? { 'PayPal-Request-Id': requestId } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as T & { message?: string };
    if (!res.ok) {
      const message = json.message ?? `PayPal request failed (${res.status})`;
      throw new ProviderError(message, res.status);
    }
    return json;
  }

  private value(order: Order, amount: string = order.total): string {
    const decimals = PAYPAL_ZERO_DECIMAL.includes(order.currency.toUpperCase()) ? 0 : 2;
    return minorToDecimalString(Money.fromDb(amount).minor, decimals);
  }

  async process(order: Order, context: PaymentContext, deps: GatewayDeps): Promise<PaymentResult> {
    try {
      const created = await this.call<PayPalOrder>(
        '/v2/checkout/orders',
        {
          intent: 'CAPTURE',
          purchase_units: [
            {
              reference_id: String(order.id),
              custom_id: String(order.id),
              invoice_id: order.orderKey,
              description: `Order #${order.id}`,
              amount: { currency_code: order.currency.toUpperCase(), value: this.value(order) },
            },
          ],
          application_context: {
            return_url: context.returnUrl,
            cancel_url: context.cancelUrl,
            user_action: 'PAY_NOW',
            shipping_preference: 'NO_SHIPPING',
          },
        },
        `spcnd-${order.orderKey}-${this.value(order)}`,
      );
      await setOrderMeta(deps.db, order.id, META_ORDER, created.id);
      const approve = created.links?.find((l) => l.rel === 'approve' || l.rel === 'payer-action');
      if (!approve)
        return { result: 'failure', message: 'PayPal did not return an approval link.' };
      return {
        result: 'success',
        pending: true,
        redirect: approve.href,
        data: { paypalOrderId: created.id },
      };
    } catch (err) {
      await deps.orders.addNote(
        order.id,
        `PayPal order creation failed: ${(err as Error).message}`,
        'system',
      );
      return { result: 'failure', message: (err as Error).message };
    }
  }

  /** `capture` after the buyer approves on PayPal. */
  async action(
    action: string,
    order: Order,
    _body: Record<string, unknown>,
    deps: GatewayDeps,
  ): Promise<PaymentResult> {
    if (action !== 'capture')
      return { result: 'failure', message: `Unknown PayPal action "${action}"` };
    const paypalOrderId = await getOrderMeta(deps.db, order.id, META_ORDER);
    if (!paypalOrderId) return { result: 'failure', message: 'No PayPal order for this order.' };
    if (order.datePaid) return { result: 'success' };
    try {
      const captured = await this.call<PayPalOrder>(
        `/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}/capture`,
        undefined,
        `spcnd-capture-${order.orderKey}`,
      );
      return this.applyCapture(order, captured, deps);
    } catch (err) {
      return { result: 'failure', message: (err as Error).message };
    }
  }

  private async applyCapture(
    order: Order,
    captured: PayPalOrder,
    deps: GatewayDeps,
  ): Promise<PaymentResult> {
    const capture = captured.purchase_units?.[0]?.payments?.captures?.[0];
    if (!capture) return { result: 'failure', message: 'PayPal capture missing.' };
    const matches =
      capture.amount.currency_code === order.currency.toUpperCase() &&
      capture.amount.value === this.value(order);
    if (capture.status === 'COMPLETED' && matches) {
      await setOrderMeta(deps.db, order.id, META_CAPTURE, capture.id);
      await deps.orders.paymentComplete(order.id, capture.id);
      return { result: 'success' };
    }
    if (capture.status === 'PENDING' || (capture.status === 'COMPLETED' && !matches)) {
      await deps.orders.setStatus(
        order.id,
        'on-hold',
        matches
          ? 'PayPal capture is pending.'
          : `PayPal captured ${capture.amount.value} ${capture.amount.currency_code}, which does not match the order total.`,
      );
      return { result: 'success' };
    }
    return { result: 'failure', message: `PayPal capture ${capture.status.toLowerCase()}.` };
  }

  async refund(
    order: Order,
    amountMinor: number,
    reason: string | undefined,
    deps: GatewayDeps,
    sent: GatewayRefund,
  ): Promise<RefundResult> {
    const captureId = order.transactionId || (await getOrderMeta(deps.db, order.id, META_CAPTURE));
    if (!captureId) return { ok: false, message: 'No PayPal capture found for this order.' };
    if (Date.now() - Date.parse(sent.startedAt) > PAYPAL_REMEMBERS_MS) {
      return {
        ok: false,
        unanswered: true,
        message:
          'PayPal no longer remembers this refund, which it never answered. Look for it in PayPal: if the customer was not paid, refund them there. Then record it here.',
      };
    }
    try {
      const refund = await this.call<{ id: string; status: string }>(
        `/v2/payments/captures/${encodeURIComponent(captureId)}/refund`,
        {
          amount: {
            currency_code: order.currency.toUpperCase(),
            value: this.value(order, Money.fromMinor(amountMinor).toDbString()),
          },
          note_to_payer: reason?.slice(0, 255),
        },
        `spcnd-refund-${sent.key}`,
      );
      const ok = refund.status !== 'FAILED' && refund.status !== 'CANCELLED';
      return { ok, refundId: refund.id };
    } catch (err) {
      return failedRefund('PayPal', err, sent);
    }
  }

  /** Verified through PayPal's verify-webhook-signature API. */
  async webhook(request: Request, deps: GatewayDeps): Promise<Response> {
    if (!this.options.webhookId)
      return new Response('PayPal webhooks are not configured', { status: 404 });
    const payload = await request.clone().text();
    let event: {
      event_type?: string;
      resource?: {
        id?: string;
        custom_id?: string;
        status?: string;
        amount?: { currency_code: string; value: string };
      };
    };
    try {
      event = JSON.parse(payload);
    } catch {
      return new Response('Invalid payload', { status: 400 });
    }
    const h = (name: string) => request.headers.get(name) ?? '';
    const verification = await this.call<{ verification_status?: string }>(
      '/v1/notifications/verify-webhook-signature',
      {
        auth_algo: h('paypal-auth-algo'),
        cert_url: h('paypal-cert-url'),
        transmission_id: h('paypal-transmission-id'),
        transmission_sig: h('paypal-transmission-sig'),
        transmission_time: h('paypal-transmission-time'),
        webhook_id: this.options.webhookId,
        webhook_event: event,
      },
    ).catch(() => ({ verification_status: 'FAILURE' }));
    if (verification.verification_status !== 'SUCCESS') {
      return new Response('Invalid signature', { status: 400 });
    }
    const resource = event.resource;
    const orderId = Number(resource?.custom_id);
    if (!resource?.id || !Number.isInteger(orderId) || orderId <= 0) return new Response('ok');
    const order = await deps.orders.find(orderId);
    if (!order) return new Response('ok');
    if (event.event_type === 'PAYMENT.CAPTURE.COMPLETED' && resource.amount) {
      await this.applyCapture(
        order,
        {
          id: '',
          status: 'COMPLETED',
          purchase_units: [
            {
              payments: {
                captures: [{ id: resource.id, status: 'COMPLETED', amount: resource.amount }],
              },
            },
          ],
        },
        deps,
      );
    } else if (event.event_type === 'PAYMENT.CAPTURE.DENIED' && order.status === 'pending') {
      await deps.orders.setStatus(order.id, 'failed', 'PayPal payment was denied.');
    }
    return new Response('ok');
  }
}
