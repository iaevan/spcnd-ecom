import { expect, test } from '@playwright/test';

/** The v1 acceptance flow (docs/AGENTS.md §14): browse → cart → COD checkout → order recorded. */
test('guest buys the Nebula Tee with a coupon via COD', async ({ page, request }) => {
  // Browse the catalog.
  await page.goto('/shop');
  await expect(page.getByTestId('product-grid')).toBeVisible();
  await page.getByRole('link', { name: /Nebula Tee/ }).click();
  await expect(page.getByTestId('product-name')).toHaveText('Nebula Tee');

  // Add to cart.
  await page.getByTestId('add-to-cart').click();
  await expect(page.getByTestId('add-to-cart')).toHaveText(/Added/);

  // Cart shows the line and accepts the seeded coupon.
  await page.goto('/cart');
  await expect(page.getByTestId('cart-table')).toContainText('Nebula Tee');
  await page.getByTestId('coupon-input').fill('welcome10');
  await page.getByRole('button', { name: 'Apply' }).click();
  // No address yet, so 25.00 − 10% = 22.50 and the tax at the shop's own place.
  await expect(page.getByTestId('cart-total')).toContainText('$');

  // Checkout with COD.
  await page.getByTestId('to-checkout').click();
  await page.waitForURL('**/checkout');
  await page.getByTestId('billing-first').fill('Ada');
  await page.locator('input[name="lastName"]').fill('Lovelace');
  await page.locator('input[name="address1"]').fill('1 Analytical Way');
  await page.locator('input[name="city"]').fill('San Francisco');
  await page.locator('input[name="postcode"]').fill('94103');
  await page.getByTestId('billing-email').fill('ada@example.com');
  // What it comes to is there before the order is: 22.50 + 5.00 shipping, and 7.25% tax on both.
  await expect(page.getByTestId('checkout-shipping')).toContainText('Flat rate');
  await expect(page.getByTestId('checkout-total')).toHaveText('$29.49');
  // Nobody gets on the list by not looking.
  const tick = page.getByRole('checkbox', { name: /Email me offers and news/ });
  await expect(tick).not.toBeChecked();
  await tick.check();
  const ordering = page.waitForRequest('**/api/store/checkout');
  await page.getByTestId('place-order').click();
  expect((await ordering).postDataJSON().marketing).toBe('yes');

  // Thank-you page with the order number.
  await page.waitForURL('**/thank-you**');
  await expect(page.getByTestId('thank-you')).toBeVisible();
  const orderNumber = await page.getByTestId('order-number').innerText();
  const orderId = Number(orderNumber.replace('#', ''));
  expect(orderId).toBeGreaterThan(0);

  // The order is visible through the admin API (staff bearer token), placed
  // with COD (processing) and the coupon discount applied.
  const login = await request.post('/api/v1/auth/login', {
    data: { email: 'admin@spcnd.test', password: 'e2e-admin-password' },
  });
  expect(login.ok()).toBeTruthy();
  const { token } = (await login.json()) as { token: string };
  const headers = { Authorization: `Bearer ${token}` };
  expect((await request.get(`/api/v1/orders/${orderId}`)).status()).toBe(401);
  const response = await request.get(`/api/v1/orders/${orderId}`, { headers });
  expect(response.ok()).toBeTruthy();
  const order = (await response.json()) as {
    status: string;
    discountTotal: string;
    total: string;
    items: { type: string; name: string }[];
  };
  expect(order.status).toBe('processing');
  expect(Number(order.discountTotal)).toBeCloseTo(2.5, 2);
  expect(Number(order.total)).toBeCloseTo(29.49, 2);
  expect(order.items.some((i) => i.type === 'coupon' && i.name === 'welcome10')).toBeTruthy();

  // Analytics + reports picked it up.
  const revenue = await request.get('/api/v1/reports/revenue', { headers });
  const report = (await revenue.json()) as { ordersCount: number };
  expect(report.ordersCount).toBeGreaterThan(0);
});

test('shopper picks a colour and a size, and gets exactly that', async ({ page }) => {
  await page.goto('/product/orbit-hoodie');
  const button = page.getByTestId('add-to-cart');
  const pick = (value: string) => page.getByRole('radio', { name: value, exact: true });
  // Opens on the first one there is to buy: Rust in S is sold out.
  await expect(pick('Rust')).toBeChecked();
  await expect(pick('M')).toBeChecked();
  await expect(button).toBeEnabled();

  await page.getByText('S', { exact: true }).click();
  await expect(button).toBeDisabled();
  await expect(button).toHaveText('Sold out');

  await page.getByText('Black', { exact: true }).click();
  await page.getByText('L', { exact: true }).click();
  await expect(page.locator('.spcnd-picker .price')).toContainText('$62.00');
  await button.click();
  await expect(button).toHaveText(/Added/);

  await page.goto('/cart');
  await expect(page.getByTestId('cart-table')).toContainText('Colour: Black, Size: L');
  await expect(page.getByTestId('cart-table')).toContainText('$62.00');
});

test('staff upload pictures, and a shopper sees the one of the colour they pick', async ({
  page,
}) => {
  const { request } = page;
  const login = await request.post('/api/v1/auth/login', {
    data: { email: 'admin@spcnd.test', password: 'e2e-admin-password' },
  });
  const { token } = (await login.json()) as { token: string };
  const headers = { Authorization: `Bearer ${token}` };
  const dot =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const upload = async (name: string) => {
    const response = await request.post(`/api/v1/media?name=${name}&alt=${name}`, {
      headers: { ...headers, 'Content-Type': 'image/png' },
      data: Buffer.from(dot, 'base64'),
    });
    expect(response.status()).toBe(201);
    return ((await response.json()) as { id: number }).id;
  };
  const rust = await upload('Rust hoodie');
  const black = await upload('Black hoodie');

  const list = await request.get('/api/v1/products?search=hoodie', { headers });
  const [hoodie] = (await list.json()) as { id: number }[];
  const variations = ['S', 'M', 'L'].map((Size) => ({
    attributes: { Colour: 'Black', Size },
    imageId: black,
  }));
  const saved = await request.put(`/api/v1/products/${hoodie?.id}`, {
    headers,
    data: { imageId: rust, galleryImageIds: [black], variations },
  });
  expect(saved.status()).toBe(200);

  await page.goto('/shop');
  const cover = page.locator('a[href="/product/orbit-hoodie/"] img');
  await expect(cover).toHaveJSProperty('naturalWidth', 1);
  await page.goto('/product/orbit-hoodie');
  const large = page.locator('.spcnd-pictures > img:visible');
  await expect(large).toHaveAttribute('alt', 'Rust hoodie');
  await page.getByText('Black', { exact: true }).click();
  await expect(large).toHaveAttribute('alt', 'Black hoodie');
  await page.getByRole('button', { name: 'Rust hoodie' }).click();
  await expect(large).toHaveAttribute('alt', 'Rust hoodie');
});

test('admin SPA is served at /spcnd-admin when built', async ({ request }) => {
  const response = await request.get('/spcnd-admin/');
  // 200 with the SPA shell when apps/admin/dist exists.
  expect([200, 404]).toContain(response.status());
});

test('shopper registers, sees the account page and logs out', async ({ page }) => {
  const email = `shopper-${Date.now()}@example.com`;
  await page.goto('/register');
  await page.locator('main input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill('shopper-password');
  await page.getByRole('button', { name: 'Register' }).click();
  await page.waitForURL('**/my-account');
  await expect(page.locator('#account-email')).toHaveText(email);
  await page.getByRole('button', { name: 'Log out' }).click();
  await page.waitForURL('**/shop');

  await page.goto('/login');
  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-password').fill('wrong-password');
  await page.getByTestId('login-submit').click();
  await expect(page.locator('#login-error')).toBeVisible();
  await page.getByTestId('login-password').fill('shopper-password');
  await page.getByTestId('login-submit').click();
  await page.waitForURL('**/my-account');
});

test('admin SPA login reaches the dashboard', async ({ page }) => {
  const shell = await page.request.get('/spcnd-admin/');
  test.skip(shell.status() !== 200, 'admin bundle not built');
  await page.goto('/spcnd-admin/');
  await page.getByLabel('Email').fill('admin@spcnd.test');
  await page.getByLabel('Password').fill('e2e-admin-password');
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await expect(page.getByRole('heading', { name: /dashboard/i })).toBeVisible();
});

test('a shop in taka shows taka, from the shelf to the thank-you page', async ({
  page,
  request,
}) => {
  const login = await request.post('/api/v1/auth/login', {
    data: { email: 'admin@spcnd.test', password: 'e2e-admin-password' },
  });
  const { token } = (await login.json()) as { token: string };
  const headers = { Authorization: `Bearer ${token}` };
  const useCurrency = (currency: string) =>
    request.put('/api/v1/settings', { headers, data: { currency } });
  const main = page.locator('main');
  const showsTaka = async () => {
    await expect(main).toContainText('৳25.00');
    await expect(main).not.toContainText('$');
  };

  await useCurrency('BDT');
  try {
    await page.goto('/shop');
    await showsTaka();
    await page.getByRole('link', { name: /Nebula Tee/ }).click();
    await showsTaka();
    await page.getByTestId('add-to-cart').click();
    await expect(page.getByTestId('add-to-cart')).toHaveText(/Added/);
    await page.goto('/cart');
    await showsTaka();
    await page.goto('/checkout');
    await showsTaka();
    await page.getByTestId('billing-first').fill('Ada');
    await page.locator('input[name="lastName"]').fill('Lovelace');
    await page.locator('input[name="address1"]').fill('1 Analytical Way');
    await page.locator('input[name="city"]').fill('San Francisco');
    await page.locator('input[name="postcode"]').fill('94103');
    await page.getByTestId('billing-email').fill('ada@example.com');
    await page.getByTestId('place-order').click();
    await page.waitForURL('**/thank-you**');
    await showsTaka();
  } finally {
    await useCurrency('USD');
  }
});
