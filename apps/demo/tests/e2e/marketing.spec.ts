import { expect, test } from '@playwright/test';

const SIGN_UP = 'form[data-spcnd-sign-up]';
const BAR = '[data-spcnd-bar]';

test('someone signs up with the keyboard alone, after a mistake', async ({ page }) => {
  await page.goto('/shop');
  const form = page.locator('footer form');
  await expect(form).toContainText('10% off your first order');
  const field = form.getByRole('textbox', { name: 'Email address' });
  await field.focus();
  await page.keyboard.type('ada at example.com');
  await page.keyboard.press('Enter');
  await expect(form.getByRole('alert')).toHaveText("That doesn't look like an email address.");
  await expect(field).toBeFocused();

  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('ada@example.com');
  await page.keyboard.press('Tab');
  await expect(form.getByRole('button', { name: 'Sign me up' })).toBeFocused();
  await page.keyboard.press('Space');
  const answer = page.getByText('Press the button in the email');
  await expect(answer).toBeVisible();
  await expect(page.locator('footer .spcnd-m')).toBeFocused();
  await expect(page).toHaveURL(/\/shop$/);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the form still works, and leads to a page', async ({ page }) => {
    await page.goto('/shop');
    await page.getByRole('textbox', { name: 'Email address' }).fill('bob@example.com');
    await page.getByRole('button', { name: 'Sign me up' }).click();
    await expect(page.getByRole('heading')).toHaveText(/Press the button in the email/);
    await page.getByRole('link', { name: /Back to/ }).click();
    // It couldn't be closed, so it doesn't offer to.
    await page.goto('/shop');
    await expect(page.locator(BAR)).toBeVisible();
    await expect(page.locator(`${BAR} button`)).toBeHidden();
  });
});

test('a site without a framework gets the same form with one script', async ({ page }) => {
  await page.goto('/shop');
  const fromServer = await page.locator(SIGN_UP).evaluate((form) => form.outerHTML);
  await page.route('**/plain.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><title>Plain</title><div data-spcnd-form="footer"></div>
        <script src="/api/store/marketing/script.js" async></script>`,
    }),
  );
  await page.goto('/plain.html');
  const form = page.locator(SIGN_UP);
  await expect(form).toBeVisible();
  expect(await form.evaluate((element) => element.outerHTML)).toBe(fromServer);
});

test('the form fits on a small screen, and takes the colours of a dark page', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/shop');
  await page.addStyleTag({
    content: 'body { background: #000 !important; color: #fff !important }',
  });
  const form = page.locator(SIGN_UP);
  const box = await form.boundingBox();
  expect((box?.x ?? -1) >= 0 && (box?.x ?? 0) + (box?.width ?? 999) <= 320).toBe(true);
  for (const part of ['label', 'small', 'input[type=email]']) {
    await expect(form.locator(part)).toHaveCSS('color', 'rgb(255, 255, 255)');
  }
  expect((await form.getByRole('button').boundingBox())?.height).toBeGreaterThanOrEqual(44);
});

test("Gmail's own button for leaving gets through", async ({ request }) => {
  // It sends no cookie and says nothing of where it comes from.
  const answer = await request.post('/api/store/marketing/leave?t=nobody', {
    form: { 'List-Unsubscribe': 'One-Click' },
  });
  expect(answer.status()).toBe(404);
  expect(await answer.text()).toContain('Try the one in the newest email');
});

test('the bar comes with the page, and stays closed', async ({ page }) => {
  await page.addInitScript(() => {
    const moved: number[] = [];
    Object.assign(window, { moved });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        moved.push((entry as unknown as { value: number }).value);
    }).observe({ type: 'layout-shift', buffered: true });
  });
  const moved = () => page.evaluate(() => (window as unknown as { moved: number[] }).moved);
  await page.goto('/shop');
  const bar = page.locator(BAR);
  await expect(bar).toContainText('Free shipping in the US from $50.');
  await expect(bar.getByRole('link', { name: 'See what we have' })).toHaveAttribute(
    'href',
    '/shop',
  );
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(bar.getByRole('button', { name: 'Close' })).toBeFocused();
  expect(await moved()).toEqual([]);
  await page.keyboard.press('Enter');
  await expect(bar).toHaveCount(0);

  // It's gone before the page shows, so also before the scripts are there.
  await page.route('**/*.js', (route) => route.abort());
  await page.goto('/cart');
  await expect(page.locator('main')).toBeVisible();
  await expect(bar).toHaveCount(0);
});

test('with only the script, the bar lies over the bottom edge', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.route('**/plain.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><title>Plain</title><h1>Plain</h1><p style="height:2000px"></p>
        <a href="#">The end</a><script src="/api/store/marketing/script.js" async></script>`,
    }),
  );
  await page.goto('/plain.html');
  const bar = page.locator(BAR);
  await expect(bar).toBeVisible();
  const box = await bar.boundingBox();
  expect(Math.round((box?.y ?? 0) + (box?.height ?? 0))).toBe(640);
  expect(box?.width).toBe(320);
  // The end of the page isn't under it.
  const end = page.getByRole('link', { name: 'The end' });
  await end.focus();
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  const last = await end.boundingBox();
  expect((last?.y ?? 999) + (last?.height ?? 0)).toBeLessThanOrEqual(box?.y ?? 0);
  expect((await bar.getByRole('button').boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await bar.getByRole('button').click();
  await expect(bar).toHaveCount(0);
});
