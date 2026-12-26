// @vitest-environment jsdom
import { StrictMode, act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { show, start } from '../src/client/index.js';
import { marketingHtml } from '../src/index.js';
import { Marketing } from '../src/react.js';
import { openShop } from './shop.js';

const DAY = 24 * 60 * 60 * 1000;

describe('the bar in the browser', () => {
  let shop: Awaited<ReturnType<typeof openShop>>;
  let wide: boolean;
  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    shop = await openShop();
    wide = true;
    vi.stubGlobal('matchMedia', () => ({ matches: wide }));
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) => shop.request(path, init));
    document.body.innerHTML = '';
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
    await shop.close();
  });

  const make = (text: string, rules?: unknown) =>
    shop.staff('POST', '/displays', {
      name: text,
      kind: 'bar',
      live: true,
      words: { text },
      rules,
    });
  const texts = () => [...document.querySelectorAll('aside p')].map((line) => line.textContent);
  const close = () => document.querySelector<HTMLElement>('aside button')?.click();

  it('comes with the script alone, for this page and this screen', async () => {
    await make('Both');
    await make('Phones', { device: 'phone' });
    await make('Blog', { only: ['/blog/*'] });
    const seen = async (path: string) => {
      const leaving = new AbortController();
      await show('', path, leaving.signal);
      const now = texts();
      leaving.abort();
      expect(document.body.innerHTML).toBe('');
      return now;
    };
    expect(await seen('/')).toEqual(['Both']);
    expect(await seen('/blog/a-post')).toEqual(['Blog']);
    wide = false;
    expect(await seen('/')).toEqual(['Phones']);
  });

  it('leaves room for itself, until it is closed', async () => {
    await make('Hello');
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(48);
    await show();
    const { style } = document.documentElement;
    expect([style.paddingBottom, style.scrollPaddingBottom]).toEqual(['48px', '48px']);
    close();
    expect(texts()).toEqual([]);
    expect([style.paddingBottom, style.scrollPaddingBottom]).toEqual(['', '']);
  });

  it('stays closed for 30 days, and no other one comes in its place', async () => {
    await make('Old');
    const { body } = await make('New');
    await show();
    close();
    // The number and a date, and nothing about the person.
    expect({ ...localStorage }).toEqual({
      [`spcnd-m-closed-${body.id}`]: expect.stringMatching(/^\d{13}$/),
    });
    await show();
    expect(texts()).toEqual([]);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 29 * DAY });
    await show();
    expect(texts()).toEqual([]);
    vi.setSystemTime(Date.now() + 2 * DAY);
    await show();
    expect(texts()).toEqual(['New']);
  });

  it('stays closed only in this tab, if the owner wants that', async () => {
    await shop.staff('PUT', '/settings', { rememberDays: 0 });
    await make('Hello');
    await show();
    close();
    await show();
    expect(texts()).toEqual([]);
    expect(localStorage).toHaveLength(0);
    sessionStorage.clear();
    await show();
    expect(texts()).toEqual(['Hello']);
  });

  it('can be closed when the browser keeps nothing', async () => {
    await make('Hello');
    const refuse = () => {
      throw new DOMException('Not allowed', 'SecurityError');
    };
    vi.stubGlobal('localStorage', new Proxy({}, { get: refuse, set: refuse }));
    vi.stubGlobal('sessionStorage', new Proxy({}, { get: refuse, set: refuse }));
    await show();
    close();
    expect(texts()).toEqual([]);
  });

  it('is only there once, when the server put it in the page', async () => {
    await make('Hello');
    document.body.innerHTML = await marketingHtml(shop.core, '/');
    await start();
    await show();
    expect(texts()).toEqual(['Hello']);
    close();
    expect(texts()).toEqual([]);
    // The page comes again from the server, which doesn't know.
    document.body.innerHTML = await marketingHtml(shop.core, '/');
    await start();
    expect(texts()).toEqual([]);
  });

  it('follows the pages of a React app', async () => {
    await make('Hello', { never: ['/checkout'] });
    const box = document.body.appendChild(document.createElement('main'));
    const root = createRoot(box);
    const visit = (path: string) =>
      act(() => root.render(createElement(StrictMode, null, createElement(Marketing, { path }))));
    visit('/');
    await vi.waitFor(() => expect(texts()).toEqual(['Hello']));
    visit('/checkout');
    expect(texts()).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(texts()).toEqual([]);
    visit('/shop');
    await vi.waitFor(() => expect(texts()).toEqual(['Hello']));
    act(() => root.unmount());
    expect(texts()).toEqual([]);
  });
});
