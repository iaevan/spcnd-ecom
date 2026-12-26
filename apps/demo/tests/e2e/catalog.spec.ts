import { expect, test } from '@playwright/test';

test('a product has an address in its own alphabet', async ({ page, request }) => {
  const login = await request.post('/api/v1/auth/login', {
    data: { email: 'admin@spcnd.test', password: 'e2e-admin-password' },
  });
  const { token } = (await login.json()) as { token: string };
  const created = await request.post('/api/v1/products', {
    headers: { Authorization: `Bearer ${token}` },
    data: { name: 'লাল শার্ট', regularPrice: '10.0000' },
  });
  expect(created.status()).toBe(201);

  await page.goto('/shop');
  await page
    .getByRole('link', { name: /লাল শার্ট/ })
    .first()
    .click();
  await expect(page.getByTestId('product-name')).toHaveText('লাল শার্ট');
  expect(decodeURI(page.url())).toContain('/product/লাল-শার্ট');
});
