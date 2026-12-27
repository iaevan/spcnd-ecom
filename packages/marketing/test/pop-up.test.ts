import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { marketingHtml } from '../src/index.js';
import { openShop } from './shop.js';

describe('a pop-up', () => {
  let shop: Awaited<ReturnType<typeof openShop>>;
  beforeEach(async () => {
    shop = await openShop();
  });
  afterEach(() => shop.close());

  const popUp = { name: 'Welcome', kind: 'popup', live: true, words: { title: '10% off' } };
  const make = async (display: Record<string, unknown> = {}) =>
    (await shop.staff('POST', '/displays', { ...popUp, ...display })).body.id as number;
  const shown = async () => {
    const response = await shop.request('/api/store/marketing/displays');
    return (await response.json()).displays[0];
  };

  it('has the form in it, a name, and a button to close it', async () => {
    const id = await make({ words: { title: '10% off "today"' } });
    await shop.staff('PUT', '/settings', { rememberDays: 14, words: { close: 'No thanks' } });
    const { html } = await shown();
    expect(html).toContain('aria-label="10% off &quot;today&quot;"');
    expect(html).toContain(`data-spcnd-closable="${id}" data-days="14"`);
    expect(html).toContain('class="spcnd-m-close">No thanks</button>');
    expect(html).toContain(`<input type="hidden" name="display" value="${id}">`);
  });

  it('can have a link instead', async () => {
    const words = { title: 'Sale <now>', text: 'Until Sunday', button: 'Look' };
    await make({ words, link: '/sale' });
    const { html } = await shown();
    expect(html).toContain('Sale &lt;now&gt;');
    expect(html).toContain('href="/sale"><span>Look</span></a>');
    expect(html).not.toContain('<form');
  });

  it("never comes to the cart, the checkout or someone's account", async () => {
    await make({ rules: { never: ['/imprint'], page: 3 } });
    const { rules } = await shown();
    expect(rules.page).toBe(3);
    expect(rules.never).toEqual(
      expect.arrayContaining(['/imprint', '/cart', '/checkout', '/checkout/*', '/my-account/*']),
    );
    // Only the owner's own rules are theirs to change.
    const [saved] = (await shop.staff('GET', '/displays')).body;
    expect(saved.rules).toEqual({ never: ['/imprint'], page: 3 });
    const { body } = await shop.staff('PUT', '/settings', { quietPages: ['/warenkorb'] });
    expect(body.quietPages).toEqual(['/warenkorb']);
    expect((await shown()).rules.never).toEqual(['/imprint', '/warenkorb']);
    for (const quietPages of ['/cart', ['cart'], [5]]) {
      expect((await shop.staff('PUT', '/settings', { quietPages })).status).toBe(400);
    }
  });

  it('is only announced in pages from the server', async () => {
    expect(await marketingHtml(shop.core, '/')).toBe('');
    const id = await make();
    expect(await marketingHtml(shop.core, '/')).toBe('<i hidden data-spcnd-pop-ups></i>');
    const words = { text: 'New here?', button: 'Get 10% off' };
    const bar = { name: 'Bar', kind: 'bar', live: true, words, link: `#popup-${id}` };
    await shop.staff('POST', '/displays', bar);
    expect(await marketingHtml(shop.core, '/')).toContain(
      `<a href="#popup-${id}" aria-haspopup="dialog">Get 10% off</a>`,
    );
  });

  it('refuses what makes no sense', async () => {
    for (const wrong of [
      { words: { title: '' } },
      { words: { title: 'Sale' }, link: '/sale' },
      { words: { button: 'Look' }, link: '/sale' },
      { rules: { page: 0 } },
      { rules: { page: 4 } },
      { rules: { wait: -1 } },
      { rules: { wait: 1.5 } },
      { rules: { wait: 601 } },
      { rules: { leaving: 'yes' } },
    ]) {
      const { status, body } = await shop.staff('POST', '/displays', { ...popUp, ...wrong });
      expect({ wrong, status, code: body.code }).toEqual({
        wrong,
        status: 400,
        code: 'invalid_display',
      });
    }
  });
});
