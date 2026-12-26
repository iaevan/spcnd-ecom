import type { SettingsService } from '@spacendigital/core';
import { CLOSED } from './client/index.js';
import { type Content, colorsOf, hrefOf, named } from './forms.js';
import { escapeHtml } from './html.js';
import type { MarketingSettings } from './settings.js';
import type { Rules } from './tables.js';

/**
 * One line across the page with a way to close it, and a link if there is one. With
 * `device`, it hides on the other kind of screen.
 */
export async function barHtml(
  settings: SettingsService,
  { words, rememberDays }: MarketingSettings,
  display: Content,
  device?: Rules['device'],
): Promise<string> {
  const { id, link } = display;
  const shop = await settings.getString('store_name');
  const text = escapeHtml(named(display.words?.text ?? '', shop));
  const button = escapeHtml(named(display.words?.button ?? '', shop));
  const linked = (label: string) => `<a${hrefOf(link)}>${label}</a>`;
  return [
    `<aside class="spcnd-m-bar${device ? ` spcnd-m-${device}` : ''}"`,
    ` lang="${escapeHtml(words.language)}" dir="auto" aria-label="${escapeHtml(words.barLabel)}"`,
    ` data-spcnd-closable="${id}" data-days="${rememberDays}"`,
    ` style="${await colorsOf(settings, display)}">`,
    // Without words of its own for the link, the whole line is the link.
    `<p>${!link ? text : button ? `${text} ${linked(button)}` : linked(text)}</p>`,
    `<button type="button" class="spcnd-m-close">${escapeHtml(words.close)}</button>`,
    '</aside>',
  ].join('');
}

/**
 * Follows the bar in a page that the server makes, and takes it away before anyone sees it
 * if this visitor closed it. The server can't know that: the page is the same for everyone.
 */
export function closedBefore(id: number): string {
  const key = JSON.stringify(`${CLOSED}${id}`);
  const closed = `sessionStorage[${key}]||localStorage[${key}]>Date.now()`;
  return [
    `<script>try{if(${closed})document.currentScript.previousElementSibling.remove()}catch{}</script>`,
    // Nothing would happen when it's pressed.
    '<noscript><style>.spcnd-m-bar .spcnd-m-close{display:none}</style></noscript>',
  ].join('');
}
