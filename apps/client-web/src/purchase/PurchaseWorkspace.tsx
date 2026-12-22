import { useEffect, useRef, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  PurchaseDocumentDetail,
  PurchaseDocumentKind,
  PurchaseDocumentSummary,
  WarehouseDto
} from '@sv/shared-types';
import { RecordDetail, RecordList } from '@sv/ui';
import {
  AccessBlockedNotice,
  formGridStyle,
  isAccessDeniedMessage
} from '../master-data/masterDataShared.js';
import { PurchaseOrderForm } from './PurchaseOrderForm.js';
import { PurchasePostingForm, type PostingAction } from './PurchasePostingForm.js';

const titles: Record<PurchaseDocumentKind, string> = {
  ORDER: 'Purchase orders',
  RECEIPT: 'Goods receipts',
  INVOICE: 'Purchase invoices',
  RETURN: 'Purchase returns',
  DEBIT_NOTE: 'Supplier debit notes'
};
const PAGE_SIZE = 20;
const stateLabel = (status: string) => status.replaceAll('_', ' ');

export function PurchaseWorkspace({
  api,
  tenantId,
  warehouses,
  initialKind,
  initialDocumentId,
  initialCreate = false,
  onDirtyChange,
  dashboard,
  onMessage
}: {
  api: ReturnType<typeof createApiClient>;
  tenantId: string;
  warehouses: WarehouseDto[];
  initialKind: PurchaseDocumentKind;
  initialDocumentId?: string;
  initialCreate?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  dashboard?: boolean;
  onMessage: (message: string, kind: 'success' | 'error') => void;
}) {
  const [kind, setKind] = useState(initialKind);
  const [warehouseId, setWarehouseId] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [needsInvoiceMatching, setNeedsInvoiceMatching] = useState(false);
  const [offset, setOffset] = useState(0);
  const [items, setItems] = useState<PurchaseDocumentSummary[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [current, setCurrent] = useState<PurchaseDocumentDetail | null>(null);
  const [selection, setSelection] = useState(initialDocumentId ?? '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [form, setForm] = useState<PostingAction | 'new' | 'edit' | 'direct' | null>(initialCreate ? (initialKind === 'INVOICE' ? 'direct' : 'new') : null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const dirtyRef = useRef(onDirtyChange);
  dirtyRef.current = onDirtyChange;
  useEffect(() => { dirtyRef.current?.(Boolean(form)); }, [form]);
  const warehouse = warehouses.find((item) => item.id === warehouseId) ?? warehouses[0];

  useEffect(() => {
    if (!warehouse) return;
    let active = true;
    const timer = setTimeout(() => {
      setLoading(true);
      setError('');
      void api
        .listPurchaseDocuments(tenantId, {
          kind,
          warehouseId: warehouse.id,
          search,
          status: status || undefined,
          needsInvoiceMatching,
          offset,
          limit: PAGE_SIZE
        })
        .then(({ items: next, hasMore: nextPage }) => {
          if (active) {
            setItems(next);
            setHasMore(nextPage);
          }
        })
        .catch((err: Error) => {
          if (active) {
            setItems([]);
            setHasMore(false);
            setError(err.message);
          }
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 180);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, tenantId, kind, warehouse, search, status, needsInvoiceMatching, offset, refresh]);

  useEffect(() => {
    if (!selection) return;
    let active = true;
    void api
      .getPurchaseDocument(tenantId, kind, selection)
      .then((detail) => {
        if (active) setCurrent(detail);
      })
      .catch((err: Error) => {
        if (active) {
          setCurrent(null);
          setError(err.message);
        }
      });
    return () => {
      active = false;
    };
  }, [api, tenantId, kind, selection, refresh]);

  function changeKind(next: PurchaseDocumentKind, nextStatus = '', unbilled = false) {
    setKind(next);
    setStatus(nextStatus);
    setNeedsInvoiceMatching(unbilled);
    setOffset(0);
    setCurrent(null);
    setSelection('');
    setForm(null);
  }

  function saved(destination: PurchaseDocumentKind, id: string) {
    changeKind(destination);
    setSelection(id);
    setRefresh((value) => value + 1);
    onMessage('Purchase document saved.', 'success');
  }

  async function transition(action: string) {
    if (!current || busy) return;
    setBusy(true);
    try {
      if (current.kind === 'INVOICE' && current.status === 'DRAFT') {
        if (action === 'POST')
          await api.postPurchaseInvoiceDraft(tenantId, current.id, current.version);
        else await api.cancelPurchaseInvoiceDraft(tenantId, current.id, current.version, reason);
      } else if (action === 'REVERSE' && current.kind !== 'ORDER') {
        await api.reversePurchaseDocument(tenantId, current.kind, current.id, {
          version: current.version,
          reason
        });
      } else {
        await api.transitionPurchaseOrder(tenantId, current.id, action, {
          version: current.version,
          reason: reason || undefined
        });
      }
      setReason('');
      setRefresh((value) => value + 1);
    } catch (err) {
      onMessage(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  if (!warehouse)
    return <section className="panel">Select an organization with an assigned warehouse.</section>;
  const showOrderFlow =
    current?.kind === 'ORDER' &&
    ['CONFIRMED', 'PARTIALLY_RECEIVED', 'FULLY_RECEIVED', 'CLOSED'].includes(current.status);
  return (
    <div className="sv-transaction-workspace">
      {!form && !selection && (
        <section className="panel sv-list-surface">
          <div className="sv-page-header">
            <h2>{dashboard ? 'Purchase Dashboard' : titles[kind]}</h2>
            <div className="actions sv-page-actions">
              {kind === 'ORDER' && (
                <button type="button" className="primary" onClick={() => setForm('new')}>
                  + New purchase order
                </button>
              )}
              {kind === 'INVOICE' && (
                <button type="button" className="primary" onClick={() => setForm('direct')}>
                  + Direct purchase
                </button>
              )}
            </div>
          </div>
          {dashboard && (
            <div className="actions">
              <button type="button" onClick={() => changeKind('ORDER', 'PENDING_APPROVAL')}>
                Pending approvals
              </button>
              <button type="button" onClick={() => changeKind('ORDER', 'CONFIRMED')}>
                Orders awaiting first receipt
              </button>
              <button type="button" onClick={() => changeKind('ORDER', 'PARTIALLY_RECEIVED')}>
                Partial receipts
              </button>
              <button type="button" onClick={() => changeKind('RECEIPT', 'POSTED', true)}>
                Receipts pending invoice matching
              </button>
            </div>
          )}
          <div style={formGridStyle}>
            <label>
              Warehouse
              <select
                aria-label="Purchase warehouse"
                value={warehouse.id}
                onChange={(event) => {
                  setWarehouseId(event.target.value);
                  changeKind(kind);
                }}
              >
                {warehouses.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Document type
              <select
                value={kind}
                onChange={(event) => changeKind(event.target.value as PurchaseDocumentKind)}
              >
                {Object.entries(titles).map(([value, title]) => (
                  <option key={value} value={value}>
                    {title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Search by number or reference
              <input
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setOffset(0);
                }}
              />
            </label>
            <label>
              Status
              <select
                value={status}
                onChange={(event) => {
                  setStatus(event.target.value);
                  setOffset(0);
                }}
              >
                <option value="">All statuses</option>
                {(kind === 'ORDER'
                  ? [
                      'DRAFT',
                      'PENDING_APPROVAL',
                      'APPROVED',
                      'CONFIRMED',
                      'PARTIALLY_RECEIVED',
                      'FULLY_RECEIVED',
                      'CLOSED',
                      'CANCELLED'
                    ]
                  : ['DRAFT', 'POSTED', 'REVERSED']
                ).map((state) => (
                  <option key={state} value={state}>
                    {stateLabel(state)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <RecordList
            records={items.map((item) => ({
              id: item.id,
              name: item.reference ? `${item.number} · ${item.reference}` : item.number,
              status: stateLabel(item.status)
            }))}
            loading={loading}
            paginate={false}
            searchable={false}
            showFilters={false}
            showSelection={false}
            onOpen={(item) => {
              if (selection !== item.id) setCurrent(null);
              setSelection(item.id);
              setForm(null);
            }}
          />
          <div className="actions sv-list-pagination">
            <button
              type="button"
              disabled={offset === 0 || loading}
              onClick={() => setOffset(offset - PAGE_SIZE)}
            >
              Previous page
            </button>
            <button
              type="button"
              disabled={!hasMore || loading}
              onClick={() => setOffset(offset + PAGE_SIZE)}
            >
              Next page
            </button>
          </div>
        </section>
      )}
      {error &&
        (isAccessDeniedMessage(error) ? (
          <AccessBlockedNotice moduleTitle={titles[kind]} error={error} />
        ) : (
          <p role="alert">{error}</p>
        ))}
      {form && (
        <div className="actions sv-form-back">
          <button type="button" onClick={() => setForm(null)}>
            ← Back to {selection ? 'document' : 'list'}
          </button>
        </div>
      )}
      {form && (form === 'new' || form === 'edit' || form === 'direct') && (
        <PurchaseOrderForm
          key={`${form}:${current?.id ?? ''}`}
          api={api}
          tenantId={tenantId}
          warehouse={warehouse}
          direct={form === 'direct'}
          editing={form === 'edit' ? (current ?? undefined) : undefined}
          onSaved={(id) => saved(form === 'direct' ? 'INVOICE' : 'ORDER', id)}
          onError={(message) => onMessage(message, 'error')}
        />
      )}
      {current &&
        (form === 'receive' || form === 'invoice' || form === 'return' || form === 'debit') && (
          <PurchasePostingForm
            key={`${current.id}:${form}`}
            api={api}
            tenantId={tenantId}
            source={current}
            action={form}
            onSaved={(id) =>
              saved(
                form === 'receive'
                  ? 'RECEIPT'
                  : form === 'invoice'
                    ? 'INVOICE'
                    : form === 'return'
                      ? 'RETURN'
                      : 'DEBIT_NOTE',
                id
              )
            }
            onError={(message) => onMessage(message, 'error')}
          />
        )}
      {!form && selection && (
        <div className="sv-detail-view">
          <button
            type="button"
            className="sv-back-link"
            onClick={() => {
              setSelection('');
              setCurrent(null);
            }}
          >
            ← Back to list
          </button>
          {!current && (
            <div className="panel sv-empty-state" role="status">
              Document details are loading or unavailable.
            </div>
          )}
        </div>
      )}
      {!form && current && current.id === selection && (
        <div>
          <RecordDetail
            title={current.number}
            highlights={[
              { label: 'Status', value: stateLabel(current.status) },
              { label: 'Date', value: current.document_date },
              {
                label: 'Total',
                value:
                  current.total === null ? 'Restricted' : `${current.currency} ${current.total}`
              }
            ]}
            fields={{
              'Supplier reference': current.reference ?? '—',
              'Payment terms': current.payment_terms || '—',
              'Expected delivery': current.expected_delivery_date ?? '—',
              Remarks: current.remarks || '—'
            }}
            actions={
              <div className="actions">
                {current.kind === 'ORDER' && current.status === 'DRAFT' && (
                  <>
                    <button type="button" onClick={() => setForm('edit')}>
                      Edit draft
                    </button>
                    <button type="button" disabled={busy} onClick={() => void transition('SUBMIT')}>
                      Submit for approval
                    </button>
                  </>
                )}
                {current.kind === 'ORDER' && current.status === 'PENDING_APPROVAL' && (
                  <button type="button" disabled={busy} onClick={() => void transition('APPROVE')}>
                    Approve
                  </button>
                )}
                {current.kind === 'ORDER' && current.status === 'APPROVED' && (
                  <button type="button" disabled={busy} onClick={() => void transition('CONFIRM')}>
                    Confirm
                  </button>
                )}
                {current.kind === 'ORDER' && current.status === 'FULLY_RECEIVED' && (
                  <button type="button" disabled={busy} onClick={() => void transition('CLOSE')}>
                    Close order
                  </button>
                )}
                {showOrderFlow && (
                  <>
                    {['CONFIRMED', 'PARTIALLY_RECEIVED'].includes(current.status) && (
                      <button type="button" onClick={() => setForm('receive')}>
                        Receive stock
                      </button>
                    )}
                    <button type="button" onClick={() => setForm('invoice')}>
                      Match invoice
                    </button>
                  </>
                )}
                {current.kind === 'INVOICE' && current.status === 'DRAFT' && (
                  <button type="button" disabled={busy} onClick={() => void transition('POST')}>
                    Post invoice draft
                  </button>
                )}
                {current.status === 'POSTED' && current.kind === 'RECEIPT' && (
                  <button type="button" onClick={() => setForm('return')}>
                    Return stock
                  </button>
                )}
                {current.status === 'POSTED' && current.kind === 'RETURN' && (
                  <button type="button" onClick={() => setForm('debit')}>
                    Issue buyer debit note
                  </button>
                )}
                {(current.status === 'POSTED' ||
                  (current.kind === 'INVOICE' && current.status === 'DRAFT') ||
                  (current.kind === 'ORDER' &&
                    ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'CONFIRMED'].includes(
                      current.status
                    ))) && (
                  <>
                    <label>
                      Reason for cancellation or reversal
                      <input value={reason} onChange={(event) => setReason(event.target.value)} />
                    </label>
                    <button
                      type="button"
                      disabled={busy || reason.trim().length < 3}
                      onClick={() =>
                        void transition(
                          current.kind === 'ORDER' || current.status === 'DRAFT'
                            ? 'CANCEL'
                            : 'REVERSE'
                        )
                      }
                    >
                      {current.kind === 'ORDER'
                        ? 'Cancel order'
                        : current.status === 'DRAFT'
                          ? 'Cancel draft'
                          : 'Reverse document'}
                    </button>
                  </>
                )}
              </div>
            }
          />
          <section className="panel">
            <h3>Lines</h3>
            <RecordList
              records={current.lines.map((line) => ({
                id: line.id,
                name:
                  `Line ${line.line_number} · quantity ${line.quantity}` +
                  (line.outstanding_base_quantity
                    ? ` · outstanding ${line.outstanding_base_quantity} base units`
                    : ''),
                status: line.gross_amount === null ? '' : `${current.currency} ${line.gross_amount}`
              }))}
            />
            <h3>History</h3>
            <ul>
              {current.history.map((entry) => (
                <li key={entry.version}>
                  {stateLabel(entry.action)} · {stateLabel(entry.status)} ·{' '}
                  {new Date(entry.created_at).toLocaleString()}
                  {entry.reason && ` · ${entry.reason}`}
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </div>
  );
}
