import { type EmailMessage, type SettingsService, formatAddress } from '@spacendigital/core';
import { escapeHtml, shopUrl, textOn, themeOf } from './html.js';
import type { Words } from './settings.js';

const PATH = '/api/store/marketing';

/** The one that asks for a yes. There is no advertising in it. */
export async function confirmEmail(
  settings: SettingsService,
  words: Words,
  { to, token, leaveToken }: { to: string; token: string; leaveToken: string },
): Promise<EmailMessage> {
  const url = await shopUrl(settings);
  const address = await postalAddress(settings);
  return {
    ...(await compose(settings, words, {
      subject: words.confirmSubject,
      text: words.confirmText,
      button: { label: words.confirmButton, link: `${url}${PATH}/confirm?t=${token}` },
      small: [words.confirmIgnore, ...(address ? [address] : [])],
    })),
    to,
    headers: leaveHeaders(`${url}${PATH}/leave?t=${leaveToken}`),
  };
}

/** The one for whoever said yes, with their discount code if they have one. */
export async function welcomeEmail(
  settings: SettingsService,
  words: Words,
  {
    to,
    leaveToken,
    address,
    code,
  }: { to: string; leaveToken: string; address: string; code: Content['code'] },
): Promise<EmailMessage> {
  const url = await shopUrl(settings);
  const leave = `${url}${PATH}/leave?t=${leaveToken}`;
  return {
    ...(await compose(settings, words, {
      subject: words.welcomeSubject,
      text: words.welcomeText,
      code,
      button: { label: words.welcomeButton, link: `${url}/` },
      small: [words.why, address],
      leave: { label: words.leaveLink, link: leave },
    })),
    to,
    headers: leaveHeaders(leave),
  };
}

/** The one for whoever left something in their cart. */
export async function cartEmail(
  settings: SettingsService,
  words: Words,
  {
    to,
    leaveToken,
    address,
    cartToken,
    items,
  }: { to: string; leaveToken: string; address: string; cartToken: string; items: Item[] },
): Promise<EmailMessage> {
  const url = await shopUrl(settings);
  const leave = `${url}${PATH}/leave?t=${leaveToken}`;
  return {
    ...(await compose(settings, words, {
      subject: words.cartSubject,
      items,
      text: words.cartText,
      button: { label: words.cartButton, link: `${url}${PATH}/cart?t=${cartToken}` },
      small: [words.why, address],
      leave: { label: words.leaveLink, link: leave },
    })),
    to,
    headers: leaveHeaders(leave),
  };
}

/**
 * The shop with its address in one line, from its settings. American law wants it in every
 * advertising email. Null when the owner hasn't filled it in.
 */
export async function postalAddress(settings: SettingsService): Promise<string | null> {
  const address1 = (await settings.getString('store_address')).trim();
  const base = await settings.baseLocation();
  if (!address1 || !base.city.trim()) return null;
  const company = await settings.getString('store_name');
  const address2 = await settings.getString('store_address_2');
  const address = formatAddress({ company, address1, address2, ...base }, { separator: ', ' });
  // The list of countries says "United States (US)".
  return address.replace(/ \([A-Z]{2}\)$/, '');
}

/** Gives Gmail and Yahoo a button of their own for leaving, in one press (RFC 8058). */
function leaveHeaders(link: string): Record<string, string> {
  return {
    'List-Unsubscribe': `<${link}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
}

interface Link {
  label: string;
  link: string;
}

/** Something in a cart, like `2 × Teapot` and what they come to. */
export interface Item {
  name: string;
  price: string;
}

interface Content {
  subject: string;
  items?: Item[];
  text: string;
  code?: { code: string; text: string } | null;
  button: Link;
  /** Under everything else. */
  small: string[];
  leave?: Link;
}

async function compose(
  settings: SettingsService,
  words: Words,
  { subject, items = [], text, code, button, small, leave }: Content,
): Promise<Omit<EmailMessage, 'to'>> {
  const { main, around, behind, text: color } = await themeOf(settings);
  const discount = code
    ? `<p style="margin:0 0 24px">${escapeHtml(words.yourCode)}<br>
<strong style="display:inline-block;margin:8px 0;padding:8px 12px;border:2px dashed ${color};letter-spacing:.03em">${escapeHtml(code.code)}</strong><br>
${escapeHtml(code.text)}</p>
`
    : '';
  const rows = items.map(
    ({
      name,
      price,
    }) => `<tr valign="top"><td style="padding:8px 16px 8px 0">${escapeHtml(name)}</td>
<td align="right" style="padding:8px 0;white-space:nowrap">${escapeHtml(price)}</td></tr>
`,
  );
  const list = items.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;font:inherit;color:inherit">
${rows.join('')}</table>
`
    : '';
  const print = small.map(escapeHtml);
  if (leave) {
    print.push(
      `<a href="${escapeHtml(leave.link)}" style="color:${color}">${escapeHtml(leave.label)}</a>`,
    );
  }
  const html = `<!doctype html>
<html lang="${escapeHtml(words.language)}">
<head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:24px 12px;background:${around}">
<div dir="auto" style="max-width:560px;margin:0 auto;padding:32px;box-sizing:border-box;background:${behind};color:${color};font:16px/1.6 Helvetica,Arial,sans-serif">
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3">${escapeHtml(subject)}</h1>
${list}<p style="margin:0 0 24px">${escapeHtml(text)}</p>
${discount}<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="background:${main};border-radius:8px">
<a href="${escapeHtml(button.link)}" style="display:inline-block;padding:12px 24px;color:${textOn(main)};font-weight:bold;text-decoration:none">${escapeHtml(button.label)}</a>
</td></tr></table>
<p style="margin:24px 0 0;font-size:14px">${print.join('<br>\n')}</p>
</div>
</body>
</html>
`;
  const plain = [
    items.map(({ name, price }) => `${name}, ${price}`).join('\n'),
    text,
    code && `${words.yourCode} ${code.code}\n${code.text}`,
    `${button.label}:\n${button.link}`,
    small.join('\n'),
    leave && `${leave.label}:\n${leave.link}`,
  ];
  return {
    subject,
    html,
    text: `${plain.filter(Boolean).join('\n\n')}\n`,
    from: await settings.getString('email_from_address'),
    fromName:
      (await settings.getString('email_from_name')) || (await settings.getString('store_name')),
  };
}
