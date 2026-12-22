import React, { useState } from 'react';

export interface ListRecord {
  id: string;
  name: string;
  status: string;
  values?: Record<string, string>;
}

/** Caller supplies only server-authorized records. No synthetic business data. */
export function RecordList({
  records,
  loading = false,
  onOpen,
  columns = [],
  paginate = true,
  showSelection = true,
  searchable = true,
  showFilters = true
}: {
  records: ListRecord[];
  loading?: boolean;
  onOpen?: (record: ListRecord) => void;
  columns?: Array<{ key: string; label: string }>;
  paginate?: boolean;
  showSelection?: boolean;
  searchable?: boolean;
  showFilters?: boolean;
}) {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [descending, setDescending] = useState(false);
  const [page, setPage] = useState(0);
  const [showStatus, setShowStatus] = useState(true);
  const [selected, setSelected] = useState<string[]>([]);

  const filtered = records
    .filter(
      (r) =>
        (!searchable || r.name.toLowerCase().includes(search.toLowerCase())) &&
        (!showFilters || !status || r.status === status)
    )
    .sort((a, b) => (descending ? -1 : 1) * a.name.localeCompare(b.name));
  const totalPages = Math.max(1, Math.ceil(filtered.length / 20));
  const current = Math.min(page, totalPages - 1);
  const displayed = paginate ? filtered.slice(current * 20, current * 20 + 20) : filtered;

  return (
    <section className="sv-record-list" aria-label="Records">
      {(searchable || showFilters) && (
        <div className="sv-list-toolbar">
          {searchable && (
            <label>
              {paginate ? 'Search records' : 'Search loaded page'}
              <input
                placeholder="Search records…"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(0);
                }}
              />
            </label>
          )}
          {showFilters && (
            <details style={{ marginBottom: 10 }}>
              <summary>Filters and columns</summary>
              <div className="actions">
                <label>
                  Status
                  <select
                    value={status}
                    onChange={(e) => {
                      setStatus(e.target.value);
                      setPage(0);
                    }}
                  >
                    <option value="">All statuses</option>
                    {Array.from(new Set(records.map((r) => r.status))).map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input
                    type="checkbox"
                    style={{ width: 'auto' }}
                    checked={showStatus}
                    onChange={(e) => setShowStatus(e.target.checked)}
                  />
                  Show status
                </label>
              </div>
            </details>
          )}
        </div>
      )}

      <div className="scroll sv-table-scroll">
        <table>
          <thead>
            <tr>
              {showSelection && <th>Select</th>}
              <th aria-sort={descending ? 'descending' : 'ascending'}>
                <button type="button" onClick={() => setDescending(!descending)}>
                  Name {descending ? '↓' : '↑'}
                </button>
              </th>
              {columns.map((column) => (
                <th key={column.key}>{column.label}</th>
              ))}
              {(!showFilters || showStatus) && <th>Status</th>}
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading || !filtered.length ? (
              <tr>
                <td
                  className="sv-empty-cell"
                  colSpan={
                    2 +
                    columns.length +
                    (showSelection ? 1 : 0) +
                    (!showFilters || showStatus ? 1 : 0)
                  }
                >
                  <div role="status" className="sv-empty-state">
                    <strong>
                      {loading
                        ? 'Loading records…'
                        : records.length
                          ? 'No matching records.'
                          : 'No records available.'}
                    </strong>
                    {!loading && records.length > 0 && <span>Try another search or filter.</span>}
                  </div>
                </td>
              </tr>
            ) : (
              displayed.map((r) => (
                <tr key={r.id}>
                  {showSelection && (
                    <td>
                      <input
                        type="checkbox"
                        style={{ width: 'auto' }}
                        aria-label={'Select ' + r.name}
                        checked={selected.includes(r.id)}
                        onChange={(e) =>
                          setSelected((items) =>
                            e.target.checked ? [...items, r.id] : items.filter((id) => id !== r.id)
                          )
                        }
                      />
                    </td>
                  )}
                  <td>{r.name}</td>
                  {columns.map((column) => (
                    <td key={column.key}>{r.values?.[column.key] ?? '—'}</td>
                  ))}
                  {(!showFilters || showStatus) && (
                    <td>
                      <span
                        className="sv-record-status"
                        data-tone={
                          /^(ACTIVE|POSTED|APPROVED|COMPLETED|CONFIRMED)$/.test(r.status)
                            ? 'positive'
                            : /^(INACTIVE|ARCHIVED|CANCELLED|CANCELED|REJECTED|REVERSED)$/.test(
                                  r.status
                                )
                              ? 'neutral'
                              : 'default'
                        }
                      >
                        {r.status}
                      </span>
                    </td>
                  )}
                  <td>
                    <button type="button" disabled={!onOpen} onClick={() => onOpen?.(r)}>
                      View
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {paginate && (
        <div className="actions sv-list-pagination" style={{ marginTop: 10 }}>
          <button type="button" disabled={current === 0} onClick={() => setPage(current - 1)}>
            Previous
          </button>
          <span>
            Page {current + 1} of {totalPages}
          </span>
          <button
            type="button"
            disabled={(current + 1) * 20 >= filtered.length}
            onClick={() => setPage(current + 1)}
          >
            Next
          </button>
        </div>
      )}
    </section>
  );
}

export function RecordDetail({
  title,
  highlights,
  fields,
  related,
  history,
  approvals,
  workflows,
  actions
}: {
  title: string;
  highlights?: Array<{ label: string; value: string }>;
  fields: Record<string, string>;
  related?: React.ReactNode;
  history?: React.ReactNode;
  approvals?: React.ReactNode;
  workflows?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  const [tab, setTab] = useState('Details');
  const tabs = [
    'Details',
    ...(related ? ['Related'] : []),
    ...(history ? ['Activity'] : []),
    ...(approvals ? ['Approvals'] : []),
    ...(workflows ? ['Workflows'] : [])
  ];
  const activeTab = tabs.includes(tab) ? tab : 'Details';
  return (
    <section className="panel sv-record-detail">
      <div className="actions sv-record-header" style={{ justifyContent: 'space-between' }}>
        <h2>{title}</h2>
        {actions}
      </div>
      {highlights && highlights.length > 0 && (
        <div className="rdms-highlights" aria-label="Record highlights">
          {highlights.map((h) => (
            <div key={h.label} className="rdms-highlight-item">
              <small>{h.label}</small>
              <strong>{h.value}</strong>
            </div>
          ))}
        </div>
      )}
      {tabs.length > 1 && (
        <div className="actions sv-record-tabs" style={{ marginBottom: 12 }}>
          {tabs.map((t) => (
            <button
              type="button"
              key={t}
              className={activeTab === t ? 'primary' : ''}
              aria-pressed={activeTab === t}
              onClick={() => setTab(t)}
            >
              {t}
            </button>
          ))}
        </div>
      )}
      {activeTab === 'Details' ? (
        <dl className="sv-record-fields">
          {Object.entries(fields).map(([name, value]) => (
            <div className="sv-record-field" key={name}>
              <dt>
                <strong>{name}</strong>
              </dt>
              <dd style={{ marginLeft: 0, marginBottom: 8 }}>{value}</dd>
            </div>
          ))}
        </dl>
      ) : activeTab === 'Related' ? (
        (related ?? <p>No related records available.</p>)
      ) : activeTab === 'Approvals' ? (
        (approvals ?? <p>No approval history available.</p>)
      ) : activeTab === 'Workflows' ? (
        (workflows ?? <p>No workflow executions recorded.</p>)
      ) : (
        (history ?? <p>No activity available.</p>)
      )}
    </section>
  );
}
