import type { SettingsService } from '@spacendigital/core';
import { escapeHtml, textOn, themeOf } from './html.js';
import type { Words } from './settings.js';
import type { DisplayWords } from './tables.js';

/** Font, size and colour are those of the page. Only the button has the shop's colour. */
export const CSS = `
.spcnd-m{box-sizing:border-box;max-width:32rem;line-height:1.5;text-align:start;overflow-wrap:anywhere}
.spcnd-m p,.spcnd-m label,.spcnd-m small{display:block;margin:0 0 .5rem;color:inherit;font-size:1em;font-weight:inherit}
.spcnd-m .spcnd-m-title{font-size:1.25em;font-weight:700}
.spcnd-m .spcnd-m-row{display:flex;flex-wrap:wrap;gap:.5rem;margin:0 0 .5rem}
.spcnd-m input,.spcnd-m button{box-sizing:border-box;min-height:2.75rem;margin:0;border:1px solid;border-radius:.375rem;color:inherit;font:inherit;font-size:max(1em,16px)}
.spcnd-m input{flex:1 1 12rem;width:auto;min-width:0;padding:.5rem .75rem;background:none}
.spcnd-m button{padding:.5rem 1.25rem;background:var(--spcnd-m-main);font-weight:600;cursor:pointer}
.spcnd-m button span{color:var(--spcnd-m-on-main)}
.spcnd-m :focus-visible{outline:3px solid;outline-offset:2px}
.spcnd-m:focus{outline:none}
.spcnd-m [role=alert]{font-weight:600}
.spcnd-m [role=alert]:empty{display:none}
.spcnd-m small{font-size:.875em}
.spcnd-m strong{display:inline-block;margin:0 0 .5rem;padding:.5rem .75rem;border:2px dashed;border-radius:.375rem;user-select:all}
.spcnd-m-trap{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
`.trim();

export interface FormContent {
  id: number;
  words: DisplayWords | null;
}

/** The texts of a display: the owner's for this one, or else those from the settings. */
export function wordsOf({ words: own }: FormContent, words: Words, shop: string) {
  const pick = (text: string | undefined, usual: string) =>
    text?.replaceAll('{shop}', () => shop) ?? usual;
  return {
    title: pick(own?.title, words.formTitle),
    text: pick(own?.text, words.formText),
    button: pick(own?.button, words.formButton),
    promise: pick(own?.promise, words.promise),
  };
}

/**
 * The form as HTML, the same for every kind of shop. It works without JavaScript: then it
 * sends itself, and the answer is a page.
 */
export async function formHtml(
  settings: SettingsService,
  words: Words,
  display: FormContent,
): Promise<string> {
  const { title, text, button, promise } = wordsOf(
    display,
    words,
    await settings.getString('store_name'),
  );
  const { main } = await themeOf(settings);
  const id = `spcnd-m-${display.id}`;
  const line = (className: string, content: string) =>
    content && `<p${className && ` class="${className}"`}>${escapeHtml(content)}</p>`;
  return [
    `<form class="spcnd-m" method="post" action="/api/store/marketing/signups" lang="${escapeHtml(words.language)}" dir="auto"`,
    ` data-spcnd-sign-up data-trouble="${escapeHtml(words.noConnection)}"`,
    ` style="--spcnd-m-main:${main};--spcnd-m-on-main:${textOn(main)}">`,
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
