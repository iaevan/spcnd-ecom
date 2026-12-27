import type { SettingsService } from '@spacendigital/core';
import { type Content, colorsOf, formHtml, hrefOf, wordsOf } from './forms.js';
import { escapeHtml } from './html.js';
import type { MarketingSettings } from './settings.js';

/**
 * A box with the sign-up form, or with a link instead if it has one. The script puts it in
 * the corner, or makes a dialog of it when someone asked for it.
 */
export async function popUpHtml(
  settings: SettingsService,
  { words, rememberDays }: MarketingSettings,
  display: Content,
): Promise<string> {
  const { id, link } = display;
  const { title, text, button } = wordsOf(display, words, await settings.getString('store_name'));
  const offer = [
    `<div class="spcnd-m" style="${await colorsOf(settings, display)}">`,
    `<p class="spcnd-m-title">${escapeHtml(title)}</p>`,
    text && `<p>${escapeHtml(text)}</p>`,
    `<a class="spcnd-m-button"${hrefOf(link)}><span>${escapeHtml(button)}</span></a>`,
    '</div>',
  ].join('');
  return [
    `<aside class="spcnd-m-panel" lang="${escapeHtml(words.language)}" dir="auto"`,
    ` aria-label="${escapeHtml(title)}" data-spcnd-closable="${id}" data-days="${rememberDays}">`,
    '<div class="spcnd-m-inside">',
    `<button type="button" class="spcnd-m-close">${escapeHtml(words.close)}</button>`,
    link ? offer : await formHtml(settings, words, display),
    '</div></aside>',
  ].join('');
}
