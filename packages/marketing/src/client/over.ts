/**
 * What lies over the page: the bar at the bottom edge, because at the top it would push the
 * page down, and the pop-up. The browser gets this file only from a shop that has one.
 */

import type { Rules } from '../tables.js';

export interface Display {
  id: number;
  kind: string;
  place: string;
  rules: Rules | null;
  html: string;
}

/** Someone landed here from a search, so the first page is left alone unless they read on. */
const FROM_PAGE = 2;
const WAIT_SECONDS = 3;
const CLOSED = 'spcnd-m-closed-';
/** Set in a tab that had its pop-up. */
const SHOWN = 'spcnd-m-shown';
const JOINED = 'spcnd-m-joined';
const PAGES = 'spcnd-m-pages';

interface Page {
  path: string;
  signal?: AbortSignal;
  /** Takes over what is in it, like the form and the close button. */
  start: (box: HTMLElement) => Promise<void>;
  remember: (name: string) => void;
  remembers: (name: string) => boolean;
}

/** Shows what a page has: the bar, and the pop-up when its moment comes. */
export async function over(
  css: string,
  displays: Display[],
  { path, signal, start, remember, remembers }: Page,
): Promise<void> {
  const device = matchMedia('(min-width:48rem)').matches ? 'computer' : 'phone';
  const page = countPage();
  const styled = (html: string) => `<style>${css}</style>${html}`;

  const open = async ({ id, html, rules }: Display, pressed = false) => {
    const may = () => pressed || ![CLOSED + id, SHOWN, JOINED].some(remembers);
    if (!may()) return;
    if (!pressed) await moment({ ...rules, device }, page, signal);
    const box = !signal?.aborted && may() && popUp(styled(html), pressed, signal);
    if (!box) return;
    remember(SHOWN);
    await start(box);
  };
  // A link to `#popup-3`, wherever it is, opens pop-up 3 right away.
  const onClick = (event: Event) => {
    const link = (event.target as Element).closest('a[href^="#popup-"]');
    const id = Number(link?.getAttribute('href')?.slice(7));
    const wanted = displays.find((one) => one.kind === 'popup' && one.id === id);
    if (!wanted) return;
    event.preventDefault();
    open(wanted, true);
  };
  document.addEventListener('click', onClick, { signal });

  const bar = newest(displays, 'bar', path, device);
  if (bar && !remembers(CLOSED + bar.id) && !document.querySelector('.spcnd-m-bar')) {
    const box = put('spcnd-m-below', styled(bar.html), signal);
    // So that the end of the page, and what has the focus, isn't under it.
    document.documentElement.style.setProperty('--spcnd-m-below', `${box.offsetHeight}px`);
    await start(box);
  }
  const wanted = newest(displays, 'popup', path, device);
  // A browser that keeps nothing would show it on every page.
  if (wanted && page) open(wanted);
}

/** The newest bar or pop-up for a page and a kind of screen. */
export const newest = <T extends { kind: string; rules: Rules | null }>(
  displays: T[],
  kind: string,
  path: string,
  device: Rules['device'],
): T | undefined =>
  displays.find(
    (one) =>
      one.kind === kind && fits(one.rules ?? {}, path) && (one.rules?.device ?? device) === device,
  );

function fits({ only, never }: Rules, path: string): boolean {
  const bare = (page: string) => page.replace(/\/+$/, '');
  const isOne = (page: string) =>
    page.endsWith('*') ? path.startsWith(page.slice(0, -1)) : bare(page) === bare(path);
  return !never?.some(isOne) && (!only?.length || only.some(isOne));
}

/** Which page of this visit it is, or 0 when the browser keeps nothing. */
function countPage(): number {
  try {
    sessionStorage[PAGES] = Number(sessionStorage[PAGES] ?? 0) + 1;
    return Number(sessionStorage[PAGES]);
  } catch {
    return 0;
  }
}

function put(className: string, html: string, signal?: AbortSignal): HTMLElement {
  const box = document.createElement('div');
  box.className = `spcnd-m-over ${className}`;
  box.innerHTML = html;
  document.body.append(box);
  signal?.addEventListener('abort', () => box.remove());
  return box;
}

/** The pop-up, unless there is something else already. */
function popUp(html: string, pressed: boolean, signal?: AbortSignal): HTMLElement | undefined {
  const other = document.querySelector('.spcnd-m-corner');
  if (pressed) other?.remove();
  else if (other || document.querySelector('dialog[open],[aria-modal=true]')) return;
  const box = put(pressed ? 'spcnd-m-middle' : 'spcnd-m-corner', html, signal);
  const panel = box.querySelector('.spcnd-m-panel') as HTMLElement;
  matchPage(panel);
  if (pressed) openDialog(panel);
  else stayAside(panel);
  return box;
}

/** From the second page of a visit on, or half down a long first one. */
function moment(rules: Rules, page: number, signal?: AbortSignal): Promise<void> {
  const { page: from = FROM_PAGE, wait = WAIT_SECONDS, leaving, device } = rules;
  return new Promise((resolve) => {
    if (leaving && device === 'computer') {
      if (page < from) return;
      // Towards the tabs and the address.
      const onLeave = ({ clientY }: MouseEvent) => clientY <= 0 && resolve();
      document.documentElement.addEventListener('mouseleave', onLeave, { signal });
    } else if (page >= from) {
      setTimeout(resolve, wait * 1000);
    } else {
      const onScroll = () => {
        const { scrollHeight } = document.documentElement;
        const isLong = scrollHeight > 3 * innerHeight;
        if (isLong && scrollY + innerHeight >= scrollHeight / 2) resolve();
      };
      addEventListener('scroll', onScroll, { passive: true, signal });
    }
  });
}

/** The colours of the page, so that it fits in, also with a dark one. */
function matchPage(panel: HTMLElement): void {
  const { body, documentElement } = document;
  const color = getComputedStyle(body).color;
  const background = [body, documentElement]
    .map((element) => getComputedStyle(element).backgroundColor)
    .find((one) => one && !/rgba|\/|transparent/.test(one));
  if (background) Object.assign(panel.style, { background, color });
}

const closeButton = (panel: HTMLElement) =>
  panel.querySelector('.spcnd-m-close') as HTMLButtonElement;

/** The browser keeps the focus in it, and gives it back afterwards. */
function openDialog(panel: HTMLElement): void {
  const dialog = document.createElement('dialog');
  for (const { name, value } of panel.attributes) dialog.setAttribute(name, value);
  dialog.append(...panel.childNodes);
  panel.replaceWith(dialog);
  const button = closeButton(dialog);
  button.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', () => button.click());
  dialog.addEventListener('click', ({ target }) => target === dialog && button.click());
  dialog.showModal();
  dialog.querySelector<HTMLElement>('[type=email],a')?.focus();
}

/** It doesn't take the focus. Whoever goes in gets back to where they were. */
function stayAside(panel: HTMLElement): void {
  let before: EventTarget | null = null;
  const button = closeButton(panel);
  panel.addEventListener('focusin', ({ relatedTarget }) => {
    if (!panel.contains(relatedTarget as Node | null)) before = relatedTarget;
  });
  panel.addEventListener('keydown', ({ key }) => key === 'Escape' && button.click());
  button.addEventListener('click', () => (before as HTMLElement | null)?.focus());
}
