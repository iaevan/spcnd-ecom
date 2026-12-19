import type { PaymentGateway } from '../gateway.js';

/** Configuration-only gateways: no third-party client, no credentials. */
function offline(
  id: string,
  methodTitle: string,
  defaults: { enabled: boolean; title: string; description: string; instructions: string },
  placeOrder: { status: 'processing' | 'on-hold'; note: string },
): PaymentGateway {
  return {
    id,
    methodTitle,
    supports: ['products'],
    hasFields: false,
    defaults,
    async process(order, _context, deps) {
      // WC: COD → processing; BACS / Cheque → on-hold awaiting payment. Stock
      // reduction rides on the status transition.
      await deps.orders.setStatus(order.id, placeOrder.status, placeOrder.note);
      return { result: 'success' };
    },
  };
}

export const codGateway = offline(
  'cod',
  'Cash on delivery',
  {
    enabled: true,
    title: 'Cash on delivery',
    description: 'Pay with cash upon delivery.',
    instructions: 'Pay with cash upon delivery.',
  },
  { status: 'processing', note: 'Payment to be made upon delivery.' },
);

export const bacsGateway = offline(
  'bacs',
  'Direct bank transfer',
  {
    enabled: false,
    title: 'Direct bank transfer',
    description: 'Make your payment directly into our bank account.',
    instructions: '',
  },
  { status: 'on-hold', note: 'Awaiting BACS payment.' },
);

export const chequeGateway = offline(
  'cheque',
  'Check payments',
  {
    enabled: false,
    title: 'Check payments',
    description: 'Please send a check to our store address.',
    instructions: '',
  },
  { status: 'on-hold', note: 'Awaiting check payment.' },
);

export const OFFLINE_GATEWAYS: PaymentGateway[] = [codGateway, bacsGateway, chequeGateway];
