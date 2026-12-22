import { useEffect, useRef, useState } from 'react';
import type { QuickAction } from './quickActions.js';

export function QuickActionsPanel({
  actions,
  onSelect,
  onClose
}: {
  actions: QuickAction[];
  onSelect: (action: QuickAction) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [search, setSearch] = useState('');
  const filtered = actions.filter((action) =>
    (action.label + ' ' + action.group).toLowerCase().includes(search.trim().toLowerCase())
  );
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => {
      element?.close();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="sv-quick-dialog"
      aria-label="Quick Actions"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="sv-page-header">
        <div>
          <h2>Quick Actions</h2>
          <p className="rdms-muted">Open a task without searching through menus.</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close Quick Actions">
          Close · Esc
        </button>
      </div>
      <input
        autoFocus
        aria-label="Search quick actions"
        type="search"
        placeholder="Find an action…"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && filtered.length === 1) onSelect(filtered[0]!);
        }}
      />
      {!filtered.length && <p>No matching authorized actions.</p>}
      {[...new Set(filtered.map((action) => action.group))].map((group) => (
        <section key={group} className="sv-quick-group">
          <h3>{group}</h3>
          <div className="sv-quick-grid">
            {filtered
              .filter((action) => action.group === group)
              .map((action) => (
                <button type="button" key={action.id} onClick={() => onSelect(action)}>
                  <span>{action.label}</span>
                  <span aria-hidden="true">›</span>
                </button>
              ))}
          </div>
        </section>
      ))}
      <p className="rdms-muted">
        <kbd>Alt</kbd> + <kbd>Q</kbd> opens this panel from anywhere in the workspace.
      </p>
    </dialog>
  );
}
