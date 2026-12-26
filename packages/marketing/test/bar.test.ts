import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { marketingHtml } from '../src/index.js';
import { openShop } from './shop.js';

describe('the bar across the page', () => {
  let shop: Awaited<ReturnType<typeof openShop>>;
  beforeEach(async () => {
    shop = await openShop();
  });
  afterEach(() => shop.close());

  const make = async (text: string, display: Record<string, unknown> = {}) => {
    const all = { name: text, kind: 'bar', live: true, words: { text }, ...display };
    const { body, status } = await shop.staff('POST', '/displays', all);
    expect(status, JSON.stringify(body)).toBe(201);
    return body.id as number;
  };
  const on = (path: string) => marketingHtml(shop.core, path);
  /** Which bars a page has. */
  const texts = async (path: string) =>
    [...(await on(path)).matchAll(/<p>(.*?)<\/p>/g)].map(([, text]) => text);

  it('says what the owner wrote, and never runs it', async () => {
    const words = { text: 'Free shipping at {shop} <b>now</b>', button: 'See "more"' };
    const id = await make('Shipping', { words, link: '/shop?a="b"&c' });
    const html = await on('/');
    expect(html).toContain('Free shipping at Tea $&amp; Co &lt;3 &lt;b&gt;now&lt;/b&gt;');
    expect(html).toContain('<a href="/shop?a=&quot;b&quot;&amp;c">See &quot;more&quot;</a>');
    expect(html).toMatch(/^<style>/);

    await shop.staff('PUT', `/displays/${id}`, { words: { text: 'Sale' }, link: '/sale' });
    expect(await texts('/')).toEqual(['<a href="/sale">Sale</a>']);
    await shop.staff('PUT', `/displays/${id}`, { link: null });
    expect(await texts('/')).toEqual(['Sale']);
    await shop.staff('PUT', `/displays/${id}`, { live: false });
    expect(await on('/')).toBe('');
  });

  it('shows on the pages it is for, the newest one first', async () => {
    await make('Everywhere', { rules: { never: ['/checkout', '/cart/'] } });
    expect(await texts('/')).toEqual(['Everywhere']);
    expect(await texts('/checkout')).toEqual([]);
    expect(await texts('/checkout/')).toEqual([]);
    expect(await texts('/cart')).toEqual([]);
    expect(await texts('/checkout-help')).toEqual(['Everywhere']);

    await make('Blog', { rules: { only: ['/blog/*', '/news'], never: ['/blog/old/*'] } });
    expect(await texts('/blog/a-post')).toEqual(['Blog']);
    expect(await texts('/news/')).toEqual(['Blog']);
    expect(await texts('/blog/old/a-post')).toEqual(['Everywhere']);
    expect(await texts('/blogger')).toEqual(['Everywhere']);
    expect(await texts('/')).toEqual(['Everywhere']);
  });

  it('can be another one on a phone than on a computer', async () => {
    await make('Both');
    await make('Phones', { rules: { device: 'phone' } });
    const html = await on('/');
    expect(html).toMatch(/spcnd-m-phone"[^>]*>.*?Phones.*spcnd-m-computer"[^>]*>.*?Both/);
    expect(await texts('/')).toEqual(['Phones', 'Both']);
    await make('Newest');
    expect(await texts('/')).toEqual(['Newest']);
    expect(await on('/')).not.toMatch(/<aside[^>]*spcnd-m-(phone|computer)/);
  });

  it("has its own colour or the shop's, with letters that can be read on it", async () => {
    await shop.core.settings.set('email_base_color', '#720eec');
    const id = await make('Hello');
    expect(await on('/')).toContain('--spcnd-m-main:#720eec;--spcnd-m-on-main:#ffffff');
    await shop.staff('PUT', `/displays/${id}`, { color: '#ffe08a' });
    expect(await on('/')).toContain('--spcnd-m-main:#ffe08a;--spcnd-m-on-main:#000000');
  });

  it('stays closed for as long as the owner says', async () => {
    const id = await make('Hello');
    expect(await on('/')).toContain(`data-spcnd-closable="${id}" data-days="30"`);
    const words = { close: 'Zumachen', barLabel: 'Aktuell' };
    await shop.staff('PUT', '/settings', { rememberDays: 7, words });
    const html = await on('/');
    expect(html).toContain('data-days="7"');
    expect(html).toContain('>Zumachen</button>');
    expect(html).toContain('aria-label="Aktuell"');
    for (const rememberDays of [-1, 1.5, 366, '7']) {
      expect((await shop.staff('PUT', '/settings', { rememberDays })).status).toBe(400);
    }
  });

  it('is there for the script too, and is no form', async () => {
    const rules = { only: ['/shop'] };
    const id = await make('Hello', { rules });
    const response = await shop.request('/api/store/marketing/displays');
    const { displays } = await response.json();
    expect(displays).toEqual([
      { id, kind: 'bar', place: 'footer', rules, html: expect.anything() },
    ]);
    expect(await on('/shop')).toContain(displays[0].html);
  });

  it('refuses what makes no sense', async () => {
    const bar = { name: 'A', kind: 'bar', words: { text: 'Hello' } };
    for (const wrong of [
      { words: null },
      { words: { text: ' ' } },
      { link: 'javascript:alert(1)' },
      { link: 'shop' },
      { color: 'red' },
      { color: '#12345' },
      { rules: { only: '/shop' } },
      { rules: { only: ['shop'] } },
      { rules: { device: 'fridge' } },
      { rules: { country: 'US' } },
    ]) {
      const { status, body } = await shop.staff('POST', '/displays', { ...bar, ...wrong });
      expect({ wrong, status, code: body.code }).toEqual({
        wrong,
        status: 400,
        code: 'invalid_display',
      });
    }
    for (const link of ['/shop', '#offers', 'https://example.com', 'mailto:hello@example.com']) {
      expect((await shop.staff('POST', '/displays', { ...bar, link })).status).toBe(201);
    }
  });
});
