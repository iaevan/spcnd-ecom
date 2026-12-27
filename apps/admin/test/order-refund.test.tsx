import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type Root, createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrderDetailPage } from '../src/pages/OrderDetail.js';

const ORDER = {
  id: 7,
  status: 'processing',
  currency: 'USD',
  total: '40.0000',
  totalTax: '0.0000',
  discountTotal: '0.0000',
  shippingTotal: '0.0000',
  dateCreated: '2026-01-05T10:00:00.000Z',
  billingFirstName: 'Ada',
  billingLastName: 'Lovelace',
  billingEmail: 'ada@example.com',
  paymentMethodTitle: 'Stripe',
  customerNote: null,
  items: [],
};

const DOLLAR = {
  currency: 'USD',
  symbol: '$',
  position: 'left',
  decimals: 2,
  decimalSeparator: '.',
  thousandSeparator: ',',
};

describe('refunding an order', () => {
  let root: Root;
  let page: HTMLElement;
  /** Bodies posted to the refunds route. */
  let refunds: unknown[];

  /** Opens the order page against an API that answers like /api/v1. */
  async function openOrder(gatewayRefunds: boolean) {
    refunds = [];
    vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
      if (init.method === 'POST') {
        refunds.push(JSON.parse(String(init.body)));
        return Response.json({ id: 1 }, { status: 201 });
      }
      if (path.endsWith('/data/currencies/current')) return Response.json(DOLLAR);
      return Response.json(path.endsWith('/orders/7') ? { ...ORDER, gatewayRefunds } : []);
    });
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/orders/7']}>
          <Routes>
            <Route path="/orders/:id" element={<OrderDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await vi.waitFor(() => expect(page.textContent).toContain('Order #7'));
  }

  const button = (label: string) =>
    [...page.querySelectorAll('button')].find((b) => b.textContent === label);

  function typeAmount(value: string) {
    const input = page.querySelector<HTMLInputElement>('input[type="number"]');
    // React overrides `value` on the element, and only notices the native setter.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  }

  /** Clicks once the button is there and enabled. */
  const click = (label: string) =>
    vi.waitFor(() => {
      expect(button(label)?.disabled).toBe(false);
      button(label)?.click();
    });

  beforeEach(() => {
    page = document.body.appendChild(document.createElement('div'));
    root = createRoot(page);
  });

  afterEach(() => {
    root.unmount();
    page.remove();
    vi.unstubAllGlobals();
  });

  it('asks the gateway to send the money back, after a confirmation', async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    await openOrder(true);
    typeAmount('15');
    await click('Refund the customer');
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('$15.00'));
    expect(refunds).toEqual([]);

    confirm.mockReturnValue(true);
    await click('Refund the customer');
    await vi.waitFor(() =>
      expect(refunds).toEqual([{ amount: '15', reason: '', apiRefund: true }]),
    );
  });

  it('can record a refund that was already paid back another way', async () => {
    await openOrder(true);
    typeAmount('15');
    await click('Only record it');
    await vi.waitFor(() =>
      expect(refunds).toEqual([{ amount: '15', reason: '', apiRefund: false }]),
    );
  });

  it('says so when the gateway cannot send money back', async () => {
    await openOrder(false);
    expect(button('Refund the customer')).toBeUndefined();
    expect(page.textContent).toContain('This moves no money');
    typeAmount('15');
    await click('Record refund');
    await vi.waitFor(() =>
      expect(refunds).toEqual([{ amount: '15', reason: '', apiRefund: false }]),
    );
  });
});
