/**
 * What runs in the shopper's browser. Every page loads it, so it has to stay small, and
 * the pages work without it: a form then sends itself and gets a page back.
 */

import type { Display } from './over.js';

interface Shown {
  css: string;
  /** The box to tick at checkout. */
  tick: string;
  displays: Display[];
}
interface Answer {
  message: string;
  code: { code: string; text: string; inCart: boolean } | null;
}

const API = '/api/store/marketing';
const FORM = 'form[data-spcnd-sign-up]';
const TICK = '[data-spcnd-tick]';
const PLACE = `[data-spcnd-form],${TICK}`;
const CLOSABLE = '[data-spcnd-closable]';
const BAR = '.spcnd-m-bar';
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
 * `<div data-spcnd-form="footer">` with the form that the shop shows there now, and
 * `<div data-spcnd-tick>` with the box to tick at checkout. `base` is where the shop's API lives.
 */
export async function start(root: ParentNode = document, base = ''): Promise<void> {
  const within = (selector: string) => {
    const self = root instanceof HTMLElement && root.matches(selector) ? [root] : [];
    return [...self, ...root.querySelectorAll<HTMLElement>(selector)];
  };
  for (const form of within(FORM)) takeOver(form as HTMLFormElement, base);
  for (const one of within(CLOSABLE)) closable(one);

  const places = within(PLACE).filter((place) => !place.firstChild);
  if (!places.length) return;
  const { css, tick, displays } = await shown(base);
  for (const place of places) {
    const form = displays.find(
      (one) => one.kind === 'form' && one.place === place.dataset.spcndForm,
    );
    const html = place.matches(TICK) ? tick : form?.html;
    if (!html) continue;
    place.innerHTML = `<style>${css}</style>${html}`;
    await start(place, base);
  }
}

/**
 * Shows what lies over this page: the bar, when the server didn't put it in, and the pop-up
 * when its moment comes. Call it once for each page that someone looks at. `signal` takes
 * it all away again.
 */
export async function show(
  base = '',
  path = location.pathname,
  signal?: AbortSignal,
): Promise<void> {
  const { css, displays } = await shown(base);
  if (displays.every(({ kind }) => kind === 'form')) return;
  const { over } = await import('./over.js');
  if (signal?.aborted) return;
  const begin = (box: HTMLElement) => start(box, base);
  await over(css, displays, { path, signal, start: begin, remember, remembers });
}

/** Keeps a date under this name, and nothing about the person. Without days, in this tab. */
function remember(name: string, days = 0): void {
  try {
    (days ? localStorage : sessionStorage)[name] = Date.now() + (days || 1e5) * 864e5;
  } catch {
    // Then it comes back on the next page.
  }
}

function remembers(name: string): boolean {
  try {
    return Number(sessionStorage[name] ?? localStorage[name]) > Date.now();
  } catch {
    return false;
  }
}

function closable(one: HTMLElement): void {
  const { spcndClosable, days } = one.dataset;
  const name = CLOSED + spcndClosable;
  const remove = () => (one.closest('.spcnd-m-over') ?? one).remove();
  // The server doesn't know, and puts it in the page again.
  if (one.matches(BAR) && remembers(name)) remove();
  const button = one.querySelector<HTMLElement>('.spcnd-m-close');
  if (!button) return;
  button.onclick = () => {
    remove();
    remember(name, Number(days));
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
  // No more pop-ups for someone who signed up.
  remember('spcnd-m-joined', 1e5);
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
