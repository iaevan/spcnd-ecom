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
 * The bar that the shop shows now, over the bottom edge of the page. Goes once in the app.
 * Give it the `path` of your router, and it looks again when that changes.
 */
export function Marketing({ path, baseUrl = '' }: { path?: string; baseUrl?: string }) {
  useEffect(() => {
    const leaving = new AbortController();
    // No bar is no reason to break the page.
    show(baseUrl, path, leaving.signal).catch(() => {});
    return () => leaving.abort();
  }, [path, baseUrl]);
  return null;
}
