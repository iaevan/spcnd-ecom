import { escapeHtml } from './html.js';
import { type Words, agreement } from './settings.js';

/** What a form for ordering calls it. */
export const TICK = 'marketing';

/** The box to tick at checkout. Never ticked beforehand: the law wants a yes, not a no left out. */
export const tickHtml = (words: Words) =>
  [
    `<label class="spcnd-m-tick" lang="${escapeHtml(words.language)}" dir="auto">`,
    `<input type="checkbox" name="${TICK}" value="yes">`,
    `<span>${escapeHtml(agreement(words.checkoutTick, words))}</span></label>`,
  ].join('');

/** Whether an order came with a yes. `true` is for shops with a checkout of their own. */
export const isTicked = (posted: Record<string, unknown>) =>
  posted[TICK] === 'yes' || posted[TICK] === true;
