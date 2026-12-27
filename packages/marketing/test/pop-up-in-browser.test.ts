// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { show } from '../src/client/index.js';
import { openShop } from './shop.js';

const DAY = 24 * 60 * 60 * 1000;

describe('the pop-up in the browser', () => {
  let shop: Awaited<ReturnType<typeof openShop>>;
  let wide: boolean;
  let displays: unknown;
  let page: AbortController;
  beforeEach(async () => {
    shop = await openShop();
    wide = true;
    page = new AbortController();
    vi.stubGlobal('matchMedia', () => ({ matches: wide }));
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) =>
      path.endsWith('/displays') ? Response.json(displays) : shop.request(path, init),
    );
    document.body.innerHTML = '';
    document.body.removeAttribute('style');
    // Only what the page waits for. The shop has timers of its own.
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
  });
  afterEach(async () => {
    page.abort();
    await shop.quiet();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    await shop.close();
  });

  const make = async (rules?: unknown, display = {}) => {
    const words = { title: '10% off' };
    const all = { name: 'Welcome', kind: 'popup', live: true, words, rules, ...display };
    const { body } = await shop.staff('POST', '/displays', all);
    displays = await (await shop.request('/api/store/marketing/displays')).json();
    return body.id as number;
  };
  /** Goes to the next page of the visit. */
  const visit = async (path = '/') => {
    page.abort();
    page = new AbortController();
    await show('', path, page.signal);
  };
  const seconds = (count: number) => vi.advanceTimersByTimeAsync(count * 1000);
  const box = () => document.querySelector<HTMLElement>('.spcnd-m-panel');
  const close = () => document.querySelector<HTMLElement>('.spcnd-m-close')?.click();
  const newTab = () => sessionStorage.clear();
  const scrollTo = async (y: number) => {
    vi.stubGlobal('scrollY', y);
    window.dispatchEvent(new Event('scroll'));
    await seconds(1);
  };

  it('comes on the second page of a visit, after a moment, and only once', async () => {
    await make();
    await visit();
    await seconds(600);
    expect(box()).toBeNull();
    await visit('/shop');
    await seconds(2.9);
    expect(box()).toBeNull();
    await seconds(0.2);
    expect(box()?.getAttribute('aria-label')).toBe('10% off');
    expect(document.activeElement).toBe(document.body);
    await visit('/shop/tea');
    await seconds(600);
    expect(box()).toBeNull();
  });

  it('comes on the page and after the time that the owner sets', async () => {
    await make({ page: 3, wait: 10 });
    await visit();
    await visit();
    await seconds(600);
    expect(box()).toBeNull();
    await visit();
    await seconds(9);
    expect(box()).toBeNull();
    await seconds(1);
    expect(box()).not.toBeNull();
  });

  it('comes on the first page to someone who read half of a long one', async () => {
    await make();
    const height = vi.spyOn(document.documentElement, 'scrollHeight', 'get');
    vi.stubGlobal('innerHeight', 500);
    await visit();
    height.mockReturnValue(1500);
    await scrollTo(1000);
    expect(box()).toBeNull();
    height.mockReturnValue(4000);
    await scrollTo(1400);
    expect(box()).toBeNull();
    await scrollTo(1500);
    expect(box()).not.toBeNull();
  });

  it('can wait until someone is about to leave, on a computer', async () => {
    await make({ leaving: true });
    const leave = async (clientY: number) => {
      document.documentElement.dispatchEvent(new MouseEvent('mouseleave', { clientY }));
      await seconds(1);
    };
    await visit();
    await leave(-1);
    expect(box()).toBeNull();
    await visit();
    await seconds(600);
    await leave(300);
    expect(box()).toBeNull();
    await leave(-1);
    expect(box()).not.toBeNull();

    // A phone doesn't show that someone is about to leave.
    newTab();
    wide = false;
    await visit();
    await visit();
    await seconds(3);
    expect(box()).not.toBeNull();
  });

  it('stays away for 30 days after closing', async () => {
    const id = await make();
    await visit();
    await visit();
    await seconds(3);
    close();
    expect(box()).toBeNull();
    expect(Object.keys(localStorage)).toEqual([`spcnd-m-closed-${id}`]);
    const isBack = async () => {
      newTab();
      await visit();
      await visit();
      await seconds(3);
      return box() !== null;
    };
    vi.setSystemTime(Date.now() + 29 * DAY);
    expect(await isBack()).toBe(false);
    vi.setSystemTime(Date.now() + 2 * DAY);
    expect(await isBack()).toBe(true);
  });

  it('never comes back after a sign-up, also one in another form', async () => {
    await make();
    await visit();
    await visit();
    await seconds(3);
    const form = box()?.querySelector('form') as HTMLFormElement;
    (form.elements.namedItem('email') as HTMLInputElement).value = 'ada@example.com';
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(form.isConnected).toBe(false));
    // The answer stays there, until they close it.
    expect(box()?.textContent).toContain('Almost done.');
    close();
    await make(undefined, { name: 'Another' });
    newTab();
    vi.setSystemTime(Date.now() + 3000 * DAY);
    await visit();
    await visit();
    await seconds(3);
    expect(box()).toBeNull();
  });

  it('stays away from the cart, from an open dialog, and when it got closed meanwhile', async () => {
    const id = await make();
    await visit();
    await visit('/cart');
    await seconds(3);
    expect(box()).toBeNull();
    document.body.innerHTML = '<dialog open></dialog>';
    await visit();
    await seconds(3);
    expect(box()).toBeNull();
    document.body.innerHTML = '';
    await visit();
    localStorage[`spcnd-m-closed-${id}`] = Date.now() + DAY;
    await seconds(3);
    expect(box()).toBeNull();
  });

  it('stays away when the browser keeps nothing', async () => {
    await make();
    const refuse = () => {
      throw new DOMException('Not allowed', 'SecurityError');
    };
    vi.stubGlobal('localStorage', new Proxy({}, { get: refuse, set: refuse }));
    vi.stubGlobal('sessionStorage', new Proxy({}, { get: refuse, set: refuse }));
    // It would come back on every page.
    vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(4000);
    await visit();
    await scrollTo(3000);
    expect(box()).toBeNull();
    await visit();
    await seconds(600);
    expect(box()).toBeNull();
  });

  it('gives the focus back when it closes, and closes with Escape', async () => {
    await make();
    document.body.innerHTML = '<a href="/shop">Shop</a>';
    await visit();
    await visit();
    await seconds(3);
    const link = document.querySelector('a') as HTMLElement;
    const field = document.querySelector('[type=email]') as HTMLElement;
    link.focus();
    field.focus();
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(box()).toBeNull();
    expect(document.activeElement).toBe(link);
  });

  it.each([
    ['rgb(20, 20, 20)', 'rgb(240, 240, 240)', 'rgb(20, 20, 20)', 'rgb(240, 240, 240)'],
    // Letters that may stand on a picture stay out of it.
    ['', 'rgb(240, 240, 240)', '', ''],
  ])('takes the colours of a page with %s', async (background, color, itsOwn, letters) => {
    await make();
    Object.assign(document.body.style, { background, color });
    await visit();
    await visit();
    await seconds(3);
    expect(box()?.style.backgroundColor).toBe(itsOwn);
    expect(box()?.style.color).toBe(letters);
  });
});
