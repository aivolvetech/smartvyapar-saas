import { useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type { CustomerDto } from '@sv/shared-types';

type Api = ReturnType<typeof createApiClient>;

export function RetailerSelection({ api, tenantId, warehouseId, onSelect, onBack, onError }: {
  api: Api;
  tenantId: string;
  warehouseId: string;
  onSelect: (customer: CustomerDto) => void;
  onBack: () => void;
  onError: (message: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<CustomerDto[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<CustomerDto | null>(null);
  const [exposure, setExposure] = useState<string | null>(null);
  const [exposureLoading, setExposureLoading] = useState(false);
  const [loading, setLoading] = useState(false);
  const pageSize = 20;

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      setLoading(true);
      void api.listCustomers(tenantId, { customerType: 'RETAILER', activeOnly: true, search, limit: pageSize, offset })
        .then((result) => { if (active) { setItems(result.items); setTotal(result.total); } })
        .catch((error: Error) => { if (active) onError(error.message); })
        .finally(() => { if (active) setLoading(false); });
    }, 180);
    return () => { active = false; clearTimeout(timer); };
  }, [api, tenantId, search, offset, onError]);

  useEffect(() => {
    if (!selected) {
      setExposure(null);
      return;
    }
    let active = true;
    setExposureLoading(true);
    void api.salesExposure(tenantId, selected.id, warehouseId)
      .then((result) => { if (active) setExposure(result.amount); })
      .catch(() => { if (active) setExposure(null); })
      .finally(() => { if (active) setExposureLoading(false); });
    return () => { active = false; };
  }, [api, tenantId, selected, warehouseId]);

  return (
    <section className="sales-retailer-selection" aria-label="Select retailer">
      <header className="sales-heading">
        <div><span className="sales-eyebrow">SECONDARY SALES</span><h3>Select retailer</h3><p>Choose an authorized retailer before entering the order.</p></div>
        <button type="button" onClick={onBack}>Back to Sales Orders</button>
      </header>
      <div className="sales-retailer-toolbar">
        <label>Search retailer<input autoFocus value={search} onChange={(event) => { setSearch(event.target.value); setOffset(0); }} placeholder="Name, code, mobile or GSTIN" /></label>
        <span>{loading ? 'Loading retailers…' : `${total} authorized retailers`}</span>
      </div>
      <div className="sales-table sales-retailer-table-wrap">
        <table><thead><tr><th>Retailer</th><th>Code</th><th>Contact</th><th>Terms</th><th>Credit limit</th><th>Action</th></tr></thead>
          <tbody>{items.map((customer) => <tr key={customer.id}>
            <td><strong>{customer.name}</strong><small>{customer.customer_type}</small></td>
            <td>{customer.customer_code}</td>
            <td>{customer.mobile ?? 'Restricted'}</td>
            <td>{customer.payment_terms || `${customer.credit_period_days} days`}</td>
            <td>{customer.credit_limit ?? 'Restricted'}</td>
            <td><button type="button" onClick={() => setSelected(customer)}>View / Select</button></td>
          </tr>)}</tbody>
        </table>
        {!loading && !items.length && <p className="sales-empty">No authorized retailers match this search.</p>}
      </div>
      <div className="sales-actions">
        <button type="button" disabled={offset === 0 || loading} onClick={() => setOffset((value) => Math.max(0, value - pageSize))}>Previous</button>
        <button type="button" disabled={offset + pageSize >= total || loading} onClick={() => setOffset((value) => value + pageSize)}>Next</button>
      </div>
      {selected && <aside className="sales-retailer-profile" aria-label="Retailer profile">
        <div><span className="sales-eyebrow">RETAILER PROFILE</span><h3>{selected.name}</h3><p>{selected.customer_code} · {selected.contact_person || 'Contact not available'}</p></div>
        <dl><div><dt>GSTIN</dt><dd>{selected.gstin ?? 'Restricted / not configured'}</dd></div><div><dt>Payment terms</dt><dd>{selected.payment_terms || 'Not configured'}</dd></div><div><dt>Credit limit</dt><dd>{selected.credit_limit ?? 'Restricted'}</dd></div><div><dt>Assigned price book</dt><dd>{selected.assigned_price_book_name ?? 'Default pricing'}</dd></div><div><dt>Credit exposure</dt><dd>{exposureLoading ? 'Loading...' : exposure ?? 'Unavailable'}</dd></div><div><dt>Credit validation</dt><dd>Revalidated by Sales API at quote and save</dd></div></dl>
        <div className="sales-actions"><button type="button" onClick={() => onSelect(selected)}>Create Sales Order</button><button type="button" onClick={() => setSelected(null)}>Close profile</button></div>
      </aside>}
    </section>
  );
}
