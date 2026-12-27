import { type AddressInfo, type Server, createServer } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { SmtpTransport } from '../src/transports.js';

/** What Gmail and Yahoo ask for in advertising, so people can leave in one press (RFC 8058). */
const LEAVE = {
  'List-Unsubscribe':
    '<https://shop.example/api/store/marketing/leave?contact=3f8a1c5e7b9d2f4a6c8e0b1d3f5a7c9e>',
  'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
};
const NEWSLETTER = {
  to: 'ada@example.com',
  subject: 'New mugs',
  html: '<p>New mugs</p>',
  headers: LEAVE,
};

/** Just enough of an SMTP server to accept one message at a time. */
function mailServer(inbox: { recipients: string[]; source: string }[]): Server {
  return createServer((socket) => {
    let recipients: string[] = [];
    let source = '';
    let readingBody = false;
    socket.write('220 test ESMTP\r\n');
    socket.on('data', (chunk) => {
      if (readingBody) {
        source += chunk;
        if (!source.endsWith('\r\n.\r\n')) return;
        inbox.push({ recipients, source });
        readingBody = false;
        socket.write('250 queued\r\n');
        return;
      }
      for (const line of chunk.toString().split('\r\n').filter(Boolean)) {
        if (line.startsWith('RCPT TO:')) recipients.push(line.replace(/^RCPT TO:<(.+)>.*$/, '$1'));
        if (line === 'DATA') {
          readingBody = true;
          source = '';
          socket.write('354 go ahead\r\n');
        } else if (line === 'QUIT') {
          recipients = [];
          socket.end('221 bye\r\n');
        } else {
          socket.write('250 ok\r\n');
        }
      }
    });
  });
}

describe('SmtpTransport', () => {
  let server: Server | undefined;
  afterEach(() => server?.close());

  async function connect() {
    const inbox: { recipients: string[]; source: string }[] = [];
    const listening = mailServer(inbox);
    server = listening;
    await new Promise<void>((resolve) => listening.listen(0, '127.0.0.1', resolve));
    const { port } = listening.address() as AddressInfo;
    const from = 'Shop <shop@example.com>';
    return { inbox, transport: new SmtpTransport({ url: `smtp://127.0.0.1:${port}`, from }) };
  }

  it('delivers the message to every recipient of a real SMTP connection', async () => {
    const { inbox, transport } = await connect();
    await transport.send({
      to: 'ada@example.com',
      cc: 'office@example.com',
      bcc: 'archive@example.com',
      subject: 'Your order is on its way',
      html: '<p>Order 42 has shipped.</p>',
      text: 'Order 42 has shipped.',
    });

    expect(inbox).toHaveLength(1);
    expect(inbox[0]?.recipients).toEqual([
      'ada@example.com',
      'office@example.com',
      'archive@example.com',
    ]);
    const source = inbox[0]?.source ?? '';
    expect(source).toContain('From: Shop <shop@example.com>');
    expect(source).toContain('Subject: Your order is on its way');
    expect(source).toContain('<p>Order 42 has shipped.</p>');
    expect(source).not.toContain('archive@example.com');
  });

  it('passes on extra headers, and the name of the sender', async () => {
    const { inbox, transport } = await connect();
    await transport.send({
      ...NEWSLETTER,
      from: 'news@example.com',
      fromName: 'Mugs, Bowls & Co',
    });
    const source = inbox[0]?.source.replace(/\r\n[ \t]+/g, ' ') ?? '';
    expect(source).toContain(`List-Unsubscribe: ${LEAVE['List-Unsubscribe']}\r\n`);
    expect(source).toContain('List-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n');
    expect(source).toContain('From: "Mugs, Bowls & Co" <news@example.com>\r\n');
  });
});
