import type { ReactNode } from 'react';

export function WorkspacePageHeader({
  title,
  description,
  actions
}: {
  title: ReactNode;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="sv-page-header">
      <div>
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="actions sv-page-actions">{actions}</div>}
    </div>
  );
}

/** Presentation only: callers must supply authorized data and existing action handlers. */
export function WorkspaceMetricGrid({ children }: { children: ReactNode }) {
  return <div className="rdms-kpi-grid sv-metric-grid">{children}</div>;
}

export function WorkspaceMetric({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rdms-kpi sv-metric">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

export function RecordFormLayout({
  title,
  description,
  children,
  label
}: {
  title: ReactNode;
  description?: string;
  children: ReactNode;
  label: string;
}) {
  return (
    <section className="panel sv-record-form" aria-label={label}>
      <WorkspacePageHeader title={title} description={description} />
      {children}
    </section>
  );
}
