import { describe, expect, it } from 'vitest';
import type { MemoryQueueAdapter } from '../src/queue/memory-queue.js';
import { hmacSha256Base64 } from '../src/utils.js';
import {
  WEBHOOK_MAX_FAILURES,
  assertDeliveryUrl,
  isValidWebhookTopic,
} from '../src/webhooks/webhook-service.js';
import { createTestCore, seedProduct } from './helpers.js';

interface Captured {
  url: string;
  headers: Record<string, string>;
  body: string;
}

function fakeFetch(statuses: number[]) {
  const calls: Captured[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
    const status = statuses.length > 1 ? (statuses.shift() as number) : (statuses[0] ?? 200);
    return new Response('', { status });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

async function setup(statuses: number[] = [200]) {
  const { fn, calls } = fakeFetch(statuses);
  const core = await createTestCore({
    siteUrl: 'https://shop.example',
    webhooks: { fetch: fn },
  });
  const queue = core.queue as MemoryQueueAdapter;
  return { core, queue, calls };
}

describe('webhooks (S3)', () => {
  it('validates topics and delivery URLs', () => {
    expect(isValidWebhookTopic('order.created')).toBe(true);
    expect(isValidWebhookTopic('action.woocommerce_add_to_cart')).toBe(true);
    expect(isValidWebhookTopic('order.exploded')).toBe(false);
    expect(() => assertDeliveryUrl('ftp://x.example')).toThrow();
    expect(() => assertDeliveryUrl('http://localhost:8080/hook')).toThrow();
    expect(() => assertDeliveryUrl('http://192.168.1.4/hook')).toThrow();
    expect(() => assertDeliveryUrl('http://[::1]/hook')).toThrow();
    expect(() => assertDeliveryUrl('https://hooks.example.com/x')).not.toThrow();
    expect(() => assertDeliveryUrl('http://localhost/x', true)).not.toThrow();
  });

  it('enqueues on topic events and delivers with the WC header set + signature', async () => {
    const { core, queue, calls } = await setup();
    const hook = await core.webhooks.create({
      name: 'Products',
      topic: 'product.created',
      deliveryUrl: 'https://hooks.example.com/in',
      secret: 'hook-secret',
    });
    const product = await seedProduct(core, { name: 'Hat' });
    expect(calls).toHaveLength(0); // never inline
    await queue.runPending();
    expect(calls).toHaveLength(1);
    const call = calls[0] as Captured;
    expect(call.headers['X-WC-Webhook-Topic']).toBe('product.created');
    expect(call.headers['X-WC-Webhook-Resource']).toBe('product');
    expect(call.headers['X-WC-Webhook-Event']).toBe('created');
    expect(call.headers['X-WC-Webhook-Source']).toBe('https://shop.example');
    expect(call.headers['X-WC-Webhook-ID']).toBe(String(hook.id));
    expect(call.headers['X-WC-Webhook-Signature']).toBe(
      await hmacSha256Base64('hook-secret', call.body),
    );
    expect(JSON.parse(call.body)).toEqual({ id: product.id });
  });

  it('skips paused hooks and other topics', async () => {
    const { core, queue, calls } = await setup();
    await core.webhooks.create({
      name: 'Paused',
      topic: 'product.created',
      deliveryUrl: 'https://hooks.example.com/a',
      status: 'paused',
    });
    await core.webhooks.create({
      name: 'Orders',
      topic: 'order.created',
      deliveryUrl: 'https://hooks.example.com/b',
    });
    await seedProduct(core);
    await queue.runPending();
    expect(calls).toHaveLength(0);
  });

  it('disables after more than 5 consecutive failures; success resets the streak', async () => {
    const { core, queue } = await setup([500]);
    const hook = await core.webhooks.create({
      name: 'Flaky',
      topic: 'product.updated',
      deliveryUrl: 'https://hooks.example.com/flaky',
    });
    for (let i = 0; i < WEBHOOK_MAX_FAILURES; i++) {
      await core.webhooks.enqueueTopic('product.updated', 1);
      await queue.runPending();
    }
    expect((await core.webhooks.get(hook.id)).status).toBe('active');
    expect((await core.webhooks.get(hook.id)).failureCount).toBe(WEBHOOK_MAX_FAILURES);
    await core.webhooks.enqueueTopic('product.updated', 1);
    await queue.runPending();
    const disabled = await core.webhooks.get(hook.id);
    expect(disabled.status).toBe('disabled');
    const reactivated = await core.webhooks.update(hook.id, { status: 'active' });
    expect(reactivated.failureCount).toBe(0);
  });

  it('pings with webhook_id form body and fires custom action topics', async () => {
    const { core, queue, calls } = await setup();
    const hook = await core.webhooks.create({
      name: 'Custom',
      topic: 'action.spcnd_custom',
      deliveryUrl: 'https://hooks.example.com/c',
    });
    const ping = await core.webhooks.ping(hook.id);
    expect(ping.ok).toBe(true);
    expect(calls[0]?.body).toBe(`webhook_id=${hook.id}`);
    await core.webhooks.fireAction('spcnd_custom', { foo: 1 });
    await queue.runPending();
    expect(JSON.parse(calls[1]?.body ?? '{}')).toEqual({ action: 'spcnd_custom', arg: { foo: 1 } });
  });

  it('rejects bad input on create', async () => {
    const { core } = await setup();
    await expect(
      core.webhooks.create({ name: 'x', topic: 'nope', deliveryUrl: 'https://a.example' }),
    ).rejects.toThrow(/topic/);
    await expect(
      core.webhooks.create({ name: 'x', topic: 'order.created', deliveryUrl: 'http://127.0.0.1/' }),
    ).rejects.toThrow(/private/);
  });
});
