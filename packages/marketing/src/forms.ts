import type { SettingsService } from '@spacendigital/core';
import { escapeHtml, textOn, themeOf } from './html.js';
import { type Words, agreement } from './settings.js';
import type { DisplayWords } from './tables.js';

/** What a display has to say. */
export interface Content {
  id: number;
  words: DisplayWords | null;
  link: string | null;
  color: string | null;
}

/** A text of the owner's, with the name of the shop in it. */
export const named = (text: string, shop: string) => text.replaceAll('{shop}', () => shop);

/** Where a link goes. One to `#popup-3` opens a pop-up, and says so. */
export const hrefOf = (link: string | null) =>
  ` href="${escapeHtml(link ?? '')}"${link?.startsWith('#popup-') ? ' aria-haspopup="dialog"' : ''}`;

/** The display's own colour or the shop's, and letters that can be read on it. */
export async function colorsOf(settings: SettingsService, { color }: Content): Promise<string> {
  const main = color ?? (await themeOf(settings)).main;
  return `--spcnd-m-main:${main};--spcnd-m-on-main:${textOn(main)}`;
}

/** The texts of a display: the owner's for this one, or else those from the settings. */
export function wordsOf({ words: own }: Content, words: Words, shop: string) {
  const pick = (text: string | undefined, usual: string) =>
    text === undefined ? usual : named(text, shop);
  return {
    title: pick(own?.title, words.formTitle),
    text: pick(own?.text, words.formText),
    button: pick(own?.button, words.formButton),
    promise: agreement(pick(own?.promise, words.promise), words),
  };
}

/**
 * The form as HTML, the same for every kind of shop. It works without JavaScript: then it
 * sends itself, and the answer is a page.
 */
export async function formHtml(
  settings: SettingsService,
  words: Words,
  display: Content,
): Promise<string> {
  const { title, text, button, promise } = wordsOf(
    display,
    words,
    await settings.getString('store_name'),
  );
  const id = `spcnd-m-${display.id}`;
  const line = (className: string, content: string) =>
    content && `<p${className && ` class="${className}"`}>${escapeHtml(content)}</p>`;
  return [
    `<form class="spcnd-m" method="post" action="/api/store/marketing/signups" lang="${escapeHtml(words.language)}" dir="auto"`,
    ` data-spcnd-sign-up data-trouble="${escapeHtml(words.noConnection)}"`,
    ` style="${await colorsOf(settings, display)}">`,
    line('spcnd-m-title', title),
    line('', text),
    `<label for="${id}">${escapeHtml(words.emailLabel)}</label>`,
    '<div class="spcnd-m-row">',
    `<input id="${id}" type="email" name="email" required maxlength="254" autocomplete="email" aria-describedby="${id}-problem ${id}-promise">`,
    `<button><span>${escapeHtml(button)}</span></button>`,
    '</div>',
    `<p id="${id}-problem" role="alert"></p>`,
    `<small id="${id}-promise">${escapeHtml(promise)}</small>`,
    `<input type="hidden" name="display" value="${display.id}">`,
    '<div class="spcnd-m-trap" aria-hidden="true"><input name="website" tabindex="-1" autocomplete="off"></div>',
    '</form>',
  ].join('');
}
