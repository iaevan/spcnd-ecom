import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type DbConfig, createSpcndApp, sqlite } from 'spcnd-ecom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { databases, freshDatabase } from './databases.js';

/**
 * Work that has to happen later (outgoing webhooks, and whatever plugins put off)
 * waits in the database, so it survives a restart and several servers can share it.
 */

const quiet = () => {};
const NEVER = new Promise<void>(() => {});

for (const db of databases) {
  describe.skipIf(!db.url)(`queue on ${db.name}`, () => {
    let config: DbConfig;
    let drop: () => Promise<void>;
    let servers: Awaited<ReturnType<typeof createSpcndApp>>[];
    const delivered: string[] = [];
    const errors: string[] = [];

    beforeEach(async () => {
      if (db.name === 'sqlite') {
        // Two servers can't share a database in memory.
        const dir = mkdtempSync(join(tmpdir(), 'spcnd-queue-'));
        config = sqlite(join(dir, 'shop.db'));
        drop = async () => rmSync(dir, { recursive: true });
      } else {
        ({ config, drop } = await freshDatabase(db));
      }
      servers = [];
      delivered.length = 0;
      errors.length = 0;
    });
    afterEach(async () => {
      vi.useRealTimers();
      for (const server of servers) await server.close();
      await drop();
    });

    async function startServer() {
      const server = await createSpcndApp({
        db: config,
        secret: 'queue-test-secret-0123456789',
        email: { send: async () => {} },
        logger: {
          log: quiet,
          debug: quiet,
          info: quiet,
          warn: quiet,
          error: (message) => void errors.push(message),
        },
        webhooks: {
          fetch: (async (url: string) => {
            delivered.push(url);
            return new Response('');
          }) as unknown as typeof fetch,
        },
      });
      servers.push(server);
      return server;
    }

    async function stopServer(server: Awaited<ReturnType<typeof startServer>>) {
      servers.splice(servers.indexOf(server), 1);
      await server.close();
    }

    it('delivers a webhook that was still waiting when the server stopped', async () => {
      const first = await startServer();
      await first.core.webhooks.create({
        name: 'Products',
        topic: 'product.created',
        deliveryUrl: 'https://example.com/hook',
      });
      await first.core.products.create({ name: 'Mug' });
      await stopServer(first);

      const second = await startServer();
      await second.runJobs();
      expect(delivered).toEqual(['https://example.com/hook']);
      await second.runJobs();
      expect(delivered).toHaveLength(1);
    });

    it('shares the work between two servers without doing anything twice', async () => {
      const both = [await startServer()];
      // On SQLite, two connections in one process wait for each other forever.
      if (db.name !== 'sqlite') both.push(await startServer());
      const done: number[] = [];
      for (const { core } of both) {
        core.queue.process('test', async (job) => {
          await new Promise((resolve) => setTimeout(resolve, 1));
          done.push(job.payload.n as number);
        });
      }
      const numbers = Array.from({ length: 40 }, (_, n) => n);
      for (const n of numbers) await both[n % both.length]?.core.queue.enqueue('test', { n });
      // Each server also starts again while its last run is still going.
      await Promise.all([...both, ...both, ...both].map(({ core }) => core.queue.runPending?.()));
      expect(done.sort((a, b) => a - b)).toEqual(numbers);
    });

    it('tries a failing job three times, further apart each time, and says so when it gives up', async () => {
      const { core, runJobs } = await startServer();
      let tries = 0;
      core.queue.process('test', async () => {
        tries++;
        throw new Error('The other side is down');
      });
      await core.queue.enqueue('test', {});
      const triesAfter = async (seconds: number) => {
        vi.setSystemTime(Date.now() + seconds * 1000);
        // Runs that overlap count as one.
        await Promise.all([runJobs(), core.queue.runPending?.(), core.queue.runPending?.()]);
        return tries;
      };
      vi.useFakeTimers({ toFake: ['Date'] });
      expect(await triesAfter(0)).toBe(1);
      expect(await triesAfter(1)).toBe(1);
      expect(await triesAfter(1)).toBe(2);
      expect(await triesAfter(2)).toBe(2);
      expect(errors).toEqual([]);
      expect(await triesAfter(2)).toBe(3);
      expect(errors).toEqual(['queue: gave up on a job']);
      expect(await triesAfter(24 * 3600)).toBe(3);
    });

    it('waits as long as it was asked to', async () => {
      const { core } = await startServer();
      const done: unknown[] = [];
      core.queue.process('test', async (job) => void done.push(job.payload));
      await core.queue.enqueue('test', { in: 'an hour' }, 3600);
      await core.queue.runPending?.();
      expect(done).toEqual([]);
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3601 * 1000 });
      await core.queue.runPending?.();
      expect(done).toEqual([{ in: 'an hour' }]);
    });

    it('says when the next job is due, for a server that sleeps until then', async () => {
      const { core } = await startServer();
      const { queue } = core;
      const secondsLeft = async () => {
        const next = await queue.nextDue?.();
        return next && Math.round((Date.parse(next) - Date.now()) / 1000);
      };
      await queue.enqueue('nobody does these', {});
      expect(await secondsLeft()).toBeNull();

      queue.process('test', async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        throw new Error('Try again');
      });
      await queue.enqueue('test', {}, 3600);
      await queue.enqueue('test', {}, 600);
      expect(await secondsLeft()).toBe(600);
      // It fails, and has another try two seconds later.
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 601 * 1000 });
      void queue.runPending?.();
      expect(await secondsLeft()).toBe(2);

      // Another server may die with a job in its hands. It has five minutes for one.
      const other = await startServer();
      other.core.queue.process('test', () => NEVER);
      vi.setSystemTime(Date.now() + 3 * 1000);
      void other.core.queue.runPending?.();
      await vi.waitFor(async () => expect(await secondsLeft()).toBe(300));
    });

    it('finishes what a server was doing when it died, unless that kills this one too', async () => {
      const dead = await startServer();
      dead.core.queue.process('test', () => NEVER);
      await dead.core.queue.enqueue('test', {});
      void dead.core.queue.runPending?.();
      const next = await startServer();
      let done = 0;
      next.core.queue.process('test', async () => void done++);
      await vi.waitFor(async () => {
        const [job] = await next.core.db.drizzle.select().from(next.core.db.schema.queueJobs);
        expect(job?.reservedAt).toBeTruthy();
      });

      await next.core.queue.runPending?.();
      expect(done).toBe(0);
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * 60 * 1000 });
      await next.core.queue.runPending?.();
      expect(done).toBe(1);
      await next.core.queue.runPending?.();
      expect(done).toBe(1);

      await next.core.queue.enqueue('test', {});
      for (let death = 0; death < 4; death++) {
        dead.core.queue.process('test', () => {
          done++;
          return NEVER;
        });
        void dead.core.queue.runPending?.();
        await new Promise((resolve) => setTimeout(resolve, 50));
        vi.setSystemTime(Date.now() + 6 * 60 * 1000);
      }
      expect(done).toBe(4);
      expect(errors).toEqual(['queue: gave up on a job']);
    });

    it('forgets a job whose transaction is not saved', async () => {
      const { core } = await startServer();
      let done = 0;
      core.queue.process('test', async () => void done++);
      const failed = core.db.transaction(async () => {
        await core.queue.enqueue('test', {});
        throw new Error('Not saved');
      });
      await expect(failed).rejects.toThrow('Not saved');
      await core.queue.runPending?.();
      expect(done).toBe(0);
    });

    it('keeps a job when another request undoes its own work at the same moment', async () => {
      const { core } = await startServer();
      let done = 0;
      core.queue.process('test', async () => void done++);
      const undone = core.db.transaction(async (tx) => {
        await tx.drizzle.select().from(tx.schema.queueJobs);
        await new Promise((resolve) => setTimeout(resolve, 30));
        throw new Error('Not saved');
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      await Promise.all([core.queue.enqueue('test', {}), undone.catch(() => {})]);
      await core.queue.runPending?.();
      expect(done).toBe(1);
    });
  });
}
