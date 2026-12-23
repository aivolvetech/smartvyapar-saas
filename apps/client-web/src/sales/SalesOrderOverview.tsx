import type { SalesOrderMonth, SalesOrderMonthlySummary } from '@sv/shared-types';
import { formatScaledDecimal, parseDecimalScaled } from '@sv/shared-types';

export const businessMonth = () => {
  const parts = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: 'numeric'
  }).formatToParts(new Date());
  return {
    year: Number(parts.find((p) => p.type === 'year')?.value),
    month: Number(parts.find((p) => p.type === 'month')?.value)
  };
};
export const monthName = (month: number) =>
  new Intl.DateTimeFormat('en-IN', { month: 'long', timeZone: 'UTC' }).format(
    new Date(Date.UTC(2020, month - 1, 1))
  );
export function monthBounds(year: number, month: number) {
  const prefix = `${year}-${String(month).padStart(2, '0')}`;
  return {
    start: `${prefix}-01`,
    end: `${prefix}-${new Date(Date.UTC(year, month, 0)).getUTCDate()}`
  };
}
const countOrders = (months: SalesOrderMonth[], statuses?: string[]) =>
  months.reduce(
    (sum, m) =>
      sum +
      m.states
        .filter((s) => !statuses || statuses.includes(s.status))
        .reduce((n, s) => n + s.count, 0),
    0
  );
const amount = (months: SalesOrderMonth[], key: 'orderAmount' | 'linkedPostedInvoiceAmount') =>
  months.some((m) => m[key] === null)
    ? null
    : formatScaledDecimal(
        months.reduce((sum, m) => sum + parseDecimalScaled(m[key]!, 4), 0n),
        4,
        4
      );
export function inr(value: string | null) {
  if (value === null) return 'Restricted';
  const [whole, fraction = ''] = formatScaledDecimal(parseDecimalScaled(value, 4), 4, 2).split('.');
  const grouped = new Intl.NumberFormat('en-IN').format(BigInt(whole!));
  return `₹${grouped}.${fraction}`;
}
export function SalesOrderOverview({
  data,
  year,
  month,
  loading,
  error,
  onYear,
  onMonth,
  onRefresh
}: {
  data: SalesOrderMonthlySummary | null;
  year: number;
  month: number | null;
  loading: boolean;
  error: string;
  onYear: (v: number) => void;
  onMonth: (v: number | null) => void;
  onRefresh: () => void;
}) {
  const current = businessMonth();
  const months = data?.year === year ? data.months : null;
  const period = months?.filter((m) => !month || m.month === month);
  const available = !loading && !error && !!period?.length;
  const card = (label: string, value: string | number, note: string) => (
    <div className="sales-order-kpi" key={label}>
      <span>{label}</span>
      <strong>{available ? value : '—'}</strong>
      <small>{note}</small>
    </div>
  );
  return (
    <div className="sales-order-overview">
      <div className="sales-order-period">
        <div className="sales-actions">
          {month && (
            <button type="button" onClick={() => onMonth(null)}>
              ← All months
            </button>
          )}
          <h3>{month ? `${monthName(month)} ${year}` : `Sales overview · ${year}`}</h3>
        </div>
        <div className="sales-actions">
          <label className="sales-period-label">
            Year{' '}
            <select
              aria-label="Sales year"
              value={year}
              onChange={(e) => onYear(Number(e.target.value))}
            >
              {Array.from({ length: current.year - 1900 + 2 }, (_, i) => current.year + 1 - i).map(
                (y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                )
              )}
            </select>
          </label>
          {month && (
            <select
              aria-label="Sales month"
              value={month}
              onChange={(e) => onMonth(Number(e.target.value))}
            >
              {Array.from({ length: 12 }, (_, i) => (
                <option key={i + 1} value={i + 1}>
                  {monthName(i + 1)}
                </option>
              ))}
            </select>
          )}
          <button type="button" onClick={onRefresh}>
            Refresh
          </button>
        </div>
      </div>
      <div className="sales-order-kpis" aria-label="Period totals, before list filters">
        {card('Total orders', countOrders(period ?? []), 'Order date')}
        {card('Order value', inr(amount(period ?? [], 'orderAmount')), 'All order statuses')}
        {card('Draft orders', countOrders(period ?? [], ['DRAFT']), 'Awaiting submission')}
        {card(
          'Confirmed / fulfilled',
          countOrders(period ?? [], ['CONFIRMED', 'PARTIALLY_FULFILLED', 'FULFILLED', 'CLOSED']),
          'Order progress'
        )}
        {card('Cancelled orders', countOrders(period ?? [], ['CANCELLED']), 'Cancelled')}
        {card(
          'Linked posted sales',
          inr(amount(period ?? [], 'linkedPostedInvoiceAmount')),
          'Invoice date · excludes POS-only'
        )}
      </div>
      {error && (
        <p className="sales-error" role="alert">
          Unable to load monthly summary: {error}. Select Refresh to retry.
        </p>
      )}
      {!month && (
        <section className="panel sales-month-panel">
          <div className="sales-month-heading">
            <h3>Monthly sales order summary</h3>
            <span>Select a month to view orders</span>
          </div>
          {loading && <p role="status">Loading monthly summary…</p>}
          <div className="sales-table">
            <table className="sales-month-table">
              <thead>
                <tr>
                  <th>Month</th>
                  <th>Orders</th>
                  <th>Order value</th>
                  <th>Linked posted invoice amount</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: 12 }, (_, i) => i + 1).map((monthNumber) => {
                  const m = available
                    ? months?.find((row) => row.month === monthNumber)
                    : undefined;
                  return (
                    <tr key={monthNumber}>
                      <td>
                        <button
                          type="button"
                          className="sales-month-link"
                          onClick={() => onMonth(monthNumber)}
                        >
                          {monthName(monthNumber)}
                        </button>
                        {current.year === year && current.month === monthNumber && (
                          <span className="sales-current-month">Current</span>
                        )}
                      </td>
                      <td>{m ? countOrders([m]) : '—'}</td>
                      <td>{m ? inr(m.orderAmount) : '—'}</td>
                      <td>{m ? inr(m.linkedPostedInvoiceAmount) : '—'}</td>
                      <td>
                        <button
                          type="button"
                          onClick={() => onMonth(monthNumber)}
                          aria-label={`View ${monthName(monthNumber)} orders`}
                        >
                          View orders →
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="sales-month-note">
            Order counts and values use the order date (including drafts and cancellations). Linked
            posted invoice amount uses the invoice date, excludes standalone invoices and does not
            deduct credit notes.
          </p>
        </section>
      )}
    </div>
  );
}
