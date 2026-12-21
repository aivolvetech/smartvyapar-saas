import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type { BranchDto, OrganizationDto, WarehouseDto } from '@sv/shared-types';
import { createImportAttempt, importSnapshot, validateCsvFile } from './import-safety.js';

type ApiClient = ReturnType<typeof createApiClient>;
type ImportEntity = 'PRODUCT' | 'CUSTOMER' | 'SUPPLIER';
type ImportMode = 'VALIDATE' | 'COMMIT';
type ErrorRow = { rowNumber: number; code: string | null; field: string; message: string };
type ReadinessCheck = {
  key: string;
  label: string;
  category: string;
  status: 'COMPLETE' | 'MISSING' | 'OPTIONAL';
  count: number;
  requiredForGoLive: boolean;
  setupRoute: string;
  message: string;
};
type ReadinessReport = {
  tenantId: string;
  organizationId: string | null;
  overallReady: boolean;
  completionPercent: number;
  requiredCompleted: number;
  requiredTotal: number;
  checks: ReadinessCheck[];
  nextActions: string[];
};
type ImportResult = {
  totalRows: number;
  validCount: number;
  errorCount: number;
  errors: ErrorRow[];
  createdIds?: string[];
  transactionId?: string | null;
  transactionNumber?: string | null;
  replayed?: boolean;
};
type FinancialYear = { id: string; organization_id: string; code: string; starts_on: string; ends_on: string; status: string };

const IMPORT_LABELS: Record<ImportEntity, string> = {
  PRODUCT: 'Products',
  CUSTOMER: 'Customers',
  SUPPLIER: 'Suppliers'
};

function newIdempotencyKey(prefix: string) {
  const suffix = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
  return `m10_9_${prefix}_${suffix}`;
}

function statusLabel(status: ReadinessCheck['status']) {
  if (status === 'COMPLETE') return 'Complete';
  if (status === 'OPTIONAL') return 'Optional';
  return 'Action needed';
}

export function OnboardingReadinessPanel({
  tenantId,
  api,
  onMessage,
  onOpenSetupSection,
  onOpenRoute
}: {
  tenantId: string;
  api: ApiClient;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
  onOpenSetupSection: (section: 'company' | 'users') => void;
  onOpenRoute: (route: string) => void;
}) {
  const [organizations, setOrganizations] = useState<OrganizationDto[]>([]);
  const [branches, setBranches] = useState<BranchDto[]>([]);
  const [warehouses, setWarehouses] = useState<WarehouseDto[]>([]);
  const [financialYears, setFinancialYears] = useState<FinancialYear[]>([]);
  const [organizationId, setOrganizationId] = useState('');
  const [branchId, setBranchId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [financialYearId, setFinancialYearId] = useState('');
  const [report, setReport] = useState<ReadinessReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [bootstrapResult, setBootstrapResult] = useState<Record<string, unknown> | null>(null);
  const [seedTaxRates, setSeedTaxRates] = useState(true);
  const [seedPriceBook, setSeedPriceBook] = useState(true);
  const [initializeAccounting, setInitializeAccounting] = useState(true);
  const [importEntity, setImportEntity] = useState<ImportEntity>('PRODUCT');
  const [csvText, setCsvText] = useState('');
  const [templateName, setTemplateName] = useState('');
  const [validatedCsv, setValidatedCsv] = useState<string | null>(null);
  const [masterResult, setMasterResult] = useState<ImportResult | null>(null);
  const [openingCsv, setOpeningCsv] = useState('');
  const [openingTemplateName, setOpeningTemplateName] = useState('');
  const [validatedOpeningCsv, setValidatedOpeningCsv] = useState<string | null>(null);
  const [openingResult, setOpeningResult] = useState<ImportResult | null>(null);
  const [effectiveDate, setEffectiveDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [openingReason, setOpeningReason] = useState('Go-live opening balance');
  const submitting = useRef(false);
  const readinessVersion = useRef(0);
  const masterAttempt = useRef(createImportAttempt(() => newIdempotencyKey('master')));
  const openingAttempt = useRef(createImportAttempt(() => newIdempotencyKey('opening_stock')));
  const bootstrapAttempt = useRef(createImportAttempt(() => newIdempotencyKey('bootstrap')));

  const loadContext = useCallback(async () => {
    const [orgs, branchList, warehouseList, fyList] = await Promise.all([
      api.listOrganizations(tenantId),
      api.listBranches(tenantId),
      api.listWarehouses(tenantId),
      api.listFinancialYears(tenantId).catch(() => [])
    ]);
    setOrganizations(orgs);
    setBranches(branchList);
    setWarehouses(warehouseList);
    setFinancialYears(fyList);
    setOrganizationId((current) => orgs.some((org) => org.id === current) ? current : orgs[0]?.id ?? '');
  }, [api, tenantId]);

  const loadReadiness = useCallback(async () => {
    const version = ++readinessVersion.current;
    setLoading(true);
    setReport(null);
    try {
      const next = await api.getOnboardingReadiness(tenantId, organizationId || undefined);
      if (version === readinessVersion.current) setReport(next as ReadinessReport);
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to load go-live readiness.', 'error');
    } finally {
      if (version === readinessVersion.current) setLoading(false);
    }
  }, [api, tenantId, organizationId, onMessage]);

  useEffect(() => {
    void loadContext().catch((err: unknown) =>
      onMessage(err instanceof Error ? err.message : 'Unable to load setup context.', 'error')
    );
  }, [loadContext, onMessage]);

  useEffect(() => {
    void loadReadiness();
  }, [loadReadiness]);

  const visibleBranches = useMemo(
    () => branches.filter((branch) => !organizationId || branch.organization_id === organizationId),
    [branches, organizationId]
  );
  const visibleWarehouses = warehouses.filter((warehouse) => warehouse.organization_id === organizationId);
  const visibleYears = financialYears.filter((year) => year.organization_id === organizationId);
  useEffect(() => {
    setBootstrapResult(null); setMasterResult(null); setValidatedCsv(null); setOpeningResult(null); setValidatedOpeningCsv(null);
    setBranchId((current) => branches.some((branch) => branch.id === current && branch.organization_id === organizationId) ? current : '');
    setWarehouseId((current) => warehouses.some((warehouse) => warehouse.id === current && warehouse.organization_id === organizationId) ? current : '');
    setFinancialYearId((current) => financialYears.some((year) => year.id === current && year.organization_id === organizationId) ? current : '');
  }, [organizationId, branches, warehouses, financialYears]);
  const selectedWarehouse = warehouses.find((warehouse) => warehouse.id === warehouseId);
  const masterPayload = { entity: importEntity, csvText, defaultOrganizationId: organizationId || null, defaultBranchId: branchId || null };
  const openingPayload = { csvText: openingCsv, warehouseId, effectiveDate, organizationId: organizationId || null, branchId: selectedWarehouse?.branch_id ?? null, financialYearId: financialYearId || null, reason: openingReason };
  const masterSnapshot = importSnapshot({ tenantId, ...masterPayload });
  const openingSnapshot = importSnapshot({ tenantId, ...openingPayload });
  const masterValidated = validatedCsv === masterSnapshot && masterResult?.errorCount === 0;
  const openingValidated = validatedOpeningCsv === openingSnapshot && openingResult?.errorCount === 0;

  async function selectCsv(file: File | undefined, opening: boolean) {
    if (!file) return;
    const error = validateCsvFile(file);
    if (error) { onMessage(error, 'error'); return; }
    try {
      const text = await file.text();
      if (opening) { setOpeningCsv(text); setOpeningTemplateName(file.name); setValidatedOpeningCsv(null); setOpeningResult(null); }
      else { setCsvText(text); setTemplateName(file.name); setValidatedCsv(null); setMasterResult(null); }
    } catch { onMessage('The CSV could not be read. Choose the file again.', 'error'); }
  }

  async function runBootstrap() {
    if (submitting.current) return;
    if (!organizationId) {
      onMessage('Choose an organization before running operational bootstrap.', 'error');
      return;
    }
    const payload = { organizationId, seedUoms: true, seedStandardObjects: true, seedDefaultTaxRates: seedTaxRates, seedDefaultPriceBook: seedPriceBook, initializeAccounting };
    const identity = { tenantId, ...payload };
    if (!window.confirm('Initialize the selected defaults for this organization? Existing setup is preserved.')) return;
    submitting.current = true;
    setBusy(true);
    try {
      const result = await api.bootstrapOnboarding(tenantId, {
        ...payload,
        idempotencyKey: bootstrapAttempt.current.keyFor(identity)
      });
      setBootstrapResult(result.results);
      bootstrapAttempt.current.reset();
      onMessage(result.replayed ? 'Bootstrap replayed safely; no duplicate setup was created.' : 'Operational bootstrap completed.', 'success');
      await loadReadiness();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Operational bootstrap failed.', 'error');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  async function loadTemplate(entity: ImportEntity | 'OPENING_STOCK', download = false) {
    try {
      const template = await api.getOnboardingImportTemplate(tenantId, entity);
      if (download) {
        const blob = new Blob([template.content], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = template.filename;
        anchor.click();
        URL.revokeObjectURL(url);
        onMessage(`${template.filename} downloaded.`, 'success');
        return;
      }
      if (entity === 'OPENING_STOCK') {
        setOpeningTemplateName(template.filename);
        setOpeningCsv(template.content);
        setValidatedOpeningCsv(null);
        setOpeningResult(null);
      } else {
        setTemplateName(template.filename);
        setCsvText(template.content);
        setValidatedCsv(null);
        setMasterResult(null);
      }
      onMessage(`${template.filename} ${download ? 'downloaded and ' : ''}loaded. Review the sample row and replace it with your data.`, 'success');
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to download the server template.', 'error');
    }
  }

  async function validateMasterData(mode: ImportMode) {
    if (submitting.current) return;
    if (!csvText.trim()) {
      onMessage('Paste CSV data or load the server template first.', 'error');
      return;
    }
    if (mode === 'COMMIT' && (!masterValidated || masterAttempt.current.isComplete({ tenantId, ...masterPayload }))) {
      onMessage('Validate this CSV and its destination before committing. A completed import cannot be submitted again.', 'error');
      return;
    }
    if (mode === 'COMMIT' && !window.confirm(`Import ${masterResult?.validCount ?? 0} ${IMPORT_LABELS[importEntity].toLowerCase()} into the selected organization and branch?`)) return;
    submitting.current = true;
    setBusy(true);
    try {
      const result = await api.importOnboardingMasterData(tenantId, {
        ...masterPayload,
        mode,
        ...(mode === 'COMMIT' ? { idempotencyKey: masterAttempt.current.keyFor({ tenantId, ...masterPayload }) } : {})
      });
      const normalized = result as ImportResult;
      setMasterResult(normalized);
      if (mode === 'VALIDATE') setValidatedCsv(masterSnapshot);
      if (normalized.errorCount) { onMessage('Correct the row errors, then validate again.', 'error'); return; }
      if (mode === 'COMMIT') {
        masterAttempt.current.complete({ tenantId, ...masterPayload });
        setValidatedCsv(null);
        onMessage(normalized.replayed ? 'Import replayed safely; no duplicate records were created.' : `${IMPORT_LABELS[importEntity]} imported successfully.`, 'success');
        await loadReadiness();
      }
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Master data import failed.', 'error');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  async function validateOpeningStock(mode: ImportMode) {
    if (submitting.current) return;
    if (!openingCsv.trim() || !selectedWarehouse || selectedWarehouse.organization_id !== organizationId) {
      onMessage('Choose a warehouse and provide opening-stock CSV data.', 'error');
      return;
    }
    if (mode === 'COMMIT' && (!openingValidated || openingAttempt.current.isComplete({ tenantId, ...openingPayload }))) {
      onMessage('Validate opening stock with the current warehouse, date and financial year before posting. Completed imports cannot be resubmitted.', 'error');
      return;
    }
    if (mode === 'COMMIT' && !window.confirm(`Post ${openingResult?.validCount ?? 0} opening-stock row(s) to ${selectedWarehouse.name} on ${effectiveDate}? This creates an inventory ledger transaction.`)) return;
    submitting.current = true;
    setBusy(true);
    try {
      const result = await api.importOnboardingOpeningStock(tenantId, {
        ...openingPayload,
        mode,
        ...(mode === 'COMMIT' ? { idempotencyKey: openingAttempt.current.keyFor({ tenantId, ...openingPayload }) } : {})
      });
      const normalized = result as ImportResult;
      setOpeningResult(normalized);
      if (mode === 'VALIDATE') setValidatedOpeningCsv(openingSnapshot);
      if (normalized.errorCount) { onMessage('Correct the opening-stock errors, then validate again.', 'error'); return; }
      if (mode === 'COMMIT') {
        openingAttempt.current.complete({ tenantId, ...openingPayload });
        setValidatedOpeningCsv(null);
        onMessage(normalized.replayed ? 'Opening stock import replayed safely.' : `Opening stock posted as ${normalized.transactionNumber ?? 'a new inventory transaction'}.`, 'success');
        await loadReadiness();
      }
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Opening stock import failed.', 'error');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  function actionFor(check: ReadinessCheck) {
    if (check.setupRoute === 'setup-company' || check.setupRoute === 'setup-organization') {
      onOpenSetupSection('company');
      return;
    }
    if (check.setupRoute === 'setup-users') {
      onOpenSetupSection('users');
      return;
    }
    const routeMap: Record<string, string> = {
      products: 'products',
      customers: 'customers',
      suppliers: 'suppliers',
      'price-books': 'price-lists',
      inventory: 'stock-overview',
      'inventory-locations': 'warehouse-management',
      accounting: 'accounting-dashboard'
    };
    const route = routeMap[check.setupRoute];
    if (route) onOpenRoute(route);
  }

  return (
    <div className="onboarding-panel" aria-busy={busy}>
      <fieldset className="onboarding-controls" disabled={busy}>
      <section className="onboarding-hero panel">
        <div>
          <p className="eyebrow">BUSINESS SETUP</p>
          <h2>Get your workspace ready to go live</h2>
          <p className="rdms-muted">Set up your company, bring in master data and post opening stock. Start with the required checks below.</p>
        </div>
        <div className="onboarding-context">
          <label>
            Organization
            <select aria-label="Organization" value={organizationId} onChange={(event) => setOrganizationId(event.target.value)}>
              <option value="">All authorized organizations</option>
              {organizations.map((org) => <option key={org.id} value={org.id}>{org.code} · {org.name}</option>)}
            </select>
          </label>
          <button type="button" onClick={() => void loadReadiness()} disabled={loading}>Refresh readiness</button>
        </div>
      </section>

      <section className="onboarding-readiness panel" aria-live="polite">
        {loading && <p className="rdms-muted">Checking live setup state…</p>}
        {!loading && report && (
          <>
            <div className="onboarding-progress-heading">
              <div>
                <h3>{report.overallReady ? 'Ready for go-live' : 'Setup in progress'}</h3>
                <p className="rdms-muted">{report.requiredCompleted} of {report.requiredTotal} required checks complete · {report.completionPercent}%</p>
              </div>
              <strong className={`onboarding-percent ${report.overallReady ? 'complete' : ''}`}>{report.completionPercent}%</strong>
            </div>
            <div className="onboarding-progress-track"><span style={{ width: `${report.completionPercent}%` }} /></div>
            <div className="onboarding-checks">
              {report.checks.map((check) => (
                <article key={check.key} className={`onboarding-check ${check.status.toLowerCase()}`}>
                  <div className="onboarding-check-icon" aria-hidden="true">{check.status === 'COMPLETE' ? '✓' : check.status === 'OPTIONAL' ? '○' : '!'}</div>
                  <div className="onboarding-check-copy">
                    <div className="onboarding-check-title"><strong>{check.label}</strong><span className={`status-pill ${check.status.toLowerCase()}`}>{statusLabel(check.status)}</span></div>
                    <p>{check.message}</p>
                  </div>
                  {check.status !== 'COMPLETE' && <button type="button" onClick={() => actionFor(check)}>Open</button>}
                </article>
              ))}
            </div>
          </>
        )}
      </section>

      <section className="onboarding-grid">
        <article className="panel onboarding-card">
          <div className="panel-heading"><div><p className="eyebrow">STEP 1</p><h3>Initialize operational defaults</h3></div><span className="count-badge">SAFE RETRY</span></div>
          <p className="rdms-muted">Seed reusable UOMs, standard objects, GST rates and a price book. Accounting initialization runs only when an open financial year exists.</p>
          <div className="onboarding-options">
            <label><input type="checkbox" checked={seedTaxRates} onChange={(event) => setSeedTaxRates(event.target.checked)} /> Seed default GST tax rates</label>
            <label><input type="checkbox" checked={seedPriceBook} onChange={(event) => setSeedPriceBook(event.target.checked)} /> Seed default price book</label>
            <label><input type="checkbox" checked={initializeAccounting} onChange={(event) => setInitializeAccounting(event.target.checked)} /> Initialize accounting when eligible</label>
          </div>
          <button className="primary" type="button" disabled={busy || !organizationId} onClick={() => void runBootstrap()}>Run operational bootstrap</button>
          {bootstrapResult && <BootstrapSummary result={bootstrapResult} />}
        </article>

        <article className="panel onboarding-card">
          <div className="panel-heading"><div><p className="eyebrow">STEP 2</p><h3>Guided setup</h3></div><span className="count-badge">LIVE SCREENS</span></div>
          <p className="rdms-muted">Use the existing secured setup screens for company identity, structure, users and accounting. Changes automatically appear in the readiness checks after refresh.</p>
          <div className="onboarding-quick-links">
            <button type="button" onClick={() => onOpenSetupSection('company')}><strong>Company & structure</strong><small>GSTIN, organizations, branches, warehouses, FY and numbering</small></button>
            <button type="button" onClick={() => onOpenSetupSection('users')}><strong>Users & roles</strong><small>Invite users and review access before go-live</small></button>
            <button type="button" onClick={() => onOpenRoute('accounting-dashboard')}><strong>Accounting</strong><small>Open the existing accounting workspace</small></button>
          </div>
        </article>
      </section>

      <section className="panel onboarding-card">
        <div className="panel-heading"><div><p className="eyebrow">STEP 3</p><h3>Import products, customers or suppliers</h3></div><span className="count-badge">2 MB · 500 ROWS</span></div>
        <p className="rdms-muted">Templates and validation come from the server. Validate first; commit is atomic and requires an idempotency key.</p>
        <div className="onboarding-import-toolbar">
          <label>Entity<select value={importEntity} onChange={(event) => { setImportEntity(event.target.value as ImportEntity); setCsvText(''); setValidatedCsv(null); setMasterResult(null); }}><option value="PRODUCT">Products</option><option value="CUSTOMER">Customers</option><option value="SUPPLIER">Suppliers</option></select></label>
          <label>Branch<select aria-label="Branch" value={branchId} onChange={(event) => setBranchId(event.target.value)}><option value="">Organization-wide (no default branch)</option>{visibleBranches.map((branch) => <option key={branch.id} value={branch.id}>{branch.code} · {branch.name}</option>)}</select></label>
          <label>Choose CSV file<input type="file" accept=".csv,text/csv" onChange={(event) => { void selectCsv(event.target.files?.[0], false); event.target.value = ''; }} /></label>
          <button type="button" onClick={() => void loadTemplate(importEntity)}>Load server template</button>
          <button type="button" onClick={() => void loadTemplate(importEntity, true)}>Download template</button>
          {templateName && <span className="rdms-muted">{templateName}</span>}
        </div>
        <label>CSV data<textarea rows={7} value={csvText} onChange={(event) => { setCsvText(event.target.value); setValidatedCsv(null); setMasterResult(null); }} placeholder="Paste CSV exported from your master data system" /></label>
        <div className="actions"><button type="button" disabled={busy || !csvText.trim() || !organizationId} onClick={() => void validateMasterData('VALIDATE')}>Validate & preview</button><button type="button" className="primary" disabled={busy || !masterValidated} onClick={() => void validateMasterData('COMMIT')}>Commit import</button></div>
        {validatedCsv && validatedCsv !== masterSnapshot && <p role="status" className="field-hint">Import data or destination changed. Validate again before committing.</p>}
        {masterResult && (!validatedCsv || validatedCsv === masterSnapshot) && <ImportSummary result={masterResult} />}
      </section>

      <section className="panel onboarding-card">
        <div className="panel-heading"><div><p className="eyebrow">STEP 4</p><h3>Post opening stock</h3></div><span className="count-badge">INVENTORY LEDGER</span></div>
        <p className="rdms-muted">Opening stock is posted through the authoritative inventory transaction service. The preview never changes balances.</p>
        <p className="field-hint">Keep this page open while posting. If the response is lost, retry here. After reloading, check the stock ledger before starting another import.</p>
        <div className="onboarding-import-toolbar">
          <label>Warehouse<select aria-label="Warehouse" value={warehouseId} onChange={(event) => setWarehouseId(event.target.value)}><option value="">Choose warehouse</option>{visibleWarehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.code} · {warehouse.name}</option>)}</select></label>
          <label>Effective date<input type="date" value={effectiveDate} onChange={(event) => setEffectiveDate(event.target.value)} /></label>
          <label>Financial year<select aria-label="Financial year" value={financialYearId} onChange={(event) => setFinancialYearId(event.target.value)}><option value="">Use server default</option>{visibleYears.map((fy) => <option key={fy.id} value={fy.id}>{fy.code} · {fy.status}</option>)}</select></label>
          <button type="button" onClick={() => void loadTemplate('OPENING_STOCK')}>Load server template</button>
          <button type="button" onClick={() => void loadTemplate('OPENING_STOCK', true)}>Download template</button>
          {openingTemplateName && <span className="rdms-muted">{openingTemplateName}</span>}
        </div>
        {selectedWarehouse && <p className="field-hint">Authorized warehouse: {selectedWarehouse.name} · {selectedWarehouse.code}</p>}
        <label>Choose opening-stock CSV<input type="file" accept=".csv,text/csv" onChange={(event) => { void selectCsv(event.target.files?.[0], true); event.target.value = ''; }} /></label>
        <label>Reason<input value={openingReason} onChange={(event) => setOpeningReason(event.target.value)} maxLength={240} /></label>
        <label>Opening-stock CSV<textarea rows={7} value={openingCsv} onChange={(event) => { setOpeningCsv(event.target.value); setValidatedOpeningCsv(null); setOpeningResult(null); }} placeholder="product_code,location_code,uom_code,quantity,unit_cost,…" /></label>
        <div className="actions"><button type="button" disabled={busy || !openingCsv.trim() || !warehouseId} onClick={() => void validateOpeningStock('VALIDATE')}>Validate & preview</button><button type="button" className="primary" disabled={busy || !openingValidated} onClick={() => void validateOpeningStock('COMMIT')}>Post opening stock</button></div>
        {validatedOpeningCsv && validatedOpeningCsv !== openingSnapshot && <p role="status" className="field-hint">Stock data or posting context changed. Validate again before posting.</p>}
        {openingResult && (!validatedOpeningCsv || validatedOpeningCsv === openingSnapshot) && <ImportSummary result={openingResult} opening />}
      </section>
      </fieldset>
    </div>
  );
}

function BootstrapSummary({ result }: { result: Record<string, unknown> }) {
  const labels: Record<string, string> = { standardObjects: 'Business records', unitsOfMeasure: 'Units of measure', taxRates: 'GST tax rates', priceBook: 'Default price book', accounting: 'Accounting setup' };
  return <dl className="bootstrap-summary" aria-label="Operational setup results">{Object.entries(result).filter(([key]) => key in labels).map(([key, value]) => {
    const detail = value && typeof value === 'object' ? value as Record<string, unknown> : {};
    const text = key === 'accounting' ? detail.initialized === true ? 'Accounting book ready' : 'Skipped — create an open financial year, then run setup again.' : key === 'unitsOfMeasure' ? `${detail.count ?? '—'} units available` : key === 'taxRates' ? `${detail.created ?? '—'} created · ${detail.existing ?? '—'} existing` : key === 'priceBook' ? detail.created === true ? 'Default price book created' : 'No new price book needed' : detail.seeded === true ? 'Ready' : 'Check readiness';
    return <div key={key}><dt>{labels[key]}</dt><dd>{text}</dd></div>;
  })}</dl>;
}

function ImportSummary({ result, opening = false }: { result: ImportResult; opening?: boolean }) {
  return (
    <div className={`onboarding-import-summary ${result.errorCount ? 'has-errors' : 'valid'}`}>
      <strong>{result.errorCount ? `${result.errorCount} row error(s) need attention` : `${result.validCount} row(s) validated`}</strong>
      <span>{result.totalRows} total · {result.validCount} valid{result.replayed ? ' · replayed safely' : ''}</span>
      {opening && result.transactionNumber && <span>Transaction: {result.transactionNumber}</span>}
      {result.errors.length > 0 && <div className="onboarding-errors"><div className="data-panel"><table className="data-table"><thead><tr><th>Row</th><th>Field</th><th>Code</th><th>Message</th></tr></thead><tbody>{result.errors.map((error) => <tr key={`${error.rowNumber}-${error.field}`}><td>{error.rowNumber}</td><td>{error.field}</td><td>{error.code ?? '—'}</td><td>{error.message}</td></tr>)}</tbody></table></div></div>}
    </div>
  );
}
