import { useEffect, useRef, useState, type ReactNode } from 'react';
import { LineIcon } from '@sv/ui/enterprise';

/** The same controlled selectors stay mounted at every viewport. */
export function ResponsiveContext({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);
  return (
    <div
      ref={root}
      className={`rdms-context ${open ? 'is-open' : ''}`}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        type="button"
        ref={trigger}
        className="rdms-context-trigger"
        aria-label="Workspace context"
        title="Organization, branch, warehouse and application"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <LineIcon name="scope" />
      </button>
      <div className="rdms-context-panel">{children}</div>
    </div>
  );
}
