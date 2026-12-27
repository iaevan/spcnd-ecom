import {
  type EmailMessage,
  EmailRefusedError,
  type EmailTransport,
  type QueueAdapter,
  type SettingsService,
  nowIso,
  sha256Hex,
} from '@spacendigital/core';
import type { SpcndDb } from '@spacendigital/db';
import { and, eq } from 'drizzle-orm';
import type { Codes } from './codes.js';
import { type Contact, lock } from './contacts.js';
import { postalAddress, welcomeEmail } from './emails.js';
import type { MarketingSettingsStore } from './settings.js';
import { type SendStatus, tables } from './tables.js';

export const SENDS = 'marketing.send';

/** One email to one person, on its way through the queue. */
export interface Send {
  contactId: number;
  email: 'welcome';
}

/** The advertising that goes out by itself. Nobody gets the same email twice. */
export class Sends {
  constructor(
    private readonly deps: {
      db: SpcndDb;
      settings: SettingsService;
      marketing: MarketingSettingsStore;
      codes: Codes;
      queue: QueueAdapter;
      log: (level: 'warn' | 'error', message: string, context: Record<string, unknown>) => void;
      transport: () => EmailTransport;
    },
  ) {}

  /**
   * Welcomes someone, unless they had that email before. The caller is in the transaction
   * in which they join, and has locked their contact.
   */
  async welcome(contactId: number): Promise<void> {
    const { db, marketing, queue } = this.deps;
    if (!(await marketing.get()).welcome) return;
    const send: Send = { contactId, email: 'welcome' };
    if (await this.find(send)) return;
    const { sends } = tables(db);
    await db.drizzle.insert(sends).values({ ...send, status: 'waiting', createdAt: nowIso() });
    await queue.enqueue(SENDS, { ...send });
  }

  /** The job in the queue. It can run twice, when a server stops in the middle. */
  async send(send: Send): Promise<void> {
    const { transport, log } = this.deps;
    const message = await this.begin(send);
    if (!message) return;
    try {
      await transport().send(message);
    } catch (error) {
      if (error instanceof EmailRefusedError) {
        await this.mark(send, 'waiting');
        throw error;
      }
      // For advertising, one email too few is better than the same one twice.
      log('error', 'marketing: no word whether an email went out', {
        ...send,
        error: String(error),
      });
      return;
    }
    await this.mark(send, 'sent');
  }

  /** The email, marked before it goes. Null when it went already, or may not go any more. */
  private begin(send: Send): Promise<EmailMessage | null> {
    return this.deps.db.transaction(async (tx) => {
      const { contacts, sends } = tables(tx);
      const contact = await lock(tx, eq(contacts.id, send.contactId));
      const line = await this.find(send);
      if (!contact || line?.status !== 'waiting') return null;
      const message = contact.status === 'subscribed' ? await this.write(contact, send) : null;
      if (message) await this.mark(send, 'sending');
      // As if it was never planned, so that it goes when they come back.
      else await tx.drizzle.delete(sends).where(eq(sends.id, line.id));
      return message;
    });
  }

  private async write(contact: Contact, { email }: Send): Promise<EmailMessage | null> {
    const { settings, marketing, codes, log } = this.deps;
    const address = await postalAddress(settings);
    if (!address) {
      log('warn', 'marketing: an email stays here, because the shop has no postal address', {
        email,
      });
      return null;
    }
    const words = await marketing.words();
    const code = await codes.codeOf(contact.id, null);
    const conditions = code && (await codes.conditions(code, words));
    return {
      ...(await welcomeEmail(settings, words, {
        to: contact.email,
        leaveToken: contact.token,
        address,
        code: code && { code: code.code, text: `${conditions} ${words.codeEnter}` },
      })),
      idempotencyKey: await sha256Hex(`${contact.token} ${email}`),
    };
  }

  private async find({ contactId, email }: Send) {
    const { drizzle } = this.deps.db;
    const { sends } = tables(this.deps.db);
    const where = and(eq(sends.contactId, contactId), eq(sends.email, email));
    const [line] = await drizzle.select().from(sends).where(where);
    return line;
  }

  private mark({ contactId, email }: Send, status: SendStatus): Promise<void> {
    return this.deps.db.transaction(async (tx) => {
      const { sends } = tables(tx);
      await tx.drizzle
        .update(sends)
        .set({ status, sentAt: status === 'sent' ? nowIso() : null })
        .where(and(eq(sends.contactId, contactId), eq(sends.email, email)));
    });
  }
}
