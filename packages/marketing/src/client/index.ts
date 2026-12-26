/**
 * What runs in the shopper's browser. Every page loads it, so it has to stay small, and
 * the pages work without it: a form then sends itself and gets a page back.
 */

import type { Rules } from '../tables.js';

interface Shown {
  css: string;
  displays: Display[];
}
interface Display {
  id: number;
  kind: string;
  place: string;
  rules: Rules | null;
  html: string;
}
interface Answer {
  message: string;
  code: { code: string; text: string; inCart: boolean } | null;
}

const API = '/api/store/marketing';
const FORM = 'form[data-spcnd-sign-up]';
const PLACE = '[data-spcnd-form]';
const BAR = '[data-spcnd-bar]';
/** What the browser remembers a closed display by. */
export const CLOSED = 'spcnd-m-closed-';

let asked: Promise<Shown> | undefined;
/** What the shop shows now. Whoever asks at the same moment gets the same answer. */
function shown(base: string): Promise<Shown> {
  asked ??= fetch(`${base}${API}/displays`)
    .then((response) => response.json())
    .finally(() => {
      asked = undefined;
    });
  return asked;
}

/**
 * Takes over the forms and the bar in this part of the page, and fills
 * `<div data-spcnd-form="footer">` with the form that the shop shows there now. `base` is
 * where the shop's API lives.
 */
export async function start(root: ParentNode = document, base = ''): Promise<void> {
  const within = (selector: string) => {
    const self = root instanceof HTMLElement && root.matches(selector) ? [root] : [];
    return [...self, ...root.querySelectorAll<HTMLElement>(selector)];
  };
  for (const form of within(FORM)) takeOver(form as HTMLFormElement, base);
  for (const bar of within(BAR)) closable(bar);

  const places = within(PLACE).filter((place) => !place.firstChild);
  if (!places.length) return;
  const { css, displays } = await shown(base);
  for (const place of places) {
    const form = displays.find(
      (one) => one.kind === 'form' && one.place === place.dataset.spcndForm,
    );
    if (!form) continue;
    place.innerHTML = `<style>${css}</style>${form.html}`;
    await start(place, base);
  }
}

/**
 * Shows the bar for this page, when the server didn't. It lies over the bottom edge then,
 * because at the top it would push the page down. `signal` takes it away again.
 */
export async function show(
  base = '',
  path = location.pathname,
  signal?: AbortSignal,
): Promise<void> {
  const { css, displays } = await shown(base);
  const device = matchMedia('(min-width:48rem)').matches ? 'computer' : 'phone';
  const bar = barFor(displays, path, device);
  if (!bar || isClosed(bar.id) || signal?.aborted || document.querySelector(BAR)) return;
  const box = document.createElement('div');
  box.className = 'spcnd-m-below';
  box.innerHTML = `<style>${css}</style>${bar.html}`;
  document.body.append(box);
  // So that the end of the page, and what has the focus, isn't under it.
  const { style } = document.documentElement;
  style.paddingBottom = style.scrollPaddingBottom = `${box.offsetHeight}px`;
  const remove = () => {
    box.remove();
    style.paddingBottom = style.scrollPaddingBottom = '';
  };
  closable(box.querySelector(BAR) as HTMLElement, remove);
  signal?.addEventListener('abort', remove);
}

/** The newest bar for a page and a kind of screen. */
export const barFor = <T extends { kind: string; rules: Rules | null }>(
  displays: T[],
  path: string,
  device: Rules['device'],
): T | undefined =>
  displays.find(
    ({ kind, rules }) =>
      kind === 'bar' && fits(rules ?? {}, path) && (rules?.device ?? device) === device,
  );

function fits({ only, never }: Rules, path: string): boolean {
  const bare = (page: string) => page.replace(/\/+$/, '');
  const isOne = (page: string) =>
    page.endsWith('*') ? path.startsWith(page.slice(0, -1)) : bare(page) === bare(path);
  return !never?.some(isOne) && (!only?.length || only.some(isOne));
}

/** Only the number of the display is kept, and until when. Nothing about the person. */
function isClosed(id: number): boolean {
  try {
    const key = CLOSED + id;
    return !!sessionStorage[key] || Number(localStorage[key]) > Date.now();
  } catch {
    return false;
  }
}

function closable(bar: HTMLElement, remove = () => bar.remove()): void {
  const id = Number(bar.dataset.spcndBar);
  const days = Number(bar.dataset.days);
  const button = bar.querySelector('button');
  if (isClosed(id)) remove();
  if (!button) return;
  button.onclick = () => {
    remove();
    try {
      if (days) localStorage[CLOSED + id] = Date.now() + days * 864e5;
      else sessionStorage[CLOSED + id] = 1;
    } catch {
      // It comes back on the next page, because the browser keeps nothing.
    }
  };
}

/** Sends a form without leaving the page, and says beside the field what went wrong. */
function takeOver(form: HTMLFormElement, base: string): void {
  // The browser's own message is a bubble that goes away again.
  if (form.noValidate) return;
  form.noValidate = true;
  const field = form.elements.namedItem('email') as HTMLInputElement;
  const problem = form.querySelector('[role=alert]') as HTMLElement;
  let busy = false;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    problem.textContent = '';
    const [answer, status] = await send(form, base);
    busy = false;
    if (answer && status < 400) return finish(form, answer);
    problem.textContent = (status < 500 && answer?.message) || (form.dataset.trouble ?? '');
    field.setAttribute('aria-invalid', 'true');
    field.focus();
  });
}

async function send(form: HTMLFormElement, base: string): Promise<[Answer | null, number]> {
  try {
    const response = await fetch(base + form.getAttribute('action'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.fromEntries(new FormData(form))),
    });
    return [await response.json(), response.status];
  } catch {
    return [null, 500];
  }
}

/** The answer takes the place of the form, and the focus, so that it's read out. */
function finish(form: HTMLFormElement, { message, code }: Answer): void {
  const box = document.createElement('div');
  box.className = form.className;
  box.tabIndex = -1;
  const line = (tag: string, text: string) => {
    const element = document.createElement(tag);
    element.textContent = text;
    box.append(element);
  };
  line('p', message);
  if (code) {
    line('strong', code.code);
    line('p', code.text);
    if (code.inCart) window.dispatchEvent(new CustomEvent('spcnd:cart-updated'));
  }
  form.replaceWith(box);
  box.focus();
}
