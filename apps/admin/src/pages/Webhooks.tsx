import { Badge, Button, Card, EmptyState, Field, Input, Select, Table } from '@spacendigital/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api.js';

interface WebhookRow {
  id: number;
  name: string;
  status: string;
  topic: string;
  deliveryUrl: string;
  failureCount: number;
}

const TOPICS = [
  'order.created',
  'order.updated',
  'order.deleted',
  'product.created',
  'product.updated',
  'product.deleted',
  'customer.created',
  'customer.updated',
  'customer.deleted',
  'coupon.created',
  'coupon.updated',
  'coupon.deleted',
  'refund.created',
];

export function WebhooksPage() {
  const queryClient = useQueryClient();
  const webhooks = useQuery({
    queryKey: ['webhooks'],
    queryFn: () => api.get<WebhookRow[]>('/webhooks'),
  });
  const [form, setForm] = useState({ name: '', topic: 'order.created', deliveryUrl: '' });
  const [created, setCreated] = useState<{ name: string; secret: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['webhooks'] });
  const create = useMutation({
    mutationFn: () =>
      api.post<{ name: string; secret: string }>('/webhooks', { ...form, status: 'active' }),
    onSuccess: (hook) => {
      setCreated(hook);
      setError(null);
      refresh();
    },
    onError: (err) => setError(err.message),
  });
  const setStatus = useMutation({
    mutationFn: ({ id, status }: { id: number; status: string }) =>
      api.put(`/webhooks/${id}`, { status }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.del(`/webhooks/${id}`),
    onSuccess: refresh,
  });
  const ping = useMutation({
    mutationFn: (id: number) =>
      api.post<{ ok: boolean; status: number | null }>(`/webhooks/${id}/ping`, {}),
    onSuccess: (r) =>
      alert(
        r.ok ? `Ping delivered (HTTP ${r.status})` : `Ping failed (${r.status ?? 'no response'})`,
      ),
  });

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">Webhooks</h1>
      <p className="text-sm text-zinc-500">
        Deliveries are signed with <code>X-WC-Webhook-Signature</code> (base64 HMAC-SHA256 of the
        body) and a webhook is disabled after more than 5 failed deliveries in a row.
      </p>
      {created && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Secret for “{created.name}” (shown once):{' '}
          <code className="select-all font-mono">{created.secret}</code>
        </p>
      )}
      <Card title="Add webhook">
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <Field label="Name">
            <Input
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              required
            />
          </Field>
          <Field label="Topic">
            <Select
              value={form.topic}
              onChange={(e) => setForm({ ...form, topic: e.target.value })}
            >
              {TOPICS.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Delivery URL">
            <Input
              className="w-72"
              type="url"
              value={form.deliveryUrl}
              onChange={(e) => setForm({ ...form, deliveryUrl: e.target.value })}
              required
            />
          </Field>
          <Button type="submit">Create</Button>
        </form>
        {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
      </Card>
      <div className="rounded-lg border border-zinc-200 bg-white">
        {webhooks.data && webhooks.data.length > 0 ? (
          <Table headers={['Name', 'Topic', 'URL', 'Status', 'Failures', '']}>
            {webhooks.data.map((w) => (
              <tr key={w.id}>
                <td className="px-3 py-2 font-medium">{w.name}</td>
                <td className="px-3 py-2 font-mono text-xs">{w.topic}</td>
                <td className="max-w-xs truncate px-3 py-2 text-zinc-500">{w.deliveryUrl}</td>
                <td className="px-3 py-2">
                  <Badge tone={w.status === 'active' ? 'green' : 'zinc'}>{w.status}</Badge>
                </td>
                <td className="px-3 py-2">{w.failureCount}</td>
                <td className="space-x-2 px-3 py-2 text-right">
                  <Button variant="outline" onClick={() => ping.mutate(w.id)}>
                    Ping
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() =>
                      setStatus.mutate({
                        id: w.id,
                        status: w.status === 'active' ? 'paused' : 'active',
                      })
                    }
                  >
                    {w.status === 'active' ? 'Pause' : 'Activate'}
                  </Button>
                  <Button
                    variant="destructive"
                    onClick={() => {
                      if (confirm('Delete this webhook?')) remove.mutate(w.id);
                    }}
                  >
                    Delete
                  </Button>
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <EmptyState message={webhooks.isLoading ? 'Loading…' : 'No webhooks yet.'} />
        )}
      </div>
    </div>
  );
}
