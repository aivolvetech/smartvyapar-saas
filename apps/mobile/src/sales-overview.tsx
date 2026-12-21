import { useEffect, useState } from 'react';
import type { SalesDocumentKind } from '@sv/shared-types';
import { useSession } from './session';
import { Button, Copy, Heading, Loading, Notice, Panel } from './ui';

type Dashboard = {
  items: Array<{ kind: SalesDocumentKind; states: Array<{ status: string; count: number }> }>;
};
const labels: Record<SalesDocumentKind, string> = {
  ORDER: 'Orders',
  QUOTATION: 'Quotations',
  DELIVERY: 'Deliveries',
  INVOICE: 'Invoices',
  RETURN: 'Returns',
  CREDIT_NOTE: 'Credit notes'
};
export function SalesOverview() {
  const { context, location, request } = useSession();
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const permitted = Boolean(
    context?.grants.includes('sales.read') && context.features.includes('sales_orders')
  );
  useEffect(() => {
    setData(null);
    setError('');
    if (!permitted || !context || !location.warehouseId) return;
    let current = true;
    setLoading(true);
    void request<Dashboard>(
      `/v1/tenants/${encodeURIComponent(context.tenantId)}/sales/dashboard?warehouseId=${encodeURIComponent(location.warehouseId)}`
    )
      .then((result) => {
        if (current) setData(result);
      })
      .catch((cause) => {
        if (current)
          setError(cause instanceof Error ? cause.message : 'Sales could not be loaded.');
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [context, permitted, location.warehouseId, request, refresh]);
  if (!permitted) return null;
  return (
    <Panel>
      <Heading>Sales at this warehouse</Heading>
      <Copy muted>All dates · Current document status</Copy>
      {!location.warehouseId && <Notice text="Choose a warehouse to see sales activity." />}
      {loading && <Loading label="Loading sales activity…" />}
      {Boolean(error) && <Notice error text={error} />}
      {data?.items.map((item) => (
        <Copy key={item.kind}>
          {labels[item.kind]}:{' '}
          {item.states.length
            ? item.states
                .map((state) => `${state.status.toLowerCase().replaceAll('_', ' ')} ${state.count}`)
                .join(' · ')
            : 'No documents'}
        </Copy>
      ))}
      {data && !data.items.length && (
        <Notice text="No sales document types are available for this account." />
      )}
      <Button
        label="Refresh sales activity"
        secondary
        disabled={loading || !location.warehouseId}
        onPress={() => setRefresh((value) => value + 1)}
      />
    </Panel>
  );
}
