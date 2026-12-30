import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type { BranchDto, OrganizationDto, WarehouseDto } from '@sv/shared-types';
import { GettingStartedWizard } from './GettingStartedWizard.js';
import { SmartImportCenter } from '../components/SmartImportCenter.js';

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
type FinancialYear = {
  id: string;
  code: string;
  starts_on: string;
  ends_on: string;
  status: string;
};

const IMPORT_LABELS: Record<ImportEntity, string> = {
  PRODUCT: 'Products',
  CUSTOMER: 'Customers',
  SUPPLIER: 'Suppliers'
};

function newIdempotencyKey(prefix: string) {
  const suffix =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random()}`;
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
  onOpenRoute,
  onDirtyChange
}: {
  tenantId: string;
  api: ApiClient;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
  onOpenSetupSection: (section: 'company' | 'users') => void;
  onOpenRoute: (route: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [organizations, setOrganizations] = useState<OrganizationDto[]>([]);
  const [branches, setBranches] = useState<BranchDto[]>([]);
  const [warehouses, setWarehouses] = useState<WarehouseDto[]>([]);
  const [financialYears, setFinancialYears] = useState<FinancialYear[]>([]);
  const [organizationId, setOrganizationId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [branchId, setBranchId] = useState('');
  const [financialYearId, setFinancialYearId] = useState('');
  const [report, setReport] = useState<ReadinessReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [smartDirty, setSmartDirty] = useState(false);
  const [smartPending, setSmartPending] = useState(false);
  const legacyLock = useRef(false);
  const [wizardRevision, setWizardRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [bootstrapResult, setBootstrapResult] = useState<Record<string, unknown> | null>(null);
  const [seedTaxRates, setSeedTaxRates] = useState(true);
  const [seedPriceBook, setSeedPriceBook] = useState(true);
  const [initializeAccounting, setInitializeAccounting] = useState(true);
  const [importEntity, setImportEntity] = useState<ImportEntity>('PRODUCT');
  const [csvText, setCsvText] = useState('');
  const [validatedCsv, setValidatedCsv] = useState<string | null>(null);
  const [masterResult, setMasterResult] = useState<ImportResult | null>(null);
  const [openingCsv, setOpeningCsv] = useState('');
  const [validatedOpeningCsv, setValidatedOpeningCsv] = useState<string | null>(null);
  const [openingResult, setOpeningResult] = useState<ImportResult | null>(null);
  const [effectiveDate, setEffectiveDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [openingReason, setOpeningReason] = useState('Go-live opening balance');

  const dirty = smartDirty || Boolean(csvText.trim() || openingCsv.trim());
  const dirtyCallback = useRef(onDirtyChange);
  dirtyCallback.current = onDirtyChange;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => dirtyCallback.current?.(false), []);
  useEffect(() => {
    if (!dirty) return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);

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
    if (!organizationId && orgs[0]) setOrganizationId(orgs[0].id);

    if (!financialYearId && fyList[0]) setFinancialYearId(fyList[0].id);
  }, [api, tenantId, organizationId, financialYearId]);

  const loadReadiness = useCallback(async () => {
    setLoading(true);
    try {
      const next = await api.getOnboardingReadiness(tenantId, organizationId || undefined);
      setReport(next as ReadinessReport);
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to load go-live readiness.', 'error');
    } finally {
      setLoading(false);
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
  const scopedWarehouses = warehouses.filter(
    (warehouse) => warehouse.organization_id === organizationId && warehouse.branch_id === branchId
  );
  const selectedWarehouse = warehouses.find((warehouse) => warehouse.id === warehouseId);

  async function runBootstrap() {
    if (smartPending || legacyLock.current) return;
    if (!organizationId) {
      onMessage('Choose an organization before running operational bootstrap.', 'error');
      return;
    }
    legacyLock.current = true;
    setBusy(true);
    try {
      const result = await api.bootstrapOnboarding(tenantId, {
        organizationId,
        seedUoms: true,
        seedStandardObjects: true,
        seedDefaultTaxRates: seedTaxRates,
        seedDefaultPriceBook: seedPriceBook,
        initializeAccounting,
        idempotencyKey: newIdempotencyKey('bootstrap')
      });
      setBootstrapResult(result.results);
      onMessage(
        result.replayed
          ? 'Bootstrap replayed safely; no duplicate setup was created.'
          : 'Operational bootstrap completed.',
        'success'
      );
      await loadReadiness();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Operational bootstrap failed.', 'error');
    } finally {
      legacyLock.current = false;
      setBusy(false);
    }
  }

  async function loadTemplate(entity: ImportEntity | 'OPENING_STOCK') {
    try {
      const template = await api.getOnboardingImportTemplate(tenantId, entity);
      {
        const blob = new Blob([template.content], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = template.filename;
        anchor.click();
        URL.revokeObjectURL(url);
      }
      onMessage(
        `${template.filename} downloaded. Replace sample rows before importing.`,
        'success'
      );
    } catch (err: unknown) {
      onMessage(
        err instanceof Error ? err.message : 'Unable to download the server template.',
        'error'
      );
    }
  }

  const masterFingerprint = JSON.stringify([
    tenantId,
    importEntity,
    csvText,
    organizationId,
    branchId
  ]);
  const openingFingerprint = JSON.stringify([
    tenantId,
    openingCsv,
    organizationId,
    branchId,
    warehouseId,
    effectiveDate,
    financialYearId,
    openingReason
  ]);
  const legacyKeys = useRef<Record<string, string>>({});
  function legacyKey(payload: string) {
    return (legacyKeys.current[payload] ??= newIdempotencyKey('confirmed'));
  }

  async function validateMasterData(mode: ImportMode) {
    if (!csvText.trim()) {
      onMessage('Paste CSV data or load the server template first.', 'error');
      return;
    }
    if (mode === 'COMMIT' && validatedCsv !== masterFingerprint) {
      onMessage('Validate the current CSV before committing it.', 'error');
      return;
    }
    if (busy || smartPending || legacyLock.current) return;
    if (
      mode === 'COMMIT' &&
      !window.confirm('Confirm importing the reviewed business data into the selected scope?')
    )
      return;
    legacyLock.current = true;
    setBusy(true);
    try {
      const result = await api.importOnboardingMasterData(tenantId, {
        entity: importEntity,
        mode,
        csvText,
        defaultOrganizationId: organizationId || null,
        defaultBranchId: branchId || null,
        ...(mode === 'COMMIT' ? { idempotencyKey: legacyKey(masterFingerprint) } : {})
      });
      const normalized = result as ImportResult;
      if (mode === 'COMMIT' && normalized.errorCount > 0)
        throw new Error('Import aborted. Correct the row errors and validate again.');
      setMasterResult(normalized);
      if (mode === 'VALIDATE')
        setValidatedCsv(
          normalized.errorCount === 0 && normalized.errors.length === 0 ? masterFingerprint : null
        );
      if (mode === 'COMMIT') {
        setValidatedCsv(null);
        setCsvText('');
        onMessage(
          normalized.replayed
            ? 'Import replayed safely; no duplicate records were created.'
            : `${IMPORT_LABELS[importEntity]} imported successfully.`,
          'success'
        );
        await loadReadiness();
      }
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Master data import failed.', 'error');
    } finally {
      legacyLock.current = false;
      setBusy(false);
    }
  }

  async function validateOpeningStock(mode: ImportMode) {
    if (!openingCsv.trim() || !warehouseId) {
      onMessage('Choose a warehouse and provide opening-stock CSV data.', 'error');
      return;
    }
    if (mode === 'COMMIT' && validatedOpeningCsv !== openingFingerprint) {
      onMessage('Validate the current opening-stock CSV before committing it.', 'error');
      return;
    }
    if (busy || smartPending || legacyLock.current) return;
    if (
      mode === 'COMMIT' &&
      !window.confirm(
        'Post this opening stock to the inventory ledger? Confirm the warehouse, effective date, quantities and costs before posting.'
      )
    )
      return;
    legacyLock.current = true;
    setBusy(true);
    try {
      const result = await api.importOnboardingOpeningStock(tenantId, {
        mode,
        csvText: openingCsv,
        warehouseId,
        effectiveDate,
        organizationId: organizationId || null,
        branchId: branchId || null,
        financialYearId: financialYearId || null,
        reason: openingReason,
        ...(mode === 'COMMIT' ? { idempotencyKey: legacyKey(openingFingerprint) } : {})
      });
      const normalized = result as ImportResult;
      if (mode === 'COMMIT' && normalized.errorCount > 0)
        throw new Error('Import aborted. Correct the row errors and validate again.');
      setOpeningResult(normalized);
      if (mode === 'VALIDATE')
        setValidatedOpeningCsv(
          normalized.errorCount === 0 && normalized.errors.length === 0 ? openingFingerprint : null
        );
      if (mode === 'COMMIT') {
        setValidatedOpeningCsv(null);
        setOpeningCsv('');
        onMessage(
          normalized.replayed
            ? 'Opening stock import replayed safely.'
            : `Opening stock posted as ${normalized.transactionNumber ?? 'a new inventory transaction'}.`,
          'success'
        );
        await loadReadiness();
      }
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Opening stock import failed.', 'error');
    } finally {
      legacyLock.current = false;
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

  const errors = masterResult?.errors ?? [];
  const openingErrors = openingResult?.errors ?? [];

  return (
    <div className="onboarding-panel">
      <section className="onboarding-hero panel">
        <div>
          <p className="eyebrow">M10.9 · BUSINESS READINESS</p>
          <h2>Get your workspace ready to go live</h2>
          <p className="rdms-muted">
            Complete the required setup once, then use the guided imports to bring in your opening
            masters and stock. Every write is authorized by the backend and safe to retry.
          </p>
        </div>
        <div className="onboarding-context">
          <label>
            Organization
            <select
              disabled={busy || smartPending}
              value={organizationId}
              onChange={(event) => {
                setOrganizationId(event.target.value);
                setBranchId('');
                setWarehouseId('');
                setValidatedCsv(null);
                setValidatedOpeningCsv(null);
              }}
            >
              <option value="">All authorized organizations</option>
              {organizations.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.code} · {org.name}
                </option>
              ))}
            </select>
          </label>
          <button type="button" onClick={() => void loadReadiness()} disabled={loading}>
            Refresh readiness
          </button>
        </div>
      </section>

      <GettingStartedWizard
        key={wizardRevision}
        api={api}
        tenantId={tenantId}
        organizationId={organizationId}
        onNavigate={(target) => {
          if (target === 'setup-company' || target === 'setup-organization')
            onOpenSetupSection('company');
          else if (target === 'setup-users') onOpenSetupSection('users');
          else onOpenRoute(target);
        }}
      />
      <section className="onboarding-readiness panel" aria-live="polite">
        {loading && <p className="rdms-muted">Checking live setup state…</p>}
        {!loading && report && (
          <>
            <div className="onboarding-progress-heading">
              <div>
                <h3>{report.overallReady ? 'Ready for go-live' : 'Setup in progress'}</h3>
                <p className="rdms-muted">
                  {report.requiredCompleted} of {report.requiredTotal} required checks complete ·{' '}
                  {report.completionPercent}%
                </p>
              </div>
              <strong className={`onboarding-percent ${report.overallReady ? 'complete' : ''}`}>
                {report.completionPercent}%
              </strong>
            </div>
            <div className="onboarding-progress-track">
              <span style={{ width: `${report.completionPercent}%` }} />
            </div>
            <div className="onboarding-checks">
              {report.checks.map((check) => (
                <article
                  key={check.key}
                  className={`onboarding-check ${check.status.toLowerCase()}`}
                >
                  <div className="onboarding-check-icon" aria-hidden="true">
                    {check.status === 'COMPLETE' ? '✓' : check.status === 'OPTIONAL' ? '○' : '!'}
                  </div>
                  <div className="onboarding-check-copy">
                    <div className="onboarding-check-title">
                      <strong>{check.label}</strong>
                      <span className={`status-pill ${check.status.toLowerCase()}`}>
                        {statusLabel(check.status)}
                      </span>
                    </div>
                    <p>{check.message}</p>
                  </div>
                  {check.status !== 'COMPLETE' && (
                    <button type="button" onClick={() => actionFor(check)}>
                      Open
                    </button>
                  )}
                </article>
              ))}
            </div>
          </>
        )}
      </section>

      <section className="onboarding-grid">
        <article className="panel onboarding-card">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">STEP 1</p>
              <h3>Initialize operational defaults</h3>
            </div>
            <span className="count-badge">SAFE RETRY</span>
          </div>
          <p className="rdms-muted">
            Seed reusable UOMs, standard objects, GST rates and a price book. Accounting
            initialization runs only when an open financial year exists.
          </p>
          <div className="onboarding-options">
            <label>
              <input
                type="checkbox"
                checked={seedTaxRates}
                onChange={(event) => setSeedTaxRates(event.target.checked)}
              />{' '}
              Seed default GST tax rates
            </label>
            <label>
              <input
                type="checkbox"
                checked={seedPriceBook}
                onChange={(event) => setSeedPriceBook(event.target.checked)}
              />{' '}
              Seed default price book
            </label>
            <label>
              <input
                type="checkbox"
                checked={initializeAccounting}
                onChange={(event) => setInitializeAccounting(event.target.checked)}
              />{' '}
              Initialize accounting when eligible
            </label>
          </div>
          <button
            className="primary"
            type="button"
            disabled={busy || !organizationId}
            onClick={() => void runBootstrap()}
          >
            Run operational bootstrap
          </button>
          {bootstrapResult && (
            <pre className="onboarding-result">{JSON.stringify(bootstrapResult, null, 2)}</pre>
          )}
        </article>

        <article className="panel onboarding-card">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">STEP 2</p>
              <h3>Guided setup</h3>
            </div>
            <span className="count-badge">LIVE SCREENS</span>
          </div>
          <p className="rdms-muted">
            Use the existing secured setup screens for company identity, structure, users and
            accounting. Changes automatically appear in the readiness checks after refresh.
          </p>
          <div className="onboarding-quick-links">
            <button type="button" onClick={() => onOpenSetupSection('company')}>
              <strong>Company & structure</strong>
              <small>GSTIN, organizations, branches, warehouses, FY and numbering</small>
            </button>
            <button type="button" onClick={() => onOpenSetupSection('users')}>
              <strong>Users & roles</strong>
              <small>Invite users and review access before go-live</small>
            </button>
            <button type="button" onClick={() => onOpenRoute('accounting-dashboard')}>
              <strong>Accounting</strong>
              <small>Open the existing accounting workspace</small>
            </button>
          </div>
        </article>
      </section>

      <details>
        <summary>Legacy CSV imports (existing integration)</summary>
        <fieldset disabled={busy || smartPending} style={{ border: 0, padding: 0, minWidth: 0 }}>
          <section className="panel onboarding-card">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">STEP 3</p>
                <h3>Import products, customers or suppliers</h3>
              </div>
              <span className="count-badge">2 MB · 500 ROWS</span>
            </div>
            <p className="rdms-muted">
              Templates and validation come from the server. Validate first; commit is atomic and
              requires an idempotency key.
            </p>
            <div className="onboarding-import-toolbar">
              <label>
                Entity
                <select
                  value={importEntity}
                  onChange={(event) => {
                    setImportEntity(event.target.value as ImportEntity);
                    setCsvText('');
                    setValidatedCsv(null);
                    setMasterResult(null);
                  }}
                >
                  <option value="PRODUCT">Products</option>
                  <option value="CUSTOMER">Customers</option>
                  <option value="SUPPLIER">Suppliers</option>
                </select>
              </label>
              <button type="button" onClick={() => void loadTemplate(importEntity)}>
                Download example CSV
              </button>
            </div>
            <label>
              CSV data
              <textarea
                rows={7}
                value={csvText}
                onChange={(event) => {
                  setCsvText(event.target.value);
                  setValidatedCsv(null);
                  setMasterResult(null);
                }}
                placeholder="Paste CSV exported from your master data system"
              />
            </label>
            <div className="actions">
              <button
                type="button"
                disabled={busy || !csvText.trim()}
                onClick={() => void validateMasterData('VALIDATE')}
              >
                Validate & preview
              </button>
              <button
                type="button"
                className="primary"
                disabled={
                  busy ||
                  !csvText.trim() ||
                  validatedCsv !== masterFingerprint ||
                  Boolean(errors.length)
                }
                onClick={() => void validateMasterData('COMMIT')}
              >
                Commit import
              </button>
            </div>
            {masterResult && <ImportSummary result={masterResult} />}
          </section>

          <section className="panel onboarding-card">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">STEP 4</p>
                <h3>Post opening stock</h3>
              </div>
              <span className="count-badge">INVENTORY LEDGER</span>
            </div>
            <p className="rdms-muted">
              Opening stock is posted through the authoritative inventory transaction service. The
              preview never changes balances.
            </p>
            <div className="onboarding-import-toolbar">
              <label>
                Warehouse
                <select
                  disabled={busy || smartPending}
                  value={warehouseId}
                  onChange={(event) => setWarehouseId(event.target.value)}
                >
                  <option value="">Choose warehouse</option>
                  {scopedWarehouses.map((warehouse) => (
                    <option key={warehouse.id} value={warehouse.id}>
                      {warehouse.code} · {warehouse.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Effective date
                <input
                  type="date"
                  value={effectiveDate}
                  onChange={(event) => setEffectiveDate(event.target.value)}
                />
              </label>
              <label>
                Financial year
                <select
                  value={financialYearId}
                  onChange={(event) => setFinancialYearId(event.target.value)}
                >
                  <option value="">Use server default</option>
                  {financialYears.map((fy) => (
                    <option key={fy.id} value={fy.id}>
                      {fy.code} · {fy.status}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" onClick={() => void loadTemplate('OPENING_STOCK')}>
                Load server template
              </button>
            </div>
            {selectedWarehouse && (
              <p className="field-hint">
                Authorized warehouse: {selectedWarehouse.name} · {selectedWarehouse.code}
              </p>
            )}
            <label>
              Reason
              <input
                value={openingReason}
                onChange={(event) => setOpeningReason(event.target.value)}
                maxLength={240}
              />
            </label>
            <label>
              Opening-stock CSV
              <textarea
                rows={7}
                value={openingCsv}
                onChange={(event) => {
                  setOpeningCsv(event.target.value);
                  setValidatedOpeningCsv(null);
                  setOpeningResult(null);
                }}
                placeholder="product_code,location_code,uom_code,quantity,unit_cost,…"
              />
            </label>
            <div className="actions">
              <button
                type="button"
                disabled={busy || !openingCsv.trim() || !warehouseId}
                onClick={() => void validateOpeningStock('VALIDATE')}
              >
                Validate & preview
              </button>
              <button
                type="button"
                className="primary"
                disabled={
                  busy ||
                  !openingCsv.trim() ||
                  !warehouseId ||
                  validatedOpeningCsv !== openingFingerprint ||
                  Boolean(openingErrors.length)
                }
                onClick={() => void validateOpeningStock('COMMIT')}
              >
                Post opening stock
              </button>
            </div>
            {openingResult && <ImportSummary result={openingResult} opening />}
          </section>
        </fieldset>
      </details>
      <div className="onboarding-import-toolbar">
        <label>
          Import branch
          <select
            disabled={busy || smartPending}
            value={branchId}
            onChange={(event) => {
              setBranchId(event.target.value);
              setWarehouseId('');
            }}
          >
            <option value="">Choose branch</option>
            {visibleBranches.map((branch) => (
              <option key={branch.id} value={branch.id}>
                {branch.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Import warehouse
          <select disabled={busy || smartPending} value={warehouseId} onChange={(event) => setWarehouseId(event.target.value)}>
            <option value="">Choose warehouse</option>
            {scopedWarehouses.map((warehouse) => (
              <option key={warehouse.id} value={warehouse.id}>
                {warehouse.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <SmartImportCenter
        tenantId={tenantId}
        api={api}
        organizationId={organizationId}
        branchId={branchId || undefined}
        warehouseId={warehouseId || undefined}
        onMessage={onMessage}
        onDirtyChange={setSmartDirty}
        onPendingChange={setSmartPending}
        externalBusy={busy}
        scopeLabels={{
          organization: organizations.find((item) => item.id === organizationId)?.name,
          branch: branches.find((item) => item.id === branchId)?.name,
          warehouse: selectedWarehouse?.name
        }}
        onComplete={async () => {
          await loadReadiness();
          setWizardRevision((value) => value + 1);
        }}
        onNavigate={onOpenRoute}
      />
    </div>
  );
}

function ImportSummary({ result, opening = false }: { result: ImportResult; opening?: boolean }) {
  return (
    <div className={`onboarding-import-summary ${result.errorCount ? 'has-errors' : 'valid'}`}>
      <strong>
        {result.errorCount
          ? `${result.errorCount} row error(s) need attention`
          : `${result.validCount} row(s) validated`}
      </strong>
      <span>
        {result.totalRows} total · {result.validCount} valid
        {result.replayed ? ' · replayed safely' : ''}
      </span>
      {opening && result.transactionNumber && <span>Transaction: {result.transactionNumber}</span>}
      {result.errors.length > 0 && (
        <div className="onboarding-errors">
          <div className="data-panel">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Row</th>
                  <th>Field</th>
                  <th>Code</th>
                  <th>Message</th>
                </tr>
              </thead>
              <tbody>
                {result.errors.map((error) => (
                  <tr key={`${error.rowNumber}-${error.field}`}>
                    <td>{error.rowNumber}</td>
                    <td>{error.field}</td>
                    <td>{error.code ?? '—'}</td>
                    <td>{error.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
