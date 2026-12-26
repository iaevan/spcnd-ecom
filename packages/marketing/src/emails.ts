import type { EmailMessage, SettingsService } from '@spacendigital/core';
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
  return {
    ...(await compose(settings, words, {
      subject: words.confirmSubject,
      text: words.confirmText,
      button: { label: words.confirmButton, link: `${url}${PATH}/confirm?t=${token}` },
      small: words.confirmIgnore,
    })),
    to,
    headers: leaveHeaders(`${url}${PATH}/leave?t=${leaveToken}`),
  };
}

/** Gives Gmail and Yahoo a button of their own for leaving, in one press (RFC 8058). */
function leaveHeaders(link: string): Record<string, string> {
  return {
    'List-Unsubscribe': `<${link}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
}

interface Content {
  subject: string;
  text: string;
  button: { label: string; link: string };
  /** Under everything else. */
  small: string;
}

async function compose(
  settings: SettingsService,
  words: Words,
  { subject, text, button, small }: Content,
): Promise<Omit<EmailMessage, 'to'>> {
  const { main, around, behind, text: color } = await themeOf(settings);
  const html = `<!doctype html>
<html lang="${escapeHtml(words.language)}">
<head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:24px 12px;background:${around}">
<div dir="auto" style="max-width:560px;margin:0 auto;padding:32px;box-sizing:border-box;background:${behind};color:${color};font:16px/1.6 Helvetica,Arial,sans-serif">
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3">${escapeHtml(subject)}</h1>
<p style="margin:0 0 24px">${escapeHtml(text)}</p>
<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="background:${main};border-radius:8px">
<a href="${escapeHtml(button.link)}" style="display:inline-block;padding:12px 24px;color:${textOn(main)};font-weight:bold;text-decoration:none">${escapeHtml(button.label)}</a>
</td></tr></table>
<p style="margin:24px 0 0;font-size:14px">${escapeHtml(small)}</p>
</div>
</body>
</html>
`;
  return {
    subject,
    html,
    text: `${text}\n\n${button.label}:\n${button.link}\n\n${small}\n`,
    from: await settings.getString('email_from_address'),
    fromName:
      (await settings.getString('email_from_name')) || (await settings.getString('store_name')),
  };
}
