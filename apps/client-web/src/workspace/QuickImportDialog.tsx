import { useEffect, useRef, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type { BranchDto, OrganizationDto, WarehouseDto } from '@sv/shared-types';
import type { ImportEntity } from './quickActions.js';

const LABELS = {
  PRODUCT: 'Products',
  CUSTOMER: 'Customers',
  SUPPLIER: 'Suppliers',
  OPENING_STOCK: 'Opening Stock'
};
const MAX_BYTES = 2 * 1024 * 1024;
type Result =
  | Awaited<ReturnType<ReturnType<typeof createApiClient>['importOnboardingMasterData']>>
  | Awaited<ReturnType<ReturnType<typeof createApiClient>['importOnboardingOpeningStock']>>;

export function QuickImportDialog({
  entity,
  tenantId,
  api,
  orgs,
  branches,
  warehouses,
  selectedOrgId,
  selectedBranchId,
  selectedWarehouseId,
  onClose,
  onImported
}: {
  entity: ImportEntity;
  tenantId: string;
  api: ReturnType<typeof createApiClient>;
  orgs: OrganizationDto[];
  branches: BranchDto[];
  warehouses: WarehouseDto[];
  selectedOrgId: string;
  selectedBranchId: string;
  selectedWarehouseId: string;
  onClose: () => void;
  onImported: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opening = entity === 'OPENING_STOCK';
  const [org, setOrg] = useState(
    selectedOrgId || (entity === 'PRODUCT' ? orgs.find((o) => o.active)?.id || '' : '')
  );
  const [branch, setBranch] = useState(selectedBranchId);
  const [warehouseId, setWarehouseId] = useState(selectedWarehouseId);
  const [date, setDate] = useState(() => {
    const now = new Date();
    return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  });
  const [reason, setReason] = useState('Opening stock import');
  const [csv, setCsv] = useState('');
  const [filename, setFilename] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [validatedKey, setValidatedKey] = useState('');
  const [commitKey, setCommitKey] = useState('');
  const [commitAttempted, setCommitAttempted] = useState(false);
  const [committed, setCommitted] = useState(false);
  const warehouse = warehouses.find((item) => item.id === warehouseId && item.active);
  const scope = opening
    ? {
        warehouseId,
        effectiveDate: date,
        organizationId: warehouse?.organization_id ?? null,
        branchId: warehouse?.branch_id ?? null,
        reason
      }
    : {
        defaultOrganizationId: org || null,
        defaultBranchId: entity === 'PRODUCT' ? null : branch || null
      };
  const fingerprint = JSON.stringify({ entity, csv, scope });
  const ready =
    Boolean(csv.trim()) &&
    new TextEncoder().encode(csv).length <= MAX_BYTES &&
    (!opening || Boolean(warehouse && date && reason.trim())) &&
    (entity !== 'PRODUCT' || Boolean(org));
  const canCommit =
    ready &&
    validatedKey === fingerprint &&
    !!result &&
    result.errorCount === 0 &&
    result.validCount > 0 &&
    !committed;
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => {
      element?.close();
    };
  }, []);

  function invalidate() {
    setValidatedKey('');
    setCommitKey('');
    setResult(null);
    setCommitted(false);
    setCommitAttempted(false);
    setError('');
  }
  function close() {
    if (busy) return;
    if (
      !committed &&
      csv.trim() &&
      !window.confirm('Close this import and discard the current CSV?')
    )
      return;
    onClose();
  }
  async function download() {
    setBusy(true);
    setError('');
    try {
      const template = await api.getOnboardingImportTemplate(tenantId, entity);
      const url = URL.createObjectURL(
        new Blob([template.content], { type: 'text/csv;charset=utf-8' })
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = template.filename;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Template download failed.');
    } finally {
      setBusy(false);
    }
  }
  async function upload(file?: File) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.csv') || file.size > MAX_BYTES) {
      setError('Choose a CSV file no larger than 2 MB.');
      return;
    }
    setBusy(true);
    try {
      const contents = await file.text();
      invalidate();
      setCsv(contents);
      setFilename(file.name);
    } catch {
      setError('Unable to read the CSV file.');
    } finally {
      setBusy(false);
    }
  }
  async function submit(mode: 'VALIDATE' | 'COMMIT') {
    if (busy || !ready || (mode === 'COMMIT' && !canCommit)) return;
    if (
      mode === 'COMMIT' &&
      !window.confirm(
        opening
          ? 'Post these opening stock balances to the inventory ledger?'
          : 'Create the validated records?'
      )
    )
      return;
    setBusy(true);
    setError('');
    if (mode === 'VALIDATE') {
      setValidatedKey('');
      setResult(null);
    } else setCommitAttempted(true);
    try {
      const idempotencyKey = mode === 'COMMIT' ? commitKey : undefined;
      const response =
        entity === 'OPENING_STOCK'
          ? await api.importOnboardingOpeningStock(tenantId, {
              mode,
              csvText: csv,
              warehouseId,
              effectiveDate: date,
              organizationId: warehouse!.organization_id,
              branchId: warehouse!.branch_id,
              reason,
              idempotencyKey
            })
          : await api.importOnboardingMasterData(tenantId, {
              entity,
              mode,
              csvText: csv,
              defaultOrganizationId: org || null,
              defaultBranchId: entity === 'PRODUCT' ? null : branch || null,
              idempotencyKey
            });
      setResult(response);
      if (mode === 'VALIDATE' && response.errorCount === 0 && response.validCount > 0) {
        setValidatedKey(fingerprint);
        setCommitKey('quick-import-' + crypto.randomUUID());
      }
      if (mode === 'COMMIT') {
        setCommitted(true);
        setValidatedKey('');
        onImported();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="sv-quick-dialog sv-import-dialog"
      aria-label={'Import ' + LABELS[entity]}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <div className="sv-page-header">
        <div>
          <h2>Import {LABELS[entity]}</h2>
          <p className="rdms-muted">
            Download template → Upload CSV → Validate → {opening ? 'Post stock' : 'Import records'}
          </p>
        </div>
        <button type="button" disabled={busy} onClick={close}>
          Close
        </button>
      </div>
      <fieldset disabled={busy || committed || commitAttempted} className="sv-import-fields">
        <div className="sv-filter-grid">
          {opening ? (
            <>
              <label>
                Warehouse
                <select
                  value={warehouseId}
                  onChange={(event) => {
                    invalidate();
                    setWarehouseId(event.target.value);
                  }}
                >
                  <option value="">Choose warehouse</option>
                  {warehouses
                    .filter((item) => item.active)
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.code} — {item.name}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Effective date
                <input
                  type="date"
                  value={date}
                  onChange={(event) => {
                    invalidate();
                    setDate(event.target.value);
                  }}
                />
              </label>
              <label>
                Reason
                <input
                  value={reason}
                  maxLength={240}
                  onChange={(event) => {
                    invalidate();
                    setReason(event.target.value);
                  }}
                />
              </label>
            </>
          ) : (
            <>
              <label>
                Default organization
                <select
                  value={org}
                  onChange={(event) => {
                    invalidate();
                    setOrg(event.target.value);
                    setBranch('');
                  }}
                >
                  <option value="">
                    {entity === 'PRODUCT' ? 'Select organization' : 'No default'}
                  </option>
                  {orgs
                    .filter((item) => item.active)
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                </select>
              </label>
              {entity !== 'PRODUCT' && (
                <label>
                  Default branch
                  <select
                    value={branch}
                    onChange={(event) => {
                      invalidate();
                      setBranch(event.target.value);
                    }}
                  >
                    <option value="">No default</option>
                    {branches
                      .filter((item) => item.active && (!org || item.organization_id === org))
                      .map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                  </select>
                </label>
              )}
            </>
          )}
        </div>
        {entity === 'PRODUCT' && (
          <p className="rdms-muted">
            Missing brand, category and UOM masters are created from CSV; explicit GST rates and
            supplier names can also create authorized masters. Products apply to all branches in the
            selected organization.
          </p>
        )}
        <div className="actions">
          <button type="button" onClick={() => void download()}>
            Download CSV Template
          </button>
          <label>
            Upload CSV
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={(event) => void upload(event.target.files?.[0])}
            />
          </label>
        </div>
        <label>
          CSV data{filename ? ' — ' + filename : ''}
          <textarea
            rows={7}
            value={csv}
            placeholder="Upload a file or paste CSV data here"
            onChange={(event) => {
              invalidate();
              setCsv(event.target.value);
              setFilename('');
            }}
          />
        </label>
      </fieldset>
      <p className="rdms-muted">
        CSV only · maximum 500 data rows and 2 MB per batch. Validation does not save records.
      </p>
      {commitAttempted && !committed && error && (
        <p>
          Retry the same import to reuse its idempotency key. If closing, check the records before
          starting a new import.
        </p>
      )}
      {error && (
        <p role="alert" className="sv-import-error">
          {error}
        </p>
      )}
      {result && (
        <section aria-live="polite" className="sv-import-result">
          <strong>
            {committed
              ? 'Import completed'
              : result.errorCount
                ? 'Fix validation errors before importing'
                : 'Validation complete'}
          </strong>
          <p>
            {result.totalRows} total · {result.validCount} valid · {result.errorCount} errors
          </p>
          {'transactionNumber' in result && result.transactionNumber && (
            <p>Transaction: {result.transactionNumber}</p>
          )}
          {result.errors.length > 0 && (
            <div className="data-panel">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Row</th>
                    <th>Field</th>
                    <th>Error</th>
                  </tr>
                </thead>
                <tbody>
                  {result.errors.map((row, index) => (
                    <tr key={index}>
                      <td>{row.rowNumber}</td>
                      <td>{row.field}</td>
                      <td>{row.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
      <div className="actions">
        <button
          type="button"
          disabled={busy || committed || commitAttempted || !ready}
          onClick={() => void submit('VALIDATE')}
        >
          Validate & Preview
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy || !canCommit}
          onClick={() => void submit('COMMIT')}
        >
          {opening ? 'Post Opening Stock' : 'Import Records'}
        </button>
        {committed && (
          <button type="button" onClick={onClose}>
            Done
          </button>
        )}
        {busy && <span role="status">Working…</span>}
      </div>
    </dialog>
  );
}
