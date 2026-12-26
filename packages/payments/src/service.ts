import type {
  GatewayRefund,
  Order,
  PaymentContext,
  PaymentGatewayInfo,
  PaymentResult,
  PaymentService,
} from '@spacendigital/core';
import type { GatewayConfig, GatewayDeps, PaymentGateway } from './gateway.js';

/**
 * PaymentService over a list of gateways. Presentation config (enabled,
 * title, description, instructions) is read from the `gateway_{id}_settings`
 * setting so admins can change it; credentials live only on the gateway
 * instances.
 */
export class GatewayPaymentService implements PaymentService {
  private readonly gateways = new Map<string, PaymentGateway>();

  constructor(
    gateways: PaymentGateway[],
    private readonly deps: GatewayDeps,
  ) {
    for (const gateway of gateways) this.gateways.set(gateway.id, gateway);
  }

  get(id: string): PaymentGateway | undefined {
    return this.gateways.get(id);
  }

  list(): PaymentGateway[] {
    return [...this.gateways.values()];
  }

  async config(gateway: PaymentGateway): Promise<GatewayConfig> {
    const raw = await this.deps.settings.get(`gateway_${gateway.id}_settings`);
    if (raw === undefined || raw === null || raw === '') return gateway.defaults;
    let parsed: Partial<GatewayConfig> = {};
    if (typeof raw === 'string') {
      try {
        parsed = JSON.parse(raw) as Partial<GatewayConfig>;
      } catch {
        parsed = {};
      }
    } else if (typeof raw === 'object') {
      parsed = raw as Partial<GatewayConfig>;
    }
    return { ...gateway.defaults, ...parsed };
  }

  async availableGateways(): Promise<PaymentGatewayInfo[]> {
    const out: PaymentGatewayInfo[] = [];
    for (const gateway of this.gateways.values()) {
      const config = await this.config(gateway);
      if (!config.enabled) continue;
      out.push({
        id: gateway.id,
        title: config.title,
        description: config.description,
        methodTitle: gateway.methodTitle,
        enabled: true,
        supports: [...gateway.supports],
        hasFields: gateway.hasFields,
        instructions: config.instructions,
      });
    }
    return out;
  }

  async processPayment(
    gatewayId: string,
    order: Order,
    context: PaymentContext = {},
  ): Promise<PaymentResult> {
    const gateway = this.gateways.get(gatewayId);
    if (!gateway) return { result: 'failure', message: `Unknown payment gateway "${gatewayId}".` };
    const config = await this.config(gateway);
    if (!config.enabled) {
      return { result: 'failure', message: `Payment gateway "${gatewayId}" is disabled.` };
    }
    return gateway.process(order, context, this.deps, config);
  }

  async handleAction(
    gatewayId: string,
    action: string,
    order: Order,
    body: Record<string, unknown>,
  ): Promise<PaymentResult> {
    const gateway = this.gateways.get(gatewayId);
    if (!gateway?.action) return { result: 'failure', message: 'Unsupported payment action.' };
    if (order.paymentMethod !== gatewayId) {
      return { result: 'failure', message: 'This order was not placed with that gateway.' };
    }
    return gateway.action(action, order, body, this.deps);
  }

  async processRefund(
    gatewayId: string,
    order: Order,
    amountMinor: number,
    reason?: string,
  ): Promise<{ ok: boolean; message?: string; unanswered?: boolean; sent?: GatewayRefund }> {
    const gateway = this.gateways.get(gatewayId);
    if (!gateway?.refund || !gateway.supports.includes('refunds')) {
      return {
        ok: false,
        message: `Gateway "${gatewayId}" does not support automatic refunds; refund manually.`,
      };
    }
    const { orders } = this.deps;
    const sent = await orders.openGatewayRefund(order.id, amountMinor, reason);
    const result = await gateway.refund(order, amountMinor, sent.reason, this.deps, sent);
    if (result.unanswered) {
      if (!sent.retried && result.message) {
        await orders.addNote(order.id, result.message, 'system');
      }
    } else if (!result.ok) {
      await orders.dropGatewayRefund(order.id, sent);
    }
    if (result.ok) {
      await orders.addNote(
        order.id,
        `Refunded via ${gateway.methodTitle}${result.refundId ? ` (refund ${result.refundId})` : ''}.`,
        'system',
      );
    }
    return { ...result, sent };
  }

  async supports(gatewayId: string, feature: string): Promise<boolean> {
    return this.gateways.get(gatewayId)?.supports.includes(feature) ?? false;
  }
}
