import { useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type { StockBatchDto, WarehouseLocationDto } from '@sv/shared-types';
export interface SalesPick {
  locationId?: string;
  batchId?: string;
  serialNumbers?: string[];
}
export function SalesTracking({
  api,
  tenantId,
  warehouseId,
  productId,
  value,
  onChange
}: {
  api: ReturnType<typeof createApiClient>;
  tenantId: string;
  warehouseId: string;
  productId: string;
  value: SalesPick;
  onChange: (v: SalesPick) => void;
}) {
  const [locations, setLocations] = useState<WarehouseLocationDto[]>([]),
    [batches, setBatches] = useState<StockBatchDto[]>([]);
  useEffect(() => {
    void api
      .listWarehouseLocations(tenantId, { warehouseId, activeOnly: true })
      .then(setLocations)
      .catch(() => setLocations([]));
    void api
      .listStockBatches(tenantId, { warehouseId, productId })
      .then(setBatches)
      .catch(() => setBatches([]));
  }, [api, tenantId, warehouseId, productId]);
  return (
    <div className="sales-fields">
      <label>
        Destination / picking location
        <select
          value={value.locationId ?? ''}
          onChange={(e) => onChange({ ...value, locationId: e.target.value || undefined })}
        >
          <option value="">Original / default location</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name} ({l.location_type})
            </option>
          ))}
        </select>
      </label>
      <label>
        Batch (earliest expiry first)
        <select
          value={value.batchId ?? ''}
          onChange={(e) => onChange({ ...value, batchId: e.target.value || undefined })}
        >
          <option value="">Original / reserved batch</option>
          {[...batches]
            .sort((a, b) => (a.expiry_date ?? '9999').localeCompare(b.expiry_date ?? '9999'))
            .map((b) => (
              <option key={b.id} value={b.id}>
                {b.batch_number} · {b.expiry_date ?? 'No expiry'}
              </option>
            ))}
        </select>
      </label>
      <label>
        Selected serial numbers
        <input
          placeholder="Comma-separated serials"
          value={value.serialNumbers?.join(', ') ?? ''}
          onChange={(e) =>
            onChange({
              ...value,
              serialNumbers: e.target.value
                ? e.target.value.split(',').map((s) => s.trim())
                : undefined
            })
          }
        />
      </label>
    </div>
  );
}
