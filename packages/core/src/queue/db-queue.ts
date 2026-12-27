import type { SpcndDb } from '@spacendigital/db';
import { and, asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { Logger, QueueAdapter, QueueJob } from '../services/interfaces.js';
import { nowIso } from '../utils.js';

/** Tries after which a failing job is given up on. */
const MAX_TRIES = 3;
/** How long a server has for one job, before another one may think it died. */
const RESERVED_SECONDS = 5 * 60;
const BATCH = 100;

const after = (time: number, seconds: number) => new Date(time + seconds * 1000).toISOString();
const fromNow = (seconds: number) => after(Date.now(), seconds);

/**
 * Jobs wait in the `queue_jobs` table, so they survive a restart, several
 * servers can share the work, and a job added in a transaction exists only if
 * that transaction is saved. It has no timer of its own: the scheduled jobs call
 * `runPending()`. On Cloudflare every request does too, and an alarm at `nextDue()`.
 */
export class DbQueueAdapter implements QueueAdapter {
  private readonly handlers = new Map<string, (job: QueueJob) => Promise<void>>();
  private readonly rounds = new Set<Promise<number>>();

  constructor(private readonly deps: { db: SpcndDb; log: Logger }) {}

  async enqueue(queue: string, payload: Record<string, unknown>, delaySeconds = 0): Promise<void> {
    // On SQLite, a statement outside a transaction can land in one that another
    // request has open, and be undone with it.
    await this.deps.db.transaction(async (tx) => {
      await tx.drizzle.insert(tx.schema.queueJobs).values({
        queue,
        payload,
        availableAt: fromNow(delaySeconds),
        createdAt: nowIso(),
      });
    });
  }

  process(queue: string, handler: (job: QueueJob) => Promise<void>): void {
    this.handlers.set(queue, handler);
  }

  /** Runs every job that is due by now, once. Returns how many went well. */
  async runPending(): Promise<number> {
    const round = this.runDue();
    this.rounds.add(round);
    try {
      return await round;
    } finally {
      this.rounds.delete(round);
    }
  }

  private async runDue(): Promise<number> {
    const now = nowIso();
    let ran = 0;
    let due: number[];
    do {
      due = await this.dueBy(now);
      for (const id of due) {
        const job = await this.take(id);
        if (job && (await this.run(job))) ran++;
      }
    } while (due.length === BATCH);
    return ran;
  }

  /** Waits for what runs here at the moment, since that may have to be tried again soon. */
  async nextDue(): Promise<string | null> {
    if (this.handlers.size === 0) return null;
    await Promise.allSettled(this.rounds);
    const { drizzle, schema } = this.deps.db;
    const { queue, availableAt, reservedAt } = schema.queueJobs;
    // Those that another server runs were due before the others, so they come first.
    const rows = await drizzle
      .select({ availableAt, reservedAt })
      .from(schema.queueJobs)
      .where(inArray(queue, [...this.handlers.keys()]))
      .orderBy(asc(availableAt))
      .limit(BATCH);
    const due = rows.map((row) =>
      row.reservedAt ? after(Date.parse(row.reservedAt), RESERVED_SECONDS) : row.availableAt,
    );
    return due.sort()[0] ?? null;
  }

  private async dueBy(now: string): Promise<number[]> {
    if (this.handlers.size === 0) return [];
    const { drizzle, schema } = this.deps.db;
    const { id, queue, availableAt, reservedAt } = schema.queueJobs;
    const rows = await drizzle
      .select({ id })
      .from(schema.queueJobs)
      .where(
        and(
          inArray(queue, [...this.handlers.keys()]),
          lte(availableAt, now),
          or(isNull(reservedAt), lte(reservedAt, fromNow(-RESERVED_SECONDS))),
        ),
      )
      .orderBy(asc(availableAt), asc(id))
      .limit(BATCH);
    return rows.map((row) => row.id);
  }

  /** Reserves a job for this server. Null when another one was first. */
  private async take(id: number): Promise<QueueJob | null> {
    return this.deps.db.transaction(async (tx) => {
      const jobs = tx.schema.queueJobs;
      // Writing the row back unchanged locks it, so two servers can't both find it free.
      await tx.drizzle
        .update(jobs)
        .set({ attempts: sql`${jobs.attempts}` })
        .where(eq(jobs.id, id));
      const [row] = await tx.drizzle.select().from(jobs).where(eq(jobs.id, id));
      if (!row || row.availableAt > nowIso()) return null;
      if (row.reservedAt && row.reservedAt > fromNow(-RESERVED_SECONDS)) return null;
      // A try counts from its start, so a job that brings the server down isn't tried forever.
      if (row.attempts >= MAX_TRIES) {
        await tx.drizzle.delete(jobs).where(eq(jobs.id, id));
        this.givenUp(row, 'The server stopped while it ran.');
        return null;
      }
      await tx.drizzle
        .update(jobs)
        .set({ attempts: row.attempts + 1, reservedAt: nowIso() })
        .where(eq(jobs.id, id));
      return row;
    });
  }

  private async run(job: QueueJob): Promise<boolean> {
    const { db } = this.deps;
    const jobs = db.schema.queueJobs;
    const tries = job.attempts + 1;
    // Another server counts one more try when it takes a job over; then it's no longer ours.
    const ours = and(eq(jobs.id, Number(job.id)), eq(jobs.attempts, tries));
    const settle = (later?: { reservedAt: null; availableAt: string }) =>
      db.transaction(async ({ drizzle }) => {
        if (later) await drizzle.update(jobs).set(later).where(ours);
        else await drizzle.delete(jobs).where(ours);
      });
    try {
      await this.handlers.get(job.queue)?.(job);
    } catch (error) {
      if (tries < MAX_TRIES) {
        await settle({ reservedAt: null, availableAt: fromNow(2 ** tries) });
      } else {
        await settle();
        this.givenUp(job, String(error));
      }
      return false;
    }
    await settle();
    return true;
  }

  private givenUp({ id, queue }: QueueJob, reason: string): void {
    this.deps.log.error('queue: gave up on a job', { id, queue, reason });
  }
}
