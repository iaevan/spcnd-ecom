import type { SpcndDb } from '@spacendigital/db';
import { and, eq, lt } from 'drizzle-orm';
import type { Order } from '../entities.js';
import type { ScheduledJob } from '../jobs/scheduled.js';
import type { SettingsService } from '../settings/service.js';
import { nowIso } from '../utils.js';

/**
 * Taking the name off an order (docs/AGENTS.md §8.7) and the retention jobs,
 * exposed as ScheduledJob entries per EDGE_V2_HARDENING gap 6. What a person can
 * ask for is in personal-data.ts.
 */

export const ANON_STRING = '[deleted]';
export const ANON_EMAIL = 'deleted@site.invalid';

/** WC's order anonymization: PII blanked, financial/reporting data kept. */
export async function anonymizeOrder(db: SpcndDb, orderId: number): Promise<void> {
  const s = db.schema;
  await db.drizzle
    .update(s.orders)
    .set({
      billingFirstName: ANON_STRING,
      billingLastName: ANON_STRING,
      billingCompany: '',
      billingAddress1: ANON_STRING,
      billingAddress2: '',
      billingCity: ANON_STRING,
      billingPostcode: '00000',
      billingEmail: ANON_EMAIL,
      billingPhone: '',
      shippingFirstName: ANON_STRING,
      shippingLastName: ANON_STRING,
      shippingCompany: '',
      shippingAddress1: ANON_STRING,
      shippingAddress2: '',
      shippingCity: ANON_STRING,
      shippingPostcode: '00000',
      shippingPhone: '',
      customerIpAddress: null,
      customerUserAgent: null,
      customerNote: null,
      customerId: null,
      dateModified: nowIso(),
    })
    .where(eq(s.orders.id, orderId));
}

/** WC relative-date retention option `{ number, unit }` → cutoff ISO string. */
function retentionCutoff(option: { number: string | number; unit: string }): string | null {
  const n = Number(option.number);
  if (!Number.isFinite(n) || n <= 0) return null;
  const ms = { days: 86_400_000, weeks: 604_800_000, months: 2_592_000_000, years: 31_536_000_000 }[
    option.unit
  ];
  if (!ms) return null;
  return new Date(Date.now() - n * ms).toISOString();
}

/** The §17.1 retention jobs; register with the app's ScheduledJobs. */
export function retentionJobs(db: SpcndDb, settings: SettingsService): ScheduledJob[] {
  const trashOrdersWhere = async (status: Order['status'], settingKey: string): Promise<number> => {
    const option = await settings.getJson<{ number: string; unit: string }>(settingKey);
    const cutoff = option ? retentionCutoff(option) : null;
    if (!cutoff) return 0;
    const s = db.schema;
    const rows = await db.drizzle
      .select({ id: s.orders.id })
      .from(s.orders)
      .where(and(eq(s.orders.status, status), lt(s.orders.dateModified, cutoff)));
    for (const row of rows) {
      await db.drizzle.update(s.orders).set({ status: 'trash' }).where(eq(s.orders.id, row.id));
    }
    return rows.length;
  };

  return [
    {
      name: 'gdpr.trash-pending-orders',
      schedule: '0 3 * * *',
      run: async () => {
        await trashOrdersWhere('pending', 'trash_pending_orders');
      },
    },
    {
      name: 'gdpr.trash-failed-orders',
      schedule: '10 3 * * *',
      run: async () => {
        await trashOrdersWhere('failed', 'trash_failed_orders');
      },
    },
    {
      name: 'gdpr.trash-cancelled-orders',
      schedule: '20 3 * * *',
      run: async () => {
        await trashOrdersWhere('cancelled', 'trash_cancelled_orders');
      },
    },
    {
      name: 'gdpr.anonymize-completed-orders',
      schedule: '30 3 * * *',
      run: async () => {
        const option = await settings.getJson<{ number: string; unit: string }>(
          'anonymize_completed_orders',
        );
        const cutoff = option ? retentionCutoff(option) : null;
        if (!cutoff) return;
        const s = db.schema;
        const rows = await db.drizzle
          .select({ id: s.orders.id })
          .from(s.orders)
          .where(and(eq(s.orders.status, 'completed'), lt(s.orders.dateModified, cutoff)));
        for (const row of rows) await anonymizeOrder(db, row.id);
      },
    },
  ];
}
