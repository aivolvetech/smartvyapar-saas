export type VyaparAiLanguage = 'en' | 'hi' | 'hinglish';

export type VyaparAiProviderMode = 'DETERMINISTIC' | 'OPENAI_COMPATIBLE' | 'GEMINI' | 'DISABLED';

export type VyaparAiResponseType =
  | 'TEXT'
  | 'KPI_SUMMARY'
  | 'DATA_TABLE'
  | 'TREND_CHART'
  | 'PERIOD_COMPARISON'
  | 'RECORD_REFERENCE'
  | 'CLARIFICATION'
  | 'PERMISSION_DENIED'
  | 'NO_DATA'
  | 'PROVIDER_UNAVAILABLE';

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
