import React, { useMemo, useState } from 'react';
import { resolveEnterpriseObjectMetadata, type EnterpriseObjectMetadata } from './object-metadata.js';

export interface ListRecord {
  id: string;
  name: string;
  status: string;
  fields?: Readonly<Record<string, unknown>>;
}

export interface ObjectListColumn {
  id: string;
  label: string;
  sortable?: boolean;
  defaultVisible?: boolean;
  render?: (record: ListRecord) => React.ReactNode;
  sortValue?: (record: ListRecord) => string | number;
}

export interface ObjectListViewProps {
  records: ListRecord[];
  loading?: boolean;
  error?: string | null;
  totalCount?: number;
  onOpen?: (record: ListRecord) => void;
  hideSearch?: boolean;
  objectApiName?: string;
  metadata?: EnterpriseObjectMetadata;
  title?: string;
  description?: string;
  columns?: ObjectListColumn[];
  hideToolbar?: boolean;
  hidePagination?: boolean;
  primaryAction?: React.ReactNode;
  secondaryActions?: React.ReactNode;
  rowActions?: (record: ListRecord) => React.ReactNode;
  pageSize?: number;
  onBulkAction?: (recordIds: string[]) => void;
  bulkActionLabel?: string;
}

function getColumnValue(record: ListRecord, column: ObjectListColumn): unknown {
  if (column.id === 'name') return record.name;
  if (column.id === 'status') return record.status;
  return record.fields?.[column.id];
}

/** Shared metadata-driven list surface. Callers pass only authorized API results and actions. */
export function ObjectListView({
  records,
  loading = false,
  error = null,
  totalCount,
  onOpen,
  hideSearch = false,
  objectApiName,
  metadata,
  title,
  description,
  columns,
  hideToolbar = false,
  hidePagination = false,
  primaryAction,
  secondaryActions,
  rowActions,
  pageSize = 20,
  onBulkAction,
  bulkActionLabel = 'Apply action'
}: ObjectListViewProps) {
  const object = metadata ?? (objectApiName ? resolveEnterpriseObjectMetadata(objectApiName) : undefined);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [sort, setSort] = useState<{ id: string; descending: boolean }>({ id: 'name', descending: false });
  const [page, setPage] = useState(0);
  const [visible, setVisible] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState<string[]>([]);

  const availableColumns = useMemo<ObjectListColumn[]>(() => {
    if (columns?.length) return columns;
    return [
      { id: 'name', label: object?.label ?? 'Name', sortable: true, defaultVisible: true },
      { id: 'status', label: 'Status', sortable: true, defaultVisible: true }
    ];
  }, [columns, object?.label]);
  const shownColumns = availableColumns.filter((column) =>
    column.id === 'name' || (visible[column.id] ?? column.defaultVisible ?? true)
  );
  const filtered = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return records
      .filter((record) => (!status || record.status === status) && (!query || [record.name, record.status, ...Object.values(record.fields ?? {}).map(String)].some((value) => value.toLocaleLowerCase().includes(query))))
      .sort((a, b) => {
        const column = availableColumns.find((item) => item.id === sort.id);
        const av = column?.sortValue?.(a) ?? getColumnValue(a, column ?? { id: 'name', label: 'Name' }) ?? '';
        const bv = column?.sortValue?.(b) ?? getColumnValue(b, column ?? { id: 'name', label: 'Name' }) ?? '';
        const compared = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' });
        return (sort.descending ? -1 : 1) * compared;
      });
  }, [availableColumns, records, search, sort, status]);
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, totalPages - 1);
  const currentRecords = filtered.slice(current * pageSize, current * pageSize + pageSize);
  const count = totalCount ?? records.length;
  const selectedOnPage = currentRecords.length > 0 && currentRecords.every((record) => selected.includes(record.id));

  return (
    <section className="record-list object-list-view" aria-label={`${title ?? object?.pluralLabel ?? 'Records'} list`}>
      {(title || object || primaryAction || secondaryActions) && (
        <header className="object-list-header">
          <div className="object-list-heading">
            {object && <span className="object-list-icon" aria-hidden="true">{object.icon}</span>}
            <div>
              <h2>{title ?? object?.pluralLabel}</h2>
              {description && <p>{description}</p>}
              {title && object && <small>{object.pluralLabel}</small>}
            </div>
              <span className="object-record-count" aria-label={`${count} records`}>{count}</span>
          </div>
          <div className="object-list-actions">{secondaryActions}{primaryAction}</div>
        </header>
      )}
      {!hideToolbar && <div className="object-list-toolbar">
        {!hideSearch && (
          <label className="record-list-search">
            Search records
            <input value={search} onChange={(event) => { setSearch(event.target.value); setPage(0); }} />
          </label>
        )}
        <label>
          Status
          <select value={status} onChange={(event) => { setStatus(event.target.value); setPage(0); }}>
            <option value="">All statuses</option>
            {Array.from(new Set(records.map((record) => record.status))).map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        {availableColumns.length > 1 && (
          <details className="object-column-picker">
            <summary>Columns</summary>
            <div className="object-column-options">
              {availableColumns.map((column) => (
                <label key={column.id}>
                  <input type="checkbox" checked={column.id === 'name' || (visible[column.id] ?? column.defaultVisible ?? true)} disabled={column.id === 'name'} onChange={(event) => setVisible((currentVisible) => ({ ...currentVisible, [column.id]: event.target.checked }))} />
                  {column.label}
                </label>
              ))}
            </div>
          </details>
        )}
        <span className="object-list-match-count">{filtered.length} matching</span>
      </div>}

      {onBulkAction && selected.length > 0 && (
        <div className="object-bulk-toolbar" role="region" aria-label="Selected record actions">
          <span>{selected.length} selected</span>
          <button type="button" onClick={() => { onBulkAction(selected); setSelected([]); }}>{bulkActionLabel}</button>
          <button type="button" onClick={() => setSelected([])}>Clear selection</button>
        </div>
      )}
      {loading ? (
        <p role="status" aria-live="polite">Loading {object?.pluralLabel.toLocaleLowerCase() ?? 'records'}…</p>
      ) : error ? (
        <div className="object-list-error" role="alert"><p>{error}</p></div>
      ) : !filtered.length ? (
        <p className="object-list-empty" role="status">{records.length ? 'No matching records. Try another search or filter.' : `No ${object?.pluralLabel.toLocaleLowerCase() ?? 'records'} available.`}</p>
      ) : (
        <div className="scroll object-list-table-wrap">
          <table>
            <thead><tr>
              {onBulkAction && <th><input type="checkbox" aria-label="Select visible records" checked={selectedOnPage} onChange={(event) => setSelected((currentSelected) => event.target.checked ? [...new Set([...currentSelected, ...currentRecords.map((record) => record.id)])] : currentSelected.filter((id) => !currentRecords.some((record) => record.id === id)))} /></th>}
              {shownColumns.map((column) => <th key={column.id} aria-sort={sort.id === column.id ? sort.descending ? 'descending' : 'ascending' : 'none'}>
                {column.sortable !== false ? <button type="button" onClick={() => setSort((currentSort) => currentSort.id === column.id ? { ...currentSort, descending: !currentSort.descending } : { id: column.id, descending: false })}>{column.label}{sort.id === column.id ? (sort.descending ? ' ↓' : ' ↑') : ''}</button> : column.label}
              </th>)}
              {(onOpen || rowActions) && <th>Actions</th>}
            </tr></thead>
            <tbody>{currentRecords.map((record) => <tr key={record.id}>
              {onBulkAction && <td><input type="checkbox" aria-label={`Select ${record.name}`} checked={selected.includes(record.id)} onChange={(event) => setSelected((currentSelected) => event.target.checked ? [...currentSelected, record.id] : currentSelected.filter((id) => id !== record.id))} /></td>}
              {shownColumns.map((column) => <td key={column.id}>{column.id === 'name' && onOpen ? <button type="button" className="object-record-link" onClick={() => onOpen(record)}>{column.render?.(record) ?? record.name}</button> : column.render?.(record) ?? String(getColumnValue(record, column) ?? '—')}</td>)}
              {(onOpen || rowActions) && <td><div className="object-row-actions">{onOpen && <button type="button" onClick={() => onOpen(record)}>Open</button>}{rowActions?.(record)}</div></td>}
            </tr>)}</tbody>
          </table>
        </div>
      )}
      {!hidePagination && <nav className="object-list-pagination" aria-label="List pagination">
        <button type="button" disabled={current === 0 || loading} onClick={() => setPage(current - 1)}>Previous</button>
        <span>Page {current + 1} of {totalPages}</span>
        <button type="button" disabled={(current + 1) * pageSize >= filtered.length || loading} onClick={() => setPage(current + 1)}>Next</button>
      </nav>}
    </section>
  );
}

/** Backwards-compatible name used by specialized domain workspaces. */
export const RecordList = ObjectListView;
export const EnterpriseObjectList = ObjectListView;

export interface RecordDetailSection {
  id: string;
  title: string;
  fields: Readonly<Record<string, string>>;
  defaultOpen?: boolean;
}

export function RecordDetail({
  title,
  objectApiName,
  metadata,
  highlights,
  fields,
  sections,
  related,
  history,
  approvals,
  workflows,
  actions,
  editableFields = [],
  onInlineEdit
}: {
  title: string;
  objectApiName?: string;
  metadata?: EnterpriseObjectMetadata;
  highlights?: Array<{ label: string; value: string }>;
  fields: Record<string, string>;
  sections?: RecordDetailSection[];
  related?: React.ReactNode;
  history?: React.ReactNode;
  approvals?: React.ReactNode;
  workflows?: React.ReactNode;
  actions?: React.ReactNode;
  editableFields?: string[];
  /** Caller exposes edits only for fields permitted by the server-derived access contract. */
  onInlineEdit?: (field: string, value: string) => void;
}) {
  const [tab, setTab] = useState('Details');
  const [editing, setEditing] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const detailSections = sections?.length ? sections : [{ id: 'details', title: 'Record Details', fields, defaultOpen: true }];
  const tabs = ['Details', 'Related', 'Activity', ...(approvals ? ['Approvals'] : []), ...(workflows ? ['Workflows'] : [])];
  const renderFields = (sectionFields: Readonly<Record<string, string>>) => (
    <dl className="object-record-fields">
      {Object.entries(sectionFields).map(([name, value]) => {
        const canEdit = Boolean(onInlineEdit && editableFields.includes(name));
        return <React.Fragment key={name}><dt><strong>{name}</strong></dt><dd>
          {editing === name ? <span className="object-inline-edit"><input aria-label={`Edit ${name}`} value={editValue} onChange={(event) => setEditValue(event.target.value)} /><button type="button" onClick={() => { onInlineEdit?.(name, editValue); setEditing(null); }}>Save</button><button type="button" onClick={() => setEditing(null)}>Cancel</button></span> : <>{value}{canEdit && <button type="button" className="object-inline-edit-trigger" aria-label={`Edit ${name}`} onClick={() => { setEditing(name); setEditValue(value); }}>Edit</button>}</>}
        </dd></React.Fragment>;
      })}
    </dl>
  );
  return (
    <section className="panel record-detail universal-record-detail">
      <header className="object-detail-header"><div><p className="eyebrow">{metadata?.label ?? (objectApiName ? resolveEnterpriseObjectMetadata(objectApiName)?.label : undefined) ?? 'Record'}</p><h2>{title}</h2></div><div className="object-list-actions">{actions}</div></header>
      {highlights && highlights.length > 0 && <div className="rdms-highlights" aria-label="Record highlights">{highlights.map((highlight) => <div key={highlight.label} className="rdms-highlight-item"><small>{highlight.label}</small><strong>{highlight.value}</strong></div>)}</div>}
      <nav className="object-detail-tabs" aria-label="Record workspace sections">{tabs.map((item) => <button type="button" key={item} className={tab === item ? 'primary' : ''} aria-current={tab === item ? 'page' : undefined} onClick={() => setTab(item)}>{item}</button>)}</nav>
      {tab === 'Details' ? <div className="object-detail-sections">{detailSections.map((section) => <details key={section.id} open={section.defaultOpen ?? detailSections.length === 1}><summary>{section.title}</summary>{renderFields(section.fields)}</details>)}</div> : tab === 'Related' ? related ?? <p className="rdms-muted">No related records are available for this record.</p> : tab === 'Approvals' ? approvals ?? <p className="rdms-muted">No approval history is available.</p> : tab === 'Workflows' ? workflows ?? <p className="rdms-muted">No workflow history is available.</p> : history ?? <p className="rdms-muted">No activity history is available.</p>}
    </section>
  );
}

export const EnterpriseRecordDetail = RecordDetail;
