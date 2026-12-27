import type { CartLine } from '@spacendigital/core';
import { describeTables } from '@spacendigital/db';
import type { SpcndPlugin } from '@spacendigital/plugin-system';

/** Waiting to confirm, on the list, or off it again. */
export type Status = 'waiting' | 'subscribed' | 'left';

/** Someone asked to join, said yes, or left. */
export type Action = 'asked' | 'agreed' | 'left';

/**
 * What the shop shows. A form stands in the page, where the shop's theme has a place for
 * it. A bar goes across the top, and a pop-up over the page, in the corner.
 */
export type Kind = 'form' | 'bar' | 'popup';

/**
 * It says `sending` before the email goes out. One that stays there got no answer: it may
 * have arrived, so it isn't sent again.
 */
export type SendStatus = 'waiting' | 'sending' | 'sent';

/** The owner's own texts. What isn't there comes from the settings. */
export interface DisplayWords {
  title?: string;
  text?: string;
  button?: string;
  promise?: string;
}

/** Where a bar or a pop-up shows. Pages are addresses in the shop, and `/blog/*` is all below `/blog/`. */
export interface Rules {
  only?: string[];
  never?: string[];
  /** Both unless given. */
  device?: 'phone' | 'computer';
  /** A pop-up waits for this page of a visit: 1, 2 or 3. */
  page?: number;
  /** For how many seconds it waits then. */
  wait?: number;
  /** On a computer, it waits until someone is about to leave instead. */
  leaving?: boolean;
}

/** What a display gives to new subscribers. Amounts are like `'10.0000'`. */
export interface Offer {
  type: 'percent' | 'fixed_cart';
  amount: string;
  freeShipping: boolean;
  /** What the cart has to come to. */
  minimumAmount: string | null;
  /** How long a code works. Null for ever. */
  daysValid: number | null;
  excludeSaleItems: boolean;
  /** Whether it goes together with other codes. */
  combines: boolean;
  /** Codes start with this, like `WELCOME`. */
  prefix: string;
}

/** What was in a cart, so that a link can put it back. */
export interface CartContent {
  items: (CartLine & { name: string })[];
  coupons: string[];
}

export const tables = describeTables((t) => ({
  /** One line for each address. */
  contacts: t.table(
    'marketing_contacts',
    {
      id: t.id(),
      /** In lower case. */
      email: t.text('email', 254).notNull(),
      status: t.text('status', 20).notNull().$type<Status>(),
      /** Goes in the link for leaving, so that nobody can take off somebody else. */
      token: t.text('token', 64).notNull(),
      createdAt: t.ts('created_at').notNull(),
      /** When the status last changed. */
      changedAt: t.ts('changed_at').notNull(),
    },
    (c) => [
      t.uniqueIndex('marketing_contacts_email_uq').on(c.email),
      t.uniqueIndex('marketing_contacts_token_uq').on(c.token),
      t.index('marketing_contacts_status_idx').on(c.status),
    ],
  ),
  /** Every yes and no. Lines are added, and never changed. */
  consents: t.table(
    'marketing_consents',
    {
      id: t.id(),
      contactId: t.ref('contact_id').notNull(),
      action: t.text('action', 20).notNull().$type<Action>(),
      /** Where it happened, like `footer`. */
      form: t.text('form', 50).notNull(),
      /** The exact words that stood beside the address. */
      words: t.longText('words').notNull(),
      /** The display it happened in, if it was one. */
      displayId: t.ref('display_id'),
      /** The SHA-256 of what the link in the email holds. Only for `asked`. */
      tokenHash: t.text('token_hash', 64),
      /** The cart in the browser where they typed the address. Only for `asked`. */
      cartKey: t.text('cart_key', 64),
      createdAt: t.ts('created_at').notNull(),
    },
    (c) => [
      t.uniqueIndex('marketing_consents_token_uq').on(c.tokenHash),
      t.index('marketing_consents_contact_idx').on(c.contactId, c.createdAt),
    ],
  ),
  /** What the shop shows to get people on the list. */
  displays: t.table('marketing_displays', {
    id: t.id(),
    /** For the owner. Shoppers don't see it. */
    name: t.text('name', 50).notNull(),
    kind: t.text('kind', 20).notNull().$type<Kind>(),
    /** Where in the shop's pages, like `footer`. */
    place: t.text('place', 50).notNull(),
    /** Off until the owner switches it on. */
    live: t.bool('live').notNull(),
    startsAt: t.ts('starts_at'),
    endsAt: t.ts('ends_at'),
    words: t.json('words').$type<DisplayWords>(),
    /** Where the link in it goes. */
    link: t.text('link', 500),
    /** Like `#720eec`. Without one it has the shop's. */
    color: t.text('color', 7),
    rules: t.json('rules').$type<Rules>(),
    offer: t.json('offer').$type<Offer>(),
    createdAt: t.ts('created_at').notNull(),
    changedAt: t.ts('changed_at').notNull(),
  }),
  /** The codes that were given out. Each is a coupon of the shop that works once. */
  codes: t.table(
    'marketing_codes',
    {
      id: t.id(),
      /** Null when the person asked for their data to be deleted. */
      contactId: t.ref('contact_id'),
      displayId: t.ref('display_id').notNull(),
      couponId: t.ref('coupon_id').notNull(),
      /** As the person sees it. The coupon has it in lower case. */
      code: t.text('code', 40).notNull(),
      createdAt: t.ts('created_at').notNull(),
    },
    (c) => [
      t.uniqueIndex('marketing_codes_coupon_uq').on(c.couponId),
      t.index('marketing_codes_contact_idx').on(c.contactId),
      t.index('marketing_codes_display_idx').on(c.displayId),
    ],
  ),
  /** Every advertising email, so that nobody gets the same one twice. */
  sends: t.table(
    'marketing_sends',
    {
      id: t.id(),
      contactId: t.ref('contact_id').notNull(),
      /** Which one, like `welcome`, or `cart-7` for the one about cart 7. */
      email: t.text('email', 50).notNull(),
      status: t.text('status', 20).notNull().$type<SendStatus>(),
      createdAt: t.ts('created_at').notNull(),
      /** When it left. */
      sentAt: t.ts('sent_at'),
    },
    (c) => [t.uniqueIndex('marketing_sends_uq').on(c.contactId, c.email)],
  ),
  /**
   * Carts of people on the list. Each time they leave one is a line of its own, so that an
   * older email still brings back what it shows.
   */
  carts: t.table(
    'marketing_carts',
    {
      id: t.id(),
      contactId: t.ref('contact_id').notNull(),
      /** What the shop calls the cart: a guest's own key, or the customer's number. */
      cartKey: t.text('cart_key', 64).notNull(),
      /** Goes in the link that brings it back. */
      token: t.text('token', 64).notNull(),
      touchedAt: t.ts('touched_at').notNull(),
      /** As it was when the reminder was written. Null before that. */
      content: t.json('content').$type<CartContent>(),
    },
    (c) => [
      t.uniqueIndex('marketing_carts_token_uq').on(c.token),
      t.index('marketing_carts_key_idx').on(c.cartKey),
      t.index('marketing_carts_contact_idx').on(c.contactId),
      t.index('marketing_carts_touched_idx').on(c.touchedAt),
    ],
  ),
}));

/** MySQL would otherwise take é for e, and one person for another. */
const EXACT = 'CHARACTER SET utf8mb4 COLLATE utf8mb4_bin';

export const migrations: NonNullable<SpcndPlugin['migrations']> = {
  sqlite: [
    {
      name: '0001_list',
      sql: `CREATE TABLE marketing_contacts (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  email text NOT NULL,
  status text NOT NULL,
  token text NOT NULL,
  created_at text NOT NULL,
  changed_at text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX marketing_contacts_email_uq ON marketing_contacts (email);
--> statement-breakpoint
CREATE UNIQUE INDEX marketing_contacts_token_uq ON marketing_contacts (token);
--> statement-breakpoint
CREATE INDEX marketing_contacts_status_idx ON marketing_contacts (status);
--> statement-breakpoint
CREATE TABLE marketing_consents (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  contact_id integer NOT NULL REFERENCES marketing_contacts (id) ON DELETE CASCADE,
  action text NOT NULL,
  form text NOT NULL,
  words text NOT NULL,
  token_hash text,
  created_at text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX marketing_consents_token_uq ON marketing_consents (token_hash);
--> statement-breakpoint
CREATE INDEX marketing_consents_contact_idx ON marketing_consents (contact_id, created_at);`,
    },
    {
      name: '0002_codes',
      sql: `CREATE TABLE marketing_displays (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  name text NOT NULL,
  offer text,
  created_at text NOT NULL,
  changed_at text NOT NULL
);
--> statement-breakpoint
CREATE TABLE marketing_codes (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  contact_id integer REFERENCES marketing_contacts (id) ON DELETE SET NULL,
  display_id integer NOT NULL,
  coupon_id integer NOT NULL,
  code text NOT NULL,
  created_at text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX marketing_codes_coupon_uq ON marketing_codes (coupon_id);
--> statement-breakpoint
CREATE INDEX marketing_codes_contact_idx ON marketing_codes (contact_id);
--> statement-breakpoint
CREATE INDEX marketing_codes_display_idx ON marketing_codes (display_id);
--> statement-breakpoint
ALTER TABLE marketing_consents ADD display_id integer;`,
    },
    {
      name: '0003_forms',
      sql: `ALTER TABLE marketing_displays ADD kind text NOT NULL DEFAULT 'form';
--> statement-breakpoint
ALTER TABLE marketing_displays ADD place text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE marketing_displays ADD live integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE marketing_displays ADD starts_at text;
--> statement-breakpoint
ALTER TABLE marketing_displays ADD ends_at text;
--> statement-breakpoint
ALTER TABLE marketing_displays ADD words text;`,
    },
    {
      name: '0004_bars',
      sql: `ALTER TABLE marketing_displays ADD link text;
--> statement-breakpoint
ALTER TABLE marketing_displays ADD color text;
--> statement-breakpoint
ALTER TABLE marketing_displays ADD rules text;`,
    },
    {
      name: '0005_sends',
      sql: `CREATE TABLE marketing_sends (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  contact_id integer NOT NULL REFERENCES marketing_contacts (id) ON DELETE CASCADE,
  email text NOT NULL,
  status text NOT NULL,
  created_at text NOT NULL,
  sent_at text
);
--> statement-breakpoint
CREATE UNIQUE INDEX marketing_sends_uq ON marketing_sends (contact_id, email);`,
    },
    {
      name: '0006_carts',
      sql: `CREATE TABLE marketing_carts (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  contact_id integer NOT NULL REFERENCES marketing_contacts (id) ON DELETE CASCADE,
  cart_key text NOT NULL,
  token text NOT NULL,
  touched_at text NOT NULL,
  content text
);
--> statement-breakpoint
CREATE UNIQUE INDEX marketing_carts_token_uq ON marketing_carts (token);
--> statement-breakpoint
CREATE INDEX marketing_carts_key_idx ON marketing_carts (cart_key);
--> statement-breakpoint
CREATE INDEX marketing_carts_contact_idx ON marketing_carts (contact_id);
--> statement-breakpoint
CREATE INDEX marketing_carts_touched_idx ON marketing_carts (touched_at);
--> statement-breakpoint
ALTER TABLE marketing_consents ADD cart_key text;`,
    },
  ],
  postgres: [
    {
      name: '0001_list',
      sql: `CREATE TABLE marketing_contacts (
  id bigserial PRIMARY KEY,
  email text NOT NULL,
  status text NOT NULL,
  token text NOT NULL,
  created_at timestamp with time zone NOT NULL,
  changed_at timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX marketing_contacts_email_uq ON marketing_contacts (email);
--> statement-breakpoint
CREATE UNIQUE INDEX marketing_contacts_token_uq ON marketing_contacts (token);
--> statement-breakpoint
CREATE INDEX marketing_contacts_status_idx ON marketing_contacts (status);
--> statement-breakpoint
CREATE TABLE marketing_consents (
  id bigserial PRIMARY KEY,
  contact_id bigint NOT NULL REFERENCES marketing_contacts (id) ON DELETE CASCADE,
  action text NOT NULL,
  form text NOT NULL,
  words text NOT NULL,
  token_hash text,
  created_at timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX marketing_consents_token_uq ON marketing_consents (token_hash);
--> statement-breakpoint
CREATE INDEX marketing_consents_contact_idx ON marketing_consents (contact_id, created_at);`,
    },
    {
      name: '0002_codes',
      sql: `CREATE TABLE marketing_displays (
  id bigserial PRIMARY KEY,
  name text NOT NULL,
  offer jsonb,
  created_at timestamp with time zone NOT NULL,
  changed_at timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE marketing_codes (
  id bigserial PRIMARY KEY,
  contact_id bigint REFERENCES marketing_contacts (id) ON DELETE SET NULL,
  display_id bigint NOT NULL,
  coupon_id bigint NOT NULL,
  code text NOT NULL,
  created_at timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX marketing_codes_coupon_uq ON marketing_codes (coupon_id);
--> statement-breakpoint
CREATE INDEX marketing_codes_contact_idx ON marketing_codes (contact_id);
--> statement-breakpoint
CREATE INDEX marketing_codes_display_idx ON marketing_codes (display_id);
--> statement-breakpoint
ALTER TABLE marketing_consents ADD display_id bigint;`,
    },
    {
      name: '0003_forms',
      sql: `ALTER TABLE marketing_displays ADD kind text NOT NULL DEFAULT 'form';
--> statement-breakpoint
ALTER TABLE marketing_displays ADD place text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE marketing_displays ADD live boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE marketing_displays ADD starts_at timestamp with time zone;
--> statement-breakpoint
ALTER TABLE marketing_displays ADD ends_at timestamp with time zone;
--> statement-breakpoint
ALTER TABLE marketing_displays ADD words jsonb;`,
    },
    {
      name: '0004_bars',
      sql: `ALTER TABLE marketing_displays ADD link text;
--> statement-breakpoint
ALTER TABLE marketing_displays ADD color text;
--> statement-breakpoint
ALTER TABLE marketing_displays ADD rules jsonb;`,
    },
    {
      name: '0005_sends',
      sql: `CREATE TABLE marketing_sends (
  id bigserial PRIMARY KEY,
  contact_id bigint NOT NULL REFERENCES marketing_contacts (id) ON DELETE CASCADE,
  email text NOT NULL,
  status text NOT NULL,
  created_at timestamp with time zone NOT NULL,
  sent_at timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX marketing_sends_uq ON marketing_sends (contact_id, email);`,
    },
    {
      name: '0006_carts',
      sql: `CREATE TABLE marketing_carts (
  id bigserial PRIMARY KEY,
  contact_id bigint NOT NULL REFERENCES marketing_contacts (id) ON DELETE CASCADE,
  cart_key text NOT NULL,
  token text NOT NULL,
  touched_at timestamp with time zone NOT NULL,
  content jsonb
);
--> statement-breakpoint
CREATE UNIQUE INDEX marketing_carts_token_uq ON marketing_carts (token);
--> statement-breakpoint
CREATE INDEX marketing_carts_key_idx ON marketing_carts (cart_key);
--> statement-breakpoint
CREATE INDEX marketing_carts_contact_idx ON marketing_carts (contact_id);
--> statement-breakpoint
CREATE INDEX marketing_carts_touched_idx ON marketing_carts (touched_at);
--> statement-breakpoint
ALTER TABLE marketing_consents ADD cart_key text;`,
    },
  ],
  mysql: [
    {
      name: '0001_list',
      sql: `CREATE TABLE marketing_contacts (
  id bigint AUTO_INCREMENT PRIMARY KEY,
  email varchar(254) ${EXACT} NOT NULL,
  status varchar(20) NOT NULL,
  token varchar(64) ${EXACT} NOT NULL,
  created_at datetime(3) NOT NULL,
  changed_at datetime(3) NOT NULL,
  UNIQUE INDEX marketing_contacts_email_uq (email),
  UNIQUE INDEX marketing_contacts_token_uq (token),
  INDEX marketing_contacts_status_idx (status)
);
--> statement-breakpoint
CREATE TABLE marketing_consents (
  id bigint AUTO_INCREMENT PRIMARY KEY,
  contact_id bigint NOT NULL,
  action varchar(20) NOT NULL,
  form varchar(50) NOT NULL,
  words text NOT NULL,
  token_hash varchar(64),
  created_at datetime(3) NOT NULL,
  UNIQUE INDEX marketing_consents_token_uq (token_hash),
  INDEX marketing_consents_contact_idx (contact_id, created_at),
  FOREIGN KEY (contact_id) REFERENCES marketing_contacts (id) ON DELETE CASCADE
);`,
    },
    {
      name: '0002_codes',
      sql: `CREATE TABLE marketing_displays (
  id bigint AUTO_INCREMENT PRIMARY KEY,
  name varchar(50) NOT NULL,
  offer json,
  created_at datetime(3) NOT NULL,
  changed_at datetime(3) NOT NULL
);
--> statement-breakpoint
CREATE TABLE marketing_codes (
  id bigint AUTO_INCREMENT PRIMARY KEY,
  contact_id bigint,
  display_id bigint NOT NULL,
  coupon_id bigint NOT NULL,
  code varchar(40) NOT NULL,
  created_at datetime(3) NOT NULL,
  UNIQUE INDEX marketing_codes_coupon_uq (coupon_id),
  INDEX marketing_codes_contact_idx (contact_id),
  INDEX marketing_codes_display_idx (display_id),
  FOREIGN KEY (contact_id) REFERENCES marketing_contacts (id) ON DELETE SET NULL
);
--> statement-breakpoint
ALTER TABLE marketing_consents ADD display_id bigint;`,
    },
    {
      name: '0003_forms',
      sql: `ALTER TABLE marketing_displays ADD kind varchar(20) NOT NULL DEFAULT 'form';
--> statement-breakpoint
ALTER TABLE marketing_displays ADD place varchar(50) NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE marketing_displays ADD live boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE marketing_displays ADD starts_at datetime(3);
--> statement-breakpoint
ALTER TABLE marketing_displays ADD ends_at datetime(3);
--> statement-breakpoint
ALTER TABLE marketing_displays ADD words json;`,
    },
    {
      name: '0004_bars',
      sql: `ALTER TABLE marketing_displays ADD link varchar(500);
--> statement-breakpoint
ALTER TABLE marketing_displays ADD color varchar(7);
--> statement-breakpoint
ALTER TABLE marketing_displays ADD rules json;`,
    },
    {
      name: '0005_sends',
      sql: `CREATE TABLE marketing_sends (
  id bigint AUTO_INCREMENT PRIMARY KEY,
  contact_id bigint NOT NULL,
  email varchar(50) NOT NULL,
  status varchar(20) NOT NULL,
  created_at datetime(3) NOT NULL,
  sent_at datetime(3),
  UNIQUE INDEX marketing_sends_uq (contact_id, email),
  FOREIGN KEY (contact_id) REFERENCES marketing_contacts (id) ON DELETE CASCADE
);`,
    },
    {
      name: '0006_carts',
      sql: `CREATE TABLE marketing_carts (
  id bigint AUTO_INCREMENT PRIMARY KEY,
  contact_id bigint NOT NULL,
  cart_key varchar(64) ${EXACT} NOT NULL,
  token varchar(64) ${EXACT} NOT NULL,
  touched_at datetime(3) NOT NULL,
  content json,
  UNIQUE INDEX marketing_carts_token_uq (token),
  INDEX marketing_carts_key_idx (cart_key),
  INDEX marketing_carts_contact_idx (contact_id),
  INDEX marketing_carts_touched_idx (touched_at),
  FOREIGN KEY (contact_id) REFERENCES marketing_contacts (id) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE marketing_consents ADD cart_key varchar(64) ${EXACT};`,
    },
  ],
};
