import { useState } from 'react';
import type { ProductDto, WarehouseDto } from '@sv/shared-types';
import type { createApiClient } from '@sv/api-client';
import { parseQuickOrderCsv, type QuickOrderRow } from './salesCsv.js';

type Api = ReturnType<typeof createApiClient>;
type ResolvedRow = QuickOrderRow & { product?: ProductDto };
export function QuickOrderImport({
  api,
  tenantId,
  warehouse,
  remaining,
  onAdd
}: {
  api: Api;
  tenantId: string;
  warehouse: WarehouseDto;
  remaining: number;
  onAdd: (rows: Array<{ product: ProductDto; quantity: string }>) => void;
}) {
  const [raw, setRaw] = useState('');
  const [result, setResult] = useState<ResolvedRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function validate() {
    setBusy(true);
    setError('');
    setResult([]);
    try {
      const rows = parseQuickOrderCsv(raw);
      const resolved: ResolvedRow[] = [];
      // Bounded sequential lookups reuse the existing product read entitlement and scope.
      const cache = new Map<string, ProductDto | null>();
      for (const row of rows) {
        if (row.error) {
          resolved.push(row);
          continue;
        }
        const code = row.productCode.toLowerCase();
        if (!cache.has(code)) {
          const r = await api.listProducts(tenantId, {
            search: row.productCode,
            activeOnly: true,
            limit: 200
          });
          const matches = r.items.filter(
            (p) =>
              p.active &&
              !p.archived &&
              p.product_code?.toLowerCase() === code &&
              (!p.organization_id || p.organization_id === warehouse.organization_id) &&
              (!p.branch_id || p.branch_id === warehouse.branch_id)
          );
          cache.set(code, matches.length === 1 ? matches[0]! : null);
        }
        const product = cache.get(code);
        resolved.push(
          product
            ? { ...row, product }
            : {
                ...row,
                error: 'Exact active product code not found or ambiguous in this warehouse scope'
              }
        );
      }
      setResult(resolved);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSV validation failed');
    } finally {
      setBusy(false);
    }
  }
  const valid = result.filter(
    (r): r is ResolvedRow & { product: ProductDto } => !r.error && !!r.product
  );
  return (
    <details className="sales-csv-import">
      <summary>Import order items (CSV)</summary>
      <p>
        ProductCode and Quantity only. Adds editable lines to this draft; nothing is posted or
        saved.
      </p>
      <div className="sales-actions">
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            const url = URL.createObjectURL(
              new Blob(['ProductCode,Quantity\r\n'], { type: 'text/csv;charset=utf-8' })
            );
            const a = document.createElement('a');
            a.href = url;
            a.download = 'sales-order-items.csv';
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}
        >
          Download template
        </button>
        <label>
          Upload CSV{' '}
          <input
            type="file"
            accept=".csv,text/csv"
            disabled={busy}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              setResult([]);
              setError('');
              if (file.size > 2_000_000) {
                setError('Maximum file size is 2 MB');
                return;
              }
              setBusy(true);
              try {
                setRaw(await file.text());
              } catch {
                setError('Unable to read CSV');
              } finally {
                setBusy(false);
              }
            }}
          />
        </label>
      </div>
      <label>
        CSV content
        <textarea
          rows={4}
          disabled={busy}
          value={raw}
          onChange={(e) => {
            setRaw(e.target.value);
            setResult([]);
            setError('');
          }}
          placeholder={'ProductCode,Quantity\n00123,5'}
        />
      </label>
      <div className="sales-actions">
        <button type="button" disabled={busy || !raw.trim()} onClick={() => void validate()}>
          {busy ? 'Validating…' : 'Validate product codes'}
        </button>
        <button
          type="button"
          className="primary"
          disabled={
            busy || !result.length || valid.length !== result.length || valid.length > remaining
          }
          onClick={() => {
            onAdd(valid.map((r) => ({ product: r.product, quantity: r.quantity })));
            setResult([]);
            setRaw('');
          }}
        >
          Add {valid.length || ''} lines to draft
        </button>
      </div>
      {error && (
        <p role="alert" className="sales-error">
          {error}
        </p>
      )}
      {result.length > 0 && (
        <>
          <p>
            {valid.length} valid · {result.length - valid.length} errors · {remaining} available
            line slots. Quantity/UOM, pricing and tax are checked by the sales engine before saving.
          </p>
          {valid.length > remaining && (
            <p role="alert">Remove existing lines or reduce the CSV to fit the 100-line limit.</p>
          )}
          <div className="sales-table">
            <table>
              <thead>
                <tr>
                  <th>Row</th>
                  <th>Product code</th>
                  <th>Quantity</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {result.map((r) => (
                  <tr key={r.rowNumber}>
                    <td>{r.rowNumber}</td>
                    <td>{r.productCode}</td>
                    <td>{r.quantity}</td>
                    <td>{r.error ?? r.product?.name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </details>
  );
}
