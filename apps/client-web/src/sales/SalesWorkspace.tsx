import { SalesTracking, type SalesPick } from './SalesTracking.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  PosSession,
  SalesDocumentDetail,
  SalesDocumentKind,
  SalesDocumentSummary,
  SalesOrderMonthlySummary,
  WarehouseDto
} from '@sv/shared-types';
import { SalesOrderOverview, businessMonth, monthBounds, inr } from './SalesOrderOverview.js';
import { SalesEntry } from './SalesEntry.js';
import { SalesPrint, PosSessionPrint } from './SalesPrint.js';
import './sales.css';
type Api = ReturnType<typeof createApiClient>;
const labels: Record<SalesDocumentKind, string> = {
  ORDER: 'Sales orders',
  QUOTATION: 'Quotations',
  DELIVERY: 'Delivery and dispatch',
  INVOICE: 'Sales invoices',
  RETURN: 'Sales returns',
  CREDIT_NOTE: 'Credit notes'
};
export function SalesWorkspace({
  api,
  tenantId,
  warehouses,
  initialKind = 'ORDER',
  initialDocumentId,
  initialCreate = false,
  onDirtyChange,
  onSetupWarehouse,
  canCreateOrder = true,
  canCreateInvoice = true,
  allowedKinds = Object.keys(labels) as SalesDocumentKind[],
  sessionOnly = false,
  pos = false,
  dashboard = false,
  held = false,
  onMessage
}: {
  api: Api;
  tenantId: string;
  warehouses: WarehouseDto[];
  initialKind?: SalesDocumentKind;
  initialDocumentId?: string;
  initialCreate?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onSetupWarehouse?: () => void;
  canCreateOrder?: boolean;
  canCreateInvoice?: boolean;
  allowedKinds?: SalesDocumentKind[];
  sessionOnly?: boolean;
  pos?: boolean;
  dashboard?: boolean;
  held?: boolean;
  onMessage: (s: string, k: 'success' | 'error') => void;
}) {
  const [kind, setKind] = useState(initialKind),
    [warehouseId, setWarehouse] = useState(warehouses[0]?.id ?? ''),
    [search, setSearch] = useState(''),
    [status, setStatus] = useState(held ? 'DRAFT' : ''),
    [offset, setOffset] = useState(0),
    [sort, setSort] = useState('DATE_DESC');
  const orderWorkspace =
    (kind === 'ORDER' || kind === 'QUOTATION') && !pos && !dashboard && !held && !sessionOnly;
  const monthlyMode = kind === 'ORDER' && orderWorkspace;
  const [orderYear, setOrderYear] = useState(() => businessMonth().year);
  const [orderMonth, setOrderMonth] = useState<number | null>(null);
  const [monthly, setMonthly] = useState<{ scope: string; data: SalesOrderMonthlySummary } | null>(
    null
  );
  const [monthlyLoading, setMonthlyLoading] = useState(true);
  const [monthlyError, setMonthlyError] = useState('');
  const bounds = monthlyMode && orderMonth ? monthBounds(orderYear, orderMonth) : null;
  const [advancedFilters, setAdvancedFilters] = useState(false);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [metricsError, setMetricsError] = useState('');
  const [rows, setRows] = useState<SalesDocumentSummary[]>([]),
    [hasMore, setMore] = useState(false),
    [doc, setDoc] = useState<SalesDocumentDetail | null>(null),
    [selection, setSelection] = useState(initialDocumentId ?? ''),
    [refresh, setRefresh] = useState(0),
    [entry, setEntry] = useState(
      (pos && !held && !sessionOnly && canCreateInvoice) || initialCreate
    ),
    [editing, setEditing] = useState<SalesDocumentDetail | undefined>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [print, setPrint] = useState(false),
    [printSession, setPrintSession] = useState(false);
  const [picks, setPicks] = useState<Record<string, SalesPick>>({});
  const [metrics, setMetrics] = useState<
      Array<{
        kind: SalesDocumentKind;
        states: Array<{ status: string; count: number; total?: string | null }>;
      }>
    >([]),
    [summary, setSummary] = useState<PosSession | null>(null),
    [exposure, setExposure] = useState('');
  const [reason, setReason] = useState(''),
    [deriveKind, setDeriveKind] = useState<SalesDocumentKind | 'RESERVE' | ''>(''),
    [quantities, setQuantities] = useState<Record<string, string>>({}),
    [disposition, setDisposition] = useState('SELLABLE');
  const [sessions, setSessions] = useState<PosSession[]>([]),
    [session, setSession] = useState(''),
    [registers, setRegisters] = useState<Array<{ id: string; name: string }>>([]),
    [register, setRegister] = useState(''),
    [opening, setOpening] = useState('0'),
    [cash, setCash] = useState(''),
    [allocation, setAllocation] = useState(''),
    [invoiceId, setInvoiceId] = useState(''),
    [allocations, setAllocations] = useState<
      Array<{ id: string; invoice_id: string; amount: string; reversal_of: string | null }>
    >([]);
  const dirtyRef = useRef(onDirtyChange);
  dirtyRef.current = onDirtyChange;
  useEffect(() => {
    dirtyRef.current?.(entry);
  }, [entry]);
  const warehouse = warehouses.find((w) => w.id === warehouseId);
  const scopeId = warehouse?.id ?? '';
  useEffect(() => {
    if (!warehouses.some((w) => w.id === warehouseId)) {
      setWarehouse(warehouses[0]?.id ?? '');
      setSelection('');
      setDoc(null);
      setRows([]);
      setMetrics([]);
      setOffset(0);
      setEntry(false);
      setEditing(undefined);
    }
  }, [warehouses, warehouseId]);
  const messageRef = useRef(onMessage);
  useEffect(() => {
    messageRef.current = onMessage;
  }, [onMessage]);
  const fail = useCallback((s: string) => {
    setError(s);
    messageRef.current(s, 'error');
  }, []);
  useEffect(() => {
    if (!monthlyMode || !scopeId || entry || selection) return;
    let live = true;
    setMonthly(null);
    setMonthlyError('');
    setMonthlyLoading(true);
    // Catch synchronous errors too (for example, a stale compiled API client).
    void Promise.resolve()
      .then(() => api.salesOrdersMonthly(tenantId, scopeId, orderYear))
      .then((data) => {
        if (live) setMonthly({ scope: `${tenantId}:${scopeId}`, data });
      })
      .catch((e: Error) => {
        if (live) setMonthlyError(e.message);
      })
      .finally(() => {
        if (live) setMonthlyLoading(false);
      });
    return () => {
      live = false;
    };
  }, [api, tenantId, scopeId, orderYear, refresh, monthlyMode, entry, selection]);
  const effectiveFrom = bounds
    ? fromDate && fromDate > bounds.start
      ? fromDate
      : bounds.start
    : fromDate;
  const effectiveTo = bounds ? (toDate && toDate < bounds.end ? toDate : bounds.end) : toDate;
  const resetOrderFilters = () => {
    setSearch('');
    setStatus('');
    setFromDate('');
    setToDate('');
    setOffset(0);
    setSort('DATE_DESC');
    setAdvancedFilters(false);
  };
  const changeMonth = (month: number | null) => {
    setOrderMonth(month);
    resetOrderFilters();
  };
  const newOrder = () => {
    setEditing(undefined);
    setEntry(true);
    setSelection('');
  };
  useEffect(() => {
    setListError('');
    if (
      sessionOnly ||
      !scopeId ||
      (monthlyMode && !orderMonth) ||
      (effectiveFrom && effectiveTo && effectiveFrom > effectiveTo)
    ) {
      setRows([]);
      setMore(false);
      setListLoading(false);
      return;
    }
    setListLoading(true);
    setRows([]);
    setMore(false);
    let live = true;
    const timer = setTimeout(() => {
      void api
        .listSalesDocuments(tenantId, {
          kind,
          warehouseId,
          search,
          status: held ? 'DRAFT' : status || undefined,
          source: held ? 'POS' : undefined,
          offset,
          limit: 20,
          sort,
          fromDate: effectiveFrom || undefined,
          toDate: effectiveTo || undefined
        })
        .then((r) => {
          if (live) {
            setRows(r.items);
            setMore(r.hasMore);
          }
        })
        .catch((e: Error) => {
          if (live) setListError(e.message);
        })
        .finally(() => {
          if (live) setListLoading(false);
        });
    }, 180);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [
    api,
    tenantId,
    kind,
    warehouseId,
    scopeId,
    search,
    status,
    offset,
    sort,
    effectiveFrom,
    effectiveTo,
    monthlyMode,
    orderMonth,
    refresh,
    fail,
    held,
    sessionOnly
  ]);
  useEffect(() => {
    if (!selection) {
      setDoc(null);
      return;
    }
    let live = true;
    void api
      .getSalesDocument(tenantId, kind, selection)
      .then((d) => {
        if (live) setDoc(d);
      })
      .catch((e: Error) => {
        if (live) fail(e.message);
      });
    return () => {
      live = false;
    };
  }, [api, tenantId, selection, kind, refresh, fail]);
  useEffect(() => {
    setRegisters([]);
    setSessions([]);
    setSession('');
    setRegister('');
    setSummary(null);
    if (!pos || !scopeId) return;
    let active = true;
    void Promise.all([
      api.listPosRegisters(tenantId, warehouseId),
      api.listPosSessions(tenantId, warehouseId)
    ])
      .then(([r, s]) => {
        if (!active) return;
        setRegisters(r);
        setSessions(s);
        setSession(s.find((v) => v.status === 'OPEN')?.id ?? '');
      })
      .catch((e: Error) => {
        if (active) fail(e.message);
      });
    return () => {
      active = false;
    };
  }, [api, tenantId, warehouseId, scopeId, pos, refresh, fail]);
  useEffect(() => {
    if (doc?.kind === 'CREDIT_NOTE')
      void api
        .listCreditAllocations(tenantId, doc.id)
        .then(setAllocations)
        .catch((e: Error) => fail(e.message));
    else setAllocations([]);
  }, [api, tenantId, doc, fail]);
  useEffect(() => {
    setMetrics([]);
    setMetricsError('');
    setMetricsLoading(false);
    if (!dashboard || !scopeId) return;
    setMetricsLoading(true);
    let active = true;
    void api
      .salesDashboard(tenantId, scopeId)
      .then((r) => {
        if (active) setMetrics(r.items);
      })
      .catch((e) => {
        if (active) setMetricsError(e.message);
      })
      .finally(() => {
        if (active) setMetricsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api, tenantId, scopeId, dashboard, refresh]);
  useEffect(() => {
    if (doc?.customer_id)
      void api
        .salesExposure(tenantId, doc.customer_id, warehouseId)
        .then((r) => setExposure(r.amount))
        .catch(() => setExposure(''));
    else setExposure('');
  }, [api, tenantId, warehouseId, doc]);
  async function command(path: string, input: unknown, nextKind?: SalesDocumentKind) {
    setBusy(true);
    setError('');
    try {
      const r = await api.salesCommand(tenantId, path, input);
      if (nextKind) {
        setKind(nextKind);
        setSelection(r.id);
      }
      setRefresh((v) => v + 1);
      onMessage('Sales operation saved.', 'success');
      return r;
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Sales operation failed');
    } finally {
      setBusy(false);
    }
  }
  const saved = (id: string) => {
    setSelection(id);
    setKind(pos ? 'INVOICE' : kind);
    setEntry(false);
    setRefresh((v) => v + 1);
  };
  const actions = doc
    ? doc.status === 'DRAFT'
      ? ['SUBMIT', 'CANCEL']
      : doc.status === 'PENDING_APPROVAL'
        ? ['APPROVE', 'REJECT']
        : doc.status === 'APPROVED'
          ? ['ORDER', 'QUOTATION'].includes(doc.kind)
            ? ['CONFIRM', 'CANCEL']
            : []
          : doc.status === 'FULFILLED'
            ? ['CLOSE']
            : doc.status === 'CONFIRMED'
              ? ['CANCEL']
              : []
    : [];
  async function derive() {
    if (!doc || !deriveKind) return;
    const lines = doc.lines
      .filter((l) => quantities[l.id] && quantities[l.id] !== '0')
      .map((l) => ({ sourceLineId: l.id, quantity: quantities[l.id], ...picks[l.id] }));
    const input = {
      idempotencyKey: crypto.randomUUID(),
      documentDate: new Date().toISOString().slice(0, 10),
      lines,
      ...(deriveKind === 'RETURN' ? { reason, disposition } : {})
    };
    await command(
      deriveKind === 'RESERVE'
        ? `orders/${doc.id}/reservations`
        : `documents/${doc.id}/derive/${deriveKind}`,
      input,
      deriveKind === 'RESERVE' ? undefined : deriveKind
    );
    setDeriveKind('');
  }
  const title = entry
    ? pos
      ? 'POS Billing'
      : kind === 'ORDER'
        ? editing
          ? 'Edit Sales Order'
          : 'New Sales Order'
        : labels[kind]
    : dashboard
      ? 'Sales Dashboard'
      : sessionOnly
        ? 'POS Sessions'
        : held
          ? 'Held Carts'
          : pos
            ? 'POS Billing'
            : labels[kind];
  const canCreate = kind === 'INVOICE' ? canCreateInvoice : canCreateOrder;
  const backFromEntry = () => {
    if (!window.confirm('Discard unsaved changes to this sales draft?')) return;
    setEntry(false);
    setEditing(undefined);
  };
  const backFromDetail = () => {
    setSelection('');
    setEditing(undefined);
  };
  const switchOrderKind = () => {
    setKind(kind === 'ORDER' ? 'QUOTATION' : 'ORDER');
    setSelection('');
    resetOrderFilters();
  };
  return (
    <section className={`sales-workspace${orderWorkspace ? ' sales-order-workspace' : ''}`}>
      <header className="sales-heading">
        <div className="sales-heading-title">
          {orderWorkspace && (entry || selection) && (
            <button
              type="button"
              className="sales-header-back"
              onClick={entry ? backFromEntry : backFromDetail}
              aria-label={entry && editing ? 'Back to document' : 'Back to list'}
            >
              ← Back
            </button>
          )}
          <div>
            <h2>
              {orderWorkspace && !entry && !selection
                ? kind === 'ORDER'
                  ? 'Sales Orders'
                  : 'Quotations'
                : title}
            </h2>
            {orderWorkspace ? (
              entry && editing ? (
                <small>{editing.number}</small>
              ) : null
            ) : (
              <p>
                {dashboard
                  ? 'Warehouse sales overview'
                  : 'Sales documents · Orders, fulfilment and customer credit · INR'}
              </p>
            )}
          </div>
        </div>
        <div className="sales-actions sales-header-actions">
          <select
            aria-label="Sales warehouse"
            value={scopeId}
            disabled={!warehouses.length || entry || busy}
            onChange={(e) => {
              setWarehouse(e.target.value);
              setSelection('');
              setOffset(0);
              setDoc(null);
              setRows([]);
              setMetrics([]);
            }}
          >
            {!warehouses.length && <option value="">No assigned warehouse</option>}
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
          {orderWorkspace &&
            warehouse &&
            !entry &&
            !selection &&
            allowedKinds.includes(kind === 'ORDER' ? 'QUOTATION' : 'ORDER') && (
              <button type="button" onClick={switchOrderKind}>
                {kind === 'ORDER' ? 'Quotations' : 'Sales Orders'}
              </button>
            )}
          {orderWorkspace && warehouse && !entry && !selection && canCreate && (
            <button type="button" className="primary" onClick={newOrder}>
              + {kind === 'ORDER' ? 'New Sales Order' : 'New Quotation'}
            </button>
          )}
        </div>
      </header>
      {!warehouse && (
        <section className="panel sv-empty-state sales-no-warehouse" role="status">
          <h3>No authorized warehouse selected</h3>
          <p>
            Sales, stock reservations and invoices need an active branch and warehouse. Select an
            assigned warehouse in the workspace header, or ask your administrator to configure one.
          </p>
          {onSetupWarehouse && (
            <button type="button" className="primary" onClick={onSetupWarehouse}>
              Open company & warehouse setup
            </button>
          )}
        </section>
      )}
      {dashboard && warehouse && !entry && !selection && (
        <section className="sales-dashboard-overview">
          <div className="sales-actions">
            <strong>All-time document summary · {warehouse.name}</strong>
            <button type="button" onClick={() => setRefresh((v) => v + 1)}>
              Refresh
            </button>
          </div>
          {metrics.length ? (
            <div className="sales-metric-grid">
              {metrics.map((m) => (
                <button
                  type="button"
                  className="sales-metric"
                  key={m.kind}
                  onClick={() => {
                    setKind(m.kind);
                    setStatus('');
                    setOffset(0);
                  }}
                >
                  <span>{labels[m.kind]}</span>
                  <strong>{m.states.reduce((sum, s) => sum + s.count, 0)}</strong>
                  <small>
                    {m.states
                      .map((s) => s.status.replaceAll('_', ' ') + ': ' + s.count)
                      .join(' · ') || 'No records'}
                  </small>
                  {m.states.find((s) => s.status === 'POSTED')?.total != null && (
                    <small>
                      Posted document total: INR{' '}
                      {m.states.find((s) => s.status === 'POSTED')?.total}
                    </small>
                  )}
                </button>
              ))}
            </div>
          ) : (
            <p
              className={metricsError ? 'sales-error' : 'sv-empty-state'}
              role={metricsError ? 'alert' : 'status'}
            >
              {metricsError
                ? `Unable to load sales summary: ${metricsError} Use Refresh to try again.`
                : metricsLoading
                  ? 'Loading sales summary…'
                  : 'No sales summary available.'}
            </p>
          )}
        </section>
      )}
      {error && (
        <p role="alert" className="sales-error">
          {error}
        </p>
      )}
      {pos && warehouse && (
        <section className="sales-session">
          <h3>Register session</h3>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void command('pos/registers', {
                name: `Register ${registers.length + 1}`,
                warehouseId
              })
            }
          >
            Add my register
          </button>
          <div className="sales-fields">
            <label>
              Register
              <select
                aria-label="POS register"
                value={register}
                onChange={(e) => setRegister(e.target.value)}
              >
                <option value="">Select register</option>
                {registers.map((r) => (
                  <option value={r.id} key={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Opening cash
              <input value={opening} onChange={(e) => setOpening(e.target.value)} />
            </label>
            <button
              type="button"
              disabled={busy || !register}
              onClick={() =>
                void command('pos/sessions', { registerId: register, openingCash: opening })
              }
            >
              Open session
            </button>
            <label>
              Active session
              <select
                aria-label="POS active session"
                value={session}
                onChange={(e) => setSession(e.target.value)}
              >
                <option value="">Select session</option>
                {sessions
                  .filter((s) => s.status === 'OPEN')
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </select>
            </label>
            <button
              type="button"
              disabled={!session}
              onClick={() =>
                void api
                  .getPosSession(tenantId, session)
                  .then(setSummary)
                  .catch((e: Error) => fail(e.message))
              }
            >
              Session summary
            </button>
            <label>
              Declared closing cash
              <input value={cash} onChange={(e) => setCash(e.target.value)} />
            </label>
            <button
              type="button"
              disabled={busy || !session || !cash}
              onClick={() =>
                void command(`pos/sessions/${session}/close`, {
                  version: sessions.find((s) => s.id === session)?.version,
                  declaredCash: cash
                })
              }
            >
              Close session
            </button>
          </div>
          <label>
            Cash movement amount (+ add / − withdraw)
            <input value={allocation} onChange={(e) => setAllocation(e.target.value)} />
          </label>
          <label>
            Cash movement reason
            <input value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <button
            type="button"
            disabled={!session || busy || reason.length < 3}
            onClick={() =>
              void command(`pos/sessions/${session}/cash`, {
                amount: allocation,
                reason,
                idempotencyKey: crypto.randomUUID()
              })
            }
          >
            Record cash movement
          </button>
          {printSession && summary && (
            <PosSessionPrint session={summary} onClose={() => setPrintSession(false)} />
          )}
          {summary && (
            <article className="sales-session-print">
              <h3>
                {summary.name} · {summary.status}
              </h3>
              <p>
                Opening {summary.opening_cash} · Expected {summary.expected_cash} · Declared{' '}
                {summary.declared_cash ?? 'Open'} · Variance {summary.variance ?? 'Open'}
              </p>
              {summary.totals?.map((t) => (
                <p key={t.method}>
                  {t.method}: {t.amount} · Change {t.change}
                </p>
              ))}
              <p>POS declarations, not accounting cash-book balances.</p>
              <button type="button" onClick={() => setPrintSession(true)}>
                Print session summary / PDF
              </button>
            </article>
          )}
        </section>
      )}
      {warehouse && !entry && !selection && !sessionOnly && !orderWorkspace && (
        <nav className="sales-actions sv-transaction-actions">
          {(dashboard
            ? Object.entries(labels)
            : kind === 'ORDER' || kind === 'QUOTATION'
              ? Object.entries(labels).filter(([k]) => k === 'ORDER' || k === 'QUOTATION')
              : []
          )
            .filter(([k]) => allowedKinds.includes(k as SalesDocumentKind))
            .map(([k, label]) => (
              <button
                type="button"
                aria-pressed={kind === k}
                key={k}
                onClick={() => {
                  setKind(k as SalesDocumentKind);
                  setSelection('');
                  setEntry(false);
                  setOffset(0);
                  resetOrderFilters();
                }}
              >
                {label}
              </button>
            ))}
          {!monthlyMode && !held && ['ORDER', 'QUOTATION', 'INVOICE'].includes(kind) && (
            <button
              type="button"
              onClick={() => {
                setEditing(undefined);
                setEntry(true);
                setSelection('');
              }}
              className="primary"
              disabled={
                !warehouse || !canCreate || !['ORDER', 'QUOTATION', 'INVOICE'].includes(kind)
              }
            >
              New{' '}
              {pos
                ? 'cart'
                : kind === 'ORDER'
                  ? 'Sales Order'
                  : kind === 'QUOTATION'
                    ? 'Quotation'
                    : kind === 'INVOICE'
                      ? 'Invoice'
                      : 'draft'}
            </button>
          )}
        </nav>
      )}
      {entry && canCreate && (
        <div className="sv-detail-view">
          {!orderWorkspace && (
            <button type="button" className="sv-back-link" onClick={backFromEntry}>
              ← Back to {editing ? 'document' : 'list'}
            </button>
          )}
          {warehouse ? (
            <SalesEntry
              key={editing?.id ?? 'new'}
              editing={editing}
              api={api}
              tenantId={tenantId}
              warehouse={warehouse}
              kind={kind}
              pos={pos && !editing}
              sessionId={session}
              onSaved={saved}
              onError={fail}
            />
          ) : (
            <div className="panel sv-empty-state">
              Select a warehouse to start a sales document.
            </div>
          )}
        </div>
      )}
      {warehouse && !entry && !selection && monthlyMode && (
        <SalesOrderOverview
          data={monthly?.scope === `${tenantId}:${scopeId}` ? monthly.data : null}
          year={orderYear}
          month={orderMonth}
          loading={monthlyLoading}
          error={monthlyError}
          onYear={(year) => {
            setOrderYear(year);
            changeMonth(null);
          }}
          onMonth={changeMonth}
          onRefresh={() => setRefresh((v) => v + 1)}
        />
      )}
      {warehouse &&
        !entry &&
        !selection &&
        !sessionOnly &&
        (!monthlyMode || orderMonth !== null) && (
          <section className="panel sv-transaction-list">
            <div className={`sales-fields${monthlyMode ? ' sales-order-list-filters' : ''}`}>
              <label>
                Search number / customer
                <input
                  value={search}
                  maxLength={80}
                  placeholder="Order number or customer"
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setOffset(0);
                  }}
                />
              </label>
              <label>
                Status
                <select
                  value={held ? 'DRAFT' : status}
                  disabled={held}
                  onChange={(e) => {
                    setStatus(e.target.value);
                    setOffset(0);
                  }}
                >
                  <option value="">All statuses</option>
                  {[
                    'DRAFT',
                    'PENDING_APPROVAL',
                    'APPROVED',
                    'REJECTED',
                    'CONFIRMED',
                    'PARTIALLY_FULFILLED',
                    'FULFILLED',
                    ...(monthlyMode ? ['CLOSED'] : ['POSTED', 'REVERSED']),
                    'CANCELLED'
                  ].map((s) => (
                    <option key={s} value={s}>
                      {s
                        .toLowerCase()
                        .replaceAll('_', ' ')
                        .replace(/^./, (c) => c.toUpperCase())}
                    </option>
                  ))}
                </select>
              </label>
              {monthlyMode && (
                <button
                  type="button"
                  aria-expanded={advancedFilters}
                  onClick={() => setAdvancedFilters((v) => !v)}
                >
                  {advancedFilters ? 'Fewer filters' : 'More filters'}
                  {!advancedFilters && (fromDate || toDate || sort !== 'DATE_DESC') ? ' •' : ''}
                </button>
              )}
              {!monthlyMode && (
                <>
                  {' '}
                  <label>
                    Sort
                    <select
                      value={sort}
                      onChange={(e) => {
                        setSort(e.target.value);
                        setOffset(0);
                      }}
                    >
                      <option value="DATE_DESC">Newest first</option>
                      <option value="DATE_ASC">Oldest first</option>
                      <option value="NUMBER">Document number</option>
                    </select>
                  </label>
                  <label>
                    From date
                    <input
                      type="date"
                      value={fromDate}
                      min={bounds?.start}
                      max={bounds?.end}
                      onChange={(e) => {
                        setFromDate(e.target.value);
                        setOffset(0);
                      }}
                    />
                  </label>
                  <label>
                    To date
                    <input
                      type="date"
                      value={toDate}
                      min={bounds?.start}
                      max={bounds?.end}
                      onChange={(e) => {
                        setToDate(e.target.value);
                        setOffset(0);
                      }}
                    />
                  </label>
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setStatus('');
                  setFromDate('');
                  setToDate('');
                  setOffset(0);
                  setSort('DATE_DESC');
                  setRefresh((v) => v + 1);
                }}
              >
                {monthlyMode ? 'Reset filters' : 'Reset filters / refresh'}
              </button>
            </div>
            {monthlyMode && advancedFilters && (
              <div className="sales-fields sales-order-extra-filters">
                {' '}
                <label>
                  Sort
                  <select
                    value={sort}
                    onChange={(e) => {
                      setSort(e.target.value);
                      setOffset(0);
                    }}
                  >
                    <option value="DATE_DESC">Newest first</option>
                    <option value="DATE_ASC">Oldest first</option>
                    <option value="NUMBER">Document number</option>
                  </select>
                </label>
                <label>
                  From date
                  <input
                    type="date"
                    value={fromDate}
                    min={bounds?.start}
                    max={bounds?.end}
                    onChange={(e) => {
                      setFromDate(e.target.value);
                      setOffset(0);
                    }}
                  />
                </label>
                <label>
                  To date
                  <input
                    type="date"
                    value={toDate}
                    min={bounds?.start}
                    max={bounds?.end}
                    onChange={(e) => {
                      setToDate(e.target.value);
                      setOffset(0);
                    }}
                  />
                </label>
              </div>
            )}
            {listError && (
              <p role="alert" className="sales-error">
                Unable to load sales documents: {listError} Use Reset filters / refresh to retry.
              </p>
            )}
            {effectiveFrom && effectiveTo && effectiveFrom > effectiveTo && (
              <p role="alert" className="sales-error">
                From date must precede to date.
              </p>
            )}
            <div className="sales-table">
              <table>
                <thead>
                  <tr>
                    <th>Number</th>
                    <th>Customer</th>
                    <th>Date</th>
                    <th>Status</th>
                    <th>Total INR</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((d) => (
                    <tr key={d.id}>
                      <td>
                        <button
                          type="button"
                          onClick={() => {
                            setSelection(d.id);
                            setEntry(false);
                          }}
                        >
                          {d.number}
                        </button>
                      </td>
                      <td>{d.customer_name ?? '—'}</td>
                      <td>{d.document_date}</td>
                      <td>{d.status.replaceAll('_', ' ')}</td>
                      <td>{monthlyMode ? inr(d.total) : (d.total ?? 'Restricted')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {rows.length === 0 && (
                <div className="sv-empty-state" role="status">
                  <strong>
                    {listLoading
                      ? 'Loading documents…'
                      : listError
                        ? 'Documents could not be loaded.'
                        : monthlyMode
                          ? 'No sales orders match these filters.'
                          : 'No documents match these filters.'}
                  </strong>
                </div>
              )}
            </div>
            <div className="sales-actions sales-list-pagination">
              <span>Page {Math.floor(offset / 20) + 1}</span>
              <button
                type="button"
                disabled={listLoading || offset === 0}
                onClick={() => setOffset((v) => Math.max(0, v - 20))}
              >
                Previous
              </button>
              <button
                type="button"
                disabled={listLoading || !hasMore}
                onClick={() => setOffset((v) => v + 20)}
              >
                Next
              </button>
            </div>
          </section>
        )}
      {!entry && selection && (!orderWorkspace || !doc || doc.warehouse_id !== scopeId) && (
        <div className="sv-detail-view">
          {!orderWorkspace && (
            <button className="sv-back-link" type="button" onClick={backFromDetail}>
              ← Back to list
            </button>
          )}
          {(!doc || doc.warehouse_id !== scopeId) && (
            <div className="panel sv-empty-state" role="status">
              Document details are loading or unavailable in the selected warehouse.
            </div>
          )}
        </div>
      )}
      {!entry && doc && doc.id === selection && doc.warehouse_id === scopeId && (
        <article className="sales-detail">
          <h3>
            {doc.number} · {doc.status}
          </h3>
          {exposure && (
            <p>
              Customer operational sales exposure in this warehouse: INR {exposure}. This is not an
              accounting receivable balance.
            </p>
          )}
          <p>
            {String(doc.party_snapshot.name ?? '')} · {doc.currency} {doc.total} · Remaining{' '}
            {doc.balance?.remaining}
          </p>
          <div className="sales-table">
            <table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Quantity</th>
                  <th>Price</th>
                  <th>Tax</th>
                  <th>Total</th>
                </tr>
              </thead>
              <tbody>
                {doc.lines.map((l) => (
                  <tr key={l.id}>
                    <td>{String(l.product_snapshot.name ?? 'Product')}</td>
                    <td>
                      {l.quantity} {String(l.product_snapshot.uom ?? '')}
                    </td>
                    <td>{l.unit_price}</td>
                    <td>{l.tax_snapshot?.total_tax_amount}</td>
                    <td>{l.gross_amount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <label>
            Action reason
            <input value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <div className="sales-actions">
            {doc.draft_input &&
              doc.warehouse_id === scopeId &&
              canCreate &&
              ['ORDER', 'QUOTATION', 'INVOICE'].includes(doc.kind) && (
                <button
                  type="button"
                  onClick={() => {
                    setEditing(doc);
                    setEntry(true);
                  }}
                >
                  Edit draft
                </button>
              )}
            {actions.map((a) => (
              <button
                type="button"
                key={a}
                disabled={busy}
                onClick={() =>
                  void command(`documents/${doc.kind}/${doc.id}/actions/${a}`, {
                    version: doc.version,
                    reason: reason || undefined
                  })
                }
              >
                {a}
              </button>
            ))}
            {pos && doc.kind === 'INVOICE' && doc.status === 'DRAFT' && (
              <>
                <label>
                  Cash amount
                  <input value={cash} onChange={(e) => setCash(e.target.value)} />
                </label>
                <button
                  type="button"
                  disabled={busy || !session}
                  onClick={() =>
                    void command(`pos/held/${doc.id}/checkout`, {
                      version: doc.version,
                      sessionId: session,
                      payments: cash ? [{ method: 'CASH', amount: cash }] : []
                    })
                  }
                >
                  Resume held checkout
                </button>
              </>
            )}
            {['DRAFT', 'APPROVED'].includes(doc.status) &&
              !['ORDER', 'QUOTATION'].includes(doc.kind) && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void command(`documents/${doc.kind}/${doc.id}/post`, { version: doc.version })
                  }
                >
                  Post document
                </button>
              )}
            {doc.status === 'POSTED' && (
              <>
                <button type="button" onClick={() => setPrint(true)}>
                  Print preview / PDF
                </button>
                <button
                  type="button"
                  disabled={busy || reason.length < 3}
                  onClick={() =>
                    void command(`documents/${doc.kind}/${doc.id}/reversal`, {
                      version: doc.version,
                      reason
                    })
                  }
                >
                  Reverse document
                </button>
              </>
            )}
            {doc.kind === 'ORDER' && ['CONFIRMED', 'PARTIALLY_FULFILLED'].includes(doc.status) && (
              <>
                <button type="button" onClick={() => setDeriveKind('RESERVE')}>
                  Reserve stock
                </button>
                <button type="button" onClick={() => setDeriveKind('DELIVERY')}>
                  Create delivery
                </button>
                <button
                  type="button"
                  onClick={() => void command(`orders/${doc.id}/release`, { version: doc.version })}
                >
                  Release reservations
                </button>
              </>
            )}
            {((doc.kind === 'DELIVERY' && doc.status === 'POSTED') ||
              (doc.kind === 'ORDER' && doc.status === 'CONFIRMED')) && (
              <button type="button" onClick={() => setDeriveKind('INVOICE')}>
                Create invoice
              </button>
            )}
            {doc.kind === 'INVOICE' && doc.status === 'POSTED' && (
              <button type="button" onClick={() => setDeriveKind('RETURN')}>
                Create return
              </button>
            )}
            {doc.kind === 'RETURN' && doc.status === 'POSTED' && (
              <button type="button" onClick={() => setDeriveKind('CREDIT_NOTE')}>
                Create credit note
              </button>
            )}
          </div>
          {deriveKind && (
            <fieldset>
              <legend>{deriveKind.replaceAll('_', ' ')}</legend>
              {doc.lines.map((l) => (
                <div key={l.id}>
                  <label>
                    {String(l.product_snapshot.name)} quantity
                    <input
                      value={quantities[l.id] ?? ''}
                      onChange={(e) => setQuantities((q) => ({ ...q, [l.id]: e.target.value }))}
                    />
                  </label>
                  {deriveKind !== 'CREDIT_NOTE' && (
                    <SalesTracking
                      api={api}
                      tenantId={tenantId}
                      warehouseId={warehouseId}
                      productId={l.product_id}
                      value={picks[l.id] ?? {}}
                      onChange={(v) => setPicks((p) => ({ ...p, [l.id]: v }))}
                    />
                  )}
                </div>
              ))}
              {deriveKind === 'RETURN' && (
                <select value={disposition} onChange={(e) => setDisposition(e.target.value)}>
                  <option>SELLABLE</option>
                  <option>DAMAGED</option>
                  <option>EXPIRED</option>
                </select>
              )}
              <button type="button" disabled={busy} onClick={() => void derive()}>
                Save selected quantities
              </button>
            </fieldset>
          )}
          {doc.kind === 'CREDIT_NOTE' && doc.status === 'POSTED' && (
            <fieldset>
              <legend>Credit allocation · remaining {doc.balance?.remaining}</legend>
              <InvoiceChoice
                api={api}
                tenantId={tenantId}
                warehouseId={warehouseId}
                customerId={doc.customer_id}
                value={invoiceId}
                onChange={setInvoiceId}
              />
              <label>
                Amount
                <input value={allocation} onChange={(e) => setAllocation(e.target.value)} />
              </label>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void command(`credits/${doc.id}/allocations`, {
                    invoiceId,
                    amount: allocation,
                    idempotencyKey: crypto.randomUUID()
                  })
                }
              >
                Allocate credit
              </button>
              {allocations.map((a) => (
                <p key={a.id}>
                  {a.amount} · {a.reversal_of ? 'Reversal' : 'Allocation'}{' '}
                  {!a.reversal_of && (
                    <button
                      type="button"
                      disabled={busy || reason.length < 3}
                      onClick={() => void command(`allocations/${a.id}/reversal`, { reason })}
                    >
                      Reverse allocation
                    </button>
                  )}
                </p>
              ))}
            </fieldset>
          )}
          <h4>History</h4>
          {doc.history.map((h, i) => (
            <p key={i}>
              {h.created_at} · {h.action} · {h.status} {h.reason}
            </p>
          ))}
        </article>
      )}
      {print && doc && <SalesPrint document={doc} onClose={() => setPrint(false)} />}
    </section>
  );
}

function InvoiceChoice({
  api,
  tenantId,
  warehouseId,
  customerId,
  value,
  onChange
}: {
  api: Api;
  tenantId: string;
  warehouseId: string;
  customerId: string | null;
  value: string;
  onChange: (s: string) => void;
}) {
  const [rows, setRows] = useState<SalesDocumentSummary[]>([]);
  useEffect(() => {
    void api
      .listSalesDocuments(tenantId, { kind: 'INVOICE', warehouseId, status: 'POSTED', limit: 100 })
      .then((r) => setRows(r.items.filter((d) => d.customer_id === customerId)));
  }, [api, tenantId, warehouseId, customerId]);
  return (
    <label>
      Invoice
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Select customer invoice</option>
        {rows.map((d) => (
          <option key={d.id} value={d.id}>
            {d.number} · {d.total}
          </option>
        ))}
      </select>
    </label>
  );
}
