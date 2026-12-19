import { Badge, Button, Card, EmptyState, Field, Input, Select, Table } from '@spacendigital/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { type ApiKeyRow, api } from '../api.js';

interface CreatedKey {
  id: number;
  consumerKey: string;
  consumerSecret: string;
  truncatedKey: string;
}

/** REST API keys (WC Settings → Advanced → REST API). Secrets are shown once. */
export function ApiKeysPage() {
  const queryClient = useQueryClient();
  const keys = useQuery({
    queryKey: ['api-keys'],
    queryFn: () => api.get<ApiKeyRow[]>('/api-keys'),
  });
  const [form, setForm] = useState({ description: '', permissions: 'read' });
  const [created, setCreated] = useState<CreatedKey | null>(null);
  const create = useMutation({
    mutationFn: () => api.post<CreatedKey>('/api-keys', form),
    onSuccess: (key) => {
      setCreated(key);
      setForm({ description: '', permissions: 'read' });
      queryClient.invalidateQueries({ queryKey: ['api-keys'] });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: number) => api.del(`/api-keys/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['api-keys'] }),
  });

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">REST API keys</h1>
      <Card title="Add key">
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <Field label="Description">
            <Input
              className="w-64"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              required
            />
          </Field>
          <Field label="Permissions">
            <Select
              value={form.permissions}
              onChange={(e) => setForm({ ...form, permissions: e.target.value })}
            >
              <option value="read">Read</option>
              <option value="write">Write</option>
              <option value="read_write">Read/Write</option>
            </Select>
          </Field>
          <Button type="submit" disabled={create.isPending}>
            Generate key
          </Button>
        </form>
        {created && (
          <div className="mt-4 space-y-2 rounded-md bg-amber-50 p-3 text-sm">
            <p className="font-medium text-amber-900">
              Copy these now — the secret is not shown again.
            </p>
            <p>
              Consumer key: <code className="select-all font-mono">{created.consumerKey}</code>
            </p>
            <p>
              Consumer secret:{' '}
              <code className="select-all font-mono">{created.consumerSecret}</code>
            </p>
          </div>
        )}
      </Card>
      <div className="rounded-lg border border-zinc-200 bg-white">
        {keys.data && keys.data.length > 0 ? (
          <Table headers={['Description', 'Key ending in', 'Permissions', 'Last access', '']}>
            {keys.data.map((k) => (
              <tr key={k.id}>
                <td className="px-3 py-2 font-medium">{k.description || '—'}</td>
                <td className="px-3 py-2 font-mono text-xs">…{k.truncatedKey}</td>
                <td className="px-3 py-2">
                  <Badge tone={k.permissions === 'read' ? 'zinc' : 'amber'}>{k.permissions}</Badge>
                </td>
                <td className="px-3 py-2 text-zinc-500">
                  {k.lastAccess ? new Date(k.lastAccess).toLocaleString() : 'never'}
                </td>
                <td className="px-3 py-2 text-right">
                  <Button
                    variant="destructive"
                    onClick={() => {
                      if (confirm('Revoke this key? Apps using it stop working.'))
                        revoke.mutate(k.id);
                    }}
                  >
                    Revoke
                  </Button>
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <EmptyState message={keys.isLoading ? 'Loading…' : 'No API keys yet.'} />
        )}
      </div>
    </div>
  );
}
