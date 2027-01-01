import {
  type CreateRefundInput,
  ORDER_ORDERS,
  type OrderListQuery,
  PAYMENT_SERVICE,
  SpcndError,
  refundedByLine,
} from '@spacendigital/core';
import { Money, ORDER_STATUSES, type OrderStatus } from '@spacendigital/types';
import type { Context } from 'hono';
import { createRouter, intParam, manyAnswer, pageQuery, setListHeaders } from '../shared.js';
import {
  type Reader,
  id as anId,
  date,
  entry,
  flag,
  jsonBody,
  list,
  number,
  oneOf,
  optional,
  price,
  readFields,
  someIds,
  text,
} from './fields.js';

/** One status or several with commas between them; `any` is all but the bin. */
const statuses: Reader = (value, field) => {
  const wanted = String(value).split(',');
  return wanted.includes('any')
    ? undefined
    : wanted.map((one) => oneOf(ORDER_STATUSES)(one, field));
};

const readQuery = entry({
  status: optional(statuses),
  customer: anId,
  product: anId,
  after: date,
  before: date,
  search: text(200),
  orderby: oneOf(ORDER_ORDERS),
  order: oneOf(['asc', 'desc']),
});

const amountMinor = number({ min: 0, max: Number.MAX_SAFE_INTEGER, whole: true });

const refundFields = {
  amount: price,
  reason: optional(text(5000)),
  refundedBy: optional(anId),
  refundedPayment: flag,
  apiRefund: flag,
  restock: flag,
  lineItems: list(
    entry({
      orderItemId: anId,
      quantity: number({ min: 0, whole: true }),
      totalMinor: amountMinor,
      taxMinor: amountMinor,
    }),
  ),
};

async function refundInput(c: Context): Promise<CreateRefundInput & { apiRefund?: boolean }> {
  return readFields(await jsonBody(c), refundFields);
}

/** /api/v1 orders + notes + refunds + status transitions. */
export function orderRoutes() {
  const app = createRouter();

  app.get('/orders', async (c) => {
    const core = c.get('core');
    const { page, perPage } = pageQuery(c);
    const {
      customer: customerId,
      product: productId,
      orderby: orderBy,
      ...rest
    } = readQuery(c.req.query(), 'query') as Record<string, never>;
    const query: OrderListQuery = { ...rest, page, perPage, customerId, productId, orderBy };
    const result = await core.orders.list(query);
    setListHeaders(c, result.total, result.totalPages, result.page);
    return c.json(await core.orders.summarize(result.items));
  });

  /** For the tabs above the list. */
  app.get('/orders-counts', async (c) => c.json(await c.get('core').orders.counts()));

  /** The same status for up to 100 orders. Says which ones couldn't be changed, and why. */
  app.post('/orders/bulk', async (c) => {
    const core = c.get('core');
    const body = await jsonBody(c);
    const { ids, status, note } = readFields(
      { ...body, ids: body.ids ?? [], status: body.status ?? '' },
      { ids: someIds, status: oneOf(ORDER_STATUSES), note: text(5000) },
    ) as { ids: number[]; status: OrderStatus; note?: string };
    return c.json(manyAnswer(await core.orders.setStatuses(ids, status, note), core));
  });

  app.post('/orders', async (c) => {
    const body = await c.req.json();
    return c.json(await c.get('core').orders.create(body), 201);
  });

  app.get('/orders/:id', async (c) => {
    const core = c.get('core');
    const id = intParam(c, 'id');
    const order = await core.orders.get(id);
    const payments = core.container.tryResolve(PAYMENT_SERVICE);
    const refunded = refundedByLine(await core.orders.getRefunds(id));
    const nothing = { quantity: 0, totalMinor: 0, taxMinor: 0 };
    const items = await core.orders.getItems(id);
    return c.json({
      ...order,
      items: items.map((item) => ({ ...item, refunded: refunded.get(item.id) ?? nothing })),
      /** Whether `apiRefund` can send money back through the order's gateway. */
      gatewayRefunds: (await payments?.supports(order.paymentMethod, 'refunds')) ?? false,
    });
  });

  app.put('/orders/:id/status', async (c) => {
    const body = (await c.req.json()) as { status: OrderStatus; note?: string };
    return c.json(
      await c.get('core').orders.setStatus(intParam(c, 'id'), body.status, body.note, true),
    );
  });

  app.post('/orders/:id/payment-complete', async (c) => {
    const core = c.get('core');
    const id = intParam(c, 'id');
    const body = (await c.req.json().catch(() => ({}))) as { transactionId?: string };
    const ok = await core.orders.paymentComplete(id, body.transactionId);
    return c.json({ ok, order: await core.orders.get(id) });
  });

  app.post('/orders/:id/recalculate', async (c) => {
    return c.json(await c.get('core').orders.calculateTotals(intParam(c, 'id')));
  });

  app.delete('/orders/:id', async (c) => {
    const core = c.get('core');
    const id = intParam(c, 'id');
    const order = await core.orders.get(id);
    if (c.req.query('force') === 'true') await core.orders.delete(id);
    else await core.orders.trash(id);
    return c.json(order);
  });

  // --- Notes ----------------------------------------------------------------
  app.get('/orders/:id/notes', async (c) => {
    return c.json(await c.get('core').orders.getNotes(intParam(c, 'id')));
  });

  app.post('/orders/:id/notes', async (c) => {
    const body = (await c.req.json()) as { note: string; type?: 'private' | 'customer' };
    return c.json(
      await c.get('core').orders.addNote(intParam(c, 'id'), body.note, body.type ?? 'private'),
      201,
    );
  });

  app.delete('/orders/:id/notes/:noteId', async (c) => {
    await c.get('core').orders.deleteNote(intParam(c, 'noteId'));
    return c.json({ deleted: true });
  });

  // --- Refunds --------------------------------------------------------------
  app.get('/orders/:id/refunds', async (c) => {
    return c.json(await c.get('core').orders.getRefunds(intParam(c, 'id')));
  });

  /** What a refund would come to, line by line. Nothing is paid or saved. */
  app.post('/orders/:id/refunds/calculate', async (c) => {
    const core = c.get('core');
    const order = await core.orders.get(intParam(c, 'id'));
    const { amountMinor, lines } = await core.orders.planRefund(order, await refundInput(c));
    return c.json({ amountMinor, lines });
  });

  app.post('/orders/:id/refunds', async (c) => {
    const core = c.get('core');
    const id = intParam(c, 'id');
    const { apiRefund, ...input } = await refundInput(c);
    if (apiRefund) {
      // WC api_refund: charge the refund back through the order's gateway first;
      // if the gateway refuses, no refund row is written.
      const order = await core.orders.get(id);
      const payments = core.container.tryResolve(PAYMENT_SERVICE);
      if (!payments) throw new SpcndError('No payment service configured.', 'refund_failed', 400);
      const { amountMinor } = await core.orders.planRefund(order, input);
      const result = await payments.processRefund(
        order.paymentMethod,
        order,
        amountMinor,
        input.reason,
      );
      if (result.unanswered) {
        throw new SpcndError(result.message ?? 'No answer.', 'refund_unanswered', 502);
      }
      if (!result.ok) {
        throw new SpcndError(
          result.message ?? 'The gateway refused the refund.',
          'refund_failed',
          400,
        );
      }
      const amount = Money.fromMinor(amountMinor).toDbString();
      const refund = { ...input, amount, refundedPayment: true };
      return c.json(await core.orders.createRefund(id, refund, result.sent), 201);
    }
    return c.json(await core.orders.createRefund(id, input), 201);
  });

  return app;
}
