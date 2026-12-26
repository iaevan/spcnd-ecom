import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ResendTransport, SendGridTransport } from '../src/transports.js';

/** What Gmail and Yahoo ask for in advertising, so people can leave in one press (RFC 8058). */
const headers = {
  'List-Unsubscribe': '<https://shop.example/leave?contact=3f8a1c5e7b9d2f4a>',
  'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
};
const NEWSLETTER = {
  to: 'ada@example.com',
  from: 'news@example.com',
  fromName: 'The "Mug" Shop',
  subject: 'New mugs',
  html: '<p>New mugs</p>',
  headers,
};

describe('mail services', () => {
  let sent: unknown[];
  beforeEach(() => {
    sent = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response('{}');
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('gives Resend the extra headers and the name of the sender', async () => {
    await new ResendTransport('key').send(NEWSLETTER);
    expect(sent).toEqual([
      {
        from: '"The \\"Mug\\" Shop" <news@example.com>',
        to: ['ada@example.com'],
        subject: 'New mugs',
        html: '<p>New mugs</p>',
        headers,
      },
    ]);
  });

  it('gives SendGrid the extra headers and the name of the sender', async () => {
    await new SendGridTransport('key').send(NEWSLETTER);
    expect(sent).toEqual([
      {
        personalizations: [{ to: [{ email: 'ada@example.com' }] }],
        from: { email: 'news@example.com', name: 'The "Mug" Shop' },
        subject: 'New mugs',
        content: [{ type: 'text/html', value: '<p>New mugs</p>' }],
        headers,
      },
    ]);
  });

  it('leaves out what a message has not got', async () => {
    const { headers: _headers, fromName: _name, ...plain } = NEWSLETTER;
    await new ResendTransport('key').send(plain);
    expect(sent).toEqual([
      {
        from: 'news@example.com',
        to: ['ada@example.com'],
        subject: 'New mugs',
        html: '<p>New mugs</p>',
      },
    ]);
  });
});
