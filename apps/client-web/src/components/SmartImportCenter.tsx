import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError, type createApiClient } from '@sv/api-client';
import {
  downloadImportFile,
  encodeWorkbook,
  importEntities,
  previewValue,
  validReview,
  type ImportPreview,
  type ImportResult
} from './m11-import-model.js';

type ApiClient = ReturnType<typeof createApiClient>;
export function SmartImportCenter({
  tenantId,
  api,
  organizationId,
  branchId,
  warehouseId,
  onMessage,
  onComplete,
  onNavigate,
  onDirtyChange,
  onPendingChange,
  externalBusy = false,
  scopeLabels
}: {
  tenantId: string;
  api: ApiClient;
  organizationId: string;
  branchId?: string;
  warehouseId?: string;
  onMessage: (message: string, kind?: 'success' | 'error') => void;
  onComplete?: () => Promise<void>;
  onNavigate?: (route: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onPendingChange?: (pending: boolean) => void;
  externalBusy?: boolean;
  scopeLabels?: { organization?: string; branch?: string; warehouse?: string };
}) {
  const [entity, setEntity] = useState('PRODUCT');
  const definition = importEntities.find((item) => item.key === entity)!;
  const unavailable = 'unavailable' in definition ? definition.unavailable : '';
  const [upload, setUpload] = useState<{
    fileName: string;
    size: number;
    sourceFormat: 'CSV' | 'XLSX';
    csvText?: string;
    xlsxBase64?: string;
  } | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [sheet, setSheet] = useState('');
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [confirmedMappings, setConfirmedMappings] = useState<Record<string, boolean>>({});
  const [policy, setPolicy] = useState<'CREATE_ONLY' | 'SKIP_EXISTING'>('CREATE_ONLY');
  const [result, setResult] = useState<ImportResult | null>(null);
  const [validatedPayload, setValidatedPayload] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const retry = useRef<{ payload: string; key: string } | null>(null);
  const [uncertain, setUncertain] = useState(false);
  useEffect(() => {
    onPendingChange?.(busy || uncertain);
  }, [busy, uncertain, onPendingChange]);
  const [history, setHistory] = useState<Array<Record<string, unknown>>>([]);
  const [historyError, setHistoryError] = useState('');
  const [historyLoading, setHistoryLoading] = useState(false);
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  const [dependency, setDependency] = useState<Record<string, { checked: boolean; name: string }>>(
    {}
  );
  const payload = JSON.stringify({
    tenantId,
    entity,
    ...upload,
    size: undefined,
    sheetName: sheet || undefined,
    duplicatePolicy: policy,
    columnMapping: mapping,
    defaultOrganizationId: organizationId || null,
    defaultBranchId: branchId || null,
    warehouseId: warehouseId || null
  });
  const missingFields = definition.required.filter(
    (field) => !Object.values(mapping).includes(field)
  );
  // The server passes unmapped source fields through. Require an explicit supported
  // destination for every column so no ignored source can overwrite a mapped value.
  const mappingReady = Boolean(
    preview &&
    preview.headers.every((header) => mapping[header] && confirmedMappings[header]) &&
    missingFields.length === 0
  );
  const currentReview = validatedPayload === payload && validReview(result);
  const dirty = Boolean(upload && result?.mode !== 'COMMIT');
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    setConfirmed(false);
  }, [payload]);
  useEffect(() => {
    if (!upload || result?.mode === 'COMMIT') return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [upload, result]);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError('');
    try {
      setHistory(await api.listM11ImportHistory(tenantId));
    } catch (error) {
      setHistoryError(
        error instanceof Error
          ? error.message
          : 'History unavailable. Check your connection and permissions.'
      );
    } finally {
      setHistoryLoading(false);
    }
  }, [api, tenantId]);
  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  async function action(work: () => Promise<void>) {
    if (lock.current || externalBusy) return;
    lock.current = true;
    setBusy(true);
    try {
      await work();
    } catch (error) {
      onMessage(
        error instanceof Error
          ? error.message
          : 'Request failed. Check your connection and permissions.',
        'error'
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function clearReview() {
    setValidatedPayload('');
    setResult(null);
    setConfirmed(false);
    setDependency({});
  }
  async function getPreview(next: NonNullable<typeof upload>, nextSheet = '') {
    clearReview();
    setPreview(null);
    setMapping({});
    setConfirmedMappings({});
    const response = (await api.previewM11SmartImport(tenantId, {
      entity,
      ...next,
      sheetName: nextSheet || undefined
    })) as unknown as ImportPreview;
    const assigned = new Set<string>();
    const nextMapping: Record<string, string> = {};
    const nextConfirmed: Record<string, boolean> = {};
    for (const suggestion of response.mappingSuggestions) {
      const target = suggestion.targetField;
      if (
        target &&
        (definition.fields as readonly string[]).includes(target) &&
        !assigned.has(target)
      ) {
        nextMapping[suggestion.sourceHeader] = target;
        assigned.add(target);
        nextConfirmed[suggestion.sourceHeader] = !suggestion.requiresConfirmation;
      }
    }
    setPreview(response);
    setSheet(response.selectedSheet ?? '');
    setMapping(nextMapping);
    setConfirmedMappings(nextConfirmed);
  }
  async function selectFile(file?: File) {
    if (!file || unavailable || uncertain || externalBusy) return;
    if (upload && !window.confirm('Replace the current upload and its review?')) return;
    await action(async () => {
      clearReview();
      setUpload(null);
      setPreview(null);
      retry.current = null;
      const format = file.name.toLowerCase().endsWith('.xlsx')
        ? 'XLSX'
        : file.name.toLowerCase().endsWith('.csv')
          ? 'CSV'
          : null;
      if (!format) throw new Error('Choose a CSV or XLSX file.');
      if (file.size > (format === 'CSV' ? 2 : 4) * 1024 * 1024)
        throw new Error('File exceeds the supported size. CSV: 2 MB; XLSX: 4 MB.');
      if (
        /_sample\.(csv|xlsx)$/i.test(file.name) &&
        !window.confirm(
          'This is a sample template. Confirm that you replaced every sample row with your business data.'
        )
      )
        return;
      const next: NonNullable<typeof upload> = {
        fileName: file.name,
        size: file.size,
        sourceFormat: format,
        ...(format === 'CSV'
          ? { csvText: await file.text() }
          : { xlsxBase64: encodeWorkbook(await file.arrayBuffer()) })
      };
      setUpload(next);
      await getPreview(next);
    });
  }
  async function execute(mode: 'VALIDATE' | 'COMMIT') {
    if (
      !upload ||
      !mappingReady ||
      unavailable ||
      (mode === 'COMMIT' && (!currentReview || !confirmed))
    )
      return;
    await action(async () => {
      const snapshot = payload;
      if (mode === 'VALIDATE') {
        clearReview();
        retry.current = null;
      }
      if (mode === 'COMMIT' && retry.current?.payload !== snapshot)
        retry.current = { payload: snapshot, key: `m11_${crypto.randomUUID()}` };
      if (mode === 'COMMIT') setUncertain(true);
      let response: ImportResult;
      try {
        response = (await api.executeM11SmartImport(tenantId, {
          ...JSON.parse(snapshot),
          tenantId: undefined,
          mode,
          ...(mode === 'COMMIT' ? { idempotencyKey: retry.current!.key } : {})
        })) as unknown as ImportResult;
      } catch (error) {
        if (
          mode === 'COMMIT' &&
          error instanceof ApiClientError &&
          [400, 401, 403].includes(error.status)
        ) {
          setUncertain(false);
          clearReview();
          retry.current = null;
          throw new Error(
            `Import rejected; no batch success was confirmed. Correct the issue and validate again. ${error.message}`
          );
        }
        throw error;
      }
      if (
        response.mode !== mode ||
        !Number.isInteger(response.errorCount) ||
        !Array.isArray(response.errors)
      )
        throw new Error('Unexpected import response. Persistence could not be confirmed.');
      if (mode === 'VALIDATE') {
        setResult(response);
        setValidatedPayload(snapshot);
      } else {
        if (
          response.errorCount ||
          response.errors.length ||
          ![response.createdCount, response.updatedCount, response.skippedCount].every(
            (count) => Number.isInteger(count) && count >= 0
          ) ||
          response.createdCount + response.updatedCount + response.skippedCount !==
            response.totalRows
        )
          throw new Error(
            'Import outcome is inconsistent. No successful persistence has been confirmed.'
          );
        setResult(response);
        setUncertain(false);
        setValidatedPayload('');
        setConfirmed(false);
        onMessage(
          `Import saved: ${response.createdCount} created, ${response.updatedCount} updated, ${response.skippedCount} skipped, ${response.errorCount} failed.`,
          'success'
        );
        await loadHistory();
        try {
          await onComplete?.();
        } catch {
          onMessage('Import saved. Refresh readiness to see updated data.', 'error');
        }
      }
    });
  }
  const review = result?.mode === 'VALIDATE' && validatedPayload === payload ? result : null;

  return (
    <section className="panel onboarding-card m11-import" id="smart-import-center" aria-busy={busy}>
      <div className="panel-heading">
        <div>
          <p className="eyebrow">SMART IMPORT</p>
          <h3>Bring your business data into Smart Vyapar</h3>
        </div>
      </div>
      <p className="rdms-muted">
        Select data → Upload → Map columns → Resolve dependencies → Validate → Confirm → Review
        history
      </p>
      <fieldset disabled={busy || uncertain || externalBusy}>
        <legend>1. Select data type</legend>
        <label>
          Data to import
          <select
            value={entity}
            onChange={(event) => {
              if (upload && !window.confirm('Discard the current upload and review?')) return;
              setEntity(event.target.value);
              setUpload(null);
              setPreview(null);
              setMapping({});
              clearReview();
              retry.current = null;
            }}
          >
            {['Catalog', 'Business masters', 'Additional data', 'Opening balances'].map((group) => (
              <optgroup key={group} label={group}>
                {importEntities
                  .filter((item) => item.group === group)
                  .map((item) => (
                    <option key={item.key} value={item.key}>
                      {item.label}
                      {'unavailable' in item ? ' — unavailable' : ''}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
        <p>{definition.description}</p>
        <p className="field-hint">Before you start: {definition.prerequisites}</p>
      </fieldset>
      {unavailable ? (
        <p role="status">
          {unavailable}{' '}
          {onNavigate && (
            <button
              type="button"
              onClick={() =>
                onNavigate(
                  entity === 'OPENING_STOCK'
                    ? 'stock-overview'
                    : entity.startsWith('OPENING_')
                      ? 'accounting-dashboard'
                      : entity === 'PRICE_BOOK'
                        ? 'price-lists'
                        : entity === 'DISTRIBUTION_MASTER'
                          ? 'distribution-dashboard'
                          : entity === 'CUSTOMER_ADDRESS'
                            ? 'customers'
                            : 'suppliers'
                )
              }
            >
              Open existing workspace
            </button>
          )}
        </p>
      ) : (
        <>
          <fieldset disabled={busy || uncertain || externalBusy}>
            <legend>2. Templates and upload</legend>
            <p>
              CSV: 2 MB / 500 rows. XLSX: 4 MB / 2,000 rows. Store codes and barcodes as text in
              Excel to preserve leading zeros.
            </p>
            <div className="actions">
              {(['CSV', 'XLSX'] as const).flatMap((format) =>
                [false, true].map((filled) => (
                  <button
                    key={`${format}-${filled}`}
                    type="button"
                    onClick={() =>
                      void action(async () => {
                        const template = await api.getM11SmartTemplate(
                          tenantId,
                          entity,
                          format,
                          filled
                        );
                        downloadImportFile(
                          format === 'CSV'
                            ? String(template.content)
                            : Uint8Array.from(atob(String(template.base64Content)), (value) =>
                                value.charCodeAt(0)
                              ),
                          String(template.filename),
                          String(template.mimeType)
                        );
                      })
                    }
                  >
                    {filled ? 'Filled example' : 'Blank template'} {format}
                  </button>
                ))
              )}
            </div>
            <p className="field-hint">
              Downloads never replace your upload. Replace example rows before uploading.
            </p>
            <div
              className="m11-drop"
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                if (!busy) void selectFile(event.dataTransfer.files[0]);
              }}
            >
              <label>
                Choose a file or drop it here
                <input
                  type="file"
                  accept=".csv,.xlsx"
                  onChange={(event) => {
                    void selectFile(event.target.files?.[0]);
                    event.target.value = '';
                  }}
                />
              </label>
            </div>
            {upload && (
              <p>
                {upload.fileName} · {upload.sourceFormat} · {upload.size.toLocaleString()} bytes
              </p>
            )}
            {!!preview?.sheetNames.length && (
              <label>
                Worksheet
                <select
                  value={sheet}
                  onChange={(event) => {
                    if (upload) void action(() => getPreview(upload, event.target.value));
                  }}
                >
                  {preview.sheetNames.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </label>
            )}
          </fieldset>
          {preview && (
            <fieldset disabled={busy || uncertain || externalBusy}>
              <legend>3. Map your columns</legend>
              <p>
                Choose a unique destination for every column. Remove unsupported columns from the
                source file. Confirm uncertain suggestions individually.
              </p>
              <div className="data-panel">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Source column</th>
                      <th>Sample value</th>
                      <th>Destination</th>
                      <th>Confirmation</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.headers.map((header) => (
                      <tr key={header}>
                        <th scope="row">{header}</th>
                        <td>{previewValue(preview.sampleRows[0]?.values, header) || '—'}</td>
                        <td>
                          <select
                            aria-label={`Destination for ${header}`}
                            value={mapping[header] ?? ''}
                            onChange={(event) => {
                              setMapping((previous) => ({
                                ...previous,
                                [header]: event.target.value
                              }));
                              setConfirmedMappings((previous) => ({
                                ...previous,
                                [header]: false
                              }));
                              clearReview();
                            }}
                          >
                            <option value="">Choose supported field</option>
                            {definition.fields.map((field) => (
                              <option
                                key={field}
                                value={field}
                                disabled={Object.entries(mapping).some(
                                  ([source, target]) => source !== header && target === field
                                )}
                              >
                                {field}
                                {(definition.required as readonly string[]).includes(field)
                                  ? ' *'
                                  : ''}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <label>
                            <input
                              type="checkbox"
                              checked={!!confirmedMappings[header]}
                              disabled={!mapping[header]}
                              onChange={(event) => {
                                setConfirmedMappings((previous) => ({
                                  ...previous,
                                  [header]: event.target.checked
                                }));
                                clearReview();
                              }}
                            />{' '}
                            Confirm
                          </label>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!!missingFields.length && (
                <p role="alert">Map required fields: {missingFields.join(', ')}</p>
              )}
              <details>
                <summary>
                  Preview {preview.sampleRows.length} of {preview.totalRows} rows
                </summary>
                <div className="data-panel">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Row</th>
                        {preview.headers.map((header) => (
                          <th key={header}>{header}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {preview.sampleRows.map((row) => (
                        <tr key={row.rowNumber}>
                          <td>{row.rowNumber}</td>
                          {preview.headers.map((header) => (
                            <td key={header}>{previewValue(row.values, header)}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </fieldset>
          )}
          <fieldset disabled={busy || uncertain || externalBusy}>
            <legend>4. Duplicates and dependencies</legend>
            <label>
              When a code already exists
              <select
                value={policy}
                onChange={(event) => {
                  setPolicy(event.target.value as typeof policy);
                  clearReview();
                }}
              >
                <option value="CREATE_ONLY">Create only — reject existing codes</option>
                <option value="SKIP_EXISTING">Skip existing — preserve existing records</option>
                <option disabled>
                  Update existing — unavailable pending backend permission verification
                </option>
              </select>
            </label>
            <p>
              Update Existing changes supported fields on matching codes and creates missing codes.
              It is unavailable until backend update permission checks are verified.
            </p>
            {review &&
              (['units', 'categories', 'brands', 'taxRates'] as const).map((kind) => (
                <div key={kind}>
                  {review.missingDependencies[kind].map((code) => {
                    const key = `${kind}:${code}`;
                    return (
                      <div key={key} className="onboarding-import-toolbar">
                        <span>
                          Missing {kind}: {code}
                        </span>
                        {kind === 'taxRates' ? (
                          <span>
                            Review in Tax Rates. Tax rates are never created automatically.
                          </span>
                        ) : (
                          <>
                            <label>
                              New master name
                              <input
                                value={dependency[key]?.name ?? code}
                                onChange={(event) =>
                                  setDependency((previous) => ({
                                    ...previous,
                                    [key]: { checked: false, name: event.target.value }
                                  }))
                                }
                              />
                            </label>
                            <label>
                              <input
                                type="checkbox"
                                checked={dependency[key]?.checked ?? false}
                                onChange={(event) =>
                                  setDependency((previous) => ({
                                    ...previous,
                                    [key]: {
                                      name: previous[key]?.name ?? code,
                                      checked: event.target.checked
                                    }
                                  }))
                                }
                              />{' '}
                              I approve creating this{' '}
                              {kind === 'units'
                                ? 'COUNT unit (default precision)'
                                : 'master record'}
                            </label>
                            <button
                              type="button"
                              disabled={!dependency[key]?.checked || !dependency[key]?.name?.trim()}
                              onClick={() =>
                                void action(async () => {
                                  const name = dependency[key]?.name;
                                  if (!name?.trim()) return;
                                  clearReview();
                                  await api.resolveM11Dependencies(tenantId, {
                                    [kind]: [{ code, name }]
                                  });
                                  onMessage(
                                    'Master created. Validate again to check remaining dependencies.',
                                    'success'
                                  );
                                })
                              }
                            >
                              Create this record
                            </button>
                          </>
                        )}
                        {onNavigate && (
                          <button
                            type="button"
                            onClick={() => onNavigate(kind === 'taxRates' ? 'tax' : kind)}
                          >
                            Open setup
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              ))}
          </fieldset>
          <fieldset disabled={busy || externalBusy}>
            <legend>5. Validate and review</legend>
            <p>
              Organization: {scopeLabels?.organization || organizationId || 'tenant-wide'} · Branch:{' '}
              {scopeLabels?.branch || branchId || 'tenant-wide'} · Warehouse:{' '}
              {scopeLabels?.warehouse || warehouseId || 'not selected'}
            </p>
            <button
              type="button"
              disabled={!upload || !mappingReady || uncertain}
              onClick={() => void execute('VALIDATE')}
            >
              Validate current data
            </button>
            {review && (
              <div aria-live="polite">
                <p>
                  {review.totalRows} total · {review.validCount} valid · {review.errorCount}{' '}
                  invalid. Validation has not imported any data.
                </p>
                {review.errors.map((error, index) => (
                  <p key={index}>
                    Row {error.rowNumber} · {error.field}: {error.message}{' '}
                    {error.suggestedCorrection}
                  </p>
                ))}
                {review.rejectedRowsCsv && (
                  <button
                    type="button"
                    onClick={() =>
                      downloadImportFile(
                        review.rejectedRowsCsv!,
                        `rejected_${entity.toLowerCase()}.csv`
                      )
                    }
                  >
                    Download rejected rows
                  </button>
                )}
              </div>
            )}
            {validatedPayload && validatedPayload !== payload && (
              <p role="status">Your data or scope changed. Validate again.</p>
            )}
          </fieldset>
          <fieldset disabled={busy || externalBusy}>
            <legend>6. Confirm and import</legend>
            <p>
              {definition.label} · {upload?.fileName ?? 'No upload'} ·{' '}
              {policy === 'CREATE_ONLY' ? 'Create only' : 'Skip existing'} ·{' '}
              {review?.totalRows ?? 0} rows. Any row failure aborts the entire import.
            </p>
            <label>
              <input
                type="checkbox"
                disabled={!currentReview || uncertain}
                checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)}
              />{' '}
              I reviewed this file, column mapping, duplicate policy and scope; these are my
              business records.
              {entity === 'TAX_RATE'
                ? ' I explicitly approve these tax rates and effective dates.'
                : ''}
            </label>
            <button
              type="button"
              className="primary"
              disabled={!currentReview || !confirmed}
              onClick={() => void execute('COMMIT')}
            >
              {busy ? 'Working…' : uncertain ? 'Retry same confirmed import' : 'Confirm and import'}
            </button>
            {uncertain && (
              <p role="alert">
                Persistence is unconfirmed. Keep this page open and retry this exact request with
                its original key. Check history before starting another import.
              </p>
            )}
            {result?.mode === 'COMMIT' && (
              <p role="status">
                Saved: {result.createdCount} created · {result.updatedCount} updated ·{' '}
                {result.skippedCount} skipped · {result.errorCount} failed.
              </p>
            )}
          </fieldset>
        </>
      )}
      <h4>7. Import history and recovery</h4>
      <button type="button" disabled={busy || historyLoading} onClick={() => void loadHistory()}>
        Refresh history
      </button>
      {historyLoading && <p role="status">Loading history…</p>}
      {historyError && <p role="alert">{historyError}</p>}
      {!historyLoading && !historyError && !history.length && <p>No import jobs yet.</p>}
      {!!history.length && (
        <div className="data-panel">
          <table className="data-table">
            <thead>
              <tr>
                <th>File</th>
                <th>Mode / status</th>
                <th>Rows</th>
                <th>Saved counts</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {history.map((job) => (
                <tr key={String(job.id)}>
                  <td>{String(job.file_name)}</td>
                  <td>
                    {String(job.mode)} / {String(job.status)}
                  </td>
                  <td>
                    {String(job.valid_count)} / {String(job.total_rows)}
                  </td>
                  <td>
                    {String(job.created_count)} created / {String(job.updated_count)} updated /{' '}
                    {String(job.skipped_count)} skipped
                  </td>
                  <td>
                    <button
                      type="button"
                      disabled={busy || externalBusy}
                      onClick={() =>
                        void action(async () => {
                          setDetail(null);
                          setDetail(await api.getM11ImportJob(tenantId, String(job.id)));
                        })
                      }
                    >
                      View job
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {detail && (
        <div role="region" aria-label="Import job details">
          <h4>
            {String(detail.file_name)} — {String(detail.status)}
          </h4>
          <p>
            {String(detail.total_rows)} rows · {String(detail.error_count)} errors. VALIDATED is a
            preview; COMPLETED confirms persistence.
          </p>
          {Array.isArray(detail.errors_json) &&
            detail.errors_json.map(
              (error: { rowNumber?: number; message?: string }, index: number) => (
                <p key={index}>
                  Row {error.rowNumber}: {error.message}
                </p>
              )
            )}
          {typeof detail.rejected_rows_csv === 'string' && (
            <button
              type="button"
              onClick={() =>
                downloadImportFile(String(detail.rejected_rows_csv), 'rejected_rows.csv')
              }
            >
              Download rejected rows
            </button>
          )}
        </div>
      )}
    </section>
  );
}
