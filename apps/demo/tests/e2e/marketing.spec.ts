import { type Page, expect, test } from '@playwright/test';

const SIGN_UP = 'form[data-spcnd-sign-up]';
const BAR = '.spcnd-m-bar';
const POP_UP = '.spcnd-m-panel';

// Someone who was never here before. The other tests are of someone who is on the list.
test.use({ storageState: { cookies: [], origins: [] } });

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

/** How far things in the page got pushed around, which has to be not at all. */
async function watchMoves(page: Page) {
  await page.addInitScript(() => {
    const moved: number[] = [];
    Object.assign(window, { moved });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        moved.push((entry as unknown as { value: number }).value);
    }).observe({ type: 'layout-shift', buffered: true });
  });
  return () => page.evaluate(() => (window as unknown as { moved: number[] }).moved);
}

test('the bar comes with the page, and stays closed', async ({ page }) => {
  const moved = await watchMoves(page);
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
      body: `<!doctype html><title>Plain</title><h1>Plain</h1><p style="height:1000px"></p>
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

/** Until the script knows how many pages this visit has. */
const counted = (page: Page) => page.waitForFunction(() => sessionStorage['spcnd-m-pages']);

test('the pop-up comes on the second page, and takes nothing over', async ({ page }) => {
  const moved = await watchMoves(page);
  await page.goto('/shop');
  await counted(page);
  await page.getByRole('link', { name: 'Accessories' }).click();
  const popUp = page.getByRole('complementary', { name: '10% off your first order' });
  await expect(popUp).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('body')).toBeFocused();
  expect(await moved()).toEqual([]);

  // Someone goes in, gets it wrong, gets it right and closes it, all without a mouse.
  const field = popUp.getByRole('textbox', { name: 'Email address' });
  await field.focus();
  await page.keyboard.type('cy at example.com');
  await page.keyboard.press('Enter');
  await expect(popUp.getByRole('alert')).toHaveText("That doesn't look like an email address.");
  await expect(field).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('cy@example.com');
  await page.keyboard.press('Enter');
  await expect(popUp).toContainText('Press the button in the email');
  await page.keyboard.press('Shift+Tab');
  await expect(popUp.getByRole('button', { name: 'Close' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(popUp).toHaveCount(0);
});

/** A site without a framework, and with a link to the shop's pop-up. */
async function openPlain(page: Page) {
  const { displays } = await (await page.request.get('/api/store/marketing/displays')).json();
  const { id } = displays.find(({ kind }: { kind: string }) => kind === 'popup');
  await page.route('**/plain.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><title>Plain</title><h1>Plain</h1>
        <a href="#popup-${id}">Get 10% off</a><p style="height:2000px"></p>
        <script src="/api/store/marketing/script.js" async></script>`,
    }),
  );
  await page.goto('/plain.html');
  await expect(page.locator(BAR)).toBeVisible();
}

test('a link opens the pop-up as a dialog, also after it was closed', async ({ page }) => {
  await openPlain(page);
  const link = page.getByRole('link', { name: 'Get 10% off' });
  const dialog = page.getByRole('dialog', { name: '10% off your first order' });
  for (let time = 0; time < 2; time++) {
    await link.focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: 'Email address' })).toBeFocused();
    // Nothing behind it can be reached.
    await expect(link.click({ timeout: 300 })).rejects.toThrow();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(link).toBeFocused();
  }
  await link.click();
  await expect(dialog).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(dialog).toHaveCount(0);
});

test('on a phone the pop-up leaves two thirds of the page alone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openPlain(page);
  await counted(page);
  await page.reload();
  const popUp = page.locator(POP_UP);
  await expect(popUp).toBeVisible({ timeout: 10_000 });
  const box = await popUp.boundingBox();
  expect(box?.height).toBeLessThanOrEqual(640 / 3);
  expect(Math.round((box?.y ?? 0) + (box?.height ?? 0))).toBe(640);
  await expect(popUp).toHaveCSS('animation-name', 'none');
  await page.mouse.move(100, 100);
  await page.mouse.wheel(0, 500);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(100);
  const close = popUp.getByRole('button', { name: 'Close' });
  expect((await close.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await close.click();
  await expect(popUp).toHaveCount(0);
});
