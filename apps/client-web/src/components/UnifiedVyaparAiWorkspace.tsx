import { useEffect, useMemo, useRef, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  VyaparAiActionPlanDto,
  VyaparAiActionCapabilityDto,
  VyaparAiConversationSummaryDto,
  VyaparAiProviderStatusDto,
  VyaparAiStructuredAnswer,
  VyaparAiWorkflowPlanDto
} from '@sv/shared-types';

type ApiClient = ReturnType<typeof createApiClient>;
type Language = 'en' | 'hi' | 'hinglish';
type ConversationItem = {
  id: string;
  role: 'USER' | 'ASSISTANT';
  text: string;
  answer?: VyaparAiStructuredAnswer;
};

/**
 * The expanded workspace is also used against older M11 deployments. Those
 * deployments can return the original text response without the newer
 * structured arrays. Keep the workspace mounted and render a text response
 * instead of allowing an optional transport field to crash the React tree.
 */
export function normalizeVyaparAiAnswer(value: unknown): VyaparAiStructuredAnswer {
  const input = value && typeof value === 'object' ? (value as Partial<VyaparAiStructuredAnswer>) : {};
  const provenance = input.provenance;
  const table = input.table && typeof input.table === 'object' ? input.table : null;
  const chart = input.chart && typeof input.chart === 'object' ? input.chart : null;
  const comparison = input.comparison && typeof input.comparison === 'object' ? input.comparison : null;
  const actionPlan = input.actionPlan && typeof input.actionPlan === 'object' ? input.actionPlan : undefined;
  const actionPreview =
    input.actionPreview && typeof input.actionPreview === 'object' ? input.actionPreview : actionPlan?.preview;
  const workflowPlan =
    input.workflowPlan && typeof input.workflowPlan === 'object' ? input.workflowPlan : undefined;

  return {
    ...input,
    responseType: (typeof input.responseType === 'string' ? input.responseType : 'TEXT') as VyaparAiStructuredAnswer['responseType'],
    answer: typeof input.answer === 'string' ? input.answer : '',
    summary: typeof input.summary === 'string' ? input.summary : '',
    kpis: Array.isArray(input.kpis) ? input.kpis : [],
    recordReferences: Array.isArray(input.recordReferences) ? input.recordReferences : [],
    followUpSuggestions: Array.isArray(input.followUpSuggestions) ? input.followUpSuggestions : [],
    navigationLinks: Array.isArray(input.navigationLinks) ? input.navigationLinks : [],
    toolsExecuted: Array.isArray(input.toolsExecuted) ? input.toolsExecuted : [],
    nextSteps: Array.isArray(input.nextSteps) ? input.nextSteps : [],
    clarificationOptions: Array.isArray(input.clarificationOptions) ? input.clarificationOptions : [],
    recommendations: Array.isArray(input.recommendations) ? input.recommendations : [],
    knowledgeCitations: Array.isArray(input.knowledgeCitations) ? input.knowledgeCitations : [],
    systemKnowledge: Array.isArray(input.systemKnowledge) ? input.systemKnowledge : [],
    diagnosis:
      input.diagnosis && typeof input.diagnosis === 'object'
        ? {
            issueSummary:
              typeof input.diagnosis.issueSummary === 'string' ? input.diagnosis.issueSummary : '',
            verifiedCauses: Array.isArray(input.diagnosis.verifiedCauses)
              ? input.diagnosis.verifiedCauses
              : [],
            possibleCauses: Array.isArray(input.diagnosis.possibleCauses)
              ? input.diagnosis.possibleCauses
              : []
          }
        : null,
    table: table
      ? {
          ...table,
          title: typeof table.title === 'string' ? table.title : 'Results',
          columns: Array.isArray(table.columns) ? table.columns : [],
          rows: Array.isArray(table.rows) ? table.rows : []
        }
      : null,
    chart: chart
      ? {
          ...chart,
          title: typeof chart.title === 'string' ? chart.title : 'Chart',
          points: Array.isArray(chart.points) ? chart.points : []
        }
      : null,
    comparison: comparison
      ? {
          ...comparison,
          title: typeof comparison.title === 'string' ? comparison.title : 'Comparison',
          metrics: Array.isArray(comparison.metrics) ? comparison.metrics : []
        }
      : null,
    actionPlan: actionPlan
      ? {
          ...actionPlan,
          status: actionPlan.status ?? 'PENDING',
          preview: actionPlan.preview
            ? {
                ...actionPlan.preview,
                resolvedRecords: Array.isArray(actionPlan.preview.resolvedRecords)
                  ? actionPlan.preview.resolvedRecords
                  : [],
                warnings: Array.isArray(actionPlan.preview.warnings) ? actionPlan.preview.warnings : [],
                requiredApprovals: Array.isArray(actionPlan.preview.requiredApprovals)
                  ? actionPlan.preview.requiredApprovals
                  : []
              }
            : null
        }
      : undefined,
    actionPreview: actionPreview
      ? {
          ...actionPreview,
          resolvedRecords: Array.isArray(actionPreview.resolvedRecords)
            ? actionPreview.resolvedRecords
            : [],
          warnings: Array.isArray(actionPreview.warnings) ? actionPreview.warnings : [],
          requiredApprovals: Array.isArray(actionPreview.requiredApprovals)
            ? actionPreview.requiredApprovals
            : []
        }
      : undefined,
    workflowPlan: workflowPlan
      ? {
          ...workflowPlan,
          status: workflowPlan.status ?? 'PENDING',
          steps: Array.isArray(workflowPlan.steps)
            ? workflowPlan.steps.map((step) => ({
                ...step,
                dependsOnSteps: Array.isArray(step.dependsOnSteps) ? step.dependsOnSteps : []
              }))
            : []
        }
      : undefined,
    provenance:
      provenance && typeof provenance === 'object'
        ? {
            ...provenance,
            scope: provenance.scope ?? {},
            includedStatuses: Array.isArray(provenance.includedStatuses)
              ? provenance.includedStatuses
              : []
          }
        : null
  } as VyaparAiStructuredAnswer;
}

function safeText(value: unknown) {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '—';
}

function Provenance({ answer }: { answer: VyaparAiStructuredAnswer }) {
  const p = answer.provenance;
  if (!p) return null;
  const scope = [p.scope.organizationName, p.scope.branchName, p.scope.warehouseName]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="vyapar-ai-provenance">
      <span>{p.dateRange?.label ?? 'Date range not provided'}</span>
      <span>{scope || 'Authorized tenant scope'}</span>
      <span>{p.currencyOrUnit}</span>
      <span>Retrieved {new Date(p.retrievedAt).toLocaleString()}</span>
      {p.includedStatuses.length > 0 && <span>Status: {p.includedStatuses.join(', ')}</span>}
    </div>
  );
}

function AnswerCards({
  answer,
  onNavigate,
  onPrompt
}: {
  answer: VyaparAiStructuredAnswer;
  onNavigate: (route: string) => void;
  onPrompt: (value: string) => void;
}) {
  return (
    <div className="vyapar-ai-answer" aria-live="polite">
      <div className="vyapar-ai-answer-heading">
        <span className={`vyapar-ai-type vyapar-ai-type-${answer.responseType.toLowerCase()}`}>
          {answer.responseType.replaceAll('_', ' ')}
        </span>
        {answer.fallbackUsed && <span className="vyapar-ai-muted">Server fallback in use</span>}
      </div>
      <p>{answer.answer || answer.summary}</p>
      {answer.kpis.length > 0 && (
        <div className="vyapar-ai-kpis">
          {answer.kpis.map((kpi) => (
            <article key={kpi.key}>
              <span>{kpi.label}</span>
              <strong>
                {kpi.value} {kpi.unitOrCurrency}
              </strong>
              {kpi.deltaPercent && <small>{kpi.deltaPercent} vs prior period</small>}
              {kpi.hint && <small>{kpi.hint}</small>}
            </article>
          ))}
        </div>
      )}
      {answer.table && (
        <div
          className="vyapar-ai-table-wrap"
          role="region"
          aria-label={answer.table.title}
          tabIndex={0}
        >
          <table>
            <caption>{answer.table.title}</caption>
            <thead>
              <tr>
                {answer.table.columns.map((column) => (
                  <th key={column.key} style={{ textAlign: column.align }}>
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {answer.table.rows.map((row, index) => (
                <tr key={index}>
                  {answer.table!.columns.map((column) => (
                    <td key={column.key} style={{ textAlign: column.align }}>
                      {safeText(row[column.key])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {answer.table.truncated && (
            <small className="vyapar-ai-muted">Showing an authorized partial result set.</small>
          )}
        </div>
      )}
      {answer.chart && (
        <div className="vyapar-ai-chart" role="img" aria-label={answer.chart.title}>
          <strong>{answer.chart.title}</strong>
          <div className="vyapar-ai-bars">
            {answer.chart.points.map((point) => {
              const max = Math.max(...answer.chart!.points.map((item) => item.value), 1);
              return (
                <div key={point.label} className="vyapar-ai-bar-item">
                  <span>{point.label}</span>
                  <i
                    style={{ height: `${Math.max(4, (point.value / max) * 100)}%` }}
                    title={point.formattedValue}
                  />
                  <small>{point.formattedValue}</small>
                </div>
              );
            })}
          </div>
          <details>
            <summary>Accessible data table</summary>
            <table>
              <tbody>
                {answer.chart.points.map((point) => (
                  <tr key={point.label}>
                    <th>{point.label}</th>
                    <td>
                      {point.formattedValue} {answer.chart!.unitOrCurrency}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </div>
      )}
      {answer.comparison && (
        <div className="vyapar-ai-comparison">
          <strong>{answer.comparison.title}</strong>
          {answer.comparison.isPartialPeriod && (
            <p className="vyapar-ai-warning">
              {answer.comparison.partialPeriodNote || 'This is a partial-period comparison.'}
            </p>
          )}
          <table>
            <thead>
              <tr>
                <th>Metric</th>
                <th>{answer.comparison.currentLabel}</th>
                <th>{answer.comparison.previousLabel}</th>
                <th>Change</th>
              </tr>
            </thead>
            <tbody>
              {answer.comparison.metrics.map((metric) => (
                <tr key={metric.key}>
                  <th>{metric.label}</th>
                  <td>{metric.currentValue}</td>
                  <td>{metric.previousValue}</td>
                  <td>
                    {metric.absoluteChange}{' '}
                    {metric.growthPercent ? `(${metric.growthPercent})` : ''}
                    {metric.zeroDenominatorNote && <small>{metric.zeroDenominatorNote}</small>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {answer.recordReferences.length > 0 && (
        <div className="vyapar-ai-records">
          <strong>Authorized records</strong>
          {answer.recordReferences.map((record) => (
            <button
              key={`${record.entityType}:${record.id}`}
              type="button"
              disabled={!record.route}
              onClick={() => record.route && onNavigate(record.route)}
            >
              {record.codeOrNumber} · {record.label}
              {record.status ? ` · ${record.status}` : ''}
            </button>
          ))}
        </div>
      )}
      {(answer.responseType === 'CLARIFICATION' || (answer.clarificationOptions?.length ?? 0) > 0) && (
        <div className="vyapar-ai-chips">
          {(answer.clarificationOptions ?? []).map((option) => (
            <button type="button" key={option} onClick={() => onPrompt(option)}>
              {option}
            </button>
          ))}
        </div>
      )}
      {answer.diagnosis && (
        <div className="vyapar-ai-registry">
          <strong>{answer.diagnosis.issueSummary}</strong>
          {[...answer.diagnosis.verifiedCauses, ...answer.diagnosis.possibleCauses].map((cause) => (
            <div key={cause.code}>
              <strong>
                [{cause.certainty}] {cause.title}
              </strong>
              <span>{cause.explanation}</span>
              {cause.setupRoute && (
                <button type="button" onClick={() => onNavigate(cause.setupRoute!)}>
                  Open {cause.setupRoute}
                </button>
              )}
              {cause.suggestedActionPrompt && (
                <button type="button" onClick={() => onPrompt(cause.suggestedActionPrompt!)}>
                  {cause.suggestedActionPrompt}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {(answer.recommendations?.length ?? 0) > 0 && (
        <div className="vyapar-ai-registry">
          <strong>Recommended next actions</strong>
          {(answer.recommendations ?? []).map((rec) => (
            <div key={rec.key}>
              <strong>
                [{rec.severity}] {rec.title}
              </strong>
              <span>{rec.evidence}</span>
              <button type="button" onClick={() => onNavigate(rec.route)}>
                Open {rec.route}
              </button>
              {rec.suggestedPrompt && (
                <button type="button" onClick={() => onPrompt(rec.suggestedPrompt!)}>
                  {rec.suggestedPrompt}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {(answer.knowledgeCitations?.length ?? 0) > 0 && (
        <div className="vyapar-ai-registry">
          <strong>Tenant Knowledge Base citations (reference only)</strong>
          {(answer.knowledgeCitations ?? []).map((cite) => (
            <div key={`${cite.documentId}:${cite.heading ?? cite.excerpt.slice(0, 20)}`}>
              <strong>
                {cite.documentTitle} (v{cite.version})
              </strong>
              <span>{cite.excerpt}</span>
            </div>
          ))}
        </div>
      )}
      {(answer.systemKnowledge?.length ?? 0) > 0 && (
        <div className="vyapar-ai-registry">
          <strong>System documentation</strong>
          {(answer.systemKnowledge ?? []).map((entry) => (
            <div key={entry.key}>
              <strong>{entry.title}</strong>
              <span>{entry.description}</span>
              <button type="button" onClick={() => onNavigate(entry.navigationRoute)}>
                Open {entry.navigationRoute}
              </button>
            </div>
          ))}
        </div>
      )}
      {answer.followUpSuggestions.length > 0 && (
        <div className="vyapar-ai-followups">
          {answer.followUpSuggestions.map((suggestion) => (
            <button type="button" key={suggestion} onClick={() => onPrompt(suggestion)}>
              {suggestion}
            </button>
          ))}
        </div>
      )}
      <Provenance answer={answer} />
    </div>
  );
}

function ActionPreview({
  plan,
  busy,
  onConfirm,
  onCancel
}: {
  plan: VyaparAiActionPlanDto;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const preview = plan.preview;
  if (!preview)
    return (
      <div className="vyapar-ai-callout">
        {plan.clarification?.prompt ||
          plan.errorMessage ||
          'The server needs more information before it can prepare this action.'}
      </div>
    );
  return (
    <section className="vyapar-ai-action-card" aria-label="Business action preview">
      <div className="vyapar-ai-action-title">
        <div>
          <span className="vyapar-ai-eyebrow">
            {preview.category} · {preview.riskLevel} risk
          </span>
          <h3>{preview.title}</h3>
        </div>
        <span>{plan.status.replaceAll('_', ' ')}</span>
      </div>
      <p>{preview.summary}</p>
      {preview.resolvedRecords.length > 0 && (
        <dl>
          {preview.resolvedRecords.map((record) => (
            <div key={`${record.entityType}:${record.id}`}>
              <dt>{record.entityType}</dt>
              <dd>
                {record.codeOrNumber} · {record.label}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {preview.lineItems && preview.lineItems.length > 0 && (
        <pre>{JSON.stringify(preview.lineItems, null, 2)}</pre>
      )}
      {preview.financialImpact && (
        <p>
          <strong>Financial impact:</strong> {preview.financialImpact.currency}{' '}
          {preview.financialImpact.totalAmount ??
            preview.financialImpact.subtotal ??
            'Provided by server'}
        </p>
      )}
      {preview.stockImpact && preview.stockImpact.length > 0 && (
        <p>
          <strong>Stock impact:</strong>{' '}
          {preview.stockImpact
            .map((item) => `${item.productName} ${item.quantityDelta} ${item.uomCode}`)
            .join(' · ')}
        </p>
      )}
      {preview.warnings.map((warning) => (
        <p className="vyapar-ai-warning" key={warning}>
          Warning: {warning}
        </p>
      ))}
      {preview.requiredApprovals.map((approval) => (
        <p className="vyapar-ai-warning" key={approval}>
          Approval required: {approval}
        </p>
      ))}
      {preview.requiresMfa && (
        <p className="vyapar-ai-mfa">
          MFA verification is required by the server before execution.
        </p>
      )}
      {plan.status === 'CONFIRMATION_REQUIRED' && (
        <div className="vyapar-ai-actions">
          <button className="primary" type="button" disabled={busy} onClick={onConfirm}>
            Confirm and execute
          </button>
          <button type="button" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
        </div>
      )}
      {plan.status === 'SUCCEEDED' && (
        <p className="vyapar-ai-success">
          Executed successfully. Record references are shown in the server result.
        </p>
      )}
      {plan.status === 'CANCELLED' && (
        <p className="vyapar-ai-muted">
          This action was cancelled. No automatic retry was attempted.
        </p>
      )}
    </section>
  );
}

function WorkflowPlan({
  plan,
  busy,
  onConfirm,
  onCancel
}: {
  plan: VyaparAiWorkflowPlanDto;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <section className="vyapar-ai-action-card" aria-label="Workflow plan">
      <div className="vyapar-ai-action-title">
        <div>
          <span className="vyapar-ai-eyebrow">AUTOMATE · {plan.stepCount} ordered steps</span>
          <h3>{plan.title}</h3>
        </div>
        <span>{plan.status.replaceAll('_', ' ')}</span>
      </div>
      <ol>
        {plan.steps.map((step) => (
          <li key={step.id}>
            <strong>
              {step.stepIndex + 1}. {step.actionId}
            </strong>{' '}
            — {step.status.replaceAll('_', ' ')}
            {step.dependsOnSteps.length > 0 && (
              <small> · depends on {step.dependsOnSteps.join(', ')}</small>
            )}
            {step.errorMessage && <p className="vyapar-ai-warning">{step.errorMessage}</p>}
          </li>
        ))}
      </ol>
      {plan.status === 'CONFIRMATION_REQUIRED' && (
        <div className="vyapar-ai-actions">
          <button className="primary" type="button" disabled={busy} onClick={onConfirm}>
            Confirm workflow
          </button>
          <button type="button" disabled={busy} onClick={onCancel}>
            Cancel workflow
          </button>
        </div>
      )}
      {plan.status === 'SUCCEEDED' && (
        <p className="vyapar-ai-success">
          Workflow completed. Result references are authoritative server results.
        </p>
      )}
      {plan.status === 'FAILED' && (
        <p className="vyapar-ai-warning">
          Workflow failed or partially completed. Review the step statuses before taking any further
          action.
        </p>
      )}
    </section>
  );
}

export function UnifiedVyaparAiWorkspace({
  open,
  onClose,
  tenantId,
  api,
  currentRoute,
  organizationId,
  branchId,
  warehouseId,
  onNavigate
}: {
  open: boolean;
  onClose: () => void;
  tenantId: string;
  api: ApiClient;
  currentRoute: string;
  organizationId?: string;
  branchId?: string;
  warehouseId?: string;
  onNavigate: (route: string) => void;
}) {
  const [language, setLanguage] = useState<Language>('en');
  const [question, setQuestion] = useState('');
  const [messages, setMessages] = useState<ConversationItem[]>([]);
  const [conversations, setConversations] = useState<VyaparAiConversationSummaryDto[]>([]);
  const [provider, setProvider] = useState<VyaparAiProviderStatusDto | null>(null);
  const [capabilities, setCapabilities] = useState<VyaparAiActionCapabilityDto[]>([]);
  const [actionHistory, setActionHistory] = useState<{
    actions: VyaparAiActionPlanDto[];
    workflows: VyaparAiWorkflowPlanDto[];
  } | null>(null);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'conversation' | 'history' | 'actions'>('conversation');
  const requestId = useRef(0);
  const contextLabel = useMemo(
    () =>
      [
        organizationId && 'Organization selected',
        branchId && 'Branch selected',
        warehouseId && 'Warehouse selected'
      ]
        .filter(Boolean)
        .join(' · ') || 'Authorized tenant scope',
    [organizationId, branchId, warehouseId]
  );

  useEffect(() => {
    if (!open) return;
    let active = true;
    Promise.all([
      api.listAiConversations(tenantId),
      api.getAiProviderStatus(tenantId),
      api.listAiActionCapabilities(tenantId)
    ])
      .then(([history, status, registry]) => {
        if (!active) return;
        setConversations(Array.isArray(history) ? history : []);
        setProvider(status);
        setCapabilities(
          (Array.isArray(registry?.capabilities) ? registry.capabilities : []).filter(
            (item) => item.authorizedForUser && item.enabledForTenant
          )
        );
      })
      .catch(
        (reason) =>
          active && setError(reason instanceof Error ? reason.message : 'Vyapar AI is unavailable.')
      );
    return () => {
      active = false;
    };
  }, [api, open, tenantId]);

  async function ask(value = question) {
    const prompt = value.trim();
    if (!prompt || busy) return;
    const id = ++requestId.current;
    setBusy(true);
    setError('');
    setQuestion('');
    setMessages((items) => [...items, { id: `user-${id}`, role: 'USER', text: prompt }]);
    try {
      const answer = await api.askVyaparAi(tenantId, {
        question: prompt,
        language,
        routeContext: currentRoute,
        organizationId: organizationId || null,
        branchId: branchId || null,
        warehouseId: warehouseId || null,
        conversationId: activeConversationId
      });
      if (id !== requestId.current) return;
      const safeAnswer = normalizeVyaparAiAnswer(answer);
      setActiveConversationId(safeAnswer.conversationId);
      setMessages((items) => [
        ...items,
        {
          id: safeAnswer.messageId || `ai-${id}`,
          role: 'ASSISTANT',
          text: safeAnswer.answer || safeAnswer.summary || 'Vyapar AI returned no summary.',
          answer: safeAnswer
        }
      ]);
      if (!activeConversationId)
        setConversations((items) =>
          items.some((item) => item.id === safeAnswer.conversationId)
            ? items
            : [
                {
                  id: safeAnswer.conversationId,
                  title: prompt.slice(0, 60),
                  language,
                  organization_id: organizationId || null,
                  branch_id: branchId || null,
                  warehouse_id: warehouseId || null,
                  last_message_at: new Date().toISOString(),
                  created_at: new Date().toISOString(),
                  message_count: 1
                },
                ...items
              ]
        );
    } catch (reason) {
      if (id === requestId.current)
        setError(reason instanceof Error ? reason.message : 'Request unavailable.');
    } finally {
      if (id === requestId.current) setBusy(false);
    }
  }
  async function selectConversation(id: string) {
    setBusy(true);
    setError('');
    try {
      const loaded = await api.getAiConversationMessages(tenantId, id);
      setActiveConversationId(id);
      setMessages(
        loaded.map((item) => ({
          id: item.id,
          role: item.role,
          text: item.content,
          answer:
            item.role === 'ASSISTANT'
              ? normalizeVyaparAiAnswer(item.structured_payload_json)
              : undefined
        }))
      );
      setTab('conversation');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Conversation unavailable.');
    } finally {
      setBusy(false);
    }
  }
  async function deleteConversation(id: string) {
    if (
      !window.confirm(
        'Delete this conversation? Business records and audit history are not affected.'
      )
    )
      return;
    try {
      await api.deleteAiConversation(tenantId, id);
      setConversations((items) => items.filter((item) => item.id !== id));
      if (activeConversationId === id) {
        setActiveConversationId(null);
        setMessages([]);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Conversation could not be deleted.');
    }
  }
  async function loadActionHistory() {
    setBusy(true);
    try {
      setActionHistory(await api.listAiActionHistory(tenantId));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Action history unavailable.');
    } finally {
      setBusy(false);
    }
  }
  async function confirmAction(plan: VyaparAiActionPlanDto) {
    if (!plan.confirmationToken || !plan.preview) return;
    setBusy(true);
    try {
      const result = await api.confirmAiAction(tenantId, plan.id, {
        confirmationToken: plan.confirmationToken,
        payloadHash: plan.payloadHash,
        language,
        organizationId: organizationId || null,
        branchId: branchId || null,
        warehouseId: warehouseId || null
      });
      setMessages((items) =>
        items.map((item) =>
          item.answer?.actionPlan?.id === plan.id && item.answer
            ? {
                ...item,
                answer: {
                  ...item.answer,
                  actionPlan: result,
                  actionPreview: result.preview,
                  responseType: result.status === 'SUCCEEDED' ? 'ACTION_SUCCESS' : 'ACTION_FAILURE'
                }
              }
            : item
        )
      );
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Execution outcome is unknown. Do not resubmit until the action history is checked.'
      );
    } finally {
      setBusy(false);
    }
  }
  async function cancelAction(plan: VyaparAiActionPlanDto) {
    setBusy(true);
    try {
      const result = await api.cancelAiAction(tenantId, plan.id);
      setMessages((items) =>
        items.map((item) =>
          item.answer?.actionPlan?.id === plan.id && item.answer
            ? { ...item, answer: { ...item.answer, actionPlan: result } }
            : item
        )
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The action could not be cancelled.');
    } finally {
      setBusy(false);
    }
  }
  async function confirmWorkflow(plan: VyaparAiWorkflowPlanDto) {
    if (!plan.confirmationToken) return;
    setBusy(true);
    try {
      const result = await api.confirmAiWorkflow(tenantId, plan.id, {
        confirmationToken: plan.confirmationToken,
        payloadHash: plan.payloadHash,
        language,
        organizationId: organizationId || null,
        branchId: branchId || null,
        warehouseId: warehouseId || null
      });
      setMessages((items) =>
        items.map((item) =>
          item.answer?.workflowPlan?.id === plan.id && item.answer
            ? { ...item, answer: { ...item.answer, workflowPlan: result } }
            : item
        )
      );
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Execution outcome is unknown. Check action history before resubmitting.'
      );
    } finally {
      setBusy(false);
    }
  }
  async function cancelWorkflow(plan: VyaparAiWorkflowPlanDto) {
    setBusy(true);
    try {
      const result = await api.cancelAiWorkflow(tenantId, plan.id);
      setMessages((items) =>
        items.map((item) =>
          item.answer?.workflowPlan?.id === plan.id && item.answer
            ? { ...item, answer: { ...item.answer, workflowPlan: result } }
            : item
        )
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The workflow could not be cancelled.');
    } finally {
      setBusy(false);
    }
  }
  if (!open) return null;
  return (
    <div
      className="vyapar-ai-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Vyapar AI workspace"
    >
      <aside className="vyapar-ai-sidebar">
        <div className="vyapar-ai-brand">
          <span>SV</span>
          <div>
            <strong>Vyapar AI</strong>
            <small>Unified business workspace</small>
          </div>
        </div>
        <button
          className="primary"
          type="button"
          onClick={() => {
            setActiveConversationId(null);
            setMessages([]);
            setTab('conversation');
          }}
        >
          + New conversation
        </button>
        <h4>Recent conversations</h4>
        <div className="vyapar-ai-conversations">
          {conversations.map((conversation) => (
            <div
              className={`vyapar-ai-conversation ${conversation.id === activeConversationId ? 'active' : ''}`}
              key={conversation.id}
            >
              <button type="button" onClick={() => void selectConversation(conversation.id)}>
                {conversation.title || 'Untitled conversation'}
                <small>{conversation.message_count} messages</small>
              </button>
              <button
                type="button"
                aria-label={`Delete ${conversation.title || 'conversation'}`}
                onClick={() => void deleteConversation(conversation.id)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
        <button
          type="button"
          onClick={() => {
            setTab('actions');
            void loadActionHistory();
          }}
        >
          Action history
        </button>
      </aside>
      <main className="vyapar-ai-main">
        <header className="vyapar-ai-header">
          <div>
            <span className="vyapar-ai-eyebrow">{currentRoute}</span>
            <h1>How can I help you manage your business today?</h1>
          </div>
          <div className="vyapar-ai-header-actions">
            <label>
              Language
              <select
                value={language}
                onChange={(event) => setLanguage(event.target.value as Language)}
              >
                <option value="en">English</option>
                <option value="hi">हिन्दी</option>
                <option value="hinglish">Hinglish</option>
              </select>
            </label>
            <button type="button" onClick={onClose}>
              Close
            </button>
          </div>
        </header>
        <div className="vyapar-ai-tabs">
          <button
            type="button"
            aria-pressed={tab === 'conversation'}
            onClick={() => setTab('conversation')}
          >
            Conversation
          </button>
          <button type="button" aria-pressed={tab === 'history'} onClick={() => setTab('history')}>
            Capabilities
          </button>
          <button
            type="button"
            aria-pressed={tab === 'actions'}
            onClick={() => {
              setTab('actions');
              void loadActionHistory();
            }}
          >
            Action history
          </button>
        </div>
        <section className="vyapar-ai-thread" aria-live="polite">
          {tab === 'conversation' && messages.length === 0 && (
            <div className="vyapar-ai-welcome">
              <p className="vyapar-ai-eyebrow">Guide · Analyze · Execute · Automate</p>
              <p>
                Ask in English, Hindi or Hinglish. Vyapar AI will use the authorized server response
                type for your request.
              </p>
              <div className="vyapar-ai-suggestions">
                {[
                  'Show today’s sales',
                  'Compare monthly revenue',
                  'Create a sales order',
                  'Add a new product',
                  'Help me configure my business'
                ].map((suggestion) => (
                  <button
                    type="button"
                    key={suggestion}
                    disabled={busy}
                    onClick={() => void ask(suggestion)}
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            </div>
          )}
          {tab === 'conversation' &&
            messages.map((message, index) => (
              <article
                className={`vyapar-ai-message ${message.role.toLowerCase()}`}
                key={`${message.id}-${index}`}
              >
                <span className="vyapar-ai-message-role">
                  {message.role === 'USER' ? 'You' : 'Vyapar AI'}
                </span>
                <p>{message.text}</p>
                {message.answer && (
                  <AnswerCards
                    answer={message.answer}
                    onNavigate={onNavigate}
                    onPrompt={(value) => void ask(value)}
                  />
                )}
                {message.answer?.actionPlan && (
                  <ActionPreview
                    plan={message.answer.actionPlan}
                    busy={busy}
                    onConfirm={() => void confirmAction(message.answer!.actionPlan!)}
                    onCancel={() => void cancelAction(message.answer!.actionPlan!)}
                  />
                )}
                {message.answer?.workflowPlan && (
                  <WorkflowPlan
                    plan={message.answer.workflowPlan}
                    busy={busy}
                    onConfirm={() => void confirmWorkflow(message.answer!.workflowPlan!)}
                    onCancel={() => void cancelWorkflow(message.answer!.workflowPlan!)}
                  />
                )}
              </article>
            ))}
          {tab === 'history' && (
            <section className="vyapar-ai-registry">
              <h2>Authorized capabilities</h2>
              <p>Only capabilities reported as enabled and authorized by the backend are listed.</p>
              {capabilities.map((capability) => (
                <div key={capability.actionId}>
                  <strong>{capability.title}</strong>
                  <span>
                    {capability.actionId} · {capability.riskLevel} risk{' '}
                    {capability.requiresMfa ? '· MFA' : ''}
                  </span>
                </div>
              ))}
            </section>
          )}
          {tab === 'actions' && (
            <section className="vyapar-ai-registry">
              <h2>Action history</h2>
              {actionHistory ? (
                <>
                  {actionHistory.actions.map((action) => (
                    <div key={action.id}>
                      <strong>{action.actionId}</strong>
                      <span>
                        {action.status} · {new Date(action.createdAt).toLocaleString()}
                      </span>
                    </div>
                  ))}
                  {actionHistory.workflows.map((workflow) => (
                    <div key={workflow.id}>
                      <strong>{workflow.title}</strong>
                      <span>
                        {workflow.status} · {workflow.stepCount} steps
                      </span>
                    </div>
                  ))}
                </>
              ) : (
                <p>Loading action history…</p>
              )}
            </section>
          )}
        </section>
        {error && (
          <p className="vyapar-ai-error" role="alert">
            {error}
          </p>
        )}
        <form
          className="vyapar-ai-composer"
          onSubmit={(event) => {
            event.preventDefault();
            void ask();
          }}
        >
          <textarea
            value={question}
            disabled={busy}
            rows={3}
            maxLength={2000}
            placeholder="Ask about your business, a report, or an authorized action…"
            aria-label="Message Vyapar AI"
            onChange={(event) => setQuestion(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void ask();
              }
            }}
          />
          <button className="primary" type="submit" disabled={busy || !question.trim()}>
            {busy ? 'Working…' : 'Send'}
          </button>
        </form>
      </main>
      <aside className="vyapar-ai-context">
        <div>
          <span className="vyapar-ai-eyebrow">Authorized context</span>
          <h2>Workspace scope</h2>
          <p>{contextLabel}</p>
          <p>Screen: {currentRoute}</p>
        </div>
        <div>
          <span className="vyapar-ai-eyebrow">Provider status</span>
          {provider ? (
            <>
              <strong>{provider.effectiveProviderMode}</strong>
              <p>{provider.aiEnabled ? 'AI enabled by server' : 'AI disabled by server'}</p>
              <p>
                {provider.requestsThisMonth} / {provider.monthlyRequestQuota} requests this month
              </p>
              <p>
                {provider.actionAgentEnabled
                  ? 'Action agent available'
                  : 'Action agent unavailable'}
              </p>
              <p>
                {provider.multiStepWorkflowEnabled
                  ? 'Workflows available'
                  : 'Workflows unavailable'}
              </p>
            </>
          ) : (
            <p>Loading server status…</p>
          )}
        </div>
        <div className="vyapar-ai-callout">
          Business actions always require explicit confirmation. Never share passwords or MFA codes
          in this conversation.
        </div>
      </aside>
    </div>
  );
}
