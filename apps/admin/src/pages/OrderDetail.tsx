import { Button, Card, Field, Input, Select, StatusBadge, Table } from '@spacendigital/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { type OrderRow, api } from '../api.js';
import { useMoney } from '../money.js';

interface NoteRow {
  id: number;
  note: string;
  type: string;
  createdAt: string;
}

interface RefundRow {
  id: number;
  amount: string;
  reason: string | null;
  refundedPayment: boolean;
  dateCreated: string;
}

const STATUSES = [
  'pending',
  'processing',
  'on-hold',
  'completed',
  'cancelled',
  'refunded',
  'failed',
];

export function OrderDetailPage() {
  const { price } = useMoney();
  const { id } = useParams();
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['order', id] });

  const order = useQuery({
    queryKey: ['order', id],
    queryFn: () => api.get<OrderRow>(`/orders/${id}`),
  });
  const notes = useQuery({
    queryKey: ['order', id, 'notes'],
    queryFn: () => api.get<NoteRow[]>(`/orders/${id}/notes`),
  });
  const refunds = useQuery({
    queryKey: ['order', id, 'refunds'],
    queryFn: () => api.get<RefundRow[]>(`/orders/${id}/refunds`),
  });

  const [nextStatus, setNextStatus] = useState('');
  const [noteText, setNoteText] = useState('');
  const [refundAmount, setRefundAmount] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  const setStatus = useMutation({
    mutationFn: () => api.put(`/orders/${id}/status`, { status: nextStatus }),
    onSuccess: () => {
      invalidate();
      queryClient.invalidateQueries({ queryKey: ['orders'] });
    },
    onError: (err) => setError((err as Error).message),
  });
  const addNote = useMutation({
    mutationFn: () => api.post(`/orders/${id}/notes`, { note: noteText, type: 'private' }),
    onSuccess: () => {
      setNoteText('');
      queryClient.invalidateQueries({ queryKey: ['order', id, 'notes'] });
    },
  });
  const refund = useMutation({
    // `apiRefund` sends the money back through the gateway; without it the
    // refund is only recorded.
    mutationFn: (apiRefund: boolean) =>
      api.post(`/orders/${id}/refunds`, { amount: refundAmount, reason: refundReason, apiRefund }),
    onMutate: () => setError(null),
    onSuccess: () => {
      setRefundAmount('');
      setRefundReason('');
    },
    onError: (err) => setError((err as Error).message),
    // Also after an error: a refund whose reply got lost must show up in the
    // list before anyone sends it again. The key covers notes and refunds too.
    onSettled: invalidate,
  });

  const o = order.data;
  if (!o) return <p className="text-sm text-zinc-500">Loading…</p>;
  const amount = (value: string | null) => price(value, o.currency);
  const lineItems = (o.items ?? []).filter((i) => i.type === 'line_item');
  const paidWith = o.paymentMethodTitle || 'this payment method';

  const sendRefund = () => {
    const question = `Send ${amount(refundAmount) || refundAmount} back to the customer through ${paidWith}? This can't be undone.`;
    if (confirm(question)) refund.mutate(true);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <h1 className="text-xl font-bold">Order #{o.id}</h1>
        <StatusBadge status={o.status} />
        <span className="text-sm text-zinc-500">
          {o.dateCreated.slice(0, 19).replace('T', ' ')}
        </span>
      </div>
      {error && <p className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card title="Items">
            <Table headers={['Item', 'Qty', 'Subtotal', 'Total']}>
              {lineItems.map((item) => (
                <tr key={item.id}>
                  <td className="px-3 py-2">{item.name}</td>
                  <td className="px-3 py-2">{item.quantity}</td>
                  <td className="px-3 py-2">{amount(item.subtotal)}</td>
                  <td className="px-3 py-2">{amount(item.total)}</td>
                </tr>
              ))}
            </Table>
            <div className="mt-3 space-y-1 border-t border-zinc-100 pt-3 text-right text-sm">
              <p>Discount: {amount(o.discountTotal)}</p>
              <p>Shipping: {amount(o.shippingTotal)}</p>
              <p>Tax: {amount(o.totalTax)}</p>
              <p className="text-base font-semibold">Total: {amount(o.total)}</p>
            </div>
          </Card>

          <Card title="Notes">
            <div className="space-y-3">
              {(notes.data ?? []).map((n) => (
                <div key={n.id} className="rounded-md bg-zinc-50 px-3 py-2 text-sm">
                  <p>{n.note}</p>
                  <p className="mt-1 text-xs text-zinc-400">
                    {n.type} · {n.createdAt.slice(0, 19).replace('T', ' ')}
                  </p>
                </div>
              ))}
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (noteText.trim()) addNote.mutate();
                }}
              >
                <Input
                  placeholder="Add a note…"
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                />
                <Button type="submit">Add</Button>
              </form>
            </div>
          </Card>
        </div>

        <div className="space-y-4">
          <Card title="Customer">
            <div className="space-y-1 text-sm">
              <p className="font-medium">
                {o.billingFirstName} {o.billingLastName}
              </p>
              <p className="text-zinc-500">{o.billingEmail}</p>
              <p className="text-zinc-500">{o.paymentMethodTitle || '—'}</p>
              {o.customerNote && (
                <p className="rounded bg-amber-50 p-2 text-xs">{o.customerNote}</p>
              )}
            </div>
          </Card>

          <Card title="Change status">
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (nextStatus) setStatus.mutate();
              }}
            >
              <Select
                value={nextStatus}
                onChange={(e) => setNextStatus(e.target.value)}
                className="w-full"
              >
                <option value="">Choose…</option>
                {STATUSES.filter((s) => s !== o.status).map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </Select>
              <Button type="submit" disabled={setStatus.isPending}>
                Apply
              </Button>
            </form>
          </Card>

          <Card title="Refund">
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!refundAmount) return;
                if (o.gatewayRefunds) sendRefund();
                else refund.mutate(false);
              }}
            >
              <Field label="Amount">
                <Input
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={refundAmount}
                  onChange={(e) => setRefundAmount(e.target.value)}
                />
              </Field>
              <Field label="Reason">
                <Input value={refundReason} onChange={(e) => setRefundReason(e.target.value)} />
              </Field>
              {o.gatewayRefunds ? (
                <>
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" variant="destructive" disabled={refund.isPending}>
                      Refund the customer
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={refund.isPending || !refundAmount}
                      onClick={() => refund.mutate(false)}
                    >
                      Only record it
                    </Button>
                  </div>
                  <p className="text-xs text-zinc-500">
                    The first button sends the money back through {paidWith}. The second moves no
                    money, for when the customer has already been paid back.
                  </p>
                </>
              ) : (
                <>
                  <Button type="submit" variant="outline" disabled={refund.isPending}>
                    Record refund
                  </Button>
                  <p className="text-xs text-zinc-500">
                    This moves no money: {paidWith} can't send it back from here. Pay the customer
                    back yourself, then record it.
                  </p>
                </>
              )}
            </form>
            <ul className="mt-3 space-y-1 text-xs text-zinc-500">
              {(refunds.data ?? []).map((r) => (
                <li key={r.id}>
                  -{amount(r.amount)} {r.reason ? `— ${r.reason}` : ''}
                  {r.refundedPayment ? '' : ' (recorded only)'}
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}
