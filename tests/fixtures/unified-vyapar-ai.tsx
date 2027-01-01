import React from 'react';
import { createRoot } from 'react-dom/client';
import { UnifiedVyaparAiWorkspace } from '../../apps/client-web/src/components/UnifiedVyaparAiWorkspace.js';
import { VyaparAiDrawer } from '../../apps/client-web/src/components/VyaparAiDrawer.js';
import '../../apps/client-web/src/client-workspace.css';
import '../../apps/client-web/src/components/m11.css';
import '@sv/ui/styles.css';
import '@sv/ui/enterprise.css';

/* Synthetic fixture payloads intentionally mirror untyped transport JSON. */
/* eslint-disable @typescript-eslint/no-explicit-any */

const base = { assistantName: 'Vyapar AI', providerMode: 'DETERMINISTIC', conversationId: 'visual-conversation', messageId: 'visual-message', language: 'en', routeContext: 'dashboard', intentKey: 'visual', answer: '', provenance: { metricDefinition: 'Synthetic visual fixture', dateRange: { from: '2026-12-01', to: '2026-12-30', label: 'December 2026', timezone: 'Asia/Kolkata' }, scope: { organizationId: 'org', organizationName: 'Synthetic Organization', branchId: 'branch', branchName: 'Main Branch', warehouseId: 'warehouse', warehouseName: 'Main Warehouse' }, currencyOrUnit: 'INR', includedStatuses: ['POSTED'], returnsIncluded: false, retrievedAt: '2026-12-30T12:00:00.000Z', sourceReports: ['synthetic_visual_fixture'] }, kpis: [], table: null, chart: null, comparison: null, recordReferences: [], followUpSuggestions: [], toolsExecuted: [], usage: { tokensIn: 0, tokensOut: 0, estimatedCostUsd: '0' }, businessType: 'DISTRIBUTOR', completionPercent: 100, summary: '', nextSteps: [], navigationLinks: [], suggestedQuestions: [] };
const actionPlan = { id: 'action-plan', conversationId: 'visual-conversation', actionId: 'master_data.create_product', actionVersion: '1', category: 'MASTER_DATA', riskLevel: 'LOW', status: 'CONFIRMATION_REQUIRED', payloadHash: 'visual-payload-hash', confirmationToken: 'visual-confirm-token', preview: { actionId: 'master_data.create_product', actionVersion: '1', category: 'MASTER_DATA', riskLevel: 'LOW', title: 'Create product', summary: 'Create the server-validated product visual fixture.', resolvedRecords: [], afterValues: { code: 'VISUAL-001', name: 'Synthetic Rice' }, lineItems: [], financialImpact: { currency: 'INR', totalAmount: '20.00' }, stockImpact: [], requiredApprovals: [], warnings: [], dependencies: [], requiresMfa: false, expiresAt: '2027-01-01T00:00:00.000Z' }, clarification: null, result: null, errorMessage: null, requiresMfa: false, requiresApproval: false, expiresAt: '2027-01-01T00:00:00.000Z', confirmedAt: null, executedAt: null, createdAt: '2026-12-30T12:00:00.000Z' };
const workflowPlan = { id: 'workflow-plan', conversationId: 'visual-conversation', title: 'Create and order visual fixture', status: 'CONFIRMATION_REQUIRED', stepCount: 2, currentStepIndex: 0, payloadHash: 'visual-workflow-hash', confirmationToken: 'visual-workflow-token', expiresAt: '2027-01-01T00:00:00.000Z', confirmedAt: null, completedAt: null, createdAt: '2026-12-30T12:00:00.000Z', steps: [{ id: 'step-1', stepIndex: 0, stepKey: 'product', dependsOnSteps: [], actionId: 'master_data.create_product', actionVersion: '1', status: 'VALIDATED', preview: null, result: null, errorMessage: null, compensationActionId: null, compensationStatus: null, retryCount: 0 }, { id: 'step-2', stepIndex: 1, stepKey: 'order', dependsOnSteps: ['step-1'], actionId: 'sales.create_order', actionVersion: '1', status: 'PENDING', preview: null, result: null, errorMessage: null, compensationActionId: null, compensationStatus: null, retryCount: 0 }] };
let msgSeq = 0;
function response(question: string) { const q = question.toLowerCase(); const value: any = { ...base, messageId: `visual-message-${++msgSeq}`, answer: `Synthetic server response for: ${question}` }; if (q.includes('clarif')) { value.responseType = 'CLARIFICATION'; value.answer = 'Please clarify which report or action you want.'; value.clarificationOptions = ['Show today KPI', 'Create product']; } else if (q.includes('today') || q.includes('kpi')) value.kpis = [{ key: 'sales', label: 'Today’s sales', value: '₹24,500', unitOrCurrency: 'INR', deltaPercent: '+12.4%' }]; else if (q.includes('table')) { value.responseType = 'DATA_TABLE'; value.table = { title: 'Top customers', columns: [{ key: 'name', label: 'Customer' }, { key: 'amount', label: 'Amount', align: 'right' }], rows: [{ name: 'Sharma Traders', amount: '₹12,000' }, { name: 'Metro Retail', amount: '₹8,500' }] }; } else if (q.includes('trend')) { value.responseType = 'TREND_CHART'; value.chart = { title: 'Monthly revenue', xKey: 'label', yKey: 'value', unitOrCurrency: 'INR', points: [{ label: 'Oct', value: 10, formattedValue: '₹10,000' }, { label: 'Nov', value: 15, formattedValue: '₹15,000' }, { label: 'Dec', value: 24, formattedValue: '₹24,000' }] }; } else if (q.includes('compare')) { value.responseType = 'PERIOD_COMPARISON'; value.comparison = { title: 'Revenue comparison', currentLabel: 'Dec 2026', previousLabel: 'Nov 2026', isPartialPeriod: true, partialPeriodNote: 'Current period is still in progress.', metrics: [{ key: 'revenue', label: 'Revenue', currentValue: '₹24,000', previousValue: '₹15,000', absoluteChange: '₹9,000', growthPercent: '60%' }] }; } else if (q.includes('deny')) { value.responseType = 'PERMISSION_DENIED'; value.answer = 'You do not have permission for this operation.'; } else if (q.includes('workflow')) { value.responseType = 'WORKFLOW_PLAN'; value.workflowPlan = workflowPlan; } else if (q.includes('product') || q.includes('order') || q.includes('warehouse')) { value.responseType = 'ACTION_PREVIEW'; value.actionPlan = actionPlan; value.actionPreview = actionPlan.preview; } else value.responseType = 'TEXT'; return value; }
const api: any = { listAiConversations: async () => [{ id: 'visual-conversation', title: 'Synthetic visual conversation', language: 'en', organization_id: 'org', branch_id: 'branch', warehouse_id: 'warehouse', last_message_at: new Date().toISOString(), created_at: new Date().toISOString(), message_count: 2 }], getAiProviderStatus: async () => ({ aiEnabled: true, biEnabled: true, actionAgentEnabled: true, multiStepWorkflowEnabled: true, configuredProviderMode: 'DETERMINISTIC', effectiveProviderMode: 'DETERMINISTIC', geminiConfiguredOnServer: false, openaiCompatibleConfiguredOnServer: false, allowExternalDataSharing: false, providerModel: null, monthlyRequestQuota: 500, requestsThisMonth: 4, dailyRateLimit: 60, retentionDays: 30, concurrentLimit: 3 }), listAiActionCapabilities: async () => ({ actionAgentEnabled: true, multiStepWorkflowEnabled: true, capabilities: [{ actionId: 'master_data.create_product', version: '1', category: 'MASTER_DATA', title: 'Create product', description: 'Create a product', riskLevel: 'LOW', requiredPermissions: [], requiredFeature: null, requiredModule: null, requiresConfirmation: true, requiresMfa: false, supportsApprovalWorkflow: false, supportsReversal: false, reversalActionId: null, requiredFields: ['code', 'name'], authorizedForUser: true, enabledForTenant: true }], deferredCapabilities: [] }), askVyaparAi: async (_tenant: string, body: any) => response(body.question), getAiConversationMessages: async () => [], deleteAiConversation: async () => ({ deleted: true }), listAiActionHistory: async () => ({ actions: [], workflows: [], audits: [] }), confirmAiAction: async () => ({ ...actionPlan, status: 'SUCCEEDED', confirmationToken: null }), cancelAiAction: async () => ({ ...actionPlan, status: 'CANCELLED', confirmationToken: null }), confirmAiWorkflow: async () => ({ ...workflowPlan, status: 'SUCCEEDED', confirmationToken: null }), cancelAiWorkflow: async () => ({ ...workflowPlan, status: 'CANCELLED', confirmationToken: null }) };
const originalAsk = api.askVyaparAi;
api.askVyaparAi = async (...args: any[]) => {
  const res = await originalAsk(...args);
  if (args[1]?.question === 'Legacy response' || args[1]?.question === 'Drawer legacy response') {
    delete res.responseType;
    delete res.kpis;
    delete res.recordReferences;
    delete res.followUpSuggestions;
    delete res.navigationLinks;
    delete res.toolsExecuted;
    delete res.nextSteps;
    delete res.provenance;
    delete res.steps;
    if (args[1]?.question === 'Drawer legacy response') {
      delete res.providerMode;
      res.nextSteps = ['Review setup readiness'];
    }
  }
  return res;
};
const isDrawerMode = new URLSearchParams(window.location.search).get('drawer') === '1';
createRoot(document.getElementById('root')!).render(
  isDrawerMode ? (
    <VyaparAiDrawer open onClose={() => undefined} tenantId="visual-tenant" api={api} currentRoute="dashboard" organizationId="org" onNavigate={() => undefined} onOpenExpanded={() => undefined} />
  ) : (
    <UnifiedVyaparAiWorkspace open onClose={() => undefined} tenantId="visual-tenant" api={api} currentRoute="dashboard" organizationId="org" branchId="branch" warehouseId="warehouse" onNavigate={() => undefined} />
  )
);
