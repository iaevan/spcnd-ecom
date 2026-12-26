import { migrate, sqlite } from '@spacendigital/db';
import { defineSpcndPlugin } from '@spacendigital/plugin-system';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SCHEDULED_JOBS, createSpcndCore } from '../src/app.js';
import { readSchedule } from '../src/jobs/schedule.js';
import { ScheduledJobs } from '../src/jobs/scheduled.js';

/** A server that asks for due jobs every minute. */
function server(schedules: Record<string, string>) {
  const errors: string[] = [];
  const quiet = () => {};
  const log = {
    debug: quiet,
    info: quiet,
    warn: quiet,
    error: (line: string) => errors.push(line),
  };
  const jobs = new ScheduledJobs(log);
  const ran: string[] = [];
  for (const [name, schedule] of Object.entries(schedules)) {
    const run = async () => void ran.push(`${name} ${new Date().toISOString().slice(5, 16)}`);
    jobs.register({ name, schedule, run });
  }
  const minutes = async (count: number) => {
    for (let i = 0; i < count; i++) {
      await jobs.runDue();
      vi.setSystemTime(Date.now() + 60_000);
    }
    return ran.splice(0);
  };
  return { jobs, minutes, errors };
}

describe('scheduled jobs', () => {
  beforeEach(() => {
    // A Saturday.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T02:58:20Z') });
  });
  afterEach(() => vi.useRealTimers());

  it('run when their schedule says, and once at the start', async () => {
    const { minutes } = server({
      often: '*/5 * * * *',
      night: '0 3 * * *',
      twice: '0 */12 * * *',
    });
    expect(await minutes(1)).toEqual([
      'often 12-26T02:58',
      'night 12-26T02:58',
      'twice 12-26T02:58',
    ]);
    expect(await minutes(12)).toEqual([
      'often 12-26T03:00',
      'night 12-26T03:00',
      'often 12-26T03:05',
      'often 12-26T03:10',
    ]);
    expect((await minutes(24 * 60)).filter((line) => !line.startsWith('often'))).toEqual([
      'twice 12-26T12:00',
      'twice 12-27T00:00',
      'night 12-27T03:00',
    ]);
  });

  it('go on with the others when one fails, and give it its next turn', async () => {
    const { jobs, minutes, errors } = server({ night: '0 3 * * *' });
    let calls = 0;
    const run = async () => {
      calls++;
      throw new Error('no connection');
    };
    jobs.register({ name: 'broken', schedule: '*/5 * * * *', run });
    jobs.register({ name: 'last', schedule: '* * * * *', run: async () => {} });

    expect(await jobs.runDue()).toEqual(['night', 'last']);
    expect(errors).toEqual(['jobs: broken failed']);
    await minutes(3);
    expect(calls).toBe(2);
    await expect(jobs.run('broken')).rejects.toThrow('no connection');
  });

  it('never start one that is still busy', async () => {
    const { jobs, minutes } = server({});
    let finish = () => {};
    let calls = 0;
    const run = () => {
      calls++;
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    };
    jobs.register({ name: 'slow', schedule: '* * * * *', run });

    const first = jobs.runDue();
    await minutes(3);
    expect(calls).toBe(1);
    finish();
    expect(await first).toEqual(['slow']);
    void jobs.runDue();
    expect(calls).toBe(2);
    finish();
  });

  it('include those of a plugin', async () => {
    let calls = 0;
    const plugin = defineSpcndPlugin({
      id: 'acme/nightly',
      version: '1.0.0',
      setup({ container }) {
        const run = async () => void calls++;
        container
          .resolve(SCHEDULED_JOBS)
          .register({ name: 'acme.nightly', schedule: '0 3 * * *', run });
      },
    });
    const db = await sqlite(':memory:').connect();
    await migrate(db);
    const core = await createSpcndCore({ db, plugins: [plugin] });
    expect(await core.jobs.runDue()).toContain('acme.nightly');
    expect(calls).toBe(1);
    await core.close();
  });

  it.each([
    ['30 9-17/4 * * *', '12-26T09:30 12-26T13:30 12-26T17:30 12-27T09:30'],
    ['0 8 * * 1,7', '12-27T08:00 12-28T08:00 01-03T08:00 01-04T08:00'],
    ['0 0 1 * 1', '12-28T00:00 01-01T00:00 01-04T00:00 01-11T00:00'],
    ['59 23 29 2 *', '02-29T23:59 02-29T23:59 02-29T23:59 02-29T23:59'],
    ['5/20 3 * * *', '12-26T03:05 12-26T03:25 12-26T03:45 12-27T03:05'],
  ])('read the schedule %s', (schedule, expected) => {
    const next = readSchedule(schedule);
    const times: string[] = [];
    let at = Date.now();
    for (let i = 0; i < 4; i++) {
      at = next(at);
      times.push(new Date(at).toISOString().slice(5, 16));
    }
    expect(times.join(' ')).toBe(expected);
  });

  it.each(['', 'every day', '* * * *', '60 * * * *', '*/0 * * * *', '9-5 * * * *', '0 0 30 2 *'])(
    'refuse "%s" as a schedule at once',
    (schedule) => {
      expect(() => server({ job: schedule })).toThrow("isn't a schedule");
    },
  );
});
