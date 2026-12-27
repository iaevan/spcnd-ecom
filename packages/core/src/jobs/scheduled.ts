import type { Logger } from '../services/interfaces.js';
import { type Schedule, readSchedule } from './schedule.js';

/**
 * The jobs a shop does by itself. Each has a name, a schedule and `run()`.
 * Nothing in here has a timer: a server calls `runDue()` every minute, and a
 * Worker calls it from its Cron Trigger.
 */

export interface ScheduledJob {
  /** Unique name, e.g. 'sessions.cleanup'. */
  name: string;
  /** When it runs, as a cron schedule of five fields in UTC: '0 3 * * *' is 3:00 every night. */
  schedule: string;
  run(): Promise<void>;
}

interface Entry {
  job: ScheduledJob;
  next: Schedule;
  /** When it's due. A shop that just started doesn't know what it missed, so 0. */
  due: number;
  running: boolean;
}

export class ScheduledJobs {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly log?: Logger) {}

  register(job: ScheduledJob): void {
    this.entries.set(job.name, { job, next: readSchedule(job.schedule), due: 0, running: false });
  }

  list(): ScheduledJob[] {
    return [...this.entries.values()].map((entry) => entry.job);
  }

  get(name: string): ScheduledJob | undefined {
    return this.entries.get(name)?.job;
  }

  /** Run a job now, whatever its schedule. What goes wrong in it is thrown. */
  async run(name: string): Promise<void> {
    const entry = this.entries.get(name);
    if (!entry) throw new Error(`Unknown scheduled job "${name}"`);
    entry.due = entry.next(Date.now());
    entry.running = true;
    try {
      await entry.job.run();
    } finally {
      entry.running = false;
    }
  }

  /**
   * Run every job whose time has come, and all of them the first time. A job
   * that fails is written to the log and gets its next turn as usual, and one
   * that is still busy isn't started again. Returns the names of those that ran.
   */
  async runDue(): Promise<string[]> {
    const ran: string[] = [];
    for (const [name, entry] of this.entries) {
      if (entry.running || entry.due > Date.now()) continue;
      try {
        await this.run(name);
        ran.push(name);
      } catch (error) {
        this.log?.error(`jobs: ${name} failed`, { error: String(error) });
      }
    }
    return ran;
  }
}
