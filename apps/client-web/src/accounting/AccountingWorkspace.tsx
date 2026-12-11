import { useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type { OrganizationDto } from '@sv/shared-types';
import './accounting.css';

type ApiClient = ReturnType<typeof createApiClient>;

export function AccountingWorkspace({
  api,
  tenantId,
  organizations,
  onMessage
}: {
  api: ApiClient;
  tenantId: string;
  organizations: OrganizationDto[];
  onMessage: (message: string, kind?: 'success' | 'error') => void;
}) {
  const [organizationId, setOrganizationId] = useState(organizations[0]?.id ?? '');
  const [book, setBook] = useState<{ id: string; name: string; base_currency: string } | null>(null);
  const [accounts, setAccounts] = useState<Array<{ id: string; code: string; name: string; classification: string; control_type: string | null }>>([]);
  const [trialBalance, setTrialBalance] = useState<Array<{ id: string; code: string; name: string; debit: string; credit: string; balance: string }>>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!organizationId && organizations[0]) setOrganizationId(organizations[0].id);
  }, [organizationId, organizations]);

  async function initialize() {
    if (!organizationId) return;
    setBusy(true);
    try {
      const result = await api.initializeAccounting(tenantId, organizationId);
      setBook(result.book);
      setAccounts(result.accounts as typeof accounts);
      onMessage('Accounting book and starter chart are ready.', 'success');
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'Accounting setup failed.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function refresh() {
    if (!book) return;
    setBusy(true);
    try {
      const [nextAccounts, nextTrial] = await Promise.all([
        api.listAccountingAccounts(tenantId, book.id),
        api.accountingTrialBalance(tenantId, book.id)
      ]);
      setAccounts(nextAccounts);
      setTrialBalance(nextTrial);
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'Accounting data could not be loaded.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function processEvents() {
    setBusy(true);
    try {
      const result = await api.processAccountingEvents(tenantId);
      onMessage(`${result.processed} commercial events processed into journals.`, 'success');
      await refresh();
    } catch (error) {
      onMessage(error instanceof Error ? error.message : 'Accounting event processing failed.', 'error');
      setBusy(false);
    }
  }

  return (
    <section className="accounting-workspace">
      <div className="accounting-heading">
        <div>
          <h2>Accounting &amp; Banking</h2>
          <p>Tenant-scoped books, journals, GST control accounts and reconciliation-ready ledgers.</p>
        </div>
        <div className="accounting-actions">
          <select aria-label="Accounting organization" value={organizationId} onChange={(event) => setOrganizationId(event.target.value)}>
            <option value="">Select organization</option>
            {organizations.map((organization) => <option key={organization.id} value={organization.id}>{organization.name}</option>)}
          </select>
          <button type="button" onClick={() => void initialize()} disabled={busy || !organizationId}>{busy ? 'Working…' : book ? 'Refresh book' : 'Initialize book'}</button>
          {book && <button type="button" onClick={() => void processEvents()} disabled={busy}>Process commercial events</button>}
        </div>
      </div>
      {!book ? (
        <div className="accounting-empty"><strong>No accounting book loaded.</strong><span>Initialize the primary book for an authorized organization to begin.</span></div>
      ) : (
        <>
          <div className="accounting-summary">
            <article><span>Book</span><strong>{book.name}</strong><small>{book.base_currency}</small></article>
            <article><span>Accounts</span><strong>{accounts.length}</strong><small>Starter chart enabled</small></article>
            <article><span>Trial balance rows</span><strong>{trialBalance.length}</strong><small>Posted journals only</small></article>
          </div>
          <div className="accounting-grid">
            <div className="panel"><h3>Chart of accounts</h3><table><thead><tr><th>Code</th><th>Account</th><th>Class</th><th>Control</th></tr></thead><tbody>{accounts.map((account) => <tr key={account.id}><td>{account.code}</td><td>{account.name}</td><td>{account.classification}</td><td>{account.control_type ?? '—'}</td></tr>)}</tbody></table></div>
            <div className="panel"><h3>Trial balance</h3><table><thead><tr><th>Account</th><th>Debit</th><th>Credit</th><th>Balance</th></tr></thead><tbody>{trialBalance.map((row) => <tr key={row.id}><td>{row.code} · {row.name}</td><td>{row.debit}</td><td>{row.credit}</td><td>{row.balance}</td></tr>)}</tbody></table></div>
          </div>
        </>
      )}
    </section>
  );
}
