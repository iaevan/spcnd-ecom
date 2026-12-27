// @vitest-environment jsdom
import { act, createElement } from 'react';
import { type Root, createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { start } from '../src/client/index.js';
import { checkoutTick, signUpForm } from '../src/index.js';
import { CheckoutTick, SignUpForm } from '../src/react.js';
import { openShop } from './shop.js';

describe('the form in React, and with only a script', () => {
  let shop: Awaited<ReturnType<typeof openShop>>;
  let root: Root;
  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    shop = await openShop();
    await shop.staff('PUT', '/settings', { confirm: false });
    await shop.staff('POST', '/displays', {
      name: 'Footer',
      live: true,
      offer: { type: 'percent', amount: '10', prefix: 'TEA' },
    });
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) => shop.request(path, init));
    document.body.innerHTML = '<main></main><div data-spcnd-form="footer"></div>';
    root = createRoot(document.querySelector('main') as HTMLElement);
  });
  afterEach(async () => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    await shop.close();
  });

  it('is the same as from the server', async () => {
    act(() => root.render(createElement(SignUpForm)));
    await start();
    const [react, script] = document.querySelectorAll('[data-spcnd-form]');
    await vi.waitFor(() => expect(react?.innerHTML).toContain('<form'));
    // Once through the browser, which writes some of it differently.
    const server = document.createElement('div');
    server.innerHTML = await signUpForm(shop.core, 'footer');
    // The script answers for the form now, not the browser.
    server.querySelector('form')?.setAttribute('novalidate', '');
    expect(react?.innerHTML).toBe(server.innerHTML);
    expect(script?.innerHTML).toBe(server.innerHTML);
  });

  it('is joined by the box for checkout, the same everywhere and never ticked', async () => {
    await shop.staff('PUT', '/settings', { words: { checkoutTick: 'News from {shop}? <b>' } });
    document.body.append(
      Object.assign(document.createElement('form'), { innerHTML: '<div data-spcnd-tick></div>' }),
    );
    act(() => root.render(createElement(CheckoutTick)));
    await start();
    const [react, script] = document.querySelectorAll('[data-spcnd-tick]');
    await vi.waitFor(() => expect(react?.innerHTML).toContain('<input'));
    const server = document.createElement('div');
    server.innerHTML = await checkoutTick(shop.core);
    expect(server.querySelector('label')?.textContent).toBe(
      'News from Tea $& Co <3? <b> This includes a reminder when something is left in the cart.',
    );
    expect(react?.innerHTML).toBe(server.innerHTML);
    expect(script?.innerHTML).toBe(server.innerHTML);
    const form = script?.closest('form') as HTMLFormElement;
    expect(new FormData(form).get('marketing')).toBeNull();
    form.querySelector('label')?.click();
    expect(new FormData(form).get('marketing')).toBe('yes');
  });

  it('says what went wrong, and then hands over the code', async () => {
    const updated = vi.fn();
    window.addEventListener('spcnd:cart-updated', updated);
    await start();
    const form = document.querySelector('form') as HTMLFormElement;
    const field = form.querySelector('[type=email]') as HTMLInputElement;
    const problem = form.querySelector('[role=alert]') as HTMLElement;
    const submit = () => form.dispatchEvent(new Event('submit', { cancelable: true }));

    field.value = 'ada at example.com';
    expect(submit()).toBe(false);
    await vi.waitFor(() => expect(problem.textContent).toContain('look like an email address'));
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute('aria-invalid')).toBe('true');

    vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('Failed to fetch')));
    submit();
    await vi.waitFor(() => expect(problem.textContent).toContain('Check your connection'));

    vi.stubGlobal('fetch', (path: string, init?: RequestInit) => shop.request(path, init));
    field.value = 'ada@example.com';
    submit();
    submit();
    await vi.waitFor(() => expect(form.isConnected).toBe(false));
    const box = document.activeElement as HTMLElement;
    expect(box.textContent).toMatch(/You're on the list\.TEA-\w{10}It works once\./);
    expect(updated).toHaveBeenCalledTimes(1);
    const [display] = (await shop.staff('GET', '/displays')).body;
    expect(display.codes).toBe(1);
  });

  it('stays away when there is none, or no connection', async () => {
    await shop.staff('PUT', '/displays/1', { live: false });
    await start();
    act(() => root.render(createElement(SignUpForm, { place: 'footer' })));
    expect(document.querySelector('form')).toBeNull();
    vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('Failed to fetch')));
    act(() => root.render(createElement(SignUpForm, { place: 'article' })));
    await new Promise((resolve) => setTimeout(resolve));
    expect(document.querySelector('form')).toBeNull();
  });
});
