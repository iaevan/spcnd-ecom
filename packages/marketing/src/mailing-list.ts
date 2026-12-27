import {
  type EmailTransport,
  NotFoundError,
  type SettingsService,
  nowIso,
  randomToken,
  sha256Hex,
} from '@spacendigital/core';
import type { SpcndDb } from '@spacendigital/db';
import { type SQL, and, asc, desc, eq, gt, notInArray, sql } from 'drizzle-orm';
import type { Carts } from './carts.js';
import type { Code, Codes } from './codes.js';
import { type Contact, type Contacts, lock } from './contacts.js';
import { confirmEmail } from './emails.js';
import type { Sends } from './sends.js';
import type { MarketingSettingsStore } from './settings.js';
import { type Action, type SendStatus, type Status, tables } from './tables.js';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
/** An address that nobody confirmed is deleted after this, and its links stop working. */
const TIME_TO_CONFIRM = 30 * DAY;
/** So that nobody can fill a stranger's mailbox with our emails. */
const EMAILS_A_DAY = 3;
const TIME_BETWEEN_EMAILS = 5 * MINUTE;

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** An address typed into a form, on its way through the queue. */
export interface SignUp {
  email: string;
  form: string;
  /** What stood beside the address. */
  words: string;
  /** Goes in the link of the email. A job that is tried again has the same one. */
  token: string;
  /** The display that the form belongs to. */
  displayId: number | null;
  /** The code they already have, when nobody has to confirm. */
  codeId?: number;
  /** The cart in their browser. */
  cartKey?: string;
  /** Nobody waits for an answer, so someone on the list already gets no email. */
  atCheckout?: boolean;
}

export interface Person {
  id: number;
  email: string;
  status: Status;
  createdAt: string;
  changedAt: string;
}

export interface LogEntry {
  action: Action;
  form: string;
  words: string;
  at: string;
}

/** A person with everything they agreed to, and the codes they got. */
export interface PersonRecord extends Person {
  log: LogEntry[];
  codes: { code: string; at: string }[];
  /** The advertising they got, like `welcome`, or `cart-7` about cart 7. */
  emails: { email: string; status: SendStatus; at: string }[];
  /** The carts they left, and what was in them when a reminder was written. */
  carts: {
    at: string;
    items: { name: string; quantity: number; variation: Record<string, string> }[];
  }[];
}

/** Who gets advertising, and what they agreed to. */
export class MailingList {
  constructor(
    private readonly deps: {
      db: SpcndDb;
      settings: SettingsService;
      marketing: MarketingSettingsStore;
      codes: Codes;
      sends: Sends;
      carts: Carts;
      transport: () => EmailTransport;
    },
  ) {}

  /** Someone signed up. Sends them an email with a link, or takes them on at once. */
  async signUp({
    email,
    form,
    words,
    token,
    displayId,
    codeId,
    cartKey,
    atCheckout,
  }: SignUp): Promise<void> {
    const { confirm } = await this.deps.marketing.get();
    const tokenHash = await sha256Hex(token);
    const person = await this.deps.db.transaction(async (tx) => {
      const { contacts, consents } = tables(tx);
      const by = eq(contacts.email, email);
      const contact = (await lock(tx, by)) ?? (await add(tx, email));
      if (!confirm) {
        if (contact.status !== 'subscribed') {
          await move(tx, contact.id, 'subscribed', { action: 'agreed', form, words, displayId });
          await this.deps.sends.welcome(contact.id);
        }
        if (codeId) await this.deps.codes.assign(codeId, contact.id);
        if (cartKey) await this.deps.carts.belongsTo(contact.id, cartKey);
        return null;
      }
      if (atCheckout && contact.status === 'subscribed') return null;
      const asked = await tx.drizzle
        .select()
        .from(consents)
        .where(and(eq(consents.contactId, contact.id), eq(consents.action, 'asked')))
        .orderBy(desc(consents.id))
        .limit(EMAILS_A_DAY);
      // The email of an earlier try wasn't sent, so it goes now.
      if (asked.some((entry) => entry.tokenHash === tokenHash)) return contact;
      const last = asked[0]?.createdAt ?? '';
      const third = asked[EMAILS_A_DAY - 1]?.createdAt ?? '';
      if (last > ago(TIME_BETWEEN_EMAILS) || third > ago(DAY)) return null;
      const entry: Entry = { action: 'asked', form, words, displayId, tokenHash, cartKey };
      await write(tx, contact.id, entry);
      return contact;
    });
    if (!person) return;
    const { settings, marketing, transport } = this.deps;
    const leaveToken = person.token;
    const message = await confirmEmail(settings, await marketing.words(), {
      to: email,
      token,
      leaveToken,
    });
    await transport().send({ ...message, idempotencyKey: tokenHash });
  }

  /**
   * The button behind the link in the email. Null when the link no longer counts, and
   * otherwise with the code they get for joining, if there is one.
   */
  async confirm(token: string): Promise<{ code: Code | null } | null> {
    const tokenHash = await sha256Hex(token);
    return this.deps.db.transaction(async (tx) => {
      const { contacts, consents } = tables(tx);
      const [asked] = await tx.drizzle
        .select()
        .from(consents)
        .where(
          and(eq(consents.tokenHash, tokenHash), gt(consents.createdAt, ago(TIME_TO_CONFIRM))),
        );
      const contact = asked && (await lock(tx, eq(contacts.id, asked.contactId)));
      if (!contact) return null;
      const { form, words, displayId, cartKey } = asked;
      const joined = async () => {
        if (cartKey) await this.deps.carts.belongsTo(contact.id, cartKey);
        return { code: await this.deps.codes.codeOf(contact.id, displayId) };
      };
      if (contact.status === 'subscribed') return joined();
      const left = await tx.drizzle
        .select({ id: consents.id })
        .from(consents)
        .where(
          and(
            eq(consents.contactId, contact.id),
            eq(consents.action, 'left'),
            gt(consents.id, asked.id),
          ),
        );
      if (left.length > 0) return null;
      await move(tx, contact.id, 'subscribed', { action: 'agreed', form, words, displayId });
      await this.deps.sends.welcome(contact.id);
      return joined();
    });
  }

  /** The link at the bottom of every email. False when nobody has that link. */
  leave(token: string): Promise<boolean> {
    return this.takeOff((contacts) => eq(contacts.token, token), 'email');
  }

  /** Staff took someone off. */
  async remove(id: number): Promise<void> {
    const found = await this.takeOff((contacts) => eq(contacts.id, id), 'staff');
    if (!found) throw new NotFoundError('Person', id);
  }

  async people(query: { status?: string; search?: string; page: number; perPage: number }) {
    const { drizzle } = this.deps.db;
    const { contacts } = tables(this.deps.db);
    const search = query.search?.trim().toLowerCase().replace(/[!%_]/g, '!$&');
    const where = and(
      query.status ? eq(contacts.status, query.status as Status) : undefined,
      search ? sql`${contacts.email} LIKE ${`%${search}%`} ESCAPE '!'` : undefined,
    );
    const items = await drizzle
      .select()
      .from(contacts)
      .where(where)
      .orderBy(desc(contacts.id))
      .limit(query.perPage)
      .offset((query.page - 1) * query.perPage);
    const [counted] = await drizzle
      .select({ total: sql<number>`count(*)` })
      .from(contacts)
      .where(where);
    const total = Number(counted?.total ?? 0);
    return { items: items.map(toPerson), total, totalPages: Math.ceil(total / query.perPage) };
  }

  async person(id: number): Promise<PersonRecord> {
    const { contacts } = tables(this.deps.db);
    const [found] = await this.records(eq(contacts.id, id));
    if (!found) throw new NotFoundError('Person', id);
    return found;
  }

  /** For someone who asks what the shop knows about them. */
  export(email: string): Promise<PersonRecord[]> {
    return this.records(eq(tables(this.deps.db).contacts.email, email));
  }

  async erase(email: string): Promise<void> {
    const { contacts } = tables(this.deps.db);
    await this.deps.db.drizzle.delete(contacts).where(eq(contacts.email, email));
  }

  /** Every night: addresses that nobody confirmed. */
  async forgetUnconfirmed(): Promise<void> {
    await this.deps.db.transaction(async (tx) => {
      const { contacts, consents } = tables(tx);
      const recent = tx.drizzle
        .select({ id: consents.contactId })
        .from(consents)
        .where(gt(consents.createdAt, ago(TIME_TO_CONFIRM)));
      await tx.drizzle
        .delete(contacts)
        .where(and(eq(contacts.status, 'waiting'), notInArray(contacts.id, recent)));
    });
  }

  private takeOff(by: (contacts: Contacts) => SQL, form: string): Promise<boolean> {
    return this.deps.db.transaction(async (tx) => {
      const contact = await lock(tx, by(tables(tx).contacts));
      if (!contact) return false;
      if (contact.status !== 'left') {
        await move(tx, contact.id, 'left', { action: 'left', form, words: '' });
      }
      return true;
    });
  }

  private async records(where: SQL): Promise<PersonRecord[]> {
    const { drizzle } = this.deps.db;
    const { contacts, consents, codes, sends, carts } = tables(this.deps.db);
    const [contact] = await drizzle.select().from(contacts).where(where);
    if (!contact) return [];
    const log = await drizzle
      .select({
        action: consents.action,
        form: consents.form,
        words: consents.words,
        at: consents.createdAt,
      })
      .from(consents)
      .where(eq(consents.contactId, contact.id))
      .orderBy(asc(consents.id));
    const given = await drizzle
      .select({ code: codes.code, at: codes.createdAt })
      .from(codes)
      .where(eq(codes.contactId, contact.id))
      .orderBy(asc(codes.id));
    const sent = await drizzle
      .select()
      .from(sends)
      .where(eq(sends.contactId, contact.id))
      .orderBy(asc(sends.id));
    const emails = sent.map(({ email, status, createdAt, sentAt }) => {
      return { email, status, at: sentAt ?? createdAt };
    });
    const left = await drizzle
      .select()
      .from(carts)
      .where(eq(carts.contactId, contact.id))
      .orderBy(asc(carts.id));
    const theirCarts = left.map(({ touchedAt, content }) => ({
      at: touchedAt,
      items: (content?.items ?? []).map(({ name, quantity, variation }) => {
        return { name, quantity, variation };
      }),
    }));
    return [{ ...toPerson(contact), log, codes: given, emails, carts: theirCarts }];
  }
}

type Entry = {
  action: Action;
  form: string;
  words: string;
  displayId?: number | null;
  tokenHash?: string;
  cartKey?: string;
};

const toPerson = ({ id, email, status, createdAt, changedAt }: Contact): Person => ({
  id,
  email,
  status,
  createdAt,
  changedAt,
});

async function add(tx: SpcndDb, email: string): Promise<Contact> {
  const { contacts } = tables(tx);
  const now = nowIso();
  const token = randomToken();
  await tx.drizzle
    .insert(contacts)
    .values({ email, status: 'waiting', token, createdAt: now, changedAt: now });
  const [contact] = await tx.drizzle.select().from(contacts).where(eq(contacts.email, email));
  if (!contact) throw new Error('The new address could not be read back.');
  return contact;
}

async function move(tx: SpcndDb, id: number, status: Status, entry: Entry): Promise<void> {
  const { contacts } = tables(tx);
  await tx.drizzle.update(contacts).set({ status, changedAt: nowIso() }).where(eq(contacts.id, id));
  await write(tx, id, entry);
}

async function write(tx: SpcndDb, contactId: number, entry: Entry): Promise<void> {
  await tx.drizzle.insert(tables(tx).consents).values({ contactId, createdAt: nowIso(), ...entry });
}
