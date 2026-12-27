import { gzipSync } from 'node:zlib';
import { createSpcndApp, sqlite } from 'spcnd-ecom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signUpForm } from '../src/index.js';
import { openShop } from './shop.js';

const HOUR = 60 * 60 * 1000;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();

describe('the sign-up form', () => {
  let shop: Awaited<ReturnType<typeof openShop>>;
  beforeEach(async () => {
    shop = await openShop();
  });
  afterEach(async () => {
    await shop.close();
    vi.useRealTimers();
  });

  const make = async (display: Record<string, unknown>) =>
    (await shop.staff('POST', '/displays', display)).body.id as number;
  const shown = async () => {
    const response = await shop.request('/api/store/marketing/displays');
    const { displays } = await response.json();
    return { response, displays, ids: displays.map(({ id }: { id: number }) => id) };
  };
  async function signUp(email: string, display: number) {
    const response = await shop.request('/api/store/marketing/signups', {
      method: 'POST',
      body: new URLSearchParams({ email, display: String(display) }),
    });
    const page = await response.text();
    await shop.quiet();
    const people = (await shop.staff('GET', `/people?search=${email}`)).body;
    const [entry] = (await shop.staff('GET', `/people/${people[0].id}`)).body.log;
    return { page, entry };
  }

  it('is shown while it is on, to everyone alike', async () => {
    await make({ name: 'Not ready' });
    await make({ name: 'Soon', live: true, startsAt: at(HOUR) });
    await make({ name: 'Over', live: true, startsAt: at(-2 * HOUR), endsAt: at(-HOUR) });
    const now = await make({ name: 'Now', live: true, startsAt: at(-HOUR), endsAt: at(HOUR) });
    const { response, ids } = await shown();
    expect(ids).toEqual([now]);
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=300');
    expect(response.headers.get('Set-Cookie')).toBeNull();
    await shop.staff('PUT', `/displays/${now}`, { live: false });
    expect((await shown()).ids).toEqual([]);
  });

  it('is the newest one for its place, and the same HTML from the server', async () => {
    await make({ name: 'Old', live: true });
    const footer = await make({ name: 'New', live: true });
    const article = await make({ name: 'Blog', live: true, place: 'article' });
    const { displays } = await shown();
    const htmlOf = (id: number) => displays.find((one: { id: number }) => one.id === id).html;
    expect(await signUpForm(shop.core, 'footer')).toContain(htmlOf(footer));
    expect(await signUpForm(shop.core, 'article')).toContain(htmlOf(article));
    expect(await signUpForm(shop.core, 'nowhere')).toBe('');

    const plain = await createSpcndApp({ db: sqlite(':memory:'), secret: 'a-shop-without-it-01' });
    expect(await signUpForm(plain.core, 'footer')).toBe('');
    await plain.close();
  });

  it("has the owner's words, never their HTML, and keeps what was agreed to", async () => {
    await shop.staff('PUT', '/settings', {
      words: { emailLabel: 'E-Mail', language: 'de', promiseCart: 'Auch zum Warenkorb.' },
    });
    const words = { title: '10 % bei {shop}', button: '<b>Los</b>', promise: 'Post von {shop}.' };
    const id = await make({ name: 'Footer', live: true, words });
    const html = await signUpForm(shop.core, 'footer');
    expect(html).toContain('10 % bei Tea $&amp; Co &lt;3');
    expect(html).toContain('&lt;b&gt;Los&lt;/b&gt;');
    expect(html).toContain('lang="de"');
    expect(html).toContain('>E-Mail</label>');
    expect((await signUp('ada@example.com', id)).entry).toMatchObject({
      form: 'Footer',
      words: 'Post von Tea $& Co <3. Auch zum Warenkorb.',
    });
    // An empty text is nothing, one that isn't there is the usual one.
    await shop.staff('PUT', `/displays/${id}`, { words: { title: '' } });
    const changed = await signUpForm(shop.core, 'footer');
    expect(changed).not.toContain('class="spcnd-m-title"');
    expect(changed).toContain('Sign me up');
  });

  it('gives a code only if someone can have seen it', async () => {
    await shop.staff('PUT', '/settings', { confirm: false });
    const offer = { type: 'percent', amount: '50', prefix: 'HALF' };
    const draft = await make({ name: 'Black Friday', offer });
    const soon = await make({ name: 'Soon', live: true, startsAt: at(HOUR), offer });
    const on = await make({ name: 'On', live: true, endsAt: at(HOUR), offer });
    expect((await signUp('ada@example.com', draft)).page).not.toContain('HALF');
    expect((await signUp('bob@example.com', soon)).page).not.toContain('HALF');
    expect((await signUp('cy@example.com', on)).page).toContain('HALF');
    // The page was still open when it ended.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * HOUR });
    expect((await shown()).ids).toEqual([soon]);
    expect((await signUp('dee@example.com', on)).page).toContain('HALF');
    vi.setSystemTime(Date.now() + 24 * HOUR);
    expect((await signUp('eve@example.com', on)).page).not.toContain('HALF');
  });

  it.each([
    ['script.js', 2],
    ['over.js', 8],
  ])('comes with a %s of less than %i KB', async (name, limit) => {
    const response = await shop.request(`/api/store/marketing/${name}`);
    expect(response.headers.get('Content-Type')).toContain('text/javascript');
    expect(gzipSync(await response.text()).length).toBeLessThan(limit * 1024);
  });

  it('refuses what makes no sense', async () => {
    const wrong = [
      {},
      { name: ' ' },
      { name: 'a'.repeat(51) },
      { name: 'A', kind: 'wheel' },
      { name: 'A', place: 'In the footer' },
      { name: 'A', live: 'yes' },
      { name: 'A', startsAt: 'tomorrow' },
      { name: 'A', startsAt: '2026-12-31' },
      { name: 'A', startsAt: at(HOUR), endsAt: at(0) },
      { name: 'A', words: { html: '<b>' } },
      { name: 'A', words: { title: 5 } },
    ];
    for (const display of wrong) {
      const { status, body } = await shop.staff('POST', '/displays', display);
      expect({ display, status, code: body.code }).toEqual({
        display,
        status: 400,
        code: 'invalid_display',
      });
    }
    const id = await make({ name: 'A', startsAt: at(HOUR) });
    expect((await shop.staff('PUT', `/displays/${id}`, { endsAt: at(0) })).status).toBe(400);
  });
});
