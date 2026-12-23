import { useEffect, useId, useState } from 'react';
import type { SupplierDto } from '@sv/shared-types';
import type { MasterDataApiClient } from './masterDataShared.js';

export function ProductSupplierLookup({
  api,
  tenantId,
  organizationId,
  branchId,
  value,
  onChange
}: {
  api: MasterDataApiClient;
  tenantId: string;
  organizationId: string;
  branchId?: string | null;
  value: string;
  onChange: (id: string) => void;
}) {
  const id = useId();
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<SupplierDto | null>(null);
  const [results, setResults] = useState<SupplierDto[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!value || selected?.id === value) return;
    let live = true;
    void api
      .getSupplier(tenantId, value)
      .then((s) => {
        if (live) setSelected(s);
      })
      .catch(() => {
        if (live) setSelected(null);
      });
    return () => {
      live = false;
    };
  }, [api, tenantId, value, selected?.id]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setLoading(true);
    setError('');
    setResults([]);
    const timer = setTimeout(() => {
      void api
        .listSuppliers(tenantId, { search, activeOnly: true, limit: 50 })
        .then((r) => {
          if (live)
            setResults(
              r.items.filter(
                (s) =>
                  (!s.organization_id || s.organization_id === organizationId) &&
                  (!s.branch_id || s.branch_id === branchId)
              )
            );
        })
        .catch(() => {
          if (live) setError('Supplier search unavailable or access restricted.');
        })
        .finally(() => {
          if (live) setLoading(false);
        });
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, tenantId, open, search, organizationId, branchId]);
  return (
    <div
      className="product-supplier-lookup"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') setOpen(false);
      }}
    >
      <label htmlFor={id}>Primary supplier</label>
      {value ? (
        <div className="product-supplier-selected">
          <input
            id={id}
            readOnly
            value={selected?.id === value ? selected.name : 'Selected supplier'}
          />
          <button
            type="button"
            aria-label="Clear supplier"
            onClick={() => {
              onChange('');
              setSelected(null);
              setSearch('');
            }}
          >
            Clear
          </button>
        </div>
      ) : (
        <input
          id={id}
          value={search}
          placeholder="Search supplier name or code"
          autoComplete="off"
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setSearch(e.target.value);
            setOpen(true);
          }}
          aria-expanded={open}
        />
      )}
      {!value && open && (
        <div className="product-supplier-results" role="group" aria-label="Matching suppliers">
          {error ? (
            <p role="alert">{error}</p>
          ) : loading ? (
            <p role="status">Searching…</p>
          ) : results.length ? (
            results.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  setSelected(s);
                  onChange(s.id);
                  setOpen(false);
                }}
              >
                <strong>{s.name}</strong>
                <small>{s.supplier_code}</small>
              </button>
            ))
          ) : (
            <p>No matching suppliers</p>
          )}
        </div>
      )}
    </div>
  );
}
