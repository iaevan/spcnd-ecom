import { describeTables } from '@spacendigital/db';
import type { SpcndPlugin } from '@spacendigital/plugin-system';

/** Waiting to confirm, on the list, or off it again. */
export type Status = 'waiting' | 'subscribed' | 'left';

/** Someone asked to join, said yes, or left. */
export type Action = 'asked' | 'agreed' | 'left';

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
      /** The SHA-256 of what the link in the email holds. Only for `asked`. */
      tokenHash: t.text('token_hash', 64),
      createdAt: t.ts('created_at').notNull(),
    },
    (c) => [
      t.uniqueIndex('marketing_consents_token_uq').on(c.tokenHash),
      t.index('marketing_consents_contact_idx').on(c.contactId, c.createdAt),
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
  ],
};
