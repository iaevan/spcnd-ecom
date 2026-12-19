import type { SpcndDb } from '@spacendigital/db';
import type { TypedBus } from '@spacendigital/plugin-system';
import { WEBHOOK_STATUSES, WEBHOOK_TOPICS, type WebhookStatus } from '@spacendigital/types';
import { and, eq } from 'drizzle-orm';
import type { Webhook } from '../entities.js';
import { NotFoundError, SpcndError } from '../errors.js';
import {
  couponCreated,
  couponDeleted,
  couponUpdated,
  customerCreated,
  customerDeleted,
  customerUpdated,
  orderDeleted,
  orderNew,
  orderRefundCreated,
  orderUpdated,
  productCreated,
  productDeleted,
  productUpdated,
  webhookDelivered,
} from '../events.js';
import type { Logger, QueueAdapter, QueueJob } from '../services/interfaces.js';
import { hmacSha256Base64, nowIso, randomString } from '../utils.js';

/**
 * Outbound webhooks (WC_Webhook; comprehensive report §15).
 *
 * - Topic events on the bus enqueue one job per matching active webhook via
 *   the QueueAdapter (docs/EDGE_V2_HARDENING.md gap 5: never fetch inline in
 *   the event handler).
 * - Delivery POSTs JSON with the WC header set, including
 *   `X-WC-Webhook-Signature: base64(HMAC-SHA256(body, secret))`.
 * - A 2xx resets `failure_count`; anything else increments it, and more than
 *   5 consecutive failures sets the webhook to `disabled` (WC
 *   `failed_delivery`).
 * - `ping()` posts `webhook_id={id}` form-encoded, like WC on activation.
 * - Delivery URLs must be http(s) and, unless `allowPrivateHosts` is set, may
 *   not point at localhost / private / link-local literals (WC uses
 *   wp_safe_remote_request for the same reason).
 */

export const WEBHOOK_QUEUE = 'webhooks.deliver';
/** WC disables a webhook after more than this many consecutive failures. */
export const WEBHOOK_MAX_FAILURES = 5;

/**
 * Resource body for a topic (`product`, `order`, …). Return `undefined` to
 * fall back to `{ id }`. The api package plugs in the WC v3 serializers.
 */
export type WebhookPayloadBuilder = (
  resource: string,
  id: number,
) => Promise<Record<string, unknown> | undefined>;

export interface WebhookServiceDeps {
  db: SpcndDb;
  bus: TypedBus;
  queue: QueueAdapter;
  log: Logger;
  /** Store URL sent as X-WC-Webhook-Source. */
  siteUrl?: string;
  payloadBuilder?: WebhookPayloadBuilder;
  fetch?: typeof fetch;
  /** Allow delivery to localhost/private addresses (dev only). */
  allowPrivateHosts?: boolean;
  timeoutMs?: number;
}

export interface CreateWebhookInput {
  name: string;
  topic: string;
  deliveryUrl: string;
  secret?: string;
  status?: WebhookStatus;
  userId?: number | null;
  apiVersion?: number;
}

export interface DeliveryResult {
  ok: boolean;
  status: number | null;
  error?: string;
}

const RESOURCES = ['coupon', 'customer', 'order', 'product'] as const;

export function isValidWebhookTopic(topic: string): boolean {
  if ((WEBHOOK_TOPICS as readonly string[]).includes(topic)) return true;
  return /^action\.[a-z0-9_.\-/]+$/i.test(topic);
}

const PRIVATE_V4 = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./,
  /^0\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
];

/** Validate a delivery URL; throws a 400 SpcndError when it is not allowed. */
export function assertDeliveryUrl(url: string, allowPrivateHosts = false): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new SpcndError('Delivery URL must be a valid URL.', 'invalid_delivery_url', 400);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new SpcndError('Delivery URL must use http or https.', 'invalid_delivery_url', 400);
  }
  if (allowPrivateHosts) return;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isPrivate =
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.internal') ||
    host === '::1' ||
    host === '::' ||
    /^f[cd][0-9a-f]{2}:/.test(host) ||
    /^fe80:/.test(host) ||
    host.startsWith('::ffff:') ||
    PRIVATE_V4.some((re) => re.test(host));
  if (isPrivate) {
    throw new SpcndError(
      'Delivery URL points at a local or private address.',
      'invalid_delivery_url',
      400,
    );
  }
}

export class WebhookService {
  private attached = false;

  constructor(private readonly deps: WebhookServiceDeps) {}

  /** Plug in the resource serializer (the api package supplies WC v3 shapes). */
  setPayloadBuilder(builder: WebhookPayloadBuilder): void {
    this.deps.payloadBuilder = builder;
  }

  /** Subscribe to the topic events and register the queue consumer. */
  attach(): void {
    if (this.attached) return;
    this.attached = true;
    const { bus, queue } = this.deps;
    const on = <T>(
      event: Parameters<TypedBus['on']>[0],
      topic: string,
      idOf: (payload: T) => number,
    ) => {
      bus.on(event as never, async (payload: T) => {
        await this.enqueueTopic(topic, idOf(payload));
      });
    };
    on<{ id: number }>(productCreated, 'product.created', (p) => p.id);
    on<{ id: number }>(productUpdated, 'product.updated', (p) => p.id);
    on<{ id: number }>(productDeleted, 'product.deleted', (p) => p.id);
    on<{ id: number }>(orderNew, 'order.created', (p) => p.id);
    on<{ id: number }>(orderUpdated, 'order.updated', (p) => p.id);
    on<{ id: number }>(orderDeleted, 'order.deleted', (p) => p.id);
    on<{ id: number }>(customerCreated, 'customer.created', (p) => p.id);
    on<{ id: number }>(customerUpdated, 'customer.updated', (p) => p.id);
    on<{ id: number }>(customerDeleted, 'customer.deleted', (p) => p.id);
    on<{ id: number }>(couponCreated, 'coupon.created', (p) => p.id);
    on<{ id: number }>(couponUpdated, 'coupon.updated', (p) => p.id);
    on<{ id: number }>(couponDeleted, 'coupon.deleted', (p) => p.id);
    on<{ refund: { id: number } }>(orderRefundCreated, 'refund.created', (p) => p.refund.id);
    queue.process(WEBHOOK_QUEUE, (job) => this.handleJob(job));
  }

  // --- CRUD -------------------------------------------------------------------

  async list(): Promise<Webhook[]> {
    const { db } = this.deps;
    return db.drizzle.select().from(db.schema.webhooks);
  }

  async get(id: number): Promise<Webhook> {
    const { db } = this.deps;
    const rows = await db.drizzle
      .select()
      .from(db.schema.webhooks)
      .where(eq(db.schema.webhooks.id, id));
    const row = rows[0];
    if (!row) throw new NotFoundError('Webhook', id);
    return row;
  }

  async create(input: CreateWebhookInput): Promise<Webhook> {
    const { db } = this.deps;
    this.validate(input);
    const now = nowIso();
    const s = db.schema;
    const secret = input.secret || randomString(40);
    await db.drizzle.insert(s.webhooks).values({
      name: input.name,
      topic: input.topic,
      deliveryUrl: input.deliveryUrl,
      secret,
      status: input.status ?? 'active',
      userId: input.userId ?? null,
      apiVersion: input.apiVersion ?? 3,
      dateCreated: now,
      dateModified: now,
    });
    const rows = await db.drizzle
      .select()
      .from(s.webhooks)
      .where(and(eq(s.webhooks.secret, secret), eq(s.webhooks.dateCreated, now)));
    const row = rows.at(-1);
    if (!row) throw new SpcndError('Webhook insert failed', 'webhook_insert_failed', 500);
    return row;
  }

  async update(id: number, input: Partial<CreateWebhookInput>): Promise<Webhook> {
    const { db } = this.deps;
    const current = await this.get(id);
    const merged = { ...current, ...input } as CreateWebhookInput;
    this.validate(merged);
    const patch: Partial<Webhook> = { dateModified: nowIso() };
    if (input.name !== undefined) patch.name = input.name;
    if (input.topic !== undefined) patch.topic = input.topic;
    if (input.deliveryUrl !== undefined) patch.deliveryUrl = input.deliveryUrl;
    if (input.secret !== undefined && input.secret !== '') patch.secret = input.secret;
    if (input.status !== undefined) {
      patch.status = input.status;
      // Re-activating clears the failure streak (WC set_status → active).
      if (input.status === 'active') patch.failureCount = 0;
    }
    await db.drizzle.update(db.schema.webhooks).set(patch).where(eq(db.schema.webhooks.id, id));
    return this.get(id);
  }

  async delete(id: number): Promise<void> {
    const { db } = this.deps;
    await this.get(id);
    await db.drizzle.delete(db.schema.webhooks).where(eq(db.schema.webhooks.id, id));
  }

  private validate(input: Partial<CreateWebhookInput>): void {
    if (!input.name || !input.name.trim()) {
      throw new SpcndError('Webhook name is required.', 'invalid_webhook', 400);
    }
    if (!input.topic || !isValidWebhookTopic(input.topic)) {
      throw new SpcndError('Webhook topic is invalid.', 'invalid_webhook_topic', 400);
    }
    if (input.status && !(WEBHOOK_STATUSES as readonly string[]).includes(input.status)) {
      throw new SpcndError('Webhook status is invalid.', 'invalid_webhook_status', 400);
    }
    assertDeliveryUrl(input.deliveryUrl ?? '', this.deps.allowPrivateHosts);
  }

  // --- Dispatch ---------------------------------------------------------------

  /**
   * Enqueue a delivery for each active webhook listening to `topic`.
   * `action.*` topics are fired by plugins via `fireAction`.
   */
  async enqueueTopic(topic: string, resourceId: number): Promise<number> {
    const { db, queue } = this.deps;
    const s = db.schema;
    const hooks = await db.drizzle
      .select({ id: s.webhooks.id })
      .from(s.webhooks)
      .where(and(eq(s.webhooks.topic, topic), eq(s.webhooks.status, 'active')));
    for (const hook of hooks) {
      await queue.enqueue(WEBHOOK_QUEUE, { webhookId: hook.id, topic, resourceId });
    }
    return hooks.length;
  }

  /** Fire a custom `action.{name}` topic with an arbitrary payload. */
  async fireAction(name: string, arg: Record<string, unknown> = {}): Promise<number> {
    const { db, queue } = this.deps;
    const s = db.schema;
    const topic = `action.${name}`;
    const hooks = await db.drizzle
      .select({ id: s.webhooks.id })
      .from(s.webhooks)
      .where(and(eq(s.webhooks.topic, topic), eq(s.webhooks.status, 'active')));
    for (const hook of hooks) {
      await queue.enqueue(WEBHOOK_QUEUE, { webhookId: hook.id, topic, action: name, arg });
    }
    return hooks.length;
  }

  private async handleJob(job: QueueJob): Promise<void> {
    const payload = job.payload as {
      webhookId: number;
      topic: string;
      resourceId?: number;
      action?: string;
      arg?: Record<string, unknown>;
    };
    const hook = await this.get(payload.webhookId).catch(() => null);
    if (!hook || hook.status !== 'active') return;
    const body = await this.buildPayload(payload);
    // Delivery failures are recorded on the row; the job itself never throws so
    // the queue doesn't retry on top of WC's failure counter.
    await this.deliver(hook, payload.topic, body);
  }

  private async buildPayload(job: {
    topic: string;
    resourceId?: number;
    action?: string;
    arg?: Record<string, unknown>;
  }): Promise<Record<string, unknown>> {
    if (job.action !== undefined) return { action: job.action, arg: job.arg ?? {} };
    const [resource, event] = job.topic.split('.') as [string, string];
    const id = job.resourceId ?? 0;
    if (event === 'deleted') return { id };
    const resourceName = resource === 'refund' ? 'refund' : resource;
    if (!(RESOURCES as readonly string[]).includes(resourceName) && resourceName !== 'refund') {
      return { id };
    }
    const built = this.deps.payloadBuilder
      ? await this.deps.payloadBuilder(resourceName, id).catch((err: unknown) => {
          this.deps.log.warn('webhook payload builder failed', {
            topic: job.topic,
            id,
            err: String(err),
          });
          return undefined;
        })
      : undefined;
    return built ?? { id };
  }

  /** POST one delivery and record the outcome on the webhook row. */
  async deliver(
    hook: Webhook,
    topic: string,
    payload: Record<string, unknown>,
  ): Promise<DeliveryResult> {
    const body = JSON.stringify(payload);
    const [resource, event] = topic.split('.') as [string, string];
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'spcnd-ecom/0.1 Hookshot (WooCommerce compatible)',
      'X-WC-Webhook-Source': this.deps.siteUrl ?? '',
      'X-WC-Webhook-Topic': topic,
      'X-WC-Webhook-Resource': resource,
      'X-WC-Webhook-Event': event ?? '',
      'X-WC-Webhook-Signature': await hmacSha256Base64(hook.secret, body),
      'X-WC-Webhook-ID': String(hook.id),
      'X-WC-Webhook-Delivery-ID': randomString(32),
    };
    const result = await this.post(hook.deliveryUrl, body, headers);
    await this.recordOutcome(hook, result);
    return result;
  }

  /** WC ping: `webhook_id={id}` form-encoded; does not touch the failure count. */
  async ping(id: number): Promise<DeliveryResult> {
    const hook = await this.get(id);
    return this.post(hook.deliveryUrl, `webhook_id=${hook.id}`, {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'spcnd-ecom/0.1 Hookshot (WooCommerce compatible)',
    });
  }

  private async post(
    url: string,
    body: string,
    headers: Record<string, string>,
  ): Promise<DeliveryResult> {
    try {
      assertDeliveryUrl(url, this.deps.allowPrivateHosts);
      const doFetch = this.deps.fetch ?? fetch;
      const res = await doFetch(url, {
        method: 'POST',
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(this.deps.timeoutMs ?? 5000),
      });
      return { ok: res.status >= 200 && res.status < 300, status: res.status };
    } catch (err) {
      return { ok: false, status: null, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private async recordOutcome(hook: Webhook, result: DeliveryResult): Promise<void> {
    const { db, bus, log } = this.deps;
    const s = db.schema;
    if (result.ok) {
      if (hook.failureCount !== 0) {
        await db.drizzle
          .update(s.webhooks)
          .set({ failureCount: 0 })
          .where(eq(s.webhooks.id, hook.id));
      }
    } else {
      const failures = hook.failureCount + 1;
      const disable = failures > WEBHOOK_MAX_FAILURES;
      await db.drizzle
        .update(s.webhooks)
        .set({
          failureCount: failures,
          ...(disable ? { status: 'disabled' as const, dateModified: nowIso() } : {}),
        })
        .where(eq(s.webhooks.id, hook.id));
      if (disable) log.warn('webhook disabled after repeated failures', { webhookId: hook.id });
    }
    await bus.emit(webhookDelivered, {
      webhookId: hook.id,
      responseStatus: result.status,
      ok: result.ok,
    });
  }
}
