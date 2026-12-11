import { useState } from 'react';
import { createPortal } from 'react-dom';
import type { SalesDocumentDetail, PosSession } from '@sv/shared-types';
import { formatScaledDecimal, parseDecimalScaled } from '@sv/shared-types';
function words(n: bigint): string {
  const small = [
    'zero',
    'one',
    'two',
    'three',
    'four',
    'five',
    'six',
    'seven',
    'eight',
    'nine',
    'ten',
    'eleven',
    'twelve',
    'thirteen',
    'fourteen',
    'fifteen',
    'sixteen',
    'seventeen',
    'eighteen',
    'nineteen'
  ];
  if (n < 20n) return small[Number(n)]!;
  if (n < 100n)
    return (
      ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'][
        Number(n / 10n)
      ]! + (n % 10n ? ' ' + words(n % 10n) : '')
    );
  for (const [v, s] of [
    [10000000n, 'crore'],
    [100000n, 'lakh'],
    [1000n, 'thousand'],
    [100n, 'hundred']
  ] as const)
    if (n >= v) return words(n / v) + ' ' + s + (n % v ? ' ' + words(n % v) : '');
  return '';
}
export function SalesPrint({
  document: d,
  onClose
}: {
  document: SalesDocumentDetail;
  onClose: () => void;
}) {
  const [size, setSize] = useState('A4');
  const org = d.organization_snapshot,
    party = d.party_snapshot;
  const amount = parseDecimalScaled(d.total ?? '0', 2);
  const taxFields = [
    'taxable_amount',
    'cgst_amount',
    'sgst_amount',
    'igst_amount',
    'cess_amount'
  ] as const;
  const taxTotals = Object.fromEntries(
    taxFields.map((field) => [
      field,
      formatScaledDecimal(
        d.lines.reduce(
          (sum, line) => sum + parseDecimalScaled(line.tax_snapshot?.[field] ?? '0', 4),
          0n
        ),
        4,
        2
      )
    ])
  );
  const address = (a: unknown) =>
    a && typeof a === 'object'
      ? Object.values(a)
          .filter((v) => typeof v === 'string')
          .join(', ')
      : '';
  return createPortal(
    <div className="sales-print-overlay">
      <div className="sales-print-toolbar">
        <label>
          Paper{' '}
          <select value={size} onChange={(e) => setSize(e.target.value)}>
            <option>A4</option>
            <option>80mm</option>
            <option>58mm</option>
          </select>
        </label>
        <button type="button" onClick={() => window.print()}>
          Print / Save PDF
        </button>
        <button type="button" onClick={onClose}>
          Close preview
        </button>
        <p>
          Choose “Save as PDF” in the browser print dialog. External payment references are
          unverified.
        </p>
      </div>
      <style>{`@media print { @page { size:${size === 'A4' ? 'A4' : size + ' 200mm'}; margin:${size === 'A4' ? '8mm' : '2mm'}; } body {background:white!important;margin:0!important;} body > :not(.sales-print-overlay) {display:none!important;} .sales-print-overlay {position:static!important;inset:auto!important;padding:0!important;overflow:visible!important;background:white!important;} .sales-print-sheet {position:static!important;width:100%!important;max-width:100%!important;box-sizing:border-box;padding:0!important;margin:0!important;color:#111;background:white;font-size:${size === 'A4' ? '12pt' : '8pt'};} .sales-print-sheet table {width:100%;table-layout:fixed;overflow-wrap:anywhere;} .sales-print-sheet td,.sales-print-sheet th {padding:3px;} .sales-print-toolbar {display:none;} .sales-print-sheet tr,.sales-thermal-item {break-inside:avoid;page-break-inside:avoid;} .sales-thermal-item {border-bottom:1px solid #bbb;padding:3px 0;display:grid;gap:2px;} }`}</style>
      <article
        className="sales-print-sheet"
        style={{
          width: size === 'A4' ? '190mm' : size,
          padding: '5mm',
          background: 'white',
          color: '#111',
          margin: 'auto'
        }}
      >
        {typeof org.logo_url === 'string' && /^https:\/\//.test(org.logo_url) && (
          <img src={org.logo_url} alt="Company logo" style={{ maxWidth: 120, maxHeight: 60 }} />
        )}
        <h2>{String(org.legal_name ?? org.name ?? '')}</h2>
        <p>{address(org.address_json)}</p>
        <p>GSTIN: {String(org.gstin ?? 'Unregistered')}</p>
        <h3>{d.kind === 'INVOICE' ? 'Tax invoice' : d.kind.replaceAll('_', ' ')}</h3>
        <p>
          {d.number} · {d.document_date} · {d.status}
        </p>
        <strong>{String(party.name ?? 'Walk-in customer')}</strong>
        <p>GSTIN: {String(party.gstin ?? 'Unregistered')}</p>
        <p>{address(party.billing)}</p>
        <p>Ship to: {address(party.shipping)}</p>
        <p>Place of supply: {String(d.terms_snapshot.placeOfSupply ?? '')}</p>
        {size === 'A4' ? (
          <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th>Item / HSN</th>
                <th>Qty / UOM</th>
                <th>Rate</th>
                <th>Discount</th>
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              {d.lines.map((l) => (
                <tr key={l.id}>
                  <td>
                    {String(l.product_snapshot.name ?? '')}
                    <br />
                    {String(l.product_snapshot.hsn ?? '')}
                  </td>
                  <td>
                    {l.quantity} {String(l.product_snapshot.uom ?? '')}
                  </td>
                  <td>{l.unit_price}</td>
                  <td>{l.unit_discount}</td>
                  <td>{l.gross_amount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="sales-thermal-items">
            {d.lines.map((l) => (
              <div className="sales-thermal-item" key={l.id}>
                <strong>{String(l.product_snapshot.name ?? '')}</strong>
                <span>HSN {String(l.product_snapshot.hsn ?? '—')}</span>
                <span>
                  {l.quantity} {String(l.product_snapshot.uom ?? '')} × {l.unit_price} · Discount{' '}
                  {l.unit_discount}
                </span>
                <strong>{l.gross_amount}</strong>
              </div>
            ))}
          </div>
        )}
        <p className="sales-tax-summary">
          Taxable {taxTotals.taxable_amount}; CGST {taxTotals.cgst_amount}; SGST{' '}
          {taxTotals.sgst_amount}; IGST {taxTotals.igst_amount}; Cess {taxTotals.cess_amount}
        </p>
        <h3>
          {d.currency} {d.total}
        </h3>
        <p>
          Rupees {words(amount / 100n)}
          {amount % 100n ? ' and ' + words(amount % 100n) + ' paise' : ''} only
        </p>
        {d.payments?.map((p, i) => (
          <p key={i}>
            {p.method}: {p.amount} · {p.reference ?? 'Cash'} ·{' '}
            {p.verification_status.replaceAll('_', ' ')}
          </p>
        ))}
        <p>
          Recorded payments: {d.balance?.paid} · Remaining: {d.balance?.remaining}
        </p>
        <p>{d.remarks}</p>
        <p>No IRN or e-way bill has been generated.</p>
      </article>
    </div>,
    document.body
  );
}

export function PosSessionPrint({
  session,
  onClose
}: {
  session: PosSession;
  onClose: () => void;
}) {
  return createPortal(
    <div className="sales-print-overlay">
      <div className="sales-print-toolbar">
        <button type="button" onClick={() => window.print()}>
          Print / Save PDF
        </button>
        <button type="button" onClick={onClose}>
          Close preview
        </button>
      </div>
      <style>{`@media print { @page {size:A4;margin:12mm;} body > :not(.sales-print-overlay) {display:none!important;} .sales-print-overlay {position:static!important;padding:0!important;background:white!important;overflow:visible!important;} .sales-print-toolbar {display:none;} .sales-print-sheet tr,.sales-thermal-item {break-inside:avoid;page-break-inside:avoid;} .sales-thermal-item {border-bottom:1px solid #bbb;padding:3px 0;display:grid;gap:2px;} }`}</style>
      <article
        className="sales-print-sheet"
        style={{ background: 'white', color: '#111', padding: 24, maxWidth: 760, margin: 'auto' }}
      >
        <h2>POS session summary</h2>
        <h3>
          {session.name} · {session.status}
        </h3>
        <p>Opening cash: {session.opening_cash}</p>
        <p>Expected cash: {session.expected_cash}</p>
        <p>Declared closing cash: {session.declared_cash ?? 'Open'}</p>
        <p>Variance: {session.variance ?? 'Open'}</p>
        {session.totals?.map((t) => (
          <p key={t.method}>
            {t.method}: {t.amount} · Change: {t.change}
          </p>
        ))}
        <p>
          Operational cashier declarations. Payment references are not verified bank settlements.
        </p>
      </article>
    </div>,
    document.body
  );
}
