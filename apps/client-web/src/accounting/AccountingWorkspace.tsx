import { useEffect, useMemo, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import { ObjectListView, RecordDetail } from '@sv/ui';
import type { BranchDto, OrganizationDto } from '@sv/shared-types';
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
const accountingObjects: Record<string, string> = { 'chart-of-accounts': 'accounting_account', 'journal-entries': 'accounting_journal', 'receipt-vouchers': 'accounting_voucher', 'payment-vouchers': 'accounting_voucher', 'contra-vouchers': 'accounting_voucher', 'journal-vouchers': 'accounting_voucher', 'expense-vouchers': 'accounting_voucher', 'opening-balances': 'accounting_voucher', 'pending-approvals': 'accounting_voucher', 'customer-ledger': 'accounting_open_item', 'supplier-ledger': 'accounting_open_item', allocations: 'accounting_allocation', 'bank-accounts': 'accounting_bank_account', 'bank-reconciliation': 'accounting_bank_reconciliation', 'financial-periods': 'accounting_period', 'accounting-events': 'accounting_event' };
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
const isVoucherRoute = (route: string) => Boolean(voucherTypes[route]);

export function AccountingWorkspace({
  api,
  tenantId,
  organizations,
  branches,
  onMessage,
  route = 'accounting-dashboard'
}: {
  api: ApiClient;
  tenantId: string;
  organizations: OrganizationDto[];
  branches: BranchDto[];
  onMessage: (message: string, kind?: 'success' | 'error') => void;
  route?: string;
}) {
  const [organizationId, setOrganizationId] = useState(organizations[0]?.id ?? '');
  const [book, setBook] = useState<Book | null>(null);
  const [accounts, setAccounts] = useState<Row[]>([]);
  const [periods, setPeriods] = useState<Row[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  useEffect(() => setSelectedRecordId(null), [route]);
  const [reconciliationRows, setReconciliationRows] = useState<Row[]>([]);
  const [parties, setParties] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    periodId: '',
    voucherDate: new Date().toISOString().slice(0, 10),
    debitAccountId: '',
    creditAccountId: '',
    amount: '',
    narration: '',
    branchId: '',
    partyType: '',
    partyId: '',
    dueDate: ''
  });
  const [additionalLines, setAdditionalLines] = useState<
    Array<{ accountId: string; debit: string; credit: string; description: string }>
  >([]);
  const [reconciliationForm, setReconciliationForm] = useState({
    bankTransactionId: '',
    journalId: '',
    amount: ''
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
  useEffect(() => {
    if (!isVoucherRoute(route)) return;
    void Promise.all([
      api.listCustomers(tenantId, { activeOnly: true, limit: 100 }),
      api.listSuppliers(tenantId, { activeOnly: true, limit: 100 })
    ])
      .then(([customers, suppliers]) => {
        setParties([
          ...customers.items.map((item) => ({
            id: item.id,
            name: item.name,
            partyType: 'CUSTOMER'
          })),
          ...suppliers.items.map((item) => ({
            id: item.id,
            name: item.name,
            partyType: 'SUPPLIER'
          }))
        ]);
      })
      .catch(() => setParties([]));
  }, [api, route, tenantId]);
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
  useEffect(() => {
    // Each browser workspace tab mounts its own accounting panel. Ensure a
    // functional route can load the tenant book without requiring a dashboard
    // visit first; initializeAccounting is idempotent on the secured API.
    if (route !== 'accounting-dashboard' && organizationId && !book) void initialize();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [organizationId, book, route]);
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
                                  : route === 'bank-import'
                                    ? api.accountingBankAccounts(tenantId, book.id)
                                  : route === 'bank-reconciliation'
                                    ? api.listAccountingBankTransactions(tenantId, book.id)
                                    : route === 'financial-periods'
                                      ? api.listAccountingPeriods(tenantId, book.id)
                                      : route === 'accounting-events'
                                        ? api.listAccountingEvents(tenantId, organizationId)
                                        : api.listAccountingVouchers(tenantId, book.id);
      const loadedRows = (await result) as Row[];
      setRows(loadedRows);
      if (route === 'bank-reconciliation') {
        setReconciliationRows(
          (await api.listAccountingBankReconciliations(tenantId, book.id)) as Row[]
        );
      }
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
        branchId: form.branchId || undefined,
        voucherType: voucherTypes[route] ?? 'JOURNAL',
        voucherDate: form.voucherDate,
        dueDate: form.dueDate || undefined,
        partyType: form.partyType || undefined,
        partyId: form.partyId || undefined,
        narration: form.narration || undefined,
        lines: [
          { accountId: form.debitAccountId, debit: form.amount },
          { accountId: form.creditAccountId, credit: form.amount },
          ...additionalLines.filter((line) => line.accountId && (line.debit || line.credit))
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
          return {
            transactionDate: date,
            debit: debit?.trim() || '0',
            credit: credit?.trim() || '0',
            reference,
            description
          };
        });
      const bankAccountId = String(text(rows[0] ?? {}, 'id', 'bank_account_id') ?? '');
      if (!bankAccountId) throw new Error('Select or create a bank account first.');
      await api.importAccountingBankStatement(tenantId, {
        bankAccountId,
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
  async function reconcileBankTransaction() {
    if (
      !reconciliationForm.bankTransactionId ||
      !reconciliationForm.journalId ||
      !reconciliationForm.amount
    ) {
      onMessage('Select a bank transaction and eligible posted journal.', 'error');
      return;
    }
    try {
      await api.reconcileAccountingBank(tenantId, reconciliationForm);
      onMessage('Bank transaction reconciled.', 'success');
      await load();
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'Reconciliation failed.', 'error');
    }
  }
  async function reverseBankReconciliation(id: string) {
    const reason = window.prompt('Reason for reconciliation reversal');
    if (!reason) return;
    try {
      await api.reverseAccountingBankReconciliation(tenantId, id, reason);
      onMessage('Reconciliation reversed.', 'success');
      await load();
    } catch (error) {
      onMessage(
        error instanceof Error ? error.message : 'Reconciliation reversal failed.',
        'error'
      );
    }
  }
  function exportCsv() {
    const data = rows;
    const keys = data[0] ? Object.keys(data[0]) : [];
    const safe = (value: unknown) => {
      const raw = String(value ?? '');
      const guarded = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
      return `"${guarded.replaceAll('"', '""')}"`;
    };
    const csv = [
      keys.map(safe).join(','),
      ...data.map((row) => keys.map((key) => safe(row[key])).join(','))
    ].join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${route}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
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
                <input
                  aria-label="Due date"
                  type="date"
                  value={form.dueDate}
                  onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
                />
                <select
                  aria-label="Authorized branch"
                  value={form.branchId}
                  onChange={(e) => setForm({ ...form, branchId: e.target.value })}
                >
                  <option value="">All authorized branches</option>
                  {branches.map((branch) => (
                    <option key={branch.id} value={branch.id}>
                      {branch.name}
                    </option>
                  ))}
                </select>
                {['PAYMENT', 'RECEIPT'].includes(voucherTypes[route] ?? '') && (
                  <>
                    <select
                      aria-label="Party type"
                      value={form.partyType}
                      onChange={(e) => setForm({ ...form, partyType: e.target.value, partyId: '' })}
                    >
                      <option value="">Party type</option>
                      <option value="CUSTOMER">Customer</option>
                      <option value="SUPPLIER">Supplier</option>
                    </select>
                    <input
                      list="accounting-parties"
                      aria-label="Search customer or supplier"
                      placeholder="Search customer or supplier"
                      value={form.partyId}
                      onChange={(e) => setForm({ ...form, partyId: e.target.value })}
                    />
                    <datalist id="accounting-parties">
                      {parties
                        .filter((party) => !form.partyType || party.partyType === form.partyType)
                        .map((party) => (
                          <option key={String(party.id)} value={String(party.id)}>
                            {String(party.name)}
                          </option>
                        ))}
                    </datalist>
                  </>
                )}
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
                {additionalLines.map((line, index) => (
                  <div className="accounting-line-row" key={index}>
                    <select
                      aria-label={`Additional line ${index + 1} account`}
                      value={line.accountId}
                      onChange={(e) =>
                        setAdditionalLines(
                          additionalLines.map((item, i) =>
                            i === index ? { ...item, accountId: e.target.value } : item
                          )
                        )
                      }
                    >
                      <option value="">Account</option>
                      {accounts.map((account) => (
                        <option key={String(account.id)} value={String(account.id)}>
                          {String(account.code)} · {String(account.name)}
                        </option>
                      ))}
                    </select>
                    <input
                      inputMode="decimal"
                      placeholder="Debit"
                      value={line.debit}
                      onChange={(e) =>
                        setAdditionalLines(
                          additionalLines.map((item, i) =>
                            i === index ? { ...item, debit: e.target.value } : item
                          )
                        )
                      }
                    />
                    <input
                      inputMode="decimal"
                      placeholder="Credit"
                      value={line.credit}
                      onChange={(e) =>
                        setAdditionalLines(
                          additionalLines.map((item, i) =>
                            i === index ? { ...item, credit: e.target.value } : item
                          )
                        )
                      }
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setAdditionalLines(additionalLines.filter((_, i) => i !== index))
                      }
                    >
                      Remove line
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setAdditionalLines([
                      ...additionalLines,
                      { accountId: '', debit: '', credit: '', description: '' }
                    ])
                  }
                >
                  Add accounting line
                </button>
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
          {route === 'bank-reconciliation' && (
            <div className="panel accounting-form">
              <h3>Match eligible bank transaction</h3>
              <div className="accounting-form-grid">
                <select
                  aria-label="Bank transaction"
                  value={reconciliationForm.bankTransactionId}
                  onChange={(e) =>
                    setReconciliationForm({
                      ...reconciliationForm,
                      bankTransactionId: e.target.value
                    })
                  }
                >
                  <option value="">Select transaction</option>
                  {rows.map((row) => (
                    <option key={String(row.id)} value={String(row.id)}>
                      {display(row, 'transaction_date')} · {display(row, 'reference')} ·{' '}
                      {display(row, 'debit', 'credit')}
                    </option>
                  ))}
                </select>
                <input
                  aria-label="Eligible posted journal"
                  placeholder="Posted journal ID"
                  value={reconciliationForm.journalId}
                  onChange={(e) =>
                    setReconciliationForm({ ...reconciliationForm, journalId: e.target.value })
                  }
                />
                <input
                  aria-label="Reconciliation amount"
                  inputMode="decimal"
                  placeholder="Amount"
                  value={reconciliationForm.amount}
                  onChange={(e) =>
                    setReconciliationForm({ ...reconciliationForm, amount: e.target.value })
                  }
                />
                <button type="button" onClick={() => void reconcileBankTransaction()}>
                  Match transaction
                </button>
              </div>
              {reconciliationRows.map((row) => (
                <div className="accounting-history-row" key={String(row.id)}>
                  <span>
                    {display(row, 'transaction_date')} · {display(row, 'journal_number')} ·{' '}
                    {display(row, 'amount')}
                  </span>
                  {display(row, 'status') === 'POSTED' && (
                    <button
                      type="button"
                      onClick={() => void reverseBankReconciliation(String(row.id))}
                    >
                      Reverse
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          <div className="panel accounting-table-wrap">
            <div className="accounting-toolbar">
              <strong>{route === 'accounting-dashboard' ? 'Trial balance snapshot' : title}</strong>
              <span>{busy ? 'Loading…' : 'Live API data'}</span>
              <button type="button" onClick={() => window.print()}>
                Print
              </button>
              <button type="button" onClick={exportCsv}>
                Export CSV
              </button>
            </div>
            {!accountingObjects[route] && (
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
                    route === 'financial-periods' ||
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
                      {route === 'financial-periods' && (
                        <td>
                          <button
                            type="button"
                            onClick={() => void _periodAction(String(row.id), 'SOFT_CLOSE')}
                          >
                            Soft close
                          </button>
                          <button
                            type="button"
                            onClick={() => void _periodAction(String(row.id), 'HARD_CLOSE')}
                          >
                            Hard close
                          </button>
                          <button
                            type="button"
                            onClick={() => void _periodAction(String(row.id), 'REOPEN')}
                          >
                            Reopen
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
            </table>            )}
            {accountingObjects[route] && <ObjectListView
              objectApiName={accountingObjects[route]}
              records={rows.map((row,index)=>({id:String(row.id ?? index),name:String(row.name ?? row.account_name ?? row.journal_number ?? row.voucher_number ?? row.code ?? row.id ?? `Record ${index+1}`),status:String(row.status ?? 'ACTIVE'),fields:row}))}
              columns={[{id:'name',label:'Record',defaultVisible:true},...Object.keys(rows[0] ?? {}).filter((key)=>!['id','organization_id','book_id','name','status'].includes(key)).slice(0,7).map((key)=>({id:key,label:key.replaceAll('_',' '),defaultVisible:true})),{id:'status',label:'Status',defaultVisible:true},...((route==='allocations'||route==='pending-approvals'||route==='financial-periods'||Boolean(voucherTypes[route]))?[{id:'actions',label:'Actions',sortable:false,render:(record:{id:string})=><div className="actions">{route==='allocations'&&<button type="button" onClick={()=>void reverseAllocation(record.id)}>Reverse</button>}{(route==='pending-approvals'||Boolean(voucherTypes[route]))&&<><button type="button" onClick={()=>void voucherAction(record.id,'approve')}>Approve</button><button type="button" onClick={()=>void voucherAction(record.id,'post')}>Post</button></>}{route==='financial-periods'&&<><button type="button" onClick={()=>void _periodAction(record.id,'SOFT_CLOSE')}>Soft close</button><button type="button" onClick={()=>void _periodAction(record.id,'HARD_CLOSE')}>Hard close</button><button type="button" onClick={()=>void _periodAction(record.id,'REOPEN')}>Reopen</button></>}</div>}] : [])]}
              loading={busy}
              onOpen={(record)=>setSelectedRecordId(record.id)}
            />}
            {selectedRecordId && accountingObjects[route] && (()=>{const row=rows.find((item)=>String(item.id)===selectedRecordId);return row?<RecordDetail objectApiName={accountingObjects[route]} title={String(row.name ?? row.account_name ?? row.journal_number ?? row.voucher_number ?? row.code ?? row.id)} fields={Object.fromEntries(Object.entries(row).filter(([key,value])=>!['organization_id','book_id'].includes(key)&&value!==null&&typeof value!=='object').map(([key,value])=>[key.replaceAll('_',' '),String(value)]))} actions={<button type="button" onClick={()=>setSelectedRecordId(null)}>Close detail</button>} />:null;})()}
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
