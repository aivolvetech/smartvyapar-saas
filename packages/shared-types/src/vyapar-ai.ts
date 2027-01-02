export type VyaparAiLanguage = 'en' | 'hi' | 'hinglish';

export type VyaparAiProviderMode = 'DETERMINISTIC' | 'OPENAI_COMPATIBLE' | 'GEMINI' | 'DISABLED';

export type VyaparAiResponseType =
  | 'TEXT'
  | 'SYSTEM_KNOWLEDGE'
  | 'KNOWLEDGE_BASE'
  | 'DIAGNOSIS'
  | 'RECOMMENDATION'
  | 'KPI_SUMMARY'
  | 'DATA_TABLE'
  | 'TREND_CHART'
  | 'PERIOD_COMPARISON'
  | 'RECORD_REFERENCE'
  | 'CLARIFICATION'
  | 'PERMISSION_DENIED'
  | 'NO_DATA'
  | 'PROVIDER_UNAVAILABLE'
  | 'ACTION_PREVIEW'
  | 'CONFIRMATION_REQUIRED'
  | 'ACTION_SUCCESS'
  | 'ACTION_FAILURE'
  | 'WORKFLOW_PLAN'
  | 'WORKFLOW_PROGRESS'
  | 'VALIDATION_ERROR'
  | 'APPROVAL_REQUIRED'
  | 'MFA_REQUIRED';

export type VyaparAiKnowledgeCategory =
  | 'POLICY'
  | 'SOP'
  | 'PROCESS'
  | 'PRODUCT_DOC'
  | 'TRAINING'
  | 'FAQ'
  | 'GLOSSARY'
  | 'CUSTOM_OBJECT_GUIDE';

export type VyaparAiKnowledgeSourceFormat = 'TEXT' | 'MARKDOWN' | 'CSV' | 'XLSX' | 'DOCX' | 'PDF';

export interface VyaparAiPageContextDto {
  activeRoute?: string;
  activeModule?: string;
  financialYearCode?: string | null;
  selectedRecord?: {
    entityType: string;
    id: string;
    label?: string;
  } | null;
  validationErrors?: string[];
  formFieldsSummary?: Record<string, string>;
}

export interface VyaparAiSystemKnowledgeEntryDto {
  key: string;
  module: string;
  title: string;
  description: string;
  businessProcess: string[];
  requiredPermissions: string[];
  objectApiNames: string[];
  dependencies: string[];
  navigationRoute: string;
  implemented: boolean;
  limitations?: string;
}

export interface VyaparAiKnowledgeDocumentDto {
  id: string;
  title: string;
  category: VyaparAiKnowledgeCategory;
  sourceFormat: VyaparAiKnowledgeSourceFormat;
  version: number;
  chunkCount: number;
  summary: string | null;
  active: boolean;
  archived: boolean;
  updatedAt: string;
}

export interface VyaparAiKnowledgeChunkMatchDto {
  documentId: string;
  documentTitle: string;
  category: VyaparAiKnowledgeCategory;
  version: number;
  heading: string | null;
  excerpt: string;
}

export interface VyaparAiDiagnosisFindingDto {
  code: string;
  severity: 'INFO' | 'WARNING' | 'ERROR';
  certainty: 'VERIFIED' | 'POSSIBLE';
  title: string;
  explanation: string;
  resolutionSteps: string[];
  setupRoute?: string | null;
  suggestedActionPrompt?: string | null;
}

export interface VyaparAiDiagnosisResultDto {
  issueSummary: string;
  verifiedCauses: VyaparAiDiagnosisFindingDto[];
  possibleCauses: VyaparAiDiagnosisFindingDto[];
}

export interface VyaparAiRecommendationDto {
  key: string;
  category: 'INVENTORY' | 'RECEIVABLES' | 'PAYABLES' | 'APPROVALS' | 'ORDERS' | 'SETUP' | 'IMPORTS';
  severity: 'INFO' | 'WARNING' | 'HIGH';
  title: string;
  evidence: string;
  route: string;
  suggestedPrompt?: string | null;
}

export interface VyaparAiToolRegistryEntryDto {
  toolName: string;
  domain: 'BI' | 'ACTION' | 'SYSTEM_KNOWLEDGE' | 'DIAGNOSTIC' | 'KNOWLEDGE_BASE' | 'RECOMMENDATION';
  title: string;
  description: string;
  readOnly: boolean;
  requiredPermissions: string[];
  requiresConfirmation: boolean;
  requiresMfa: boolean;
  mcpCompatible: boolean;
  mcpTransportImplemented: false;
  inputSchemaSummary: Record<string, unknown>;
}

export interface VyaparAiFeedbackInput {
  conversationId: string;
  messageId: string;
  rating: 'HELPFUL' | 'NOT_HELPFUL';
  category?: 'ACCURACY' | 'SAFETY' | 'CLARITY' | 'ACTION' | 'GUIDANCE' | 'OTHER';
  comment?: string;
}

export type VyaparAiActionCategory =
  | 'MASTER_DATA'
  | 'ORGANIZATION'
  | 'SALES'
  | 'PURCHASE'
  | 'INVENTORY'
  | 'ACCOUNTING'
  | 'DISTRIBUTION'
  | 'IMPORT_REPORTS';

export type VyaparAiActionRiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type VyaparAiActionLifecycleState =
  | 'INTENT_RECEIVED'
  | 'CLARIFICATION_REQUIRED'
  | 'VALIDATED'
  | 'PREVIEW_READY'
  | 'CONFIRMATION_REQUIRED'
  | 'CONFIRMED'
  | 'EXECUTING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED'
  | 'EXPIRED';

export interface VyaparAiActionCapabilityDto {
  actionId: string;
  version: string;
  category: VyaparAiActionCategory;
  title: string;
  description: string;
  riskLevel: VyaparAiActionRiskLevel;
  requiredPermissions: string[];
  requiredFeature: string | null;
  requiredModule: string | null;
  requiresConfirmation: boolean;
  requiresMfa: boolean;
  supportsApprovalWorkflow: boolean;
  supportsReversal: boolean;
  reversalActionId: string | null;
  requiredFields: string[];
  authorizedForUser: boolean;
  enabledForTenant: boolean;
}

export interface VyaparAiActionPreviewDto {
  actionId: string;
  actionVersion: string;
  category: VyaparAiActionCategory;
  riskLevel: VyaparAiActionRiskLevel;
  title: string;
  summary: string;
  resolvedRecords: VyaparAiRecordReference[];
  beforeValues?: Record<string, unknown>;
  afterValues?: Record<string, unknown>;
  lineItems?: Array<Record<string, unknown>>;
  financialImpact?: {
    currency: string;
    subtotal?: string;
    taxAmount?: string;
    discountAmount?: string;
    totalAmount?: string;
    accountingImpactNote?: string;
  };
  stockImpact?: Array<{
    productCode: string;
    productName: string;
    warehouseName: string;
    quantityDelta: string;
    uomCode: string;
  }>;
  requiredApprovals: string[];
  warnings: string[];
  dependencies: string[];
  requiresMfa: boolean;
  expiresAt: string;
  payload?: Record<string, unknown>;
}

export interface VyaparAiActionPlanDto {
  id: string;
  conversationId: string | null;
  actionId: string;
  actionVersion: string;
  category: VyaparAiActionCategory;
  riskLevel: VyaparAiActionRiskLevel;
  status: VyaparAiActionLifecycleState;
  payloadHash: string;
  confirmationToken?: string | null;
  preview: VyaparAiActionPreviewDto | null;
  clarification: { prompt: string; missingFields: string[]; options?: string[] } | null;
  result: Record<string, unknown> | null;
  errorMessage: string | null;
  requiresMfa: boolean;
  requiresApproval: boolean;
  expiresAt: string;
  confirmedAt: string | null;
  executedAt: string | null;
  createdAt: string;
}

export interface VyaparAiWorkflowStepDto {
  id: string;
  stepIndex: number;
  stepKey: string;
  dependsOnSteps: string[];
  actionId: string;
  actionVersion: string;
  status: 'PENDING' | 'VALIDATED' | 'EXECUTING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'COMPENSATED';
  preview: VyaparAiActionPreviewDto | null;
  result: Record<string, unknown> | null;
  errorMessage: string | null;
  compensationActionId: string | null;
  compensationStatus: string | null;
  retryCount: number;
}

export interface VyaparAiWorkflowPlanDto {
  id: string;
  conversationId: string | null;
  title: string;
  status: VyaparAiActionLifecycleState;
  stepCount: number;
  currentStepIndex: number;
  payloadHash: string;
  confirmationToken?: string | null;
  expiresAt: string;
  confirmedAt: string | null;
  completedAt: string | null;
  steps: VyaparAiWorkflowStepDto[];
  createdAt: string;
}

export interface VyaparAiActionAuditDto {
  id: string;
  action_plan_id: string | null;
  workflow_plan_id: string | null;
  action_id: string;
  event_type: string;
  actor_aal: 'aal1' | 'aal2';
  outcome: 'SUCCESS' | 'DENIED' | 'FAILED' | 'CANCELLED' | 'EXPIRED';
  record_refs_json: VyaparAiRecordReference[];
  details_json: Record<string, unknown>;
  created_at: string;
}

export interface VyaparAiMetricProvenance {
  metricDefinition: string;
  dateRange: { from: string; to: string; label: string; timezone: string } | null;
  scope: {
    organizationId: string | null;
    organizationName: string | null;
    branchId: string | null;
    branchName: string | null;
    warehouseId: string | null;
    warehouseName: string | null;
  };
  currencyOrUnit: string;
  includedStatuses: string[];
  returnsIncluded: boolean | null;
  retrievedAt: string;
  sourceReports: string[];
}

export interface VyaparAiKpiCard {
  key: string;
  label: string;
  value: string;
  unitOrCurrency: string;
  deltaPercent?: string | null;
  hint?: string;
}

export interface VyaparAiTableData {
  title: string;
  columns: Array<{ key: string; label: string; align?: 'left' | 'right' }>;
  rows: Array<Record<string, string | number | null>>;
  truncated?: boolean;
}

export interface VyaparAiChartSeries {
  title: string;
  xKey: string;
  yKey: string;
  unitOrCurrency: string;
  points: Array<{ label: string; value: number; formattedValue: string }>;
}

export interface VyaparAiComparisonData {
  title: string;
  currentLabel: string;
  previousLabel: string;
  isPartialPeriod: boolean;
  partialPeriodNote?: string;
  metrics: Array<{
    key: string;
    label: string;
    currentValue: string;
    previousValue: string;
    absoluteChange: string;
    growthPercent: string | null;
    zeroDenominatorNote?: string;
  }>;
}

export interface VyaparAiRecordReference {
  entityType: string;
  id: string;
  codeOrNumber: string;
  label: string;
  status?: string;
  route?: string;
  date?: string;
  amount?: string;
}

export interface VyaparAiToolExecutionSummary {
  toolName: string;
  status: 'SUCCESS' | 'DENIED' | 'NO_DATA' | 'ERROR';
  durationMs: number;
  rowCount?: number;
}

export interface VyaparAiNavigationLink {
  label: string;
  route: string;
}

export interface VyaparAiStructuredAnswer {
  assistantName: string;
  providerMode: VyaparAiProviderMode;
  requestedProviderMode?: VyaparAiProviderMode;
  fallbackUsed?: boolean;
  fallbackReason?: string;
  conversationId: string;
  messageId: string;
  language: VyaparAiLanguage;
  routeContext: string;
  responseType: VyaparAiResponseType;
  intentKey: string;
  answer: string;
  provenance: VyaparAiMetricProvenance;
  kpis: VyaparAiKpiCard[];
  table: VyaparAiTableData | null;
  chart: VyaparAiChartSeries | null;
  comparison: VyaparAiComparisonData | null;
  recordReferences: VyaparAiRecordReference[];
  clarificationOptions?: string[];
  followUpSuggestions: string[];
  toolsExecuted: VyaparAiToolExecutionSummary[];
  actionPlan?: VyaparAiActionPlanDto | null;
  workflowPlan?: VyaparAiWorkflowPlanDto | null;
  actionPreview?: VyaparAiActionPreviewDto | null;
  diagnosis?: VyaparAiDiagnosisResultDto | null;
  recommendations?: VyaparAiRecommendationDto[];
  knowledgeCitations?: VyaparAiKnowledgeChunkMatchDto[];
  systemKnowledge?: VyaparAiSystemKnowledgeEntryDto[];
  usage: {
    tokensIn: number;
    tokensOut: number;
    estimatedCostUsd: string;
  };
  /* Backward-compatible M11 fields */
  businessType: string;
  completionPercent: number;
  summary: string;
  nextSteps: string[];
  navigationLinks: VyaparAiNavigationLink[];
  suggestedQuestions: string[];
}

export interface VyaparAiConversationSummaryDto {
  id: string;
  title: string;
  language: VyaparAiLanguage;
  organization_id: string | null;
  branch_id: string | null;
  warehouse_id: string | null;
  last_message_at: string;
  created_at: string;
  message_count: number;
}

export interface VyaparAiConversationMessageDto {
  id: string;
  conversation_id: string;
  role: 'USER' | 'ASSISTANT';
  content: string;
  response_type: VyaparAiResponseType | null;
  structured_payload_json: Partial<VyaparAiStructuredAnswer>;
  tool_calls_json: VyaparAiToolExecutionSummary[];
  provider_mode: VyaparAiProviderMode;
  tokens_in: number;
  tokens_out: number;
  estimated_cost_usd: string;
  created_at: string;
}

export interface VyaparAiProviderStatusDto {
  aiEnabled: boolean;
  biEnabled?: boolean;
  actionAgentEnabled?: boolean;
  multiStepWorkflowEnabled?: boolean;
  allowedActionCategories?: VyaparAiActionCategory[];
  restrictedActionCategories?: VyaparAiActionCategory[];
  maxWorkflowSteps?: number;
  maxBulkActionSize?: number;
  dailyActionLimit?: number;
  knowledgeBaseEnabled?: boolean;
  diagnosticsEnabled?: boolean;
  recommendationsEnabled?: boolean;
  configuredProviderMode: VyaparAiProviderMode;
  effectiveProviderMode: VyaparAiProviderMode;
  geminiConfiguredOnServer: boolean;
  openaiCompatibleConfiguredOnServer: boolean;
  allowExternalDataSharing: boolean;
  providerModel: string | null;
  monthlyRequestQuota: number;
  requestsThisMonth: number;
  dailyRateLimit: number;
  retentionDays: number;
  concurrentLimit: number;
}
