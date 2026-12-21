import { useState } from 'react';

const REPORTS = [
  { group: 'Financial statements', title: 'Trial Balance', description: 'Account opening balances, debit and credit movements, and closing balances.', route: 'trial-balance' },
  { group: 'Financial statements', title: 'Profit & Loss', description: 'Revenue, cost of goods sold and expenses for the selected period.', route: 'profit-loss' },
  { group: 'Financial statements', title: 'Balance Sheet', description: 'Assets, liabilities and equity as of the selected date.', route: 'balance-sheet' },
  { group: 'Ledgers & outstanding', title: 'General Ledger', description: 'Posted journal movements, account filters and running balances.', route: 'general-ledger' },
  { group: 'Ledgers & outstanding', title: 'Customer Ledger', description: 'Customer transactions, receipts, credit notes and outstanding items.', route: 'customer-ledger' },
  { group: 'Ledgers & outstanding', title: 'Supplier Ledger', description: 'Supplier transactions, payments and outstanding items.', route: 'supplier-ledger' },
  { group: 'Ledgers & outstanding', title: 'Receivable Aging', description: 'Customer outstanding by due date and historical as-of date.', route: 'receivable-aging' },
  { group: 'Ledgers & outstanding', title: 'Payable Aging', description: 'Supplier outstanding by due date and historical as-of date.', route: 'payable-aging' },
  { group: 'Cash & bank', title: 'Cash Book', description: 'Posted cash receipts, payments and opening and closing balances.', route: 'cash-book' },
  { group: 'Cash & bank', title: 'Bank Book', description: 'Posted movements for the selected bank ledger.', route: 'bank-book' },
  { group: 'Cash & bank', title: 'Bank Reconciliation', description: 'Statement matches, partial reconciliation and remaining differences.', route: 'bank-reconciliation' },
  { group: 'Operations', title: 'Sales Dashboard', description: 'Sales documents and operational totals from the sales service.', route: 'sales-dashboard' },
  { group: 'Operations', title: 'Purchase Dashboard', description: 'Purchase documents and operational totals from the purchase service.', route: 'purchase-dashboard' },
  { group: 'Operations', title: 'Stock Overview', description: 'Stock availability, warehouses and valuation from inventory records.', route: 'stock-overview' },
  { group: 'Operations', title: 'Stock Ledger', description: 'Authoritative stock receipts, issues and transaction history.', route: 'stock-ledger' },
  { group: 'Operations', title: 'Distribution Reports', description: 'Distribution performance, fulfilment and collection reporting.', route: 'distribution-reports' },
  { group: 'Verification', title: 'Journal Register', description: 'Journal entries, status and source document drill-down.', route: 'journal-entries' },
  { group: 'Verification', title: 'Accounting Events', description: 'Pending, failed and processed events with linked journals.', route: 'accounting-events' }
] as const;

/** Navigation to existing secured report workspaces; no second reporting engine. */
export function ReportDirectory({ onOpenRoute }: { onOpenRoute: (route: string) => void }) {
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('');
  const groups = [...new Set(REPORTS.map((report) => report.group))];
  const visible = REPORTS.filter((report) => (!group || report.group === group) && `${report.title} ${report.description} ${report.group}`.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <section className="panel report-directory" aria-label="Report directory">
      <div className="report-directory-toolbar">
        <label>Find a report<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search ledgers, stock, statements…" /></label>
        <label>Category<select aria-label="Category" value={group} onChange={(event) => setGroup(event.target.value)}><option value="">All categories</option>{groups.map((name) => <option key={name}>{name}</option>)}</select></label>
        <span className="rdms-muted" aria-live="polite">{visible.length} reports</span>
      </div>
      <p className="field-hint">Reports open in a workspace tab with their existing filters, print and export actions. Your current permissions apply.</p>
      {visible.length === 0 ? <div className="report-directory-empty"><h2>No matching reports</h2><p>Try a different search or category.</p><button type="button" onClick={() => { setQuery(''); setGroup(''); }}>Clear filters</button></div> : (
        <div className="data-panel"><table className="data-table"><thead><tr><th>Report</th><th>Category</th><th>Includes</th><th><span className="sr-only">Open report</span></th></tr></thead><tbody>{visible.map((report) => <tr key={report.route}><td><button className="report-name" type="button" onClick={() => onOpenRoute(report.route)}>{report.title}</button></td><td>{report.group}</td><td>{report.description}</td><td><button type="button" aria-label={`Open ${report.title}`} onClick={() => onOpenRoute(report.route)}>Open →</button></td></tr>)}</tbody></table></div>
      )}
    </section>
  );
}
