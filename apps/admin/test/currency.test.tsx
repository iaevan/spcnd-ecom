import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type Root, createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OrdersPage } from '../src/pages/Orders.js';

const TAKA = {
  currency: 'BDT',
  symbol: '৳',
  position: 'left',
  decimals: 2,
  decimalSeparator: '.',
  thousandSeparator: ',',
};
const order = (id: number, currency: string) => ({
  id,
  status: 'processing',
  currency,
  total: '1250.0000',
  dateCreated: '2026-01-05T10:00:00.000Z',
  billingFirstName: 'Ada',
  billingLastName: 'Lovelace',
});

let root: Root;
let page: HTMLElement;
beforeEach(() => {
  page = document.body.appendChild(document.createElement('div'));
  root = createRoot(page);
});
afterEach(() => {
  root.unmount();
  page.remove();
  vi.unstubAllGlobals();
});

it("writes amounts in the shop's currency, and an older order in its own", async () => {
  vi.stubGlobal('fetch', async (path: string) =>
    Response.json(
      path.endsWith('/data/currencies/current') ? TAKA : [order(2, 'BDT'), order(1, 'USD')],
    ),
  );
  root.render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <OrdersPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await vi.waitFor(() => expect(page.textContent).toContain('৳1,250.00'));
  expect(page.textContent).toContain('1,250.00 USD');
  expect(page.textContent).not.toContain('$');
});
