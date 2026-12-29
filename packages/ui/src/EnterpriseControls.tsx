import React, { useEffect, useRef, useState } from 'react';

export type LineIconName =
  | 'grid'
  | 'box'
  | 'users'
  | 'sales'
  | 'purchase'
  | 'inventory'
  | 'accounts'
  | 'truck'
  | 'chart'
  | 'tasks'
  | 'settings'
  | 'menu'
  | 'search'
  | 'bell'
  | 'chevron'
  | 'close'
  | 'pin'
  | 'star'
  | 'clock'
  | 'help'
  | 'scope';
const paths: Record<LineIconName, React.ReactNode> = {
  grid: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
    </>
  ),
  box: (
    <>
      <path d="m12 3 9 5v8l-9 5-9-5V8l9-5Z M3 8l9 5 9-5 M12 13v8 M7.5 5.5l9 5" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M3 21v-3a6 6 0 0 1 12 0v3 M16 5a3 3 0 0 1 0 6 M21 21v-3a6 6 0 0 0-3-5" />
    </>
  ),
  sales: (
    <>
      <path d="M4 17 10 11l4 4 6-10 M14 5h6v6 M4 21h16" />
    </>
  ),
  purchase: (
    <>
      <path d="m4 6 6 6 4-4 6 10 M14 18h6v-6 M4 21h16" />
    </>
  ),
  inventory: (
    <>
      <path d="m3 9 9-6 9 6v12H3V9Z M7 21v-8h10v8 M7 17h10" />
    </>
  ),
  accounts: (
    <>
      <rect x="3" y="5" width="18" height="15" rx="2" />
      <path d="M3 9h18 M16 13h5v4h-5v-4Z M7 5V3h10v2" />
    </>
  ),
  truck: (
    <>
      <path d="M3 5h12v12H3V5Z M15 9h3l3 4v4h-6 M15 13h6" />
      <circle cx="7" cy="18" r="2" />
      <circle cx="18" cy="18" r="2" />
    </>
  ),
  chart: (
    <>
      <path d="M4 3v18h17 M8 16v-5 M13 16V7 M18 16V4" />
    </>
  ),
  tasks: (
    <>
      <rect x="5" y="4" width="15" height="17" rx="2" />
      <path d="M9 4V2h7v2 M8 12l2 2 5-5 M8 18h8" />
    </>
  ),
  settings: (
    <>
      <path d="m10 3-.5 3-2 .9L5 5.8 2.8 9.5l2.4 1.9v2.2l-2.4 1.9L5 19.2l2.5-1.1 2 .9.5 3h4l.5-3 2-.9 2.5 1.1 2.2-3.7-2.4-1.9v-2.2l2.4-1.9L19 5.8l-2.5 1.1-2-.9L14 3h-4Z" />
      <circle cx="12" cy="12.5" r="3" />
    </>
  ),
  menu: <path d="M4 6h16 M4 12h16 M4 18h16" />,
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m16 16 5 5" />
    </>
  ),
  bell: (
    <>
      <path d="M5 17h14l-2-3V9a5 5 0 0 0-10 0v5l-2 3Z M10 21h4" />
    </>
  ),
  chevron: <path d="m9 5 7 7-7 7" />,
  close: <path d="m6 6 12 12 M18 6 6 18" />,
  pin: <path d="m8 3 8 0-1 6 4 4v2h-6v6l-2-2v-4H5v-2l4-4-1-6Z" />,
  star: <path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  help: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9 9a3 3 0 1 1 5 2.2c-1.5 1-2 1.3-2 2.8 M12 17h.01" />
    </>
  ),
  scope: (
    <>
      <path d="M4 21V5h7v16 M11 9h9v12 M2 21h20 M7 9h1 M7 13h1 M7 17h1 M15 13h1 M15 17h1" />
    </>
  )
};

export function LineIcon({ name, className = '' }: { name: LineIconName; className?: string }) {
  return (
    <svg
      className={`enterprise-icon ${className}`}
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {paths[name]}
    </svg>
  );
}

export interface EnterpriseMenuItem {
  id: string;
  label: string;
  onSelect: () => void;
  disabled?: boolean;
}

/** Native-button menu: roving focus, type-ahead, outside/Escape dismissal and focus return. */
export function EnterpriseMenu({
  label,
  icon,
  items,
  className = '',
  children
}: {
  label: string;
  icon?: LineIconName;
  items: EnterpriseMenuItem[];
  className?: string;
  children?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const initialIndex = useRef(0);
  const typeahead = useRef({ text: '', time: 0 });
  useEffect(() => {
    if (!open) return;
    const buttons = panel.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
    buttons?.[initialIndex.current < 0 ? buttons.length - 1 : initialIndex.current]?.focus();
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  return (
    <div
      ref={root}
      className={`enterprise-menu ${className}`}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false);
      }}
    >
      <button
        type="button"
        ref={trigger}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          initialIndex.current = 0;
          setOpen((value) => !value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            initialIndex.current = event.key === 'ArrowUp' ? -1 : 0;
            setOpen(true);
          }
        }}
      >
        {icon && <LineIcon name={icon} />} {children}
      </button>
      {open && (
        <div
          className="enterprise-menu-panel"
          ref={panel}
          role="menu"
          aria-label={label}
          onKeyDown={(event) => {
            const buttons = [
              ...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
            ];
            const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
            let next: number | undefined;
            if (event.key === 'ArrowDown') next = (current + 1) % buttons.length;
            if (event.key === 'ArrowUp') next = (current - 1 + buttons.length) % buttons.length;
            if (event.key === 'Home') next = 0;
            if (event.key === 'End') next = buttons.length - 1;
            if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
              const now = Date.now();
              typeahead.current = {
                text:
                  (now - typeahead.current.time < 600 ? typeahead.current.text : '') +
                  event.key.toLowerCase(),
                time: now
              };
              const match = buttons.findIndex(
                (button, index) =>
                  index > current &&
                  button.textContent?.trim().toLowerCase().startsWith(typeahead.current.text)
              );
              next =
                match >= 0
                  ? match
                  : buttons.findIndex((button) =>
                      button.textContent?.trim().toLowerCase().startsWith(typeahead.current.text)
                    );
            }
            if (next !== undefined && next >= 0) {
              event.preventDefault();
              buttons[next]?.focus();
            }
          }}
        >
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              tabIndex={-1}
              disabled={item.disabled}
              onClick={() => {
                setOpen(false);
                trigger.current?.focus();
                item.onSelect();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
