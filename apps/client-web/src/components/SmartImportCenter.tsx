import { useCallback, useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';

type ApiClient = ReturnType<typeof createApiClient>;

const SMART_ENTITIES = [
  'UNIT_OF_MEASURE',
  'CATEGORY',
  'BRAND',
  'TAX_RATE',
  'PRODUCT',
  'CUSTOMER',
  'SUPPLIER',
  'CUSTOMER_ADDRESS',
  'SUPPLIER_PRODUCT',
  'PRICE_BOOK',
  'OPENING_STOCK',
  'OPENING_CUSTOMER_BALANCE',
  'OPENING_SUPPLIER_BALANCE',
  'DISTRIBUTION_MASTER'
] as const;

export function SmartImportCenter({
  tenantId,
  api,
  organizationId,
  branchId,
  warehouseId,
  onMessage,
  onComplete
}: {
  tenantId: string;
  api: ApiClient;
  organizationId: string;
  branchId?: string;
  warehouseId?: string;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
  onComplete?: () => Promise<void>;
}) {
  const [entity, setEntity] = useState<string>('PRODUCT');
  const [sourceFormat, setSourceFormat] = useState<'CSV' | 'XLSX'>('CSV');
  const [duplicatePolicy, setDuplicatePolicy] = useState<'CREATE_ONLY' | 'UPDATE_EXISTING' | 'SKIP_EXISTING'>('CREATE_ONLY');
  const [fileName, setFileName] = useState('');
  const [csvText, setCsvText] = useState('');
  const [xlsxBase64, setXlsxBase64] = useState('');
  const [sheetNames, setSheetNames] = useState<string[]>([]);
  const [selectedSheet, setSelectedSheet] = useState('');
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [suggestions, setSuggestions] = useState<Array<{ sourceHeader: string; targetField: string | null; confidence: number; requiresConfirmation: boolean; reason: string }>>([]);
  const [result, setResult] = useState<Record<string, unknown> | null>(null);
  const [history, setHistory] = useState<Array<Record<string, unknown>>>([]);
  const [busy, setBusy] = useState(false);

  const loadHistory = useCallback(async () => {
    try {
      const list = await api.listM11ImportHistory(tenantId);
      setHistory(list);
    } catch {
      // Ignore if user lacks history access
    }
  }, [api, tenantId]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  async function downloadTemplate(fmt: 'CSV' | 'XLSX', filled: boolean) {
    try {
      const tpl = await api.getM11SmartTemplate(tenantId, entity, fmt, filled);
      const blob =
        fmt === 'XLSX'
          ? new Blob([Uint8Array.from(atob(String(tpl.base64Content)), (c) => c.charCodeAt(0))], {
              type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            })
          : new Blob([String(tpl.content)], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = String(tpl.filename);
      a.click();
      URL.revokeObjectURL(url);
      if (fmt === 'CSV') {
        setSourceFormat('CSV');
        setCsvText(String(tpl.content));
      }
      onMessage(`Downloaded ${tpl.filename}`, 'success');
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Template download failed.', 'error');
    }
  }

  async function handleFileSelect(file: File | null) {
    if (!file) return;
    setFileName(file.name);
    setResult(null);
    const isXlsx = file.name.toLowerCase().endsWith('.xlsx');
    setSourceFormat(isXlsx ? 'XLSX' : 'CSV');
    if (isXlsx) {
      const buf = await file.arrayBuffer();
      const b64 = btoa(String.fromCharCode(...new Uint8Array(buf)));
      setXlsxBase64(b64);
      setCsvText('');
      await previewPayload('XLSX', undefined, b64);
    } else {
      const text = await file.text();
      setCsvText(text);
      setXlsxBase64('');
      await previewPayload('CSV', text, undefined);
    }
  }

  async function previewPayload(fmt: 'CSV' | 'XLSX', text?: string, b64?: string, sheet?: string) {
    setBusy(true);
    try {
      const prev = await api.previewM11SmartImport(tenantId, {
        entity,
        sourceFormat: fmt,
        csvText: text,
        xlsxBase64: b64,
        sheetName: sheet || undefined
      });
      setSheetNames((prev.sheetNames as string[]) ?? []);
      setSelectedSheet(String(prev.selectedSheet ?? ''));
      const sugg = (prev.mappingSuggestions as typeof suggestions) ?? [];
      setSuggestions(sugg);
      const nextMap: Record<string, string> = {};
      for (const s of sugg) {
        if (s.targetField) nextMap[s.sourceHeader] = s.targetField;
      }
      setMapping(nextMap);
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Preview failed.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function runImport(mode: 'VALIDATE' | 'COMMIT') {
    setBusy(true);
    try {
      const res = await api.executeM11SmartImport(tenantId, {
        entity,
        mode,
        sourceFormat,
        fileName: fileName || `import.${sourceFormat.toLowerCase()}`,
        sheetName: selectedSheet || undefined,
        csvText: sourceFormat === 'CSV' ? csvText : undefined,
        xlsxBase64: sourceFormat === 'XLSX' ? xlsxBase64 : undefined,
        duplicatePolicy,
        columnMapping: mapping,
        defaultOrganizationId: organizationId || null,
        defaultBranchId: branchId || null,
        warehouseId: warehouseId || null,
        ...(mode === 'COMMIT' ? { idempotencyKey: `m11_${entity}_${Date.now()}` } : {})
      });
      setResult(res);
      if (mode === 'COMMIT') {
        onMessage(`${entity} import completed (${res.createdCount} created, ${res.updatedCount} updated, ${res.skippedCount} skipped).`, 'success');
        await loadHistory();
        if (onComplete) await onComplete();
      }
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Smart import failed.', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel onboarding-card" style={{ marginTop: '16px' }}>
      <div className="panel-heading">
        <div>
          <p className="eyebrow">M11 · SMART IMPORT CENTER</p>
          <h3>Unified CSV &amp; Excel (.xlsx) Data Import</h3>
        </div>
        <span className="count-badge">14 ENTITIES · MAPPING · HISTORY</span>
      </div>

      <div className="onboarding-import-toolbar" style={{ flexWrap: 'wrap', gap: '8px' }}>
        <label>
          Import Type
          <select value={entity} onChange={(e) => { setEntity(e.target.value); setResult(null); }}>
            {SMART_ENTITIES.map((ent) => <option key={ent} value={ent}>{ent}</option>)}
          </select>
        </label>
        <label>
          Duplicate Policy
          <select value={duplicatePolicy} onChange={(e) => setDuplicatePolicy(e.target.value as typeof duplicatePolicy)}>
            <option value="CREATE_ONLY">Create Only (Reject Duplicates)</option>
            <option value="UPDATE_EXISTING">Update Existing</option>
            <option value="SKIP_EXISTING">Skip Existing</option>
          </select>
        </label>
        <button type="button" onClick={() => void downloadTemplate('CSV', false)}>Blank CSV</button>
        <button type="button" onClick={() => void downloadTemplate('CSV', true)}>Sample CSV</button>
        <button type="button" onClick={() => void downloadTemplate('XLSX', true)}>Sample XLSX</button>
      </div>

      <div style={{ margin: '10px 0' }}>
        <label>
          Upload CSV or Excel (.xlsx) file
          <input type="file" accept=".csv,.xlsx" onChange={(e) => void handleFileSelect(e.target.files?.[0] ?? null)} />
        </label>
        {sheetNames.length > 0 && (
          <label style={{ marginLeft: '12px' }}>
            Worksheet
            <select value={selectedSheet} onChange={(e) => { setSelectedSheet(e.target.value); void previewPayload('XLSX', undefined, xlsxBase64, e.target.value); }}>
              {sheetNames.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
        )}
      </div>

      {suggestions.length > 0 && (
        <div style={{ marginBottom: '10px', fontSize: '12px' }}>
          <strong>Column Mapping Suggestions (confirm before commit):</strong>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '6px' }}>
            {suggestions.map((s) => (
              <span key={s.sourceHeader} style={{ padding: '4px 8px', background: s.requiresConfirmation ? '#fef3c7' : '#e0f2fe', borderRadius: '4px' }}>
                {s.sourceHeader} → {mapping[s.sourceHeader] ?? s.targetField} ({Math.round(s.confidence * 100)}%)
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="actions">
        <button type="button" disabled={busy || (!csvText && !xlsxBase64)} onClick={() => void runImport('VALIDATE')}>
          Validate &amp; Detect Dependencies
        </button>
        <button type="button" className="primary" disabled={busy || (!csvText && !xlsxBase64)} onClick={() => void runImport('COMMIT')}>
          Commit Smart Import
        </button>
      </div>

      {result && (
        <div style={{ marginTop: '10px', fontSize: '13px' }}>
          <strong>Valid: {String(result.validCount)} / {String(result.totalRows)} · Errors: {String(result.errorCount)}</strong>
          {Boolean(result.rejectedRowsCsv) && (
            <button
              type="button"
              style={{ marginLeft: '12px' }}
              onClick={() => {
                const blob = new Blob([String(result.rejectedRowsCsv)], { type: 'text/csv;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `rejected_${entity.toLowerCase()}.csv`;
                a.click();
                URL.revokeObjectURL(url);
              }}
            >
              Download Rejected Rows
            </button>
          )}
        </div>
      )}

      {history.length > 0 && (
        <div style={{ marginTop: '14px' }}>
          <strong>Recent Import History</strong>
          <table className="data-table" style={{ marginTop: '6px' }}>
            <thead>
              <tr><th>Entity</th><th>Format</th><th>Mode</th><th>Status</th><th>Rows</th></tr>
            </thead>
            <tbody>
              {history.slice(0, 5).map((h) => (
                <tr key={String(h.id)}>
                  <td>{String(h.entity_type)}</td>
                  <td>{String(h.source_format)}</td>
                  <td>{String(h.mode)}</td>
                  <td>{String(h.status)}</td>
                  <td>{String(h.valid_count)}/{String(h.total_rows)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
