import { createElement, useEffect, useRef } from 'react';
import { show, start } from './client/index.js';

/**
 * The sign-up form that the shop owner chose for this place, or nothing. `baseUrl` is the
 * one that you give to `SpcndProvider`, if any.
 */
export function SignUpForm({
  place = 'footer',
  baseUrl = '',
}: { place?: string; baseUrl?: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const here = box.current;
    if (!here) return;
    here.dataset.spcndForm = place;
    here.replaceChildren();
    // Without a connection the page just has no form.
    start(here, baseUrl).catch(() => {});
  }, [place, baseUrl]);
  return createElement('div', { ref: box });
}

/**
 * The box to tick at checkout. Goes in the form, which has it as `marketing`, and sends it
 * along with the order.
 */
export function CheckoutTick({ baseUrl = '' }: { baseUrl?: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Without it, the shopper can still order.
    if (box.current) start(box.current, baseUrl).catch(() => {});
  }, [baseUrl]);
  return createElement('div', { ref: box, 'data-spcnd-tick': '' });
}

/**
 * The bar and the pop-up that the shop shows now, over the page. Goes once in the app.
 * Give it the `path` of your router, and it looks again when that changes.
 */
export function Marketing({ path, baseUrl = '' }: { path?: string; baseUrl?: string }) {
  useEffect(() => {
    const leaving = new AbortController();
    // Without them, the page is still fine.
    show(baseUrl, path, leaving.signal).catch(() => {});
    return () => leaving.abort();
  }, [path, baseUrl]);
  return null;
}
