import type { SettingsService } from '@spacendigital/core';
import type { Words } from './settings.js';

/** For text and for attributes in double quotes. */
export const escapeHtml = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/** The colours that we can check. */
export const isHex = (color: string) => /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(color);

/** Black or white, whichever is easier to read on this colour (WCAG 2.2, contrast). */
export function textOn(color: string): string {
  const hex = color.length === 4 ? color.replace(/[\da-f]/gi, '$&$&') : color;
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((at) => {
    const part = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  const light = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  return 1.05 / (light + 0.05) >= (light + 0.05) / 0.05 ? '#ffffff' : '#000000';
}

/** A colour from the shop's settings. What isn't one, like `red;}`, never gets on a page. */
async function colorOf(settings: SettingsService, key: string, otherwise: string) {
  const color = (await settings.getString(key)).trim();
  return isHex(color) ? color : otherwise;
}

/** The colours that the shop owner chose for the emails. */
export async function themeOf(settings: SettingsService) {
  return {
    main: await colorOf(settings, 'email_base_color', '#1a1a1a'),
    around: await colorOf(settings, 'email_background_color', '#f7f7f7'),
    behind: await colorOf(settings, 'email_body_background_color', '#ffffff'),
    text: await colorOf(settings, 'email_text_color', '#3c3c3c'),
  };
}

/** The shop's own address, without a slash at the end. */
export async function shopUrl(settings: SettingsService): Promise<string> {
  return (await settings.getString('store_url')).replace(/\/+$/, '');
}

export interface PageContent {
  text: string;
  /** Sends a form to the address that the page itself has. Without one there's a way back to the shop. */
  button?: string;
  code?: { code: string; text: string } | null;
}

/** A page of one sentence. It needs no script and loads nothing. */
export async function page(
  settings: SettingsService,
  words: Words,
  { text, button, code }: PageContent,
): Promise<string> {
  const { main } = await themeOf(settings);
  const next = button
    ? `<form method="post"><button>${escapeHtml(button)}</button></form>`
    : `<p><a href="${escapeHtml(await shopUrl(settings))}/">${escapeHtml(words.backToShop)}</a></p>`;
  const discount = code
    ? `<p>${escapeHtml(words.yourCode)}<br><strong>${escapeHtml(code.code)}</strong></p>
<p>${escapeHtml(code.text)}</p>`
    : '';
  return `<!doctype html>
<html lang="${escapeHtml(words.language)}" dir="auto">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(text)}</title>
<style>
:root { color-scheme: light dark; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 1.125rem/1.5 system-ui, sans-serif; }
main { box-sizing: border-box; max-width: 32rem; width: 100%; padding: 2rem 1.25rem; text-align: center; overflow-wrap: anywhere; }
h1 { font-size: 1.5rem; line-height: 1.3; text-wrap: balance; }
button { font: inherit; font-weight: 600; min-height: 3rem; padding: 0.5rem 1.5rem; border: 1px solid CanvasText; border-radius: 0.5rem; background: ${main}; color: ${textOn(main)}; cursor: pointer; }
button:focus-visible, a:focus-visible { outline: 3px solid CanvasText; outline-offset: 3px; }
strong { display: inline-block; margin-top: 0.5rem; padding: 0.5rem 0.75rem; border: 2px dashed; border-radius: 0.5rem; letter-spacing: 0.03em; user-select: all; }
a { display: inline-block; padding: 0.75rem; color: inherit; }
</style>
</head>
<body>
<main>
<h1>${escapeHtml(text)}</h1>
${discount}
${next}
</main>
</body>
</html>
`;
}
