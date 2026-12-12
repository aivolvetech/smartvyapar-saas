import { useEffect, useMemo, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type { OrganizationDto } from '@sv/shared-types';
import './accounting.css';

type ApiClient = ReturnType<typeof createApiClient>;
type Row = Record<string, string | number | null | undefined>;
type Book = { id: string; name: string; base_currency: string; organization_id?: string };
const titles: Record<string, string> = {
  'accounting-dashboard': 'Accounting Dashboard',
  'chart-of-accounts': 'Chart of Accounts',
  'general-ledger': 'General Ledger',
  'journal-entries': 'Journal Entries',
  'receipt-vouchers': 'Receipt Vouchers',
  'payment-vouchers': 'Payment Vouchers',
  'contra-vouchers': 'Contra Vouchers',
  'journal-vouchers': 'Journal Vouchers',
  'expense-vouchers': 'Expense Vouchers',
  'opening-balances': 'Opening Balances',
  'pending-approvals': 'Pending Approvals',
  'customer-ledger': 'Customer Ledger',
  'supplier-ledger': 'Supplier Ledger',
  'receivable-aging': 'Receivable Aging',
  'payable-aging': 'Payable Aging',
  allocations: 'Payment & Credit Allocations',
  'cash-book': 'Cash Book',
  'bank-book': 'Bank Book',
  'bank-accounts': 'Bank Accounts',
  'bank-import': 'Bank Statement Import',
  'bank-reconciliation': 'Bank Reconciliation',
  'trial-balance': 'Trial Balance',
  'profit-loss': 'Profit & Loss',
  'balance-sheet': 'Balance Sheet',
  'financial-periods': 'Financial Periods',
  'accounting-events': 'Accounting Event Monitor',
  banking: 'Banking',
  payments: 'Payments',
  receipts: 'Receipts',
  outstanding: 'Outstanding Balances'
};
const voucherTypes: Record<string, string> = {
  'receipt-vouchers': 'RECEIPT',
  'payment-vouchers': 'PAYMENT',
  'contra-vouchers': 'CONTRA',
  'journal-vouchers': 'JOURNAL',
  'expense-vouchers': 'EXPENSE',
  'opening-balances': 'OPENING_BALANCE'
};
const text = (row: Row, ...keys: string[]) =>
  keys.map((key) => row[key]).find((value) => value !== undefined && value !== null) as
    string | number | undefined;
const display = (row: Row, ...keys: string[]) => String(text(row, ...keys) ?? '—');

export function AccountingWorkspace({
  api,
  tenantId,
  organizations,
  onMessage,
  route = 'accounting-dashboard'
}: {
  api: ApiClient;
  tenantId: string;
  organizations: OrganizationDto[];
  onMessage: (message: string, kind?: 'success' | 'error') => void;
  route?: string;
}) {
  const [organizationId, setOrganizationId] = useState(organizations[0]?.id ?? '');
  const [book, setBook] = useState<Book | null>(null);
  const [accounts, setAccounts] = useState<Row[]>([]);
  const [periods, setPeriods] = useState<Row[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    periodId: '',
    voucherDate: new Date().toISOString().slice(0, 10),
    debitAccountId: '',
    creditAccountId: '',
    amount: '',
    narration: ''
  });
  const [allocation, setAllocation] = useState({
    sourceOpenItemId: '',
    targetOpenItemId: '',
    amount: '',
    reason: 'Settlement allocation'
  });
  const [bankForm, setBankForm] = useState({
    accountId: '',
    bankName: '',
    accountName: '',
    last4: '',
    ciphertext: ''
  });
  const [importText, setImportText] = useState('');
  useEffect(() => {
    if (!organizationId && organizations[0]) setOrganizationId(organizations[0].id);
  }, [organizationId, organizations]);
  async function initialize() {
    if (!organizationId) return;
    setBusy(true);
    try {
      const result = await api.initializeAccounting(tenantId, organizationId);
      setBook(result.book);
      setAccounts(result.accounts as Row[]);
      setPeriods(result.periods as Row[]);
      onMessage('Accounting book loaded.', 'success');
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'Accounting setup failed.', 'error');
    } finally {
      setBusy(false);
    }
  }
  async function load() {
    if (!book) return;
    setBusy(true);
    try {
      const result =
        route === 'chart-of-accounts'
          ? api.listAccountingAccounts(tenantId, book.id)
          : route === 'general-ledger' || route === 'journal-entries'
            ? api.listAccountingJournals(tenantId, book.id)
            : route === 'trial-balance' || route === 'accounting-dashboard'
              ? api.accountingTrialBalance(tenantId, book.id)
              : route === 'profit-loss'
                ? api.accountingProfitAndLoss(tenantId, book.id)
                : route === 'balance-sheet'
                  ? api.accountingBalanceSheet(tenantId, book.id)
                  : route === 'customer-ledger'
                    ? api.listAccountingOpenItems(tenantId, book.id, 'CUSTOMER')
                    : route === 'supplier-ledger'
                      ? api.listAccountingOpenItems(tenantId, book.id, 'SUPPLIER')
                      : route === 'receivable-aging'
                        ? api.accountingAging(tenantId, book.id, 'CUSTOMER')
                        : route === 'payable-aging'
                          ? api.accountingAging(tenantId, book.id, 'SUPPLIER')
                          : route === 'allocations'
                            ? api.listAccountingAllocations(tenantId, book.id)
                            : route === 'cash-book'
                              ? api.accountingCashBook(tenantId, book.id)
                              : route === 'bank-book' || route === 'banking'
                                ? api.accountingBankBook(tenantId, book.id)
                                : route === 'bank-accounts'
                                  ? api.accountingBankAccounts(tenantId, book.id)
                                  : route === 'bank-reconciliation'
                                    ? api.listAccountingBankTransactions(tenantId, book.id)
                                    : route === 'financial-periods'
                                      ? api.listAccountingPeriods(tenantId, book.id)
                                      : route === 'accounting-events'
                                        ? api.listAccountingEvents(tenantId, organizationId)
                                        : api.listAccountingVouchers(tenantId, book.id);
      setRows((await result) as Row[]);
      if (!periods.length)
        setPeriods((await api.listAccountingPeriods(tenantId, book.id)) as Row[]);
    } catch (error) {
      onMessage(
        error instanceof Error ? error.message : 'Accounting data could not be loaded.',
        'error'
      );
    } finally {
      setBusy(false);
    }
  }
  // The route is intentionally part of the reload trigger; load reads the current book and scope.
  useEffect(() => {
    if (book) void load();
    // The route is intentionally part of the reload trigger; load reads the current book and scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, route]);
  const summary = useMemo(
    () => ({
      debit: rows.reduce((sum, row) => sum + Number(text(row, 'debit', 'total_debit') ?? 0), 0),
      credit: rows.reduce((sum, row) => sum + Number(text(row, 'credit', 'total_credit') ?? 0), 0)
    }),
    [rows]
  );
  async function createVoucher() {
    if (!book || !form.periodId || !form.debitAccountId || !form.creditAccountId || !form.amount) {
      onMessage('Select period, accounts and amount.', 'error');
      return;
    }
    setBusy(true);
    try {
      await api.createAccountingVoucher(tenantId, {
        bookId: book.id,
        organizationId,
        periodId: form.periodId,
        voucherType: voucherTypes[route] ?? 'JOURNAL',
        voucherDate: form.voucherDate,
        narration: form.narration || undefined,
        lines: [
          { accountId: form.debitAccountId, debit: form.amount },
          { accountId: form.creditAccountId, credit: form.amount }
        ]
      });
      onMessage('Voucher submitted for approval.', 'success');
      await load();
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'Voucher creation failed.', 'error');
    } finally {
      setBusy(false);
    }
  }
  async function reverseAllocation(id: string) {
    const reason = window.prompt('Reason for allocation reversal');
    if (!reason) return;
    try {
      await api.reverseAccountingAllocation(tenantId, id, reason);
      onMessage('Allocation reversed.', 'success');
      await load();
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'Reversal failed.', 'error');
    }
  }
  async function voucherAction(id: string, action: 'approve' | 'post') {
    try {
      if (action === 'approve') await api.approveAccountingVoucher(tenantId, id);
      else await api.postAccountingVoucher(tenantId, id);
      onMessage(`Voucher ${action}d.`, 'success');
      await load();
    } catch (error) {
      onMessage(error instanceof Error ? error.message : `Voucher ${action} failed.`, 'error');
    }
  }
  async function importStatement() {
    if (!book || !importText.trim()) return;
    try {
      const lines = importText
        .trim()
        .split('\n')
        .slice(1)
        .map((line) => {
          const [date, debit, credit, reference, description] = line.split(',');
          return { transactionDate: date, debit, credit, reference, description };
        });
      const bankAccountId = String(text(rows[0] ?? {}, 'id', 'bank_account_id') ?? '');
      if (!bankAccountId) throw new Error('Select or create a bank account first.');
      await api.importAccountingBankStatement(tenantId, {
        bankAccountId,
        fileHash: `ui-${Date.now()}-${lines.length}`,
        transactions: lines
      });
      onMessage('Statement imported for review; no journal was created.', 'success');
      await load();
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'Import failed.', 'error');
    }
  }
  async function createBankAccount() {
    if (
      !book ||
      !bankForm.accountId ||
      !bankForm.bankName ||
      !bankForm.accountName ||
      !/^\d{2,4}$/.test(bankForm.last4)
    ) {
      onMessage('Select a BANK control account and enter a masked account number.', 'error');
      return;
    }
    try {
      await api.createAccountingBankAccount(tenantId, {
        bookId: book.id,
        organizationId,
        accountId: bankForm.accountId,
        bankName: bankForm.bankName,
        accountName: bankForm.accountName,
        accountNumberLast4: bankForm.last4,
        accountNumberCiphertext: bankForm.ciphertext || `masked-${bankForm.last4}`
      });
      onMessage('Bank account created.', 'success');
      await load();
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'Bank account setup failed.', 'error');
    }
  }
  async function _periodAction(id: string, action: 'SOFT_CLOSE' | 'HARD_CLOSE' | 'REOPEN') {
    const reason = window.prompt(`Reason for ${action.toLowerCase().replace('_', ' ')}`);
    if (!reason) return;
    try {
      await api.accountingPeriodAction(tenantId, id, action, reason);
      onMessage('Financial period updated.', 'success');
      await load();
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'Period action failed.', 'error');
    }
  }
  const title = titles[route] ?? 'Accounting & Banking';
  const isVoucher = Boolean(voucherTypes[route]);
  return (
    <section className="accounting-workspace">
      <div className="accounting-heading">
        <div>
          <h2>{title}</h2>
          <p>Tenant-scoped accounting data from posted journals and authorized open items.</p>
        </div>
        <div className="accounting-actions">
          <select
            aria-label="Accounting organization"
            value={organizationId}
            onChange={(event) => setOrganizationId(event.target.value)}
          >
            <option value="">Select organization</option>
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>
                {org.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void initialize()}
            disabled={busy || !organizationId}
          >
            {book ? 'Reload book' : 'Initialize book'}
          </button>
          {book && (
            <button type="button" onClick={() => void load()} disabled={busy}>
              Refresh
            </button>
          )}
        </div>
      </div>
      {book ? (
        <>
          <div className="accounting-summary">
            <article>
              <span>Book</span>
              <strong>{book.name}</strong>
              <small>{book.base_currency}</small>
            </article>
            <article>
              <span>Rows</span>
              <strong>{rows.length}</strong>
              <small>Authorized result set</small>
            </article>
            <article>
              <span>Debit / Credit</span>
              <strong>
                {summary.debit.toFixed(2)} / {summary.credit.toFixed(2)}
              </strong>
              <small>Source totals</small>
            </article>
          </div>
          {isVoucher && (
            <div className="panel accounting-form">
              <h3>Create {title}</h3>
              <div className="accounting-form-grid">
                <select
                  aria-label="Accounting period"
                  value={form.periodId}
                  onChange={(e) => setForm({ ...form, periodId: e.target.value })}
                >
                  <option value="">Select period</option>
                  {periods.map((p) => (
                    <option key={String(p.id)} value={String(p.id)}>
                      {display(p, 'name', 'period_name', 'start_date')}
                    </option>
                  ))}
                </select>
                <input
                  type="date"
                  value={form.voucherDate}
                  onChange={(e) => setForm({ ...form, voucherDate: e.target.value })}
                />
                <select
                  aria-label="Debit account"
                  value={form.debitAccountId}
                  onChange={(e) => setForm({ ...form, debitAccountId: e.target.value })}
                >
                  <option value="">Debit account</option>
                  {accounts.map((a) => (
                    <option key={String(a.id)} value={String(a.id)}>
                      {a.code} · {a.name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Credit account"
                  value={form.creditAccountId}
                  onChange={(e) => setForm({ ...form, creditAccountId: e.target.value })}
                >
                  <option value="">Credit account</option>
                  {accounts.map((a) => (
                    <option key={String(a.id)} value={String(a.id)}>
                      {a.code} · {a.name}
                    </option>
                  ))}
                </select>
                <input
                  inputMode="decimal"
                  placeholder="Amount"
                  value={form.amount}
                  onChange={(e) => setForm({ ...form, amount: e.target.value })}
                />
                <input
                  placeholder="Narration"
                  value={form.narration}
                  onChange={(e) => setForm({ ...form, narration: e.target.value })}
                />
                <button type="button" onClick={() => void createVoucher()} disabled={busy}>
                  Submit for approval
                </button>
              </div>
              <p className="accounting-muted">
                Server-enforced lifecycle: pending approval → approved → posted. Creator
                self-approval and self-posting remain blocked.
              </p>
            </div>
          )}
          {route === 'bank-import' && (
            <div className="panel accounting-form">
              <h3>Validated CSV import</h3>
              <p className="accounting-muted">date,debit,credit,reference,description</p>
              <textarea
                rows={6}
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder="2026-01-01,1000,,BANK-1,Deposit"
              />
              <button type="button" onClick={() => void importStatement()}>
                Import for review
              </button>
            </div>
          )}
          {route === 'bank-accounts' && (
            <div className="panel accounting-form">
              <h3>Add masked bank account</h3>
              <div className="accounting-form-grid">
                <select
                  aria-label="Bank GL account"
                  value={bankForm.accountId}
                  onChange={(e) => setBankForm({ ...bankForm, accountId: e.target.value })}
                >
                  <option value="">Bank control account</option>
                  {accounts
                    .filter((a) => String(a.control_type ?? '') === 'BANK')
                    .map((a) => (
                      <option key={String(a.id)} value={String(a.id)}>
                        {String(a.code)} · {String(a.name)}
                      </option>
                    ))}
                </select>
                <input
                  placeholder="Bank name"
                  value={bankForm.bankName}
                  onChange={(e) => setBankForm({ ...bankForm, bankName: e.target.value })}
                />
                <input
                  placeholder="Account name"
                  value={bankForm.accountName}
                  onChange={(e) => setBankForm({ ...bankForm, accountName: e.target.value })}
                />
                <input
                  placeholder="Last 4 digits"
                  maxLength={4}
                  value={bankForm.last4}
                  onChange={(e) => setBankForm({ ...bankForm, last4: e.target.value })}
                />
                <button type="button" onClick={() => void createBankAccount()}>
                  Save bank account
                </button>
              </div>
              <p className="accounting-muted">
                Only masked account details are displayed. Provider connectivity is not enabled in
                this milestone.
              </p>
            </div>
          )}
          {route === 'allocations' && (
            <div className="panel accounting-form">
              <h3>Allocate an eligible open item</h3>
              <div className="accounting-form-grid">
                <input
                  placeholder="Source open item ID"
                  value={allocation.sourceOpenItemId}
                  onChange={(e) =>
                    setAllocation({ ...allocation, sourceOpenItemId: e.target.value })
                  }
                />
                <input
                  placeholder="Target open item ID"
                  value={allocation.targetOpenItemId}
                  onChange={(e) =>
                    setAllocation({ ...allocation, targetOpenItemId: e.target.value })
                  }
                />
                <input
                  placeholder="Amount"
                  value={allocation.amount}
                  onChange={(e) => setAllocation({ ...allocation, amount: e.target.value })}
                />
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await api.createAccountingAllocation(tenantId, allocation);
                      onMessage('Allocation created.', 'success');
                      await load();
                    } catch (error) {
                      onMessage(
                        error instanceof Error ? error.message : 'Allocation failed.',
                        'error'
                      );
                    }
                  }}
                >
                  Allocate
                </button>
              </div>
            </div>
          )}
          {route === 'financial-periods' && (
            <p className="accounting-muted">
              Select an action on a period below. Closing is server-validated against pending events
              and reconciliation differences.
            </p>
          )}
          <div className="panel accounting-table-wrap">
            <div className="accounting-toolbar">
              <strong>{route === 'accounting-dashboard' ? 'Trial balance snapshot' : title}</strong>
              <span>{busy ? 'Loading…' : 'Live API data'}</span>
            </div>
            <table className="accounting-table">
              <thead>
                <tr>
                  {(rows[0]
                    ? Object.keys(rows[0])
                        .filter((key) => !['id', 'organization_id', 'book_id'].includes(key))
                        .slice(0, 8)
                    : ['Status', 'Message']
                  ).map((key) => (
                    <th key={key}>{key.replaceAll('_', ' ')}</th>
                  ))}
                  {(route === 'allocations' ||
                    route === 'pending-approvals' ||
                    Boolean(voucherTypes[route])) && <th>Action</th>}
                </tr>
              </thead>
              <tbody>
                {rows.length ? (
                  rows.map((row, index) => (
                    <tr key={String(row.id ?? index)}>
                      {Object.keys(row)
                        .filter((key) => !['id', 'organization_id', 'book_id'].includes(key))
                        .slice(0, 8)
                        .map((key) => (
                          <td key={key}>{display(row, key)}</td>
                        ))}
                      {route === 'allocations' && (
                        <td>
                          <button
                            type="button"
                            onClick={() => void reverseAllocation(String(row.id))}
                          >
                            Reverse
                          </button>
                        </td>
                      )}
                      {(route === 'pending-approvals' || Boolean(voucherTypes[route])) && (
                        <td>
                          <button
                            type="button"
                            onClick={() => void voucherAction(String(row.id), 'approve')}
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => void voucherAction(String(row.id), 'post')}
                          >
                            Post
                          </button>
                        </td>
                      )}
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={9}>No records returned for the selected scope.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <div className="accounting-empty">
          <strong>No accounting book loaded.</strong>
          <span>
            Initialize the primary book for an authorized organization to view this screen.
          </span>
        </div>
      )}
    </section>
  );
}
