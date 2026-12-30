import { useEffect, useMemo, useRef, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type { UniversalSearchGroupResultDto } from '@sv/shared-types';

type ApiClient = ReturnType<typeof createApiClient>;

export type UniversalSearchTarget =
  | { kind: 'APP'; appId: string; defaultRoute: string }
  | { kind: 'ROUTE'; route: string; title: string }
  | { kind: 'OBJECT'; objectApiName: string; title: string }
  | { kind: 'RECORD'; objectApiName: string; recordId: string; title: string }
  | { kind: 'APPROVALS'; title: string }
  | { kind: 'SETUP'; sectionId: string; title: string };

export function UniversalSearchModal({
  open,
  tenantId,
  api,
  recentSearches,
  onClose,
  onSelectTarget,
  onUpdateRecentSearches
}: {
  open: boolean;
  tenantId: string;
  api: ApiClient;
  recentSearches: string[];
  onClose: () => void;
  onSelectTarget: (target: UniversalSearchTarget) => void;
  onUpdateRecentSearches: (searches: string[]) => void;
}) {
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<UniversalSearchGroupResultDto | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setActiveIdx(0);
  }, [open]);

  useEffect(() => {
    if (!open || !query.trim()) {
      setResults(null);
      setLoading(false);
      return;
    }
    let active = true;
    setResults(null);
    const handle = window.setTimeout(() => {
      setLoading(true);
      void api
        .universalSearch(tenantId, query.trim(), 6)
        .then((res) => {
          if (!active) return;
          setResults(res);
          setActiveIdx(0);
        })
        .catch(() => { if (active) setResults(null); })
        .finally(() => { if (active) setLoading(false); });
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(handle);
    };
  }, [open, query, tenantId, api]);

  const flatEntries = useMemo(() => {
    if (!results) return [] as Array<{ key: string; group: string; label: string; meta: string; target: UniversalSearchTarget }>;
    const items: Array<{ key: string; group: string; label: string; meta: string; target: UniversalSearchTarget }> = [];
    for (const a of results.apps) {
      items.push({
        key: `app:${a.id}`,
        group: 'Applications',
        label: a.name,
        meta: a.description || a.defaultRoute,
        target: { kind: 'APP', appId: a.id, defaultRoute: a.defaultRoute }
      });
    }
    for (const n of results.navItems) {
      items.push({
        key: `nav:${n.route}`,
        group: 'Navigation',
        label: n.label,
        meta: n.category,
        target: { kind: 'ROUTE', route: n.route, title: n.label }
      });
    }
    for (const o of results.objects) {
      items.push({
        key: `obj:${o.id}`,
        group: 'Custom Objects',
        label: o.label,
        meta: o.apiName,
        target: { kind: 'OBJECT', objectApiName: o.apiName, title: o.label }
      });
    }
    for (const r of results.records) {
      items.push({
        key: `rec:${r.recordId}`,
        group: 'Records',
        label: r.title,
        meta: `${r.objectLabel}${r.subtitle ? ` · ${r.subtitle}` : ''}`,
        target: { kind: 'RECORD', objectApiName: r.objectApiName, recordId: r.recordId, title: r.title }
      });
    }
    for (const t of results.tasks) {
      items.push({
        key: `task:${t.id}`,
        group: 'My Tasks',
        label: t.title,
        meta: `${t.status} · ${t.priority}`,
        target:
          t.objectApiName && t.recordId
            ? { kind: 'RECORD', objectApiName: t.objectApiName, recordId: t.recordId, title: t.title }
            : { kind: 'APPROVALS', title: 'My Approvals & Tasks' }
      });
    }
    for (const ap of results.approvals) {
      items.push({
        key: `ap:${ap.id}`,
        group: 'Approvals',
        label: ap.summary,
        meta: ap.status,
        target:
          ap.objectApiName && ap.recordId
            ? { kind: 'RECORD', objectApiName: ap.objectApiName, recordId: ap.recordId, title: ap.summary }
            : { kind: 'APPROVALS', title: 'My Approvals & Tasks' }
      });
    }
    for (const s of results.setupSettings) {
      items.push({
        key: `setup:${s.sectionId}`,
        group: 'Setup Settings',
        label: s.title,
        meta: s.summary,
        target: { kind: 'SETUP', sectionId: s.sectionId, title: s.title }
      });
    }
    return items;
  }, [results]);

  if (!open) return null;

  function chooseEntry(idx: number) {
    const item = flatEntries[idx];
    if (!item) return;
    const term = query.trim();
    if (term) {
      const nextRecent = [term, ...recentSearches.filter((x) => x !== term)].slice(0, 8);
      onUpdateRecentSearches(nextRecent);
    }
    onSelectTarget(item.target);
    onClose();
  }

  return (
    <div
      className="rdms-search-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Universal Workspace Search"
      onClick={onClose}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        } else if (event.key === 'Tab') {
          const controls = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('input, button, [tabindex]:not([tabindex="-1"])') ?? [])
            .filter((item) => !item.hasAttribute('disabled'));
          if (!controls.length) return;
          const first = controls[0]!;
          const last = controls[controls.length - 1]!;
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }
      }}
    >
      <div className="rdms-search-modal" ref={dialogRef} onClick={(e) => e.stopPropagation()}>
        <div className="actions" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
          <input
            autoFocus
            type="search"
            aria-label="Search workspace resources"
            style={{ width: '100%' }}
            placeholder="Search apps, modules, custom objects, records, tasks, approvals, setup… (Esc to close)"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIdx((i) => Math.min(i + 1, Math.max(flatEntries.length - 1, 0)));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIdx((i) => Math.max(i - 1, 0));
              } else if (e.key === 'Enter' && flatEntries.length > 0) {
                e.preventDefault();
                chooseEntry(activeIdx);
              }
            }}
          />
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>

        {!query.trim() && recentSearches.length > 0 && (
          <div style={{ marginBottom: 10 }}>
            <small className="rdms-muted">Recent Searches</small>
            <div className="actions" style={{ marginTop: 6, flexWrap: 'wrap' }}>
              {recentSearches.map((rs) => (
                <button key={rs} type="button" onClick={() => setQuery(rs)}>
                  {rs}
                </button>
              ))}
            </div>
          </div>
        )}

        {loading && <p className="rdms-muted">Searching authorized workspace resources…</p>}

        {!loading && query.trim() && flatEntries.length === 0 && (
          <p className="rdms-muted">No matching authorized apps, records, tasks, or settings found.</p>
        )}

        {flatEntries.length > 0 && (
          <div style={{ display: 'grid', gap: 4 }}>
            {flatEntries.map((item, idx) => (
              <button
                key={item.key}
                type="button"
                className={`rdms-search-item${idx === activeIdx ? ' selected' : ''}`}
                onClick={() => chooseEntry(idx)}
              >
                <span>
                  <small className="rdms-muted" style={{ marginRight: 8 }}>
                    [{item.group}]
                  </small>
                  <strong>{item.label}</strong>
                </span>
                <small className="rdms-muted">{item.meta}</small>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
