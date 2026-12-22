import { useEffect, useState, type FormEvent } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  PurchaseDocumentDetail,
  PurchaseDocumentLine,
  PurchaseDocumentSummary,
  WarehouseLocationDto
} from '@sv/shared-types';
import { formGridStyle } from '../master-data/masterDataShared.js';

export type PostingAction = 'receive' | 'invoice' | 'return' | 'debit';
type Api = ReturnType<typeof createApiClient>;

function sourceLabel(document: PurchaseDocumentDetail, line: PurchaseDocumentLine) {
  return `${document.number} · line ${line.line_number} (${line.quantity})`;
}

export function PurchasePostingForm({
  api,
  tenantId,
  source,
  action,
  onSaved,
  onError
}: {
  api: Api;
  tenantId: string;
  source: PurchaseDocumentDetail;
  action: PostingAction;
  onSaved: (id: string) => void;
  onError: (message: string) => void;
}) {
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [reference, setReference] = useState('');
  const [reason, setReason] = useState('');
  const [invoiceId, setInvoiceId] = useState('');
  const [invoices, setInvoices] = useState<PurchaseDocumentSummary[]>([]);
  const [sourceDocs, setSourceDocs] = useState([source]);
  const [quantity, setQuantity] = useState<Record<string, string>>({});
  const [batch, setBatch] = useState('');
  const [serials, setSerials] = useState('');
  const [locationId, setLocationId] = useState('');
  const [manufacturing, setManufacturing] = useState('');
  const [expiry, setExpiry] = useState('');
  const [damaged, setDamaged] = useState(false);
  const [rejected, setRejected] = useState('');
  const [freight, setFreight] = useState('0');
  const [charges, setCharges] = useState('0');
  const [rounding, setRounding] = useState('0');
  const [locations, setLocations] = useState<WarehouseLocationDto[]>([]);
  const [matching, setMatching] = useState<'TWO_WAY' | 'THREE_WAY'>('THREE_WAY');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(action === 'invoice');
  const [loadError, setLoadError] = useState('');
  const [idempotencyKey] = useState(() => crypto.randomUUID());

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        if (action === 'receive') {
          const result = await api.listWarehouseLocations(tenantId, {
            warehouseId: source.warehouse_id,
            activeOnly: true
          });
          if (active) setLocations(result);
        }
        if (action === 'invoice') {
          const policy = await api.getPurchaseMatchPolicy(tenantId, source.organization_id);
          if (active) setMatching(policy.matching);
          if (policy.matching === 'THREE_WAY') {
            const receipts = await api.listPurchaseDocuments(tenantId, {
              kind: 'RECEIPT',
              warehouseId: source.warehouse_id,
              orderId: source.id,
              status: 'POSTED',
              limit: 100
            });
            const dataset = await Promise.all(
              receipts.items.map((receipt) =>
                api.getPurchaseDocument(tenantId, 'RECEIPT', receipt.id)
              )
            );
            if (active) setSourceDocs(dataset);
          }
        }
        if (action === 'return') {
          const dataset = await api.listPurchaseDocuments(tenantId, {
            kind: 'INVOICE',
            warehouseId: source.warehouse_id,
            orderId: source.order_id ?? undefined,
            status: 'POSTED',
            limit: 100
          });
          if (active)
            setInvoices(
              dataset.items.filter((invoice) =>
                source.order_id
                  ? invoice.order_id === source.order_id
                  : invoice.source_document_id === source.id
              )
            );
        }
      } catch (error) {
        if (active) setLoadError(error instanceof Error ? error.message : String(error));
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [api, tenantId, source, action]);

  const candidates = sourceDocs.flatMap((document) =>
    document.lines.map((line) => ({ document, line }))
  );
  const [selected, setSelected] = useState(source.lines[0]?.id ?? '');
  const titles: Record<PostingAction, string> = {
    receive: 'Post goods receipt',
    invoice: 'Match and post invoice',
    return: 'Post purchase return',
    debit: 'Issue buyer debit note'
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const draft = submitter instanceof HTMLButtonElement && submitter.value === 'draft';
    try {
      const base = { documentDate: date, reference, idempotencyKey };
      const serialNumbers = serials
        .split(',')
        .map((serial) => serial.trim())
        .filter(Boolean);
      let response;
      if (action === 'receive') {
        response = await api.postPurchaseReceipt(tenantId, source.id, {
          ...base,
          lines: [
            {
              orderLineId: selected,
              quantity: quantity[selected] ?? '',
              rejectedQuantity: rejected || undefined,
              locationId: locationId || undefined,
              batchNumber: batch || undefined,
              damaged,
              manufacturingDate: manufacturing || undefined,
              expiryDate: expiry || undefined,
              serialNumbers
            }
          ]
        });
      } else if (action === 'invoice') {
        response = await (draft ? api.savePurchaseInvoiceDraft : api.postPurchaseInvoice)(
          tenantId,
          source.id,
          {
            ...base,
            matching,
            freight,
            additionalCharges: charges,
            rounding,
            lines: candidates
              .filter(({ line }) => quantity[line.id]?.trim())
              .map(({ line }) => ({ sourceLineId: line.id, quantity: quantity[line.id]! }))
          }
        );
      } else if (action === 'return') {
        response = await api.postPurchaseReturn(tenantId, source.id, {
          ...base,
          invoiceId: invoiceId || undefined,
          reason,
          lines: [{ receiptLineId: selected, quantity: quantity[selected] ?? '', serialNumbers }]
        });
      } else {
        response = await api.issueSupplierDebitNote(tenantId, source.id, base);
      }
      onSaved(response.id);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="panel sv-record-form" onSubmit={(event) => void submit(event)}>
      <h3>
        {titles[action]} · {source.number}
      </h3>
      {loadError && <p role="alert">{loadError}</p>}
      <div style={formGridStyle}>
        <label>
          Document date
          <input
            type="date"
            required
            min={source.document_date}
            value={date}
            onChange={(event) => setDate(event.target.value)}
          />
        </label>
        <label>
          Reference
          <input
            required
            maxLength={120}
            value={reference}
            onChange={(event) => setReference(event.target.value)}
          />
        </label>
        {(action === 'receive' || action === 'return') && (
          <>
            <label>
              Source line
              <select
                required
                value={selected}
                onChange={(event) => setSelected(event.target.value)}
              >
                {candidates.map(({ document, line }) => (
                  <option key={line.id} value={line.id}>
                    {sourceLabel(document, line)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Quantity
              <input
                required
                inputMode="decimal"
                value={quantity[selected] ?? ''}
                onChange={(event) => setQuantity({ ...quantity, [selected]: event.target.value })}
              />
            </label>
            <label>
              Serial numbers, comma separated
              <input value={serials} onChange={(event) => setSerials(event.target.value)} />
            </label>
          </>
        )}
        {action === 'receive' && (
          <>
            <label>
              Rejected quantity
              <input
                inputMode="decimal"
                value={rejected}
                onChange={(event) => setRejected(event.target.value)}
              />
            </label>
            <label>
              Storage location
              <select value={locationId} onChange={(event) => setLocationId(event.target.value)}>
                <option value="">Default warehouse location</option>
                {locations
                  .filter((location) => location.active)
                  .map((location) => (
                    <option key={location.id} value={location.id}>
                      {location.code} · {location.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              <input
                type="checkbox"
                checked={damaged}
                onChange={(event) => setDamaged(event.target.checked)}
              />{' '}
              Damaged stock
            </label>
            <label>
              Batch number
              <input value={batch} onChange={(event) => setBatch(event.target.value)} />
            </label>
            <label>
              Manufacturing date
              <input
                type="date"
                value={manufacturing}
                onChange={(event) => setManufacturing(event.target.value)}
              />
            </label>
            <label>
              Expiry date
              <input
                type="date"
                value={expiry}
                onChange={(event) => setExpiry(event.target.value)}
              />
            </label>
          </>
        )}
        {action === 'invoice' && (
          <>
            {candidates.map(({ document, line }) => (
              <label key={line.id}>
                Quantity for {sourceLabel(document, line)}
                <input
                  inputMode="decimal"
                  value={quantity[line.id] ?? ''}
                  onChange={(event) => setQuantity({ ...quantity, [line.id]: event.target.value })}
                />
              </label>
            ))}
            <label>
              Freight
              <input
                inputMode="decimal"
                value={freight}
                onChange={(event) => setFreight(event.target.value)}
              />
            </label>
            <label>
              Additional charges
              <input
                inputMode="decimal"
                value={charges}
                onChange={(event) => setCharges(event.target.value)}
              />
            </label>
            <label>
              Rounding adjustment
              <input
                inputMode="decimal"
                value={rounding}
                onChange={(event) => setRounding(event.target.value)}
              />
            </label>
          </>
        )}
        {action === 'return' && (
          <>
            <label>
              Matched invoice
              <select value={invoiceId} onChange={(event) => setInvoiceId(event.target.value)}>
                <option value="">Unbilled receipt</option>
                {invoices.map((invoice) => (
                  <option key={invoice.id} value={invoice.id}>
                    {invoice.number}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Reason
              <input
                required
                minLength={3}
                maxLength={300}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </label>
          </>
        )}
        {action === 'invoice' && (
          <button
            type="submit"
            value="draft"
            disabled={busy || loading || Boolean(loadError) || !candidates.length}
          >
            Save invoice draft
          </button>
        )}
        <button
          type="submit"
          disabled={
            busy || loading || Boolean(loadError) || (action === 'invoice' && !candidates.length)
          }
        >
          {titles[action]}
        </button>
      </div>
    </form>
  );
}
