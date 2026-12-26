/**
 * What runs in the shopper's browser. Every page loads it, so it has to stay small, and
 * the pages work without it: a form then sends itself and gets a page back.
 */

interface Shown {
  css: string;
  displays: { id: number; kind: string; place: string; html: string }[];
}
interface Answer {
  message: string;
  code: { code: string; text: string; inCart: boolean } | null;
}

const API = '/api/store/marketing';
const FORM = 'form[data-spcnd-sign-up]';
const PLACE = '[data-spcnd-form]';

/**
 * Takes over the forms in this part of the page, and fills `<div data-spcnd-form="footer">`
 * with the form that the shop shows there now. `base` is where the shop's API lives.
 */
export async function start(root: ParentNode = document, base = ''): Promise<void> {
  const within = (selector: string) => {
    const self = root instanceof HTMLElement && root.matches(selector) ? [root] : [];
    return [...self, ...root.querySelectorAll<HTMLElement>(selector)];
  };
  for (const form of within(FORM)) takeOver(form as HTMLFormElement, base);

  const places = within(PLACE).filter((place) => !place.firstChild);
  if (!places.length) return;
  const { css, displays } = (await (await fetch(`${base}${API}/displays`)).json()) as Shown;
  for (const place of places) {
    const display = displays.find((one) => one.place === place.dataset.spcndForm);
    if (!display) continue;
    place.innerHTML = `<style>${css}</style>${display.html}`;
    for (const form of place.querySelectorAll<HTMLFormElement>(FORM)) takeOver(form, base);
  }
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
