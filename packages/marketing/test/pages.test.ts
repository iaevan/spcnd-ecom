import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { textOn } from '../src/html.js';
import { MAILING_LIST } from '../src/index.js';
import { openShop } from './shop.js';

describe('what people see', () => {
  let shop: Awaited<ReturnType<typeof openShop>>;
  beforeEach(async () => {
    shop = await openShop();
  });
  afterEach(() => shop.close());

  /** What a plain form in a page sends, without JavaScript. */
  const submit = (fields: Record<string, string>, headers = {}) =>
    shop.request('/api/store/marketing/signups', {
      method: 'POST',
      headers,
      body: new URLSearchParams(fields),
    });
  const save = (settings: unknown) => shop.staff('PUT', '/settings', settings);
  const count = async () => {
    await shop.quiet();
    const list = shop.core.container.resolve(MAILING_LIST);
    return (await list.people({ page: 1, perPage: 10 })).total;
  };

  it('is a page, when the form works without JavaScript', async () => {
    const wrong = await submit({ email: 'ada at example.com' });
    expect(wrong.status).toBe(400);
    expect(await wrong.text()).toContain("That doesn't look like an email address.");
    expect(await count()).toBe(0);

    const right = await submit({ email: 'ada@example.com' });
    expect(right.status).toBe(200);
    expect(right.headers.get('content-type')).toContain('text/html');
    expect(await right.text()).toContain('Almost done.');
    expect(await count()).toBe(1);
  });

  it("is the owner's own text, in their language", async () => {
    const { body } = await save({
      words: { language: 'de', confirmSubject: 'Post von {shop}? <script>', left: '  ' },
    });
    expect(body.words).toMatchObject({
      confirmSubject: 'Post von {shop}? <script>',
      confirmButton: 'Yes, sign me up',
      left: "You're off the list, and won't get any more offers or news.",
    });
    await save({ words: { confirmButton: 'Ja, gern' } });

    await submit({ email: 'ada@example.com' });
    await shop.quiet();
    const html = await (await shop.request('/api/store/marketing/confirm?t=x')).text();
    for (const text of [html, shop.mails[0]?.html]) {
      expect(text).toContain('lang="de"');
      expect(text).toContain('Post von Tea $&amp; Co &lt;3? &lt;script&gt;');
      expect(text).toContain('Ja, gern');
      expect(text).not.toContain('<script');
    }
    expect(shop.mails[0]?.subject).toBe('Post von Tea $& Co <3? <script>');
    expect(shop.mails[0]?.text).toContain('https://shop.test/api/store/marketing/confirm?t=');
    await save({ words: { confirmButton: '' } });
    expect((await save({})).body.words.confirmButton).toBe('Yes, sign me up');
  });

  it('refuses settings that make no sense', async () => {
    for (const settings of [
      { confirm: 'no' },
      { welcome: 'no' },
      { words: { surprise: 'Hello' } },
      { words: { left: 5 } },
      { words: { language: 'the usual one' } },
      { words: { left: 'a'.repeat(1001) } },
      { words: null },
    ]) {
      expect(await save(settings)).toMatchObject({
        status: 400,
        body: { code: 'invalid_marketing_settings' },
      });
    }
  });

  it('stays between the reader and the shop', async () => {
    const page = await shop.request('/api/store/marketing/leave?t=secret');
    expect(page.headers.get('Referrer-Policy')).toBe('strict-origin');
    expect(page.headers.get('Cache-Control')).toBe('no-store');
    // Nothing is loaded from anywhere, and the token isn't repeated.
    expect(await page.text()).not.toMatch(/src=|@import|secret/);
    expect((await shop.request('/api/store/marketing/leave?t=x', { method: 'POST' })).status).toBe(
      404,
    );
  });

  it('gives a machine the usual answer, and does nothing with it', async () => {
    const honest = await submit({ email: 'ada@example.com', website: '' });
    const machine = await submit({ email: 'bob@example.com', website: 'https://spam.test' });
    expect(machine.status).toBe(honest.status);
    expect(await machine.text()).toBe(await honest.text());
    expect(await count()).toBe(1);
  });

  it('stops a visitor who tries a lot of addresses', async () => {
    const from = (address: string) => ({ 'x-forwarded-for': address });
    for (let i = 0; i < 10; i++) {
      const answer = await submit({ email: `${i}@example.com` }, from('203.0.113.7, 10.0.0.1'));
      expect(answer.status).toBe(200);
    }
    const eleventh = await submit({ email: 'ada@example.com' }, from('203.0.113.7'));
    expect(eleventh.status).toBe(429);
    expect(await eleventh.text()).toContain('Please try again in ten minutes.');
    expect((await submit({ email: 'bob@example.com' }, from('203.0.113.8'))).status).toBe(200);
    expect(await count()).toBe(11);
  });

  it.each([
    ['#720eec', '#ffffff'],
    ['#ffe08a', '#000000'],
    ['#FFF', '#000000'],
    ['#000', '#ffffff'],
  ])('puts readable letters on %s', (color, letters) => {
    expect(textOn(color)).toBe(letters);
  });
});
