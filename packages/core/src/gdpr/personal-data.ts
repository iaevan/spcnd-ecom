import type { SpcndDb } from '@spacendigital/db';
import type { TypedBus } from '@spacendigital/plugin-system';
import { type SQL, type SQLWrapper, eq, or, sql } from 'drizzle-orm';
import { isEmail } from '../checkout/checkout-service.js';
import type { CustomerService } from '../customers/customer-service.js';
import { SpcndError } from '../errors.js';
import { type PersonalDataOwner, filterPersonalData, personalDataErased } from '../events.js';
import type { SettingsService } from '../settings/service.js';
import { ANON_EMAIL, ANON_STRING, anonymizeOrder } from './exporters.js';

type Row = Record<string, unknown>;

export interface PersonalData {
  customer: Row | null;
  addresses: Row[];
  orders: Row[];
  downloads: Row[];
  reviews: Row[];
  /** What plugins keep, each under a name of its own. */
  plugins: Record<string, unknown[]>;
}

export interface ErasedPersonalData {
  customerErased: boolean;
  /** Orders stay, without the name and address if the settings say so. */
  ordersAnonymized: number;
  downloadsRemoved: number;
  reviewsAnonymized: number;
}

/** What the shop knows about a person: a copy for them, or gone when they ask for that. */
export class PersonalDataService {
  constructor(
    private readonly deps: {
      db: SpcndDb;
      bus: TypedBus;
      settings: SettingsService;
      customers: CustomerService;
    },
  ) {}

  async export(address: string): Promise<PersonalData> {
    const { db, bus } = this.deps;
    const { drizzle, schema: s } = db;
    const { email, customerId, customer } = await this.find(address);
    const theirs = (emailColumn: SQLWrapper, idColumn: SQLWrapper) =>
      belongsTo({ email, customerId }, emailColumn, idColumn);
    return {
      customer,
      addresses: customerId
        ? await drizzle
            .select()
            .from(s.customerAddresses)
            .where(eq(s.customerAddresses.customerId, customerId))
        : [],
      orders: await drizzle
        .select()
        .from(s.orders)
        .where(theirs(s.orders.billingEmail, s.orders.customerId))
        .orderBy(s.orders.id),
      downloads: await drizzle
        .select()
        .from(s.downloadPermissions)
        .where(theirs(s.downloadPermissions.userEmail, s.downloadPermissions.userId)),
      reviews: await drizzle
        .select()
        .from(s.reviews)
        .where(theirs(s.reviews.authorEmail, s.reviews.customerId)),
      plugins: await bus.applyFilters(filterPersonalData, {}, { email, customerId }),
    };
  }

  /** All of it or nothing: if one part can't be deleted, the rest stays as well. */
  async erase(address: string): Promise<ErasedPersonalData> {
    const { db, bus, settings, customers } = this.deps;
    const { customer, ...owner } = await this.find(address);
    if (customer && customer.role !== 'customer') {
      const message = 'This is the account of staff. Make it a customer first.';
      throw new SpcndError(message, 'is_staff', 409);
    }
    return db.transaction(async (tx) => {
      const { drizzle, schema: s } = tx;
      const erased = {
        customerErased: false,
        ordersAnonymized: 0,
        downloadsRemoved: 0,
        reviewsAnonymized: 0,
      };
      if (await settings.getBool('erasure_request_removes_order_data')) {
        const theirs = belongsTo(owner, s.orders.billingEmail, s.orders.customerId);
        const orders = await drizzle.select({ id: s.orders.id }).from(s.orders).where(theirs);
        for (const { id } of orders) await anonymizeOrder(tx, id);
        erased.ordersAnonymized = orders.length;
      }
      if (await settings.getBool('erasure_request_removes_download_data')) {
        const { id, userEmail, userId } = s.downloadPermissions;
        const theirs = belongsTo(owner, userEmail, userId);
        const downloads = await drizzle.select({ id }).from(s.downloadPermissions).where(theirs);
        await drizzle.delete(s.downloadPermissions).where(theirs);
        erased.downloadsRemoved = downloads.length;
      }
      const theirs = belongsTo(owner, s.reviews.authorEmail, s.reviews.customerId);
      const reviews = await drizzle.select({ id: s.reviews.id }).from(s.reviews).where(theirs);
      await drizzle
        .update(s.reviews)
        .set({ authorName: ANON_STRING, authorEmail: ANON_EMAIL, customerId: null })
        .where(theirs);
      erased.reviewsAnonymized = reviews.length;

      await bus.emit(personalDataErased, owner);
      if (owner.customerId) {
        await customers.delete(owner.customerId);
        erased.customerErased = true;
      }
      return erased;
    });
  }

  private async find(address: string): Promise<PersonalDataOwner & { customer: Row | null }> {
    const { drizzle, schema: s } = this.deps.db;
    const email = address.trim().toLowerCase();
    // Orders made by staff can have no address at all; they aren't all one person's.
    if (!isEmail(email)) throw new SpcndError('Type an email address.', 'invalid_email', 400);
    const [found] = await drizzle.select().from(s.customers).where(eq(s.customers.email, email));
    if (!found) return { email, customerId: null, customer: null };
    const { passwordHash: _passwordHash, ...customer } = found;
    return { email, customerId: found.id, customer };
  }
}

/** Orders keep an address the way it was typed, and one placed with an account can have another. */
function belongsTo(
  { email, customerId }: PersonalDataOwner,
  emailColumn: SQLWrapper,
  idColumn: SQLWrapper,
): SQL | undefined {
  const byEmail = sql`lower(${emailColumn}) = ${email}`;
  return customerId ? or(byEmail, sql`${idColumn} = ${customerId}`) : byEmail;
}
