import { orderStatusChanged } from '@spacendigital/core';
import type { OrderStatus } from '@spacendigital/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, json } from './helpers.js';

/** Finding orders and changing many at once, as staff do in the admin. */

type App = Awaited<ReturnType<typeof createApp>>;
type Row = Record<string, unknown> & { id: number };

let open: App;
let mug: number;
let shirt: number;
beforeEach(async () => {
  open = await createApp();
  const { products } = open.core;
  mug = (await products.create({ name: 'Blue mug', regularPrice: '9.0000' })).id;
  shirt = (await products.create({ name: 'Shirt', regularPrice: '20.0000' })).id;
});
afterEach(async () => {
  await open.core.close();
});

const call = async <T = Record<string, unknown>>(method: string, path: string, body?: unknown) => {
  const response = await open.app.request(`/api/v1${path}`, {
    ...(body === undefined ? {} : json(body)),
    method,
  });
  return { status: response.status, body: (await response.json()) as T, response };
};
const ids = async (query = '') =>
  (await call<Row[]>('GET', `/orders?orderby=id&order=asc${query}`)).body.map((o) => o.id);

async function order(
  status: OrderStatus,
  billing: Record<string, string>,
  lines: [number, number][] = [[mug, 1]],
) {
  const { orders } = open.core;
  const { id } = await orders.create({ billing });
  for (const [product, quantity] of lines) await orders.addProduct(id, product, quantity);
  await orders.calculateTotals(id);
  if (status !== 'pending') await orders.setStatus(id, status);
  return id;
}

const ada = { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', phone: '555 0100' };
const riya = {
  firstName: 'Riya',
  lastName: 'Sen',
  email: 'riya@example.com',
  company: 'Clay & Co',
};

describe('finding orders', () => {
  it('looks at the number, the name, the email, the phone and what was bought', async () => {
    const first = await order('processing', ada);
    const second = await order('completed', riya, [[shirt, 2]]);
    for (const [words, found] of [
      [`%23${second}`, [second]],
      [String(first), [first]],
      ['lovelace ada', [first]],
      ['ADA', [first]],
      ['riya@', [second]],
      ['555 0100', [first]],
      ['clay', [second]],
      ['blue mug', [first]],
      ['ada shirt', []],
      ['_', []],
    ] as const) {
      expect(await ids(`&search=${words}`), words).toEqual(found);
    }
  });

  it('goes by status, day and product, and says how many items each has', async () => {
    const first = await order('processing', ada, [
      [mug, 2],
      [shirt, 1],
    ]);
    const second = await order('on-hold', riya, [[shirt, 1]]);
    expect(await ids('&status=processing,on-hold')).toEqual([first, second]);
    expect(await ids(`&product=${mug}`)).toEqual([first]);
    const hour = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
    expect(await ids(`&after=${hour(-1)}&before=${hour(1)}`)).toEqual([first, second]);
    expect(await ids(`&after=${hour(1)}`)).toEqual([]);
    expect(await ids(`&before=${hour(-1)}`)).toEqual([]);

    const { body, response } = await call<Row[]>('GET', '/orders?orderby=total&per_page=1');
    expect(body).toMatchObject([{ id: first, itemCount: 3, total: '38.0000' }]);
    expect(response.headers.get('X-WP-Total')).toBe('2');
    for (const query of ['status=sent', 'orderby=colour', 'after=yesterday']) {
      expect((await call('GET', `/orders?${query}`)).status, query).toBe(400);
    }
  });

  it('leaves the bin and unfinished orders out, and counts each status for the tabs', async () => {
    const kept = await order('processing', ada);
    const binned = await order('processing', riya);
    const { orders } = open.core;
    await orders.create({ status: 'checkout-draft' });
    expect((await call('DELETE', `/orders/${binned}`)).status).toBe(200);
    expect(await ids()).toEqual([kept]);
    expect(await ids('&status=trash')).toEqual([binned]);
    expect((await call('GET', '/orders-counts')).body).toMatchObject({
      all: 1,
      processing: 1,
      completed: 0,
      trash: 1,
    });
    expect((await open.raw.request('/api/v1/orders-counts')).status).toBe(401);
  });
});

describe('changing many orders at once', () => {
  it('sets a status on each, once, and says which ones it could not change', async () => {
    const first = await order('processing', ada);
    const second = await order('processing', riya);
    const told: number[] = [];
    open.core.bus.on(orderStatusChanged, ({ orderId }) => {
      told.push(orderId);
    });
    const { status, body } = await call('POST', '/orders/bulk', {
      ids: [first, second, first, 999],
      status: 'completed',
      note: 'Sent with the morning post.',
    });
    expect(status).toBe(200);
    expect(body).toMatchObject({
      changed: [first, second],
      failed: [{ id: 999, code: 'order_not_found' }],
    });
    expect(told).toEqual([first, second]);
    expect(await ids('&status=completed')).toEqual([first, second]);
    const notes = (await call<{ note: string }[]>('GET', `/orders/${first}/notes`)).body;
    expect(notes.map((n) => n.note).join()).toContain('Sent with the morning post.');
  });

  it('refuses a status that does not exist, before anything changes', async () => {
    const id = await order('processing', ada);
    for (const [body, field] of [
      [{ ids: [id], status: 'sent' }, 'status'],
      [{ ids: [id] }, 'status'],
      [{ ids: [], status: 'completed' }, 'ids'],
    ] as const) {
      expect(await call('POST', '/orders/bulk', body)).toMatchObject({
        status: 400,
        body: { field },
      });
    }
    expect(await ids('&status=processing')).toEqual([id]);
  });
});
