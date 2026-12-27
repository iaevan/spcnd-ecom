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
import { and, eq, gt, ne } from 'drizzle-orm';
import type { Codes } from './codes.js';
import { type Contact, lock } from './contacts.js';
import { postalAddress, welcomeEmail } from './emails.js';
import type { MarketingSettingsStore, Words } from './settings.js';
import { type SendStatus, tables } from './tables.js';

export const SENDS = 'marketing.send';
export const DAY = 24 * 60 * 60;

const WELCOME = 'welcome';

/** One email to one person, on its way through the queue. */
export interface Send {
  contactId: number;
  /** Which one. Nobody gets the same one twice. */
  email: string;
  /** The cart it's about, if it's about one. */
  cartId?: number;
}

/** Writes one kind of email. */
export interface Letter {
  /** For how many seconds it has to wait still, because something happened since it was planned. */
  wait?(send: Send): Promise<number>;
  /** Null when there's nothing to write any more. */
  write(
    contact: Contact,
    send: Send,
    shop: { address: string; words: Words },
  ): Promise<EmailMessage | null>;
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
      /** For emails about a cart. */
      cartLetter: () => Letter;
    },
  ) {}

  /**
   * Welcomes someone, unless they had that email before. The caller is in the transaction
   * in which they join, and has locked their contact.
   */
  async welcome(contactId: number): Promise<void> {
    if ((await this.deps.marketing.get()).welcome) await this.plan({ contactId, email: WELCOME });
  }

  /** Puts an email in the queue, unless it was before. The caller has locked the contact. */
  async plan(send: Send, delaySeconds = 0): Promise<void> {
    const { db, queue } = this.deps;
    if (await this.find(send)) return;
    const { contactId, email } = send;
    await db.drizzle
      .insert(tables(db).sends)
      .values({ contactId, email, status: 'waiting', createdAt: nowIso() });
    await queue.enqueue(SENDS, { ...send }, delaySeconds);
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

  /** The email, marked before it goes. Null when it went already, or may not go now. */
  private begin(send: Send): Promise<EmailMessage | null> {
    return this.deps.db.transaction(async (tx) => {
      const { contacts, sends } = tables(tx);
      const contact = await lock(tx, eq(contacts.id, send.contactId));
      const line = await this.find(send);
      if (!contact || line?.status !== 'waiting') return null;
      const letter = send.cartId ? this.deps.cartLetter() : this.welcomeLetter;
      const seconds = (await letter.wait?.(send)) ?? 0;
      if (seconds > 0) {
        await this.deps.queue.enqueue(SENDS, { ...send }, seconds);
        return null;
      }
      const message = (await this.mayGet(contact, send))
        ? await this.write(letter, contact, send)
        : null;
      if (message) await this.mark(send, 'sending');
      // As if it was never planned, so that it goes when there's a reason again.
      else await tx.drizzle.delete(sends).where(eq(sends.id, line.id));
      return message;
    });
  }

  /** Someone on the list gets one of these a day at most. The welcome doesn't count. */
  private async mayGet(contact: Contact, { email }: Send): Promise<boolean> {
    if (contact.status !== 'subscribed') return false;
    if (email === WELCOME) return true;
    const { sends } = tables(this.deps.db);
    const yesterday = new Date(Date.now() - DAY * 1000).toISOString();
    const today = await this.deps.db.drizzle
      .select({ id: sends.id })
      .from(sends)
      .where(
        and(eq(sends.contactId, contact.id), ne(sends.email, WELCOME), gt(sends.sentAt, yesterday)),
      )
      .limit(1);
    return today.length === 0;
  }

  private async write(letter: Letter, contact: Contact, send: Send): Promise<EmailMessage | null> {
    const { settings, marketing, log } = this.deps;
    const { email } = send;
    const address = await postalAddress(settings);
    if (!address) {
      log('warn', 'marketing: an email stays here, because the shop has no postal address', {
        email,
      });
      return null;
    }
    const message = await letter.write(contact, send, { address, words: await marketing.words() });
    return message && { ...message, idempotencyKey: await sha256Hex(`${contact.token} ${email}`) };
  }

  private readonly welcomeLetter: Letter = {
    write: async (contact, _send, { address, words }) => {
      const { settings, codes } = this.deps;
      const code = await codes.codeOf(contact.id, null);
      const conditions = code && (await codes.conditions(code, words));
      return welcomeEmail(settings, words, {
        to: contact.email,
        leaveToken: contact.token,
        address,
        code: code && { code: code.code, text: `${conditions} ${words.codeEnter}` },
      });
    },
  };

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
        .set({ status, sentAt: status === 'waiting' ? null : nowIso() })
        .where(and(eq(sends.contactId, contactId), eq(sends.email, email)));
    });
  }
}
