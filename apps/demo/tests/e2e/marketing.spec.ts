import { expect, test } from '@playwright/test';

const SIGN_UP = 'form[data-spcnd-sign-up]';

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
