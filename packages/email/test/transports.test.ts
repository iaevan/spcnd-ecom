import { type AddressInfo, createServer } from 'node:net';
import { EmailRefusedError } from '@spacendigital/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ResendTransport, SendGridTransport, SmtpTransport } from '../src/transports.js';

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

  it('gives Resend the key that stops a repeat', async () => {
    const keys: unknown[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      keys.push(new Headers(init.headers).get('Idempotency-Key'));
      return new Response('{}');
    });
    const transport = new ResendTransport('key');
    await transport.send({ ...NEWSLETTER, idempotencyKey: 'welcome-1' });
    await transport.send(NEWSLETTER);
    expect(keys).toEqual(['welcome-1', null]);
  });

  it('says whether a failed email can be tried again', async () => {
    const services = [new ResendTransport('key'), new SendGridTransport('key')];
    for (const transport of services) {
      vi.stubGlobal('fetch', async () => new Response('Too many', { status: 429 }));
      await expect(transport.send(NEWSLETTER)).rejects.toThrow(EmailRefusedError);
      vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('fetch failed')));
      await expect(transport.send(NEWSLETTER)).rejects.not.toThrow(EmailRefusedError);
    }
  });

  /** A mail server that hangs up when it hears `word`, or answers it with `answer`. */
  async function mailServer(word: string, answer?: string) {
    const server = createServer((socket) => {
      socket.write('220 hello\r\n');
      socket.on('data', (data) => {
        const line = String(data);
        if (line.includes(word)) return answer ? socket.write(`${answer}\r\n`) : socket.destroy();
        socket.write(line.startsWith('DATA') ? '354 go on\r\n' : '250 ok\r\n');
      });
      socket.on('error', () => {});
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const transport = new SmtpTransport({ url: `smtp://127.0.0.1:${port}` });
    return { transport, close: () => new Promise((resolve) => server.close(resolve)) };
  }

  it('also says so for a mail server', async () => {
    const full = await mailServer('RCPT', '452 The mailbox is full');
    await expect(full.transport.send(NEWSLETTER)).rejects.toThrow(EmailRefusedError);
    await full.close();
    // It got the whole email, and hung up before it said yes.
    const gone = await mailServer('Content-Type');
    const lost = gone.transport.send(NEWSLETTER);
    await expect(lost).rejects.not.toThrow(EmailRefusedError);
    await gone.close();
    // Nobody answers there any more.
    await expect(gone.transport.send(NEWSLETTER)).rejects.toThrow(EmailRefusedError);
  });
});
