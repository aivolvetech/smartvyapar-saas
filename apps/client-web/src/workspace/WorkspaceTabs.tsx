import { useLayoutEffect, useRef, useState } from 'react';
import type { WorkspaceTabDescriptorDto } from '@sv/shared-types';
import { EnterpriseMenu, LineIcon } from '@sv/ui/enterprise';

export function WorkspaceTabs({
  tabs,
  activeId,
  dirty,
  onSelect,
  onClose,
  onPin,
  onReorder,
  onCloseOthers,
  onCloseAll
}: {
  tabs: WorkspaceTabDescriptorDto[];
  activeId: string;
  dirty: Record<string, boolean>;
  onSelect: (tab: WorkspaceTabDescriptorDto) => void;
  onClose: (id: string) => void;
  onPin: (id: string) => void;
  onReorder: (source: string, target: string) => void;
  onCloseOthers: () => void;
  onCloseAll: () => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [slots, setSlots] = useState(4);
  const dragged = useRef<string>();
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? element.clientWidth;
      setSlots(Math.max(1, Math.min(4, Math.floor((width - 88) / (width < 600 ? 145 : 205)))));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const visible = tabs.slice(0, slots);
  const active = tabs.find((tab) => tab.id === activeId);
  if (active && !visible.some((tab) => tab.id === activeId))
    visible.splice(visible.length - 1, 1, active);
  const overflow = tabs.filter((tab) => !visible.some((shown) => shown.id === tab.id));
  return (
    <div className="rdms-tabbar" ref={container}>
      <div className="rdms-tabbar-list" role="tablist" aria-label="Workspace Tabs">
        {visible.map((tab) => (
          <div
            key={tab.id}
            className={`rdms-wtab ${tab.id === activeId ? 'active' : ''} ${tab.pinned ? 'pinned' : ''}`}
            draggable
            onDragStart={() => {
              dragged.current = tab.id;
            }}
            onDragOver={(event) => event.preventDefault()}
            onDrop={() => {
              if (dragged.current) onReorder(dragged.current, tab.id);
              dragged.current = undefined;
            }}
          >
            <button
              type="button"
              role="tab"
              id={`tab-${tab.id}`}
              aria-selected={tab.id === activeId}
              aria-controls={`panel-${tab.id}`}
              tabIndex={tab.id === activeId ? 0 : -1}
              className="rdms-wtab-title"
              title={tab.title}
              onClick={() => onSelect(tab)}
              onKeyDown={(event) => {
                const index = visible.findIndex((item) => item.id === tab.id);
                const next =
                  event.key === 'Home'
                    ? visible[0]
                    : event.key === 'End'
                      ? visible[visible.length - 1]
                      : event.key === 'ArrowRight'
                        ? visible[(index + 1) % visible.length]
                        : event.key === 'ArrowLeft'
                          ? visible[(index - 1 + visible.length) % visible.length]
                          : undefined;
                if (next) {
                  event.preventDefault();
                  onSelect(next);
                  document.getElementById(`tab-${next.id}`)?.focus();
                }
                if (event.key === 'Delete' && !tab.pinned && tabs.length > 1) {
                  event.preventDefault();
                  onClose(tab.id);
                }
              }}
            >
              {dirty[tab.id] && (
                <span className="rdms-dirty-indicator" aria-label="Unsaved changes" />
              )}
              <span>{tab.title}</span>
            </button>
            <button
              type="button"
              className="rdms-wtab-iconbtn"
              aria-label={`${tab.pinned ? 'Unpin' : 'Pin'} ${tab.title}`}
              title={tab.pinned ? 'Unpin tab' : 'Pin tab'}
              onClick={() => onPin(tab.id)}
            >
              <LineIcon name="pin" />
            </button>
            {tabs.length > 1 && !tab.pinned && (
              <button
                type="button"
                className="rdms-wtab-iconbtn"
                aria-label={`Close ${tab.title}`}
                onClick={() => onClose(tab.id)}
              >
                <LineIcon name="close" />
              </button>
            )}
          </div>
        ))}
      </div>
      <EnterpriseMenu
        label="More workspace tabs"
        className="rdms-tab-overflow"
        items={[
          ...overflow.flatMap((tab) => [
            {
              id: tab.id,
              label: `${tab.pinned ? 'Pinned: ' : ''}${tab.title}${dirty[tab.id] ? ' (unsaved)' : ''}`,
              onSelect: () => onSelect(tab)
            },
            ...(!tab.pinned
              ? [
                  {
                    id: `close:${tab.id}`,
                    label: `Close ${tab.title}`,
                    onSelect: () => onClose(tab.id)
                  }
                ]
              : [])
          ]),
          {
            id: 'others',
            label: 'Close Others',
            onSelect: onCloseOthers,
            disabled: tabs.length < 2
          },
          {
            id: 'all',
            label: 'Close All',
            onSelect: onCloseAll,
            disabled: tabs.every((tab) => tab.pinned)
          }
        ]}
      >
        More{overflow.length ? ` (${overflow.length})` : ''} <LineIcon name="chevron" />
      </EnterpriseMenu>
    </div>
  );
}
