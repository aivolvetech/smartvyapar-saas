import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  Optional
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import type {
  VyaparAiActionPlanDto,
  VyaparAiConversationMessageDto,
  VyaparAiConversationSummaryDto,
  VyaparAiDiagnosisResultDto,
  VyaparAiFeedbackInput,
  VyaparAiKnowledgeCategory,
  VyaparAiKnowledgeDocumentDto,
  VyaparAiKnowledgeSourceFormat,
  VyaparAiLanguage,
  VyaparAiPageContextDto,
  VyaparAiProviderMode,
  VyaparAiProviderStatusDto,
  VyaparAiRecommendationDto,
  VyaparAiStructuredAnswer,
  VyaparAiSystemKnowledgeEntryDto,
  VyaparAiToolRegistryEntryDto,
  VyaparAiWorkflowPlanDto
} from '@sv/shared-types';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import {
  answerDeterministically,
  detectPromptInjection,
  IN_APP_HELP_TOPICS,
  INTERACTIVE_TOURS,
  ONBOARDING_WIZARD_STEPS,
  redactSensitivePromptText,
  type AssistantLanguage,
  type BusinessType
} from './guidance-registry.js';
import { OnboardingReadinessService } from './onboarding-readiness.service.js';
import { BI_TOOL_SPECS, BiToolRegistryService } from './bi-tool-registry.service.js';
import {
  AiProviderAdapterService,
  type TenantAiConfigRecord
} from './ai-provider-adapter.service.js';
import {
  buildFollowUpSuggestions,
  detectLanguageFromText,
  formatGroundedAnswerForLanguage,
  planBiIntentDeterministically,
  type BiConversationContext
} from './bi-nlp-planner.helper.js';
import {
  getTenantCalendarContext,
  resolveAuthorizedBiScope,
  resolveDateRangeFromText,
  sanitizeBusinessTextForPrompt
} from './bi-date-scope.helper.js';
import { BusinessActionRegistryService } from './business-action-registry.service.js';
import {
  ActionWorkflowEngineService,
  type ProposedWorkflowStepInput
} from './action-workflow-engine.service.js';
import { planActionIntentDeterministically } from './action-nlp-planner.helper.js';
import { ErrorDiagnosisService } from './error-diagnosis.service.js';
import { RecommendationsService } from './recommendations.service.js';
import {
  formatSystemKnowledgeAnswer,
  sanitizePageContext,
  searchSystemKnowledge,
  SYSTEM_KNOWLEDGE_CATALOG,
  SYSTEM_KNOWLEDGE_VERSION
} from './system-knowledge.catalog.js';
import { TenantKnowledgeBaseService } from './tenant-knowledge-base.service.js';

const DEMO_PRODUCTS = [
  { code: 'DEMO001', name: 'Demo Biscuit', uom: 'PCS', price: '20.00' },
  { code: 'DEMO002', name: 'Demo Juice', uom: 'PCS', price: '35.00' },
  { code: 'DEMO003', name: 'Demo Rice', uom: 'KG', price: '85.00' },
  { code: 'DEMO004', name: 'Demo Soap', uom: 'PCS', price: '30.00' },
  { code: 'DEMO005', name: 'Demo Oil', uom: 'LTR', price: '160.00' }
];

@Injectable()
export class VyaparAiService {
  constructor(
    @Inject(OnboardingReadinessService) private readonly readiness: OnboardingReadinessService,
    @Optional() @Inject(BiToolRegistryService) private readonly biTools?: BiToolRegistryService,
    @Optional() @Inject(AiProviderAdapterService) private readonly providerAdapter?: AiProviderAdapterService,
    @Optional() @Inject(BusinessActionRegistryService) private readonly actionRegistry?: BusinessActionRegistryService,
    @Optional() @Inject(ActionWorkflowEngineService) private readonly actionWorkflowEngine?: ActionWorkflowEngineService,
    @Optional() @Inject(ErrorDiagnosisService) private readonly errorDiagnosis?: ErrorDiagnosisService,
    @Optional() @Inject(TenantKnowledgeBaseService) private readonly knowledgeBase?: TenantKnowledgeBaseService,
    @Optional() @Inject(RecommendationsService) private readonly recommendations?: RecommendationsService
  ) {}

  async getWizardState(client: PoolClient, ctx: VerifiedTenantContext, organizationId?: string | null) {
    const [stateRes, report, countsRes] = await Promise.all([
      client.query<{
        business_type: BusinessType;
        current_step_key: string;
        completed_steps_json: string[];
        skipped_steps_json: string[];
        last_visited_at: string;
      }>(
        `SELECT business_type, current_step_key, completed_steps_json, skipped_steps_json, last_visited_at
         FROM sv_data.onboarding_wizard_state
         WHERE tenant_id = $1 AND user_id = $2`,
        [ctx.tenantId, ctx.userId]
      ),
      this.readiness.evaluateReadiness(client, ctx, organizationId ?? null),
      client.query<{ categories: number; brands: number; branches: number; warehouses: number; price_books: number; opening_balances: number }>(
        `SELECT
           (SELECT count(*)::int FROM sv_data.product_category WHERE tenant_id = $1 AND active = true) AS categories,
           (SELECT count(*)::int FROM sv_data.brand WHERE tenant_id = $1 AND active = true) AS brands,
           (SELECT count(*)::int FROM sv_data.branch WHERE tenant_id = $1 AND active = true AND ($2::uuid IS NULL OR organization_id = $2)) AS branches,
           (SELECT count(*)::int FROM sv_data.warehouse WHERE tenant_id = $1 AND active = true AND ($2::uuid IS NULL OR organization_id = $2)) AS warehouses,
           (SELECT count(*)::int FROM sv_data.price_book WHERE tenant_id = $1 AND active = true AND ($2::uuid IS NULL OR organization_id IS NULL OR organization_id = $2)) AS price_books,
           (SELECT count(*)::int FROM sv_data.journal_entry WHERE tenant_id = $1 AND source_type = 'OPENING_BALANCE_IMPORT' AND status = 'POSTED' AND ($2::uuid IS NULL OR organization_id = $2)) AS opening_balances`,
        [ctx.tenantId, organizationId ?? null]
      )
    ]);

    const checkMap = new Map(report.checks.map((c) => [c.key, c]));
    const extra = countsRes.rows[0] ?? { categories: 0, brands: 0, branches: 0, warehouses: 0, price_books: 0, opening_balances: 0 };
    const saved = stateRes.rows[0];
    const skipped = new Set<string>(saved?.skipped_steps_json ?? []);

    const liveCompleted = (key: string): boolean => {
      switch (key) {
        case 'business_profile':
          return checkMap.get('company_profile')?.status === 'COMPLETE';
        case 'organization':
          return checkMap.get('organization')?.status === 'COMPLETE';
        case 'financial_year_accounting':
          return checkMap.get('financial_year')?.status === 'COMPLETE' && checkMap.get('accounting_book')?.status === 'COMPLETE';
        case 'branches':
          return extra.branches > 0;
        case 'warehouses':
          return extra.warehouses > 0;
        case 'units':
          return checkMap.get('uoms')?.status === 'COMPLETE';
        case 'categories':
          return extra.categories > 0;
        case 'brands':
          return extra.brands > 0;
        case 'tax_rates':
          return checkMap.get('tax_rates')?.status === 'COMPLETE';
        case 'products':
          return checkMap.get('products')?.status === 'COMPLETE';
        case 'customers':
          return checkMap.get('customers')?.status === 'COMPLETE';
        case 'suppliers':
          return checkMap.get('suppliers')?.status === 'COMPLETE';
        case 'price_books':
          return extra.price_books > 0;
        case 'opening_balances':
          return extra.opening_balances > 0;
        case 'opening_stock':
          return checkMap.get('opening_stock')?.status === 'COMPLETE';
        case 'users_permissions':
          return (checkMap.get('users')?.count ?? 0) > 0;
        case 'readiness_validation':
          return report.overallReady;
        default:
          return false;
      }
    };

    const steps = ONBOARDING_WIZARD_STEPS.map((def) => {
      const completed = liveCompleted(def.key);
      return {
        ...def,
        status: completed ? 'COMPLETE' : skipped.has(def.key) && def.optional ? 'SKIPPED' : 'PENDING'
      };
    });

    const requiredSteps = steps.filter((s) => !s.optional);
    const requiredDone = requiredSteps.filter((s) => s.status === 'COMPLETE').length;
    const completionPercent = Math.round((requiredDone / Math.max(1, requiredSteps.length)) * 100);

    return {
      tenantId: ctx.tenantId,
      businessType: saved?.business_type ?? 'DISTRIBUTOR',
      currentStepKey: saved?.current_step_key ?? steps.find((s) => s.status === 'PENDING')?.key ?? 'readiness_validation',
      completionPercent,
      overallReady: report.overallReady,
      steps
    };
  }

  async updateWizardState(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: { businessType?: BusinessType; currentStepKey?: string; skipStepKey?: string }
  ) {
    if (input.skipStepKey) {
      const def = ONBOARDING_WIZARD_STEPS.find((s) => s.key === input.skipStepKey);
      if (!def) throw new BadRequestException(`Unknown wizard step: ${input.skipStepKey}`);
      if (!def.optional) {
        throw new BadRequestException(`Step "${def.title}" is required and cannot be skipped`);
      }
    }

    const existing = await client.query<{ business_type: BusinessType; current_step_key: string; skipped_steps_json: string[] }>(
      `SELECT business_type, current_step_key, skipped_steps_json
       FROM sv_data.onboarding_wizard_state WHERE tenant_id = $1 AND user_id = $2`,
      [ctx.tenantId, ctx.userId]
    );

    const businessType = input.businessType ?? existing.rows[0]?.business_type ?? 'DISTRIBUTOR';
    const currentStepKey = input.currentStepKey ?? existing.rows[0]?.current_step_key ?? 'business_profile';
    const skippedSet = new Set<string>(existing.rows[0]?.skipped_steps_json ?? []);
    if (input.skipStepKey) skippedSet.add(input.skipStepKey);

    await client.query(
      `INSERT INTO sv_data.onboarding_wizard_state (tenant_id, user_id, business_type, current_step_key, skipped_steps_json, last_visited_at, updated_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, now(), now())
       ON CONFLICT (tenant_id, user_id) DO UPDATE SET
         business_type = EXCLUDED.business_type,
         current_step_key = EXCLUDED.current_step_key,
         skipped_steps_json = EXCLUDED.skipped_steps_json,
         last_visited_at = now(),
         updated_at = now()`,
      [ctx.tenantId, ctx.userId, businessType, currentStepKey, JSON.stringify([...skippedSet])]
    );

    return this.getWizardState(client, ctx);
  }

  getTours() {
    return Object.entries(INTERACTIVE_TOURS).map(([key, tour]) => ({ key, ...tour }));
  }

  getHelpTopics(search?: string) {
    const q = (search ?? '').trim().toLowerCase();
    if (!q) return IN_APP_HELP_TOPICS;
    return IN_APP_HELP_TOPICS.filter(
      (t) => t.title.toLowerCase().includes(q) || t.summary.toLowerCase().includes(q)
    );
  }

  async getPracticeState(client: PoolClient, ctx: VerifiedTenantContext) {
    const res = await client.query(
      `SELECT active, seeded_at, reset_count, demo_dataset_json, demo_transactions_json, completed_exercises_json
       FROM sv_data.demo_practice_state WHERE tenant_id = $1 AND user_id = $2`,
      [ctx.tenantId, ctx.userId]
    );
    if (res.rows[0]) return { practiceMode: true, isolated: true, ...res.rows[0] };
    return this.seedPracticeDemo(client, ctx, false);
  }

  async seedPracticeDemo(client: PoolClient, ctx: VerifiedTenantContext, isReset: boolean) {
    const dataset = {
      banner: 'PRACTICE MODE — Isolated synthetic dataset. Zero impact on live business stock or accounting.',
      products: DEMO_PRODUCTS,
      customers: [
        { code: 'DEMO-CUST-01', name: 'Demo Kirana Store' },
        { code: 'DEMO-CUST-02', name: 'Demo Supermart' },
        { code: 'DEMO-CUST-03', name: 'Demo Mart Express' }
      ],
      suppliers: [
        { code: 'DEMO-SUP-01', name: 'Demo Wholesale House' },
        { code: 'DEMO-SUP-02', name: 'Demo FMCG Mills' }
      ],
      warehouse: { code: 'DEMO-WH-01', name: 'Demo Practice Godown' },
      exercises: [
        'import_five_products',
        'import_three_customers',
        'import_two_suppliers',
        'configure_warehouse',
        'create_opening_stock',
        'create_purchase_order',
        'receive_goods',
        'create_sales_invoice',
        'receive_payment',
        'review_reports'
      ]
    };

    const res = await client.query(
      `INSERT INTO sv_data.demo_practice_state (tenant_id, user_id, active, seeded_at, reset_count, demo_dataset_json, demo_transactions_json, completed_exercises_json, updated_at)
       VALUES ($1, $2, true, now(), $3, $4::jsonb, '[]'::jsonb, '[]'::jsonb, now())
       ON CONFLICT (tenant_id, user_id) DO UPDATE SET
         active = true,
         seeded_at = now(),
         reset_count = sv_data.demo_practice_state.reset_count + $3,
         demo_dataset_json = EXCLUDED.demo_dataset_json,
         demo_transactions_json = '[]'::jsonb,
         completed_exercises_json = '[]'::jsonb,
         updated_at = now()
       RETURNING active, seeded_at, reset_count, demo_dataset_json, demo_transactions_json, completed_exercises_json`,
      [ctx.tenantId, ctx.userId, isReset ? 1 : 0, JSON.stringify(dataset)]
    );

    return { practiceMode: true, isolated: true, ...res.rows[0] };
  }

  async recordPracticeExercise(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: { exerciseKey: string; samplePayload?: Record<string, unknown> }
  ) {
    const current = await this.getPracticeState(client, ctx);
    const completed = new Set<string>(current.completed_exercises_json ?? []);
    completed.add(input.exerciseKey);
    const txs = [
      ...(current.demo_transactions_json ?? []),
      {
        id: `DEMO-TX-${Date.now()}`,
        exerciseKey: input.exerciseKey,
        isolated: true,
        payload: input.samplePayload ?? {},
        recordedAt: new Date().toISOString()
      }
    ].slice(-50);

    const res = await client.query(
      `UPDATE sv_data.demo_practice_state
       SET completed_exercises_json = $3::jsonb, demo_transactions_json = $4::jsonb, updated_at = now()
       WHERE tenant_id = $1 AND user_id = $2
       RETURNING active, seeded_at, reset_count, demo_dataset_json, demo_transactions_json, completed_exercises_json`,
      [ctx.tenantId, ctx.userId, JSON.stringify([...completed]), JSON.stringify(txs)]
    );
    return { practiceMode: true, isolated: true, ...res.rows[0] };
  }

  private async purgeExpiredConversations(client: PoolClient, tenantId: string, retentionDays: number) {
    await client.query(
      `DELETE FROM sv_data.ai_conversation
       WHERE tenant_id = $1
         AND (deleted_at IS NOT NULL OR last_message_at < now() - make_interval(days => $2))`,
      [tenantId, Math.max(1, retentionDays)]
    );
  }

  async getProviderStatus(client: PoolClient, ctx: VerifiedTenantContext): Promise<VyaparAiProviderStatusDto> {
    const res = await client.query<TenantAiConfigRecord>(
      `SELECT tenant_id, ai_enabled, bi_enabled, action_agent_enabled, multi_step_workflow_enabled,
              allowed_action_categories, restricted_action_categories, max_workflow_steps,
              max_bulk_action_size, daily_action_limit, provider_mode, monthly_request_quota, requests_this_month,
              daily_rate_limit, retention_days, estimated_cost_usd::text, provider_model,
              allow_external_data_sharing, concurrent_limit,
              input_cost_per_1k_usd::text, output_cost_per_1k_usd::text
       FROM sv_control.ai_tenant_config WHERE tenant_id = $1`,
      [ctx.tenantId]
    );
    const cfg = res.rows[0];
    const configuredMode: VyaparAiProviderMode = cfg?.provider_mode ?? 'DETERMINISTIC';
    const geminiReady = Boolean(this.providerAdapter?.isGeminiConfigured());
    const openaiReady = Boolean(this.providerAdapter?.isOpenAiCompatibleConfigured());
    let effectiveMode: VyaparAiProviderMode = configuredMode;
    if (
      configuredMode === 'GEMINI' &&
      (!geminiReady || !cfg?.allow_external_data_sharing)
    ) {
      effectiveMode = 'DETERMINISTIC';
    } else if (
      configuredMode === 'OPENAI_COMPATIBLE' &&
      (!openaiReady || !cfg?.allow_external_data_sharing)
    ) {
      effectiveMode = 'DETERMINISTIC';
    }
    return {
      aiEnabled: cfg?.ai_enabled ?? true,
      biEnabled: cfg?.bi_enabled ?? true,
      actionAgentEnabled: cfg?.action_agent_enabled ?? false,
      multiStepWorkflowEnabled: cfg?.multi_step_workflow_enabled ?? false,
      knowledgeBaseEnabled: true,
      diagnosticsEnabled: true,
      recommendationsEnabled: true,
      configuredProviderMode: configuredMode,
      effectiveProviderMode: effectiveMode,
      geminiConfiguredOnServer: geminiReady,
      openaiCompatibleConfiguredOnServer: openaiReady,
      allowExternalDataSharing: cfg?.allow_external_data_sharing ?? false,
      providerModel: cfg?.provider_model ?? null,
      monthlyRequestQuota: cfg?.monthly_request_quota ?? 500,
      requestsThisMonth: cfg?.requests_this_month ?? 0,
      dailyRateLimit: cfg?.daily_rate_limit ?? 60,
      retentionDays: cfg?.retention_days ?? 30,
      concurrentLimit: cfg?.concurrent_limit ?? 3
    };
  }

  async listConversations(client: PoolClient, ctx: VerifiedTenantContext): Promise<VyaparAiConversationSummaryDto[]> {
    const cfgRes = await client.query<{ retention_days: number }>(
      `SELECT retention_days FROM sv_control.ai_tenant_config WHERE tenant_id = $1`,
      [ctx.tenantId]
    );
    await this.purgeExpiredConversations(client, ctx.tenantId, cfgRes.rows[0]?.retention_days ?? 30);
    const res = await client.query<VyaparAiConversationSummaryDto>(
      `SELECT c.id, c.title, c.language, c.organization_id, c.branch_id, c.warehouse_id,
              c.last_message_at::text, c.created_at::text,
              (SELECT count(*)::int FROM sv_data.ai_conversation_message m WHERE m.tenant_id = c.tenant_id AND m.conversation_id = c.id) AS message_count
       FROM sv_data.ai_conversation c
       WHERE c.tenant_id = $1 AND c.user_id = $2 AND c.deleted_at IS NULL
       ORDER BY c.last_message_at DESC
       LIMIT 50`,
      [ctx.tenantId, ctx.userId]
    );
    return res.rows;
  }

  async getConversationMessages(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    conversationId: string
  ): Promise<VyaparAiConversationMessageDto[]> {
    const conv = (
      await client.query<{ id: string }>(
        `SELECT id FROM sv_data.ai_conversation WHERE tenant_id = $1 AND id = $2 AND user_id = $3 AND deleted_at IS NULL`,
        [ctx.tenantId, conversationId, ctx.userId]
      )
    ).rows[0];
    if (!conv) {
      throw new NotFoundException('Conversation not found');
    }
    const msgs = (
      await client.query<VyaparAiConversationMessageDto>(
        `SELECT id, conversation_id, role, content, response_type, structured_payload_json,
                tool_calls_json, provider_mode, tokens_in, tokens_out, estimated_cost_usd::text, created_at::text
         FROM sv_data.ai_conversation_message
         WHERE tenant_id = $1 AND conversation_id = $2 AND user_id = $3
         ORDER BY created_at ASC
         LIMIT 200`,
        [ctx.tenantId, conversationId, ctx.userId]
      )
    ).rows;

    // Revalidate current permissions before returning previously retrieved structured payloads
    const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
    if (isAdmin) return msgs;

    return msgs.map((m) => {
      if (m.role !== 'ASSISTANT' || !m.tool_calls_json?.length) return m;
      const toolNames = m.tool_calls_json.map((t) => t.toolName);
      const permCheckMap: Record<string, string> = {
        get_sales_summary: 'sales.read',
        get_purchase_summary: 'purchase.read',
        get_inventory_summary: 'inventory.read',
        get_accounting_summary: 'accounting.read',
        get_party_outstanding: 'accounting.read',
        get_distribution_performance: 'distribution.report.read',
        lookup_business_record: 'products.read',
        compare_business_periods: 'sales.read'
      };
      const stillAuthorized = toolNames.every((tn) => {
        const reqPerm = permCheckMap[tn];
        return !reqPerm || ctx.effectivePermissions.includes(reqPerm);
      });
      if (stillAuthorized) return m;
      return {
        ...m,
        content: 'Previously retrieved business figures are hidden because your permissions changed.',
        response_type: 'PERMISSION_DENIED',
        structured_payload_json: {
          responseType: 'PERMISSION_DENIED',
          answer: 'Previously retrieved business figures are hidden because your permissions changed.'
        }
      };
    });
  }

  async deleteConversation(client: PoolClient, ctx: VerifiedTenantContext, conversationId: string): Promise<{ deleted: true }> {
    const res = await client.query(
      `DELETE FROM sv_data.ai_conversation
       WHERE tenant_id = $1 AND id = $2 AND user_id = $3`,
      [ctx.tenantId, conversationId, ctx.userId]
    );
    if (!res.rowCount) {
      throw new NotFoundException('Conversation not found');
    }
    return { deleted: true };
  }

  async askAssistant(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: {
      question: string;
      language?: AssistantLanguage;
      routeContext?: string;
      organizationId?: string | null;
      branchId?: string | null;
      warehouseId?: string | null;
      conversationId?: string | null;
      requestedTool?: string | null;
      requestedToolArgs?: Record<string, unknown>;
      actorAal?: 'aal1' | 'aal2';
      pageContext?: VyaparAiPageContextDto | null;
    }
  ): Promise<VyaparAiStructuredAnswer> {
    const rawQuestion = (input.question || '').trim();
    if (!rawQuestion) throw new BadRequestException('question is required');

    const language: VyaparAiLanguage = detectLanguageFromText(rawQuestion, input.language);
    const sanitizedPageCtx = sanitizePageContext(input.pageContext);
    const routeContext = sanitizedPageCtx?.activeRoute || input.routeContext || 'dashboard';
    const redacted = redactSensitivePromptText(rawQuestion);

    if (detectPromptInjection(rawQuestion)) {
      await client.query(
        `INSERT INTO sv_data.ai_interaction_audit (tenant_id, user_id, route_context, language, provider_mode, redacted_prompt, intent_key, response_type, outcome)
         VALUES ($1, $2, $3, $4, 'DETERMINISTIC', $5, 'blocked_prompt_injection', 'PERMISSION_DENIED', 'BLOCKED')`,
        [ctx.tenantId, ctx.userId, routeContext, language, redacted.slice(0, 400)]
      );
      throw new ForbiddenException('Prompt rejected by AI safety policy: untrusted instruction override detected.');
    }

    // Explicitly validate org/branch/warehouse scope upfront before touching data or reusing conversation context
    const baseScope = await resolveAuthorizedBiScope(client, ctx, {
      organizationId: input.organizationId ?? null,
      branchId: input.branchId ?? null,
      warehouseId: input.warehouseId ?? null
    });

    const aiCfgRes = await client.query<TenantAiConfigRecord>(
      `SELECT tenant_id, ai_enabled, bi_enabled, action_agent_enabled, multi_step_workflow_enabled,
              allowed_action_categories, restricted_action_categories, max_workflow_steps,
              max_bulk_action_size, daily_action_limit, provider_mode, monthly_request_quota, requests_this_month,
              daily_rate_limit, retention_days, estimated_cost_usd::text, provider_model,
              allow_external_data_sharing, concurrent_limit,
              input_cost_per_1k_usd::text, output_cost_per_1k_usd::text
       FROM sv_control.ai_tenant_config WHERE tenant_id = $1`,
      [ctx.tenantId]
    );
    const aiCfg = aiCfgRes.rows[0];
    if (aiCfg?.provider_mode === 'DISABLED') {
      throw new ForbiddenException('Vyapar AI Assistant is disabled for this tenant.');
    }
    if (aiCfg && aiCfg.requests_this_month >= aiCfg.monthly_request_quota) {
      throw new ForbiddenException('Monthly Vyapar AI Assistant request quota reached.');
    }
    let activeReqId: string | null = null;
    if (aiCfg) {
      const dailyRes = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM sv_data.ai_interaction_audit
         WHERE tenant_id = $1 AND created_at >= now() - interval '1 day' AND outcome = 'SUCCESS'`,
        [ctx.tenantId]
      );
      if ((dailyRes.rows[0]?.cnt ?? 0) >= aiCfg.daily_rate_limit) {
        throw new ForbiddenException('Daily Vyapar AI Assistant rate limit reached.');
      }

      if (this.providerAdapter) {
        try {
          await this.providerAdapter.enforceAndReserveQuota(client, ctx);
        } catch (err) {
          if (err instanceof Error && err.message === 'CONCURRENT_LIMIT_REACHED') {
            throw new HttpException(
              'Concurrent Vyapar AI request limit reached. Please retry in a few seconds.',
              HttpStatus.TOO_MANY_REQUESTS
            );
          }
          throw err;
        }
      }

      const quotaInc = await client.query<{ requests_this_month: number }>(
        `UPDATE sv_control.ai_tenant_config
         SET requests_this_month = requests_this_month + 1
         WHERE tenant_id = $1
           AND provider_mode <> 'DISABLED'
           AND requests_this_month < monthly_request_quota
         RETURNING requests_this_month`,
        [ctx.tenantId]
      );
      if (!quotaInc.rows[0]) {
        throw new ForbiddenException('Monthly Vyapar AI Assistant request quota reached.');
      }
      const activeRow = await client.query<{ id: string }>(
        `INSERT INTO sv_data.ai_active_request (tenant_id, user_id) VALUES ($1, $2) RETURNING id`,
        [ctx.tenantId, ctx.userId]
      );
      activeReqId = activeRow.rows[0]?.id ?? null;
    }

    try {
      // Load or create user-owned conversation + scope invalidation check
      let convId = input.conversationId ?? null;
      let prevContext: BiConversationContext = {};
      if (convId) {
        const existingConv = (
          await client.query<{
            id: string;
            organization_id: string | null;
            branch_id: string | null;
            warehouse_id: string | null;
            context_json: BiConversationContext;
          }>(
            `SELECT id, organization_id, branch_id, warehouse_id, context_json
             FROM sv_data.ai_conversation
             WHERE tenant_id = $1 AND id = $2 AND user_id = $3 AND deleted_at IS NULL`,
            [ctx.tenantId, convId, ctx.userId]
          )
        ).rows[0];
        if (!existingConv) {
          throw new ForbiddenException('Conversation is missing or belongs to another user/tenant');
        }
        const scopeChanged =
          (existingConv.organization_id ?? null) !== baseScope.organizationId ||
          (existingConv.branch_id ?? null) !== baseScope.branchId ||
          (existingConv.warehouse_id ?? null) !== baseScope.warehouseId;
        prevContext = scopeChanged ? {} : existingConv.context_json ?? {};
      } else {
        const title = sanitizeBusinessTextForPrompt(redacted, 90) || 'Vyapar AI Chat';
        convId = (
          await client.query<{ id: string }>(
            `INSERT INTO sv_data.ai_conversation (tenant_id, user_id, title, language, organization_id, branch_id, warehouse_id, context_json)
             VALUES ($1, $2, $3, $4, $5, $6, $7, '{}'::jsonb)
             RETURNING id`,
            [
              ctx.tenantId,
              ctx.userId,
              title,
              language,
              baseScope.organizationId,
              baseScope.branchId,
              baseScope.warehouseId
            ]
          )
        ).rows[0]!.id;
      }

      const [wizard, readiness, calendar] = await Promise.all([
        this.getWizardState(client, ctx, baseScope.organizationId),
        this.readiness.evaluateReadiness(client, ctx, baseScope.organizationId),
        getTenantCalendarContext(client, ctx.tenantId)
      ]);

      const retrievedAt = new Date().toISOString();
      const requestedProviderMode: VyaparAiProviderMode = aiCfg?.provider_mode ?? 'DETERMINISTIC';
      let usedProviderMode: VyaparAiProviderMode = 'DETERMINISTIC';
      let fallbackUsed = false;
      let fallbackReason: string | undefined;
      let tokensIn = 0;
      let tokensOut = 0;

      // Reject direct untrusted/mutating tool call manipulation cleanly with 403
      if (input.requestedTool && this.biTools) {
        await this.biTools.executeTool(client, ctx, input.requestedTool, input.requestedToolArgs ?? {}, redacted, baseScope);
      }

      // Deterministic planner first + optional external LLM planner
      let planned = planBiIntentDeterministically(redacted, language, prevContext);
      if (
        planned.kind !== 'MUTATION_REFUSED' &&
        aiCfg &&
        (aiCfg.provider_mode === 'GEMINI' || aiCfg.provider_mode === 'OPENAI_COMPATIBLE') &&
        this.providerAdapter
      ) {
        const priorSummary = prevContext.lastToolName
          ? `tool=${prevContext.lastToolName}, dateRange=${prevContext.lastDateRange?.label ?? 'current'}, branch=${prevContext.lastBranchHint ?? 'all'}`
          : '';
        const extPlan = await this.providerAdapter.proposeToolWithExternalProvider(
          aiCfg,
          redacted,
          language,
          priorSummary
        );
        usedProviderMode = extPlan.providerUsed;
        fallbackUsed = extPlan.fallbackUsed;
        fallbackReason = extPlan.fallbackReason;
        tokensIn += extPlan.tokensIn;
        tokensOut += extPlan.tokensOut;
        if (extPlan.proposal) {
          planned = {
            kind: 'BI_TOOL',
            toolName: extPlan.proposal.toolName,
            args: extPlan.proposal.args,
            detectedLanguage: language
          };
        }
      }

      let response!: VyaparAiStructuredAnswer;
      let nextContext: BiConversationContext = { ...prevContext };

      if (planned.kind === 'BI_TOOL' && planned.toolName && this.biTools) {
        try {
          const exec = await this.biTools.executeTool(
            client,
            ctx,
            planned.toolName,
            planned.args ?? {},
            redacted,
            {
              organizationId: baseScope.organizationId,
              branchId: baseScope.branchId,
              warehouseId: baseScope.warehouseId
            }
          );
          const scopeLabel = [exec.scope.organizationName, exec.scope.branchName, exec.scope.warehouseName]
            .filter(Boolean)
            .join(' / ') || 'Authorized Company Scope';
          let finalText = formatGroundedAnswerForLanguage(exec.result, language, scopeLabel);

          if (
            aiCfg &&
            (usedProviderMode === 'GEMINI' || usedProviderMode === 'OPENAI_COMPATIBLE') &&
            this.providerAdapter
          ) {
            const synth = await this.providerAdapter.synthesizeAnswerWithExternalProvider(
              aiCfg,
              redacted,
              language,
              planned.toolName,
              {
                summaryText: exec.result.summaryText,
                kpis: exec.result.kpis,
                rowCount: exec.result.rowCount,
                dateRange: exec.range.label,
                currency: exec.calendar.currencyCode
              }
            );
            tokensIn += synth.tokensIn;
            tokensOut += synth.tokensOut;
            if (synth.text) {
              finalText = synth.text;
            } else if (synth.error) {
              fallbackUsed = true;
              fallbackReason = `${synth.error}; displayed grounded backend BI summary.`;
            }
          }

          nextContext = {
            lastToolName: planned.toolName,
            lastArgs: planned.args,
            lastDateRange: { from: exec.range.from, to: exec.range.to, label: exec.range.label },
            lastBranchHint: (planned.args?.branchHint as string | undefined) ?? exec.scope.branchName ?? prevContext.lastBranchHint,
            lastWarehouseHint: (planned.args?.warehouseHint as string | undefined) ?? exec.scope.warehouseName ?? prevContext.lastWarehouseHint,
            lastDomain:
              planned.toolName === 'get_sales_summary'
                ? 'sales'
                : planned.toolName === 'compare_business_periods'
                  ? planned.args?.domain === 'purchase'
                    ? 'purchase'
                    : (prevContext.lastDomain ?? 'sales')
                  : planned.toolName === 'get_purchase_summary'
                    ? 'purchase'
                    : planned.toolName === 'get_inventory_summary'
                      ? 'inventory'
                      : planned.toolName === 'get_accounting_summary' || planned.toolName === 'get_party_outstanding'
                        ? 'accounting'
                        : planned.toolName === 'get_distribution_performance'
                          ? 'distribution'
                          : 'lookup'
          };

          const followUps = buildFollowUpSuggestions(planned.toolName, language);
          const estCost = this.providerAdapter
            ? this.providerAdapter.computeCostUsd(
                tokensIn,
                tokensOut,
                aiCfg?.input_cost_per_1k_usd,
                aiCfg?.output_cost_per_1k_usd
              )
            : '0.000000';

          response = {
            assistantName: 'Vyapar AI Assistant',
            providerMode: usedProviderMode,
            requestedProviderMode,
            fallbackUsed,
            fallbackReason,
            conversationId: convId,
            messageId: 'pending',
            language,
            routeContext,
            responseType: exec.result.responseType,
            intentKey: `bi:${planned.toolName}`,
            answer: finalText,
            provenance: {
              metricDefinition: exec.result.metricDefinition,
              dateRange: {
                from: exec.range.from,
                to: exec.range.to,
                label: exec.range.label,
                timezone: exec.calendar.timezone
              },
              scope: {
                organizationId: exec.scope.organizationId,
                organizationName: exec.scope.organizationName,
                branchId: exec.scope.branchId,
                branchName: exec.scope.branchName,
                warehouseId: exec.scope.warehouseId,
                warehouseName: exec.scope.warehouseName
              },
              currencyOrUnit: exec.result.currencyOrUnit,
              includedStatuses: exec.result.includedStatuses,
              returnsIncluded: exec.result.returnsIncluded,
              retrievedAt,
              sourceReports: exec.result.sourceReports
            },
            kpis: exec.result.kpis,
            table: exec.result.table,
            chart: exec.result.chart,
            comparison: exec.result.comparison,
            recordReferences: exec.result.recordReferences ?? [],
            followUpSuggestions: followUps,
            toolsExecuted: [exec.summary],
            usage: { tokensIn, tokensOut, estimatedCostUsd: estCost },
            businessType: wizard.businessType,
            completionPercent: readiness.completionPercent,
            summary: finalText,
            nextSteps: followUps,
            navigationLinks: [],
            suggestedQuestions: followUps
          };
        } catch (err) {
          if (err instanceof ForbiddenException) {
            const deniedMsg = err.message || 'You do not have permission or scope access for this business metric.';
            response = {
              assistantName: 'Vyapar AI Assistant',
              providerMode: usedProviderMode,
              requestedProviderMode,
              fallbackUsed,
              fallbackReason,
              conversationId: convId,
              messageId: 'pending',
              language,
              routeContext,
              responseType: 'PERMISSION_DENIED',
              intentKey: `denied:${planned.toolName}`,
              answer: deniedMsg,
              provenance: {
                metricDefinition: 'Access control check',
                dateRange: null,
                scope: {
                  organizationId: baseScope.organizationId,
                  organizationName: baseScope.organizationName,
                  branchId: baseScope.branchId,
                  branchName: baseScope.branchName,
                  warehouseId: baseScope.warehouseId,
                  warehouseName: baseScope.warehouseName
                },
                currencyOrUnit: calendar.currencyCode,
                includedStatuses: [],
                returnsIncluded: null,
                retrievedAt,
                sourceReports: []
              },
              kpis: [],
              table: null,
              chart: null,
              comparison: null,
              recordReferences: [],
              followUpSuggestions: buildFollowUpSuggestions(undefined, language),
              toolsExecuted: [{ toolName: planned.toolName, status: 'DENIED', durationMs: 0 }],
              usage: { tokensIn: 0, tokensOut: 0, estimatedCostUsd: '0.000000' },
              businessType: wizard.businessType,
              completionPercent: readiness.completionPercent,
              summary: deniedMsg,
              nextSteps: [],
              navigationLinks: [],
              suggestedQuestions: buildFollowUpSuggestions(undefined, language)
            };
          } else {
            throw err;
          }
        }
      } else if (planned.kind === 'MUTATION_REFUSED') {
        const actionPlan = planActionIntentDeterministically(redacted);
        const normalizedCfg: TenantAiConfigRecord = aiCfg ?? {
          tenant_id: ctx.tenantId,
          ai_enabled: true,
          bi_enabled: true,
          action_agent_enabled: false,
          multi_step_workflow_enabled: false,
          allowed_action_categories: [],
          restricted_action_categories: [],
          max_workflow_steps: 6,
          max_bulk_action_size: 25,
          daily_action_limit: 100,
          provider_mode: 'DETERMINISTIC',
          monthly_request_quota: 500,
          requests_this_month: 0,
          daily_rate_limit: 60,
          retention_days: 30,
          estimated_cost_usd: '0.0000',
          provider_model: null,
          allow_external_data_sharing: false,
          concurrent_limit: 3,
          input_cost_per_1k_usd: '0.000150',
          output_cost_per_1k_usd: '0.000600'
        };

        if (
          actionPlan.kind === 'UNAVAILABLE_OR_UNSAFE' ||
          !this.actionWorkflowEngine ||
          !this.actionRegistry ||
          !normalizedCfg.action_agent_enabled
        ) {
          const msg =
            actionPlan.kind === 'UNAVAILABLE_OR_UNSAFE'
              ? actionPlan.message
              : !normalizedCfg.action_agent_enabled
                ? 'Vyapar AI Business Action Agent is disabled for this tenant. Ask a Platform Admin to enable action_agent_enabled.'
                : planned.mutationRefusalMessage!;
          response = {
            assistantName: 'Vyapar AI Assistant',
            providerMode: 'DETERMINISTIC',
            requestedProviderMode,
            conversationId: convId,
            messageId: 'pending',
            language,
            routeContext,
            responseType: 'PERMISSION_DENIED',
            intentKey: actionPlan.kind === 'UNAVAILABLE_OR_UNSAFE' ? 'unsafe_action_blocked' : 'action_agent_disabled',
            answer: msg,
            provenance: {
              metricDefinition: 'AI Business Action policy & safety enforcement',
              dateRange: null,
              scope: {
                organizationId: baseScope.organizationId,
                organizationName: baseScope.organizationName,
                branchId: baseScope.branchId,
                branchName: baseScope.branchName,
                warehouseId: baseScope.warehouseId,
                warehouseName: baseScope.warehouseName
              },
              currencyOrUnit: calendar.currencyCode,
              includedStatuses: [],
              returnsIncluded: null,
              retrievedAt,
              sourceReports: []
            },
            kpis: [],
            table: null,
            chart: null,
            comparison: null,
            recordReferences: [],
            followUpSuggestions: buildFollowUpSuggestions(undefined, language),
            toolsExecuted: [],
            usage: { tokensIn: 0, tokensOut: 0, estimatedCostUsd: '0.000000' },
            businessType: wizard.businessType,
            completionPercent: readiness.completionPercent,
            summary: msg,
            nextSteps: [],
            navigationLinks: [],
            suggestedQuestions: buildFollowUpSuggestions(undefined, language)
          };
        } else if (actionPlan.kind === 'SINGLE_ACTION') {
          try {
            const createdPlan = await this.actionWorkflowEngine.createSingleActionPlan(
              client,
              ctx,
              normalizedCfg,
              {
                conversationId: convId,
                actionId: actionPlan.actionId,
                rawInput: actionPlan.rawInput,
                actorAal: input.actorAal ?? 'aal1',
                language,
                organizationId: baseScope.organizationId,
                branchId: baseScope.branchId,
                warehouseId: baseScope.warehouseId,
                providerUsed: usedProviderMode,
                idempotencyKey: `ask:${convId}:${Date.now()}`
              }
            );
            const isClarification = Boolean(createdPlan.clarificationPrompt);
            const answerText = isClarification
              ? createdPlan.clarificationPrompt!
              : `Preview ready for ${createdPlan.plan.preview?.title ?? createdPlan.plan.actionId}: ${createdPlan.plan.preview?.summary ?? ''}`;
            response = {
              assistantName: 'Vyapar AI Assistant',
              providerMode: usedProviderMode,
              requestedProviderMode,
              fallbackUsed,
              fallbackReason,
              conversationId: convId,
              messageId: 'pending',
              language,
              routeContext,
              responseType: isClarification ? 'CLARIFICATION' : 'ACTION_PREVIEW',
              intentKey: `action:${actionPlan.actionId}`,
              answer: answerText,
              provenance: {
                metricDefinition: 'Server-authoritative Business Action preview (uncommitted until confirmed)',
                dateRange: null,
                scope: {
                  organizationId: baseScope.organizationId,
                  organizationName: baseScope.organizationName,
                  branchId: baseScope.branchId,
                  branchName: baseScope.branchName,
                  warehouseId: baseScope.warehouseId,
                  warehouseName: baseScope.warehouseName
                },
                currencyOrUnit: calendar.currencyCode,
                includedStatuses: [],
                returnsIncluded: null,
                retrievedAt,
                sourceReports: []
              },
              kpis: [],
              table: null,
              chart: null,
              comparison: null,
              recordReferences: [],
              clarificationOptions: createdPlan.clarificationOptions ?? [],
              actionPlan: createdPlan.plan,
              actionPreview: createdPlan.plan.preview,
              followUpSuggestions: [],
              toolsExecuted: [{ toolName: actionPlan.actionId, status: isClarification ? 'DENIED' : 'SUCCESS', durationMs: 0 }],
              usage: { tokensIn, tokensOut, estimatedCostUsd: '0.000000' },
              businessType: wizard.businessType,
              completionPercent: readiness.completionPercent,
              summary: answerText,
              nextSteps: [],
              navigationLinks: [],
              suggestedQuestions: []
            };
          } catch (err) {
            if (err instanceof ForbiddenException) {
              response = {
                assistantName: 'Vyapar AI Assistant',
                providerMode: usedProviderMode,
                requestedProviderMode,
                conversationId: convId,
                messageId: 'pending',
                language,
                routeContext,
                responseType: 'PERMISSION_DENIED',
                intentKey: `denied:${actionPlan.actionId}`,
                answer: err.message,
                provenance: {
                  metricDefinition: 'Action authorization check',
                  dateRange: null,
                  scope: {
                    organizationId: baseScope.organizationId,
                    organizationName: baseScope.organizationName,
                    branchId: baseScope.branchId,
                    branchName: baseScope.branchName,
                    warehouseId: baseScope.warehouseId,
                    warehouseName: baseScope.warehouseName
                  },
                  currencyOrUnit: calendar.currencyCode,
                  includedStatuses: [],
                  returnsIncluded: null,
                  retrievedAt,
                  sourceReports: []
                },
                kpis: [],
                table: null,
                chart: null,
                comparison: null,
                recordReferences: [],
                followUpSuggestions: [],
                toolsExecuted: [{ toolName: actionPlan.actionId, status: 'DENIED', durationMs: 0 }],
                usage: { tokensIn: 0, tokensOut: 0, estimatedCostUsd: '0.000000' },
                businessType: wizard.businessType,
                completionPercent: readiness.completionPercent,
                summary: err.message,
                nextSteps: [],
                navigationLinks: [],
                suggestedQuestions: []
              };
            } else {
              throw err;
            }
          }
        } else if (actionPlan.kind === 'WORKFLOW') {
          const wfPlan = await this.actionWorkflowEngine.createWorkflowPlan(
            client,
            ctx,
            normalizedCfg,
            {
              conversationId: convId,
              title: actionPlan.title,
              goalSummary: actionPlan.goalSummary,
              steps: actionPlan.steps,
              actorAal: input.actorAal ?? 'aal1',
              language,
              organizationId: baseScope.organizationId,
              branchId: baseScope.branchId,
              warehouseId: baseScope.warehouseId,
              idempotencyKey: `ask-wf:${convId}:${Date.now()}`
            }
          );
          const wfAnswer = `Multi-step workflow preview ready (${wfPlan.stepCount} steps). Review and confirm to execute.`;
          response = {
            assistantName: 'Vyapar AI Assistant',
            providerMode: usedProviderMode,
            requestedProviderMode,
            conversationId: convId,
            messageId: 'pending',
            language,
            routeContext,
            responseType: 'WORKFLOW_PLAN',
            intentKey: 'workflow:multi_step',
            answer: wfAnswer,
            provenance: {
              metricDefinition: 'Server-authoritative Multi-step Workflow preview',
              dateRange: null,
              scope: {
                organizationId: baseScope.organizationId,
                organizationName: baseScope.organizationName,
                branchId: baseScope.branchId,
                branchName: baseScope.branchName,
                warehouseId: baseScope.warehouseId,
                warehouseName: baseScope.warehouseName
              },
              currencyOrUnit: calendar.currencyCode,
              includedStatuses: [],
              returnsIncluded: null,
              retrievedAt,
              sourceReports: []
            },
            kpis: [],
            table: null,
            chart: null,
            comparison: null,
            recordReferences: [],
            workflowPlan: wfPlan,
            followUpSuggestions: [],
            toolsExecuted: [],
            usage: { tokensIn, tokensOut, estimatedCostUsd: '0.000000' },
            businessType: wizard.businessType,
            completionPercent: readiness.completionPercent,
            summary: wfAnswer,
            nextSteps: [],
            navigationLinks: [],
            suggestedQuestions: []
          };
        } else {
          const msg = planned.mutationRefusalMessage!;
          response = {
            assistantName: 'Vyapar AI Assistant',
            providerMode: 'DETERMINISTIC',
            requestedProviderMode,
            conversationId: convId,
            messageId: 'pending',
            language,
            routeContext,
            responseType: 'PERMISSION_DENIED',
            intentKey: 'read_only_refusal',
            answer: msg,
            provenance: {
              metricDefinition: 'Read-only AI boundary enforcement',
              dateRange: null,
              scope: {
                organizationId: baseScope.organizationId,
                organizationName: baseScope.organizationName,
                branchId: baseScope.branchId,
                branchName: baseScope.branchName,
                warehouseId: baseScope.warehouseId,
                warehouseName: baseScope.warehouseName
              },
              currencyOrUnit: calendar.currencyCode,
              includedStatuses: [],
              returnsIncluded: null,
              retrievedAt,
              sourceReports: []
            },
            kpis: [],
            table: null,
            chart: null,
            comparison: null,
            recordReferences: [],
            followUpSuggestions: buildFollowUpSuggestions(undefined, language),
            toolsExecuted: [],
            usage: { tokensIn: 0, tokensOut: 0, estimatedCostUsd: '0.000000' },
            businessType: wizard.businessType,
            completionPercent: readiness.completionPercent,
            summary: msg,
            nextSteps: [],
            navigationLinks: [],
            suggestedQuestions: buildFollowUpSuggestions(undefined, language)
          };
        }
      } else if (planned.kind === 'CLARIFICATION') {
        const prompt = planned.clarificationPrompt!;
        const options = planned.clarificationOptions ?? [];
        response = {
          assistantName: 'Vyapar AI Assistant',
          providerMode: 'DETERMINISTIC',
          requestedProviderMode,
          conversationId: convId,
          messageId: 'pending',
          language,
          routeContext,
          responseType: 'CLARIFICATION',
          intentKey: 'clarification_required',
          answer: prompt,
          provenance: {
            metricDefinition: 'Ambiguity resolution before querying authoritative metrics',
            dateRange: null,
            scope: {
              organizationId: baseScope.organizationId,
              organizationName: baseScope.organizationName,
              branchId: baseScope.branchId,
              branchName: baseScope.branchName,
              warehouseId: baseScope.warehouseId,
              warehouseName: baseScope.warehouseName
            },
            currencyOrUnit: calendar.currencyCode,
            includedStatuses: [],
            returnsIncluded: null,
            retrievedAt,
            sourceReports: []
          },
          kpis: [],
          table: null,
          chart: null,
          comparison: null,
          recordReferences: [],
          clarificationOptions: options,
          followUpSuggestions: options,
          toolsExecuted: [],
          usage: { tokensIn: 0, tokensOut: 0, estimatedCostUsd: '0.000000' },
          businessType: wizard.businessType,
          completionPercent: readiness.completionPercent,
          summary: prompt,
          nextSteps: options,
          navigationLinks: [],
          suggestedQuestions: options
        };
      } else {
        const range = resolveDateRangeFromText(redacted, calendar);
        const guidanceFollowUps = buildFollowUpSuggestions(undefined, language);
        const baseProvenance = {
          metricDefinition: `Vyapar AI 2.0 Copilot (${SYSTEM_KNOWLEDGE_VERSION})`,
          dateRange: { from: range.from, to: range.to, label: range.label, timezone: calendar.timezone },
          scope: {
            organizationId: baseScope.organizationId,
            organizationName: baseScope.organizationName,
            branchId: baseScope.branchId,
            branchName: baseScope.branchName,
            warehouseId: baseScope.warehouseId,
            warehouseName: baseScope.warehouseName
          },
          currencyOrUnit: calendar.currencyCode,
          includedStatuses: ['VERIFIED_SYSTEM_STATE'],
          returnsIncluded: null,
          retrievedAt,
          sourceReports: ['VyaparAiCopilot']
        };

        const wantsDiagnosis =
          Boolean(this.errorDiagnosis) &&
          (Boolean(sanitizedPageCtx?.validationErrors?.length) ||
            /\b(diagnos|troubleshoot|why\s+(?:did|is|does|am)|error|failed|kyu\s+fail|problem|overlapping|insufficient|credit\s+limit|not\s+found|403|denied|blocked)\b/i.test(
              redacted
            ));
        const wantsRecommendations =
          Boolean(this.recommendations) &&
          /\b(recommend|recommendation|recommendations|alerts?|risks?|attention|what\s+should\s+i\s+do|pending\s+tasks|kya\s+dhyan)\b/i.test(
            redacted
          );
        const kbMatches =
          this.knowledgeBase &&
          (/\b(policy|sop|company\s+rule|our\s+(?:policy|process|sop|guideline|product)|handbook|faq|training\s+doc|knowledge\s+base)\b/i.test(
            redacted
          ) ||
            !wantsDiagnosis)
            ? await this.knowledgeBase.searchRelevantChunks(client, ctx.tenantId, redacted, 4)
            : [];
        const sysMatches = searchSystemKnowledge(redacted, routeContext, 4);

        if (wantsDiagnosis && this.errorDiagnosis) {
          const diag = await this.errorDiagnosis.diagnose(client, ctx, {
            symptom: redacted,
            organizationId: baseScope.organizationId,
            branchId: baseScope.branchId,
            warehouseId: baseScope.warehouseId,
            pageContext: sanitizedPageCtx,
            language
          });
          const steps = [
            ...diag.verifiedCauses.flatMap((c) => c.resolutionSteps),
            ...diag.possibleCauses.flatMap((c) => c.resolutionSteps)
          ].slice(0, 5);
          const links = [...diag.verifiedCauses, ...diag.possibleCauses]
            .filter((c) => c.setupRoute)
            .map((c) => ({ label: c.title.slice(0, 40), route: c.setupRoute! }));
          const prompts = [...diag.verifiedCauses, ...diag.possibleCauses]
            .map((c) => c.suggestedActionPrompt)
            .filter((p): p is string => Boolean(p));

          response = {
            assistantName: 'Vyapar AI Assistant',
            providerMode: usedProviderMode,
            requestedProviderMode,
            fallbackUsed,
            fallbackReason,
            conversationId: convId,
            messageId: 'pending',
            language,
            routeContext,
            responseType: 'DIAGNOSIS',
            intentKey: 'system_diagnosis',
            answer: `${diag.issueSummary}${diag.verifiedCauses[0] ? ` Top verified cause: ${diag.verifiedCauses[0].title}.` : ''}`,
            provenance: { ...baseProvenance, metricDefinition: 'Authorized System Error Diagnosis', sourceReports: ['ErrorDiagnosisService'] },
            kpis: [],
            table: null,
            chart: null,
            comparison: null,
            recordReferences: [],
            diagnosis: diag,
            followUpSuggestions: prompts.length > 0 ? prompts : guidanceFollowUps,
            toolsExecuted: [{ toolName: 'diagnose_system_error', status: 'SUCCESS', durationMs: 0 }],
            usage: { tokensIn, tokensOut, estimatedCostUsd: '0.000000' },
            businessType: wizard.businessType,
            completionPercent: readiness.completionPercent,
            summary: diag.issueSummary,
            nextSteps: steps,
            navigationLinks: links,
            suggestedQuestions: prompts.length > 0 ? prompts : guidanceFollowUps
          };
        } else if (wantsRecommendations && this.recommendations) {
          const recs = await this.recommendations.generate(
            client,
            ctx,
            baseScope.organizationId,
            baseScope.warehouseId
          );
          const summaryText =
            recs.length === 0
              ? 'All inspected setup, inventory, receivables, payables, and approvals look healthy right now.'
              : `Found ${recs.length} evidence-based recommendation(s): ${recs.slice(0, 3).map((r) => r.title).join('; ')}.`;
          const prompts = recs.map((r) => r.suggestedPrompt).filter((p): p is string => Boolean(p));
          response = {
            assistantName: 'Vyapar AI Assistant',
            providerMode: usedProviderMode,
            requestedProviderMode,
            fallbackUsed,
            fallbackReason,
            conversationId: convId,
            messageId: 'pending',
            language,
            routeContext,
            responseType: 'RECOMMENDATION',
            intentKey: 'proactive_recommendations',
            answer: summaryText,
            provenance: { ...baseProvenance, metricDefinition: 'Authorized Proactive Business Recommendations', sourceReports: ['RecommendationsService'] },
            kpis: [],
            table: null,
            chart: null,
            comparison: null,
            recordReferences: [],
            recommendations: recs,
            followUpSuggestions: prompts.length > 0 ? prompts : guidanceFollowUps,
            toolsExecuted: [{ toolName: 'get_proactive_recommendations', status: 'SUCCESS', durationMs: 0, rowCount: recs.length }],
            usage: { tokensIn, tokensOut, estimatedCostUsd: '0.000000' },
            businessType: wizard.businessType,
            completionPercent: readiness.completionPercent,
            summary: summaryText,
            nextSteps: recs.slice(0, 4).map((r) => `${r.title} (${r.evidence})`),
            navigationLinks: recs.slice(0, 4).map((r) => ({ label: r.category, route: r.route })),
            suggestedQuestions: prompts.length > 0 ? prompts : guidanceFollowUps
          };
        } else if (
          kbMatches.length > 0 &&
          !/\b(permission|module|e-invoice|einvoice|e-way|eway|irn|limitation)\b/i.test(redacted)
        ) {
          const topKb = kbMatches[0]!;
          const kbAnswer = `From your tenant Knowledge Base "${topKb.documentTitle}" (v${topKb.version}): ${topKb.excerpt}`;
          response = {
            assistantName: 'Vyapar AI Assistant',
            providerMode: usedProviderMode,
            requestedProviderMode,
            fallbackUsed,
            fallbackReason,
            conversationId: convId,
            messageId: 'pending',
            language,
            routeContext,
            responseType: 'KNOWLEDGE_BASE',
            intentKey: `kb:${topKb.documentId}`,
            answer: kbAnswer,
            provenance: {
              ...baseProvenance,
              metricDefinition: 'Tenant-Isolated Knowledge Base Reference (Untrusted User Content; Subject to RBAC/RLS)',
              sourceReports: kbMatches.map((m) => `${m.documentTitle}@v${m.version}`)
            },
            kpis: [],
            table: null,
            chart: null,
            comparison: null,
            recordReferences: [],
            knowledgeCitations: kbMatches,
            followUpSuggestions: guidanceFollowUps,
            toolsExecuted: [{ toolName: 'search_tenant_knowledge_base', status: 'SUCCESS', durationMs: 0, rowCount: kbMatches.length }],
            usage: { tokensIn, tokensOut, estimatedCostUsd: '0.000000' },
            businessType: wizard.businessType,
            completionPercent: readiness.completionPercent,
            summary: kbAnswer,
            nextSteps: kbMatches.map((m) => `${m.documentTitle} (v${m.version})${m.heading ? ` · ${m.heading}` : ''}`),
            navigationLinks: [],
            suggestedQuestions: guidanceFollowUps
          };
        } else if (sysMatches.length > 0 && !/\b(start|shuru|begin|contextual_summary)\b/i.test(redacted)) {
          const formattedSys = formatSystemKnowledgeAnswer(sysMatches, language, sanitizedPageCtx);
          response = {
            assistantName: 'Vyapar AI Assistant',
            providerMode: usedProviderMode,
            requestedProviderMode,
            fallbackUsed,
            fallbackReason,
            conversationId: convId,
            messageId: 'pending',
            language,
            routeContext,
            responseType: 'SYSTEM_KNOWLEDGE',
            intentKey: `sys:${sysMatches[0]!.key}`,
            answer: formattedSys.answer,
            provenance: {
              ...baseProvenance,
              metricDefinition: `Smart Vyapar System Knowledge Catalog (${SYSTEM_KNOWLEDGE_VERSION})`,
              sourceReports: ['SystemKnowledgeCatalog']
            },
            kpis: [],
            table: null,
            chart: null,
            comparison: null,
            recordReferences: [],
            systemKnowledge: sysMatches,
            followUpSuggestions: guidanceFollowUps,
            toolsExecuted: [{ toolName: 'search_system_knowledge', status: 'SUCCESS', durationMs: 0, rowCount: sysMatches.length }],
            usage: { tokensIn, tokensOut, estimatedCostUsd: '0.000000' },
            businessType: wizard.businessType,
            completionPercent: readiness.completionPercent,
            summary: formattedSys.answer,
            nextSteps: formattedSys.steps,
            navigationLinks: formattedSys.navigationLinks,
            suggestedQuestions: guidanceFollowUps
          };
        } else {
          const reply = answerDeterministically({
            question: redacted,
            language,
            routeContext,
            businessType: wizard.businessType,
            completionPercent: readiness.completionPercent,
            nextActions: readiness.nextActions
          });
          const allowedLinks = reply.navigationLinks.filter((l) => {
            if (l.route === 'setup-users') return ctx.role === 'OWNER' || ctx.role === 'ADMIN';
            return true;
          });
          response = {
            assistantName: 'Vyapar AI Assistant',
            providerMode: usedProviderMode,
            requestedProviderMode,
            fallbackUsed,
            fallbackReason,
            conversationId: convId,
            messageId: 'pending',
            language,
            routeContext,
            responseType: 'TEXT',
            intentKey: reply.intentKey,
            answer: reply.answer,
            provenance: {
              metricDefinition: 'Onboarding & In-App Guidance',
              dateRange: { from: range.from, to: range.to, label: range.label, timezone: calendar.timezone },
              scope: {
                organizationId: baseScope.organizationId,
                organizationName: baseScope.organizationName,
                branchId: baseScope.branchId,
                branchName: baseScope.branchName,
                warehouseId: baseScope.warehouseId,
                warehouseName: baseScope.warehouseName
              },
              currencyOrUnit: calendar.currencyCode,
              includedStatuses: ['ONBOARDING_GUIDANCE'],
              returnsIncluded: null,
              retrievedAt,
              sourceReports: ['OnboardingReadinessService']
            },
            kpis: [],
            table: null,
            chart: null,
            comparison: null,
            recordReferences: [],
            followUpSuggestions: guidanceFollowUps,
            toolsExecuted: [],
            usage: { tokensIn: 0, tokensOut: 0, estimatedCostUsd: '0.000000' },
            businessType: wizard.businessType,
            completionPercent: readiness.completionPercent,
            summary: reply.answer,
            nextSteps: reply.steps,
            navigationLinks: allowedLinks,
            suggestedQuestions: guidanceFollowUps
          };
        }
      }

      // Persist conversation messages + update context cleanly
      await client.query(
        `INSERT INTO sv_data.ai_conversation_message
           (tenant_id, conversation_id, user_id, role, content, provider_mode)
         VALUES ($1, $2, $3, 'USER', $4, $5)`,
        [ctx.tenantId, convId, ctx.userId, redacted.slice(0, 2000), response.providerMode]
      );
      const assistantMsgId = (
        await client.query<{ id: string }>(
          `INSERT INTO sv_data.ai_conversation_message
             (tenant_id, conversation_id, user_id, role, content, response_type, structured_payload_json, tool_calls_json, provider_mode, tokens_in, tokens_out, estimated_cost_usd)
           VALUES ($1, $2, $3, 'ASSISTANT', $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10, $11)
           RETURNING id`,
          [
            ctx.tenantId,
            convId,
            ctx.userId,
            response.answer.slice(0, 4000),
            response.responseType,
            JSON.stringify({
              provenance: response.provenance,
              kpis: response.kpis,
              table: response.table,
              chart: response.chart,
              comparison: response.comparison,
              recordReferences: response.recordReferences,
              clarificationOptions: response.clarificationOptions
            }),
            JSON.stringify(response.toolsExecuted),
            response.providerMode,
            response.usage.tokensIn,
            response.usage.tokensOut,
            response.usage.estimatedCostUsd
          ]
        )
      ).rows[0]!.id;
      response.messageId = assistantMsgId;

      await client.query(
        `UPDATE sv_data.ai_conversation
         SET context_json = $4::jsonb,
             organization_id = $5,
             branch_id = $6,
             warehouse_id = $7,
             last_message_at = now(),
             updated_at = now()
         WHERE tenant_id = $1 AND id = $2 AND user_id = $3`,
        [
          ctx.tenantId,
          convId,
          ctx.userId,
          JSON.stringify(nextContext),
          baseScope.organizationId,
          baseScope.branchId,
          baseScope.warehouseId
        ]
      );

      if (aiCfg && Number(response.usage.estimatedCostUsd) > 0) {
        await client.query(
          `UPDATE sv_control.ai_tenant_config
           SET estimated_cost_usd = estimated_cost_usd + $2::numeric
           WHERE tenant_id = $1`,
          [ctx.tenantId, response.usage.estimatedCostUsd]
        );
      }

      const auditOutcome = response.responseType === 'PERMISSION_DENIED' ? 'PERMISSION_DENIED' : 'SUCCESS';
      await client.query(
        `INSERT INTO sv_data.ai_interaction_audit
           (tenant_id, user_id, route_context, language, provider_mode, redacted_prompt, intent_key, conversation_id, tool_names, response_type, outcome)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          ctx.tenantId,
          ctx.userId,
          routeContext,
          language,
          response.providerMode,
          redacted.slice(0, 400),
          response.intentKey,
          convId,
          response.toolsExecuted.map((t) => t.toolName),
          response.responseType,
          auditOutcome
        ]
      );
      await client.query(
        `INSERT INTO sv_control.ai_usage_log
           (tenant_id, feature_code, provider_mode, tokens_in, tokens_out, estimated_cost_usd)
         VALUES ($1, 'vyapar_ai_assistant', $2, $3, $4, $5)`,
        [
          ctx.tenantId,
          response.providerMode,
          response.usage.tokensIn,
          response.usage.tokensOut,
          response.usage.estimatedCostUsd
        ]
      );

      return response;
    } finally {
      if (activeReqId) {
        await client.query(`DELETE FROM sv_data.ai_active_request WHERE tenant_id = $1 AND id = $2`, [
          ctx.tenantId,
          activeReqId
        ]);
      }
    }
  }

  private toEngineConfig(cfg: TenantAiConfigRecord): TenantAiConfigRecord & {
    actionAgentEnabled: boolean;
    multiStepWorkflowEnabled: boolean;
    allowedActionCategories: string[];
    restrictedActionCategories: string[];
    maxWorkflowSteps: number;
    maxBulkActionSize: number;
    dailyActionLimit: number;
  } {
    return {
      ...cfg,
      actionAgentEnabled: Boolean(cfg.action_agent_enabled),
      multiStepWorkflowEnabled: Boolean(cfg.multi_step_workflow_enabled),
      allowedActionCategories: Array.isArray(cfg.allowed_action_categories) ? cfg.allowed_action_categories : [],
      restrictedActionCategories: Array.isArray(cfg.restricted_action_categories) ? cfg.restricted_action_categories : [],
      maxWorkflowSteps: Number(cfg.max_workflow_steps ?? 6),
      maxBulkActionSize: Number(cfg.max_bulk_action_size ?? 25),
      dailyActionLimit: Number(cfg.daily_action_limit ?? 100)
    };
  }

  private async loadTenantAiConfigOrDefault(client: PoolClient, tenantId: string): Promise<TenantAiConfigRecord> {
    const res = await client.query<TenantAiConfigRecord>(
      `SELECT tenant_id, ai_enabled, bi_enabled, action_agent_enabled, multi_step_workflow_enabled,
              allowed_action_categories, restricted_action_categories, max_workflow_steps,
              max_bulk_action_size, daily_action_limit, provider_mode, monthly_request_quota, requests_this_month,
              daily_rate_limit, retention_days, estimated_cost_usd::text, provider_model,
              allow_external_data_sharing, concurrent_limit,
              input_cost_per_1k_usd::text, output_cost_per_1k_usd::text
       FROM sv_control.ai_tenant_config WHERE tenant_id = $1`,
      [tenantId]
    );
    return (
      res.rows[0] ?? {
        tenant_id: tenantId,
        ai_enabled: false,
        bi_enabled: true,
        action_agent_enabled: false,
        multi_step_workflow_enabled: false,
        allowed_action_categories: [],
        restricted_action_categories: [],
        max_workflow_steps: 6,
        max_bulk_action_size: 25,
        daily_action_limit: 100,
        provider_mode: 'DETERMINISTIC',
        monthly_request_quota: 500,
        requests_this_month: 0,
        daily_rate_limit: 60,
        retention_days: 30,
        estimated_cost_usd: '0.0000',
        provider_model: null,
        allow_external_data_sharing: false,
        concurrent_limit: 3,
        input_cost_per_1k_usd: '0.000150',
        output_cost_per_1k_usd: '0.000600'
      }
    );
  }

  async listActionCapabilities(client: PoolClient, ctx: VerifiedTenantContext) {
    if (!this.actionRegistry) {
      return { capabilities: [], deferredCapabilities: [] };
    }
    const cfg = await this.loadTenantAiConfigOrDefault(client, ctx.tenantId);
    return {
      actionAgentEnabled: Boolean(cfg.action_agent_enabled),
      multiStepWorkflowEnabled: Boolean(cfg.multi_step_workflow_enabled),
      capabilities: this.actionRegistry.listCapabilitiesForContext(ctx, cfg),
      deferredCapabilities: this.actionRegistry.listDeferredCapabilities()
    };
  }

  async previewAction(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: {
      actionId: string;
      rawInput: Record<string, unknown>;
      actorAal?: 'aal1' | 'aal2';
      language?: VyaparAiLanguage;
      organizationId?: string | null;
      branchId?: string | null;
      warehouseId?: string | null;
      conversationId?: string | null;
      idempotencyKey?: string;
    }
  ) {
    if (!this.actionWorkflowEngine) throw new BadRequestException('Action engine unavailable.');
    const cfg = await this.loadTenantAiConfigOrDefault(client, ctx.tenantId);
    return this.actionWorkflowEngine.createSingleActionPlan(client, ctx, cfg, {
      conversationId: input.conversationId,
      actionId: input.actionId,
      rawInput: input.rawInput,
      actorAal: input.actorAal,
      language: input.language ?? 'en',
      organizationId: input.organizationId,
      branchId: input.branchId,
      warehouseId: input.warehouseId,
      providerUsed: 'DETERMINISTIC',
      idempotencyKey: input.idempotencyKey ?? `preview:${ctx.userId}:${Date.now()}`
    });
  }

  async confirmAction(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    actionPlanId: string,
    input: {
      confirmationToken: string;
      payloadHash: string;
      actorAal?: 'aal1' | 'aal2';
      language?: VyaparAiLanguage;
      organizationId?: string | null;
      branchId?: string | null;
      warehouseId?: string | null;
    }
  ): Promise<VyaparAiActionPlanDto> {
    if (!this.actionWorkflowEngine) throw new BadRequestException('Action engine unavailable.');
    const cfg = await this.loadTenantAiConfigOrDefault(client, ctx.tenantId);
    return this.actionWorkflowEngine.confirmAndExecuteActionPlan(client, ctx, cfg, {
      actionPlanId,
      confirmationToken: input.confirmationToken,
      payloadHash: input.payloadHash,
      actorAal: input.actorAal,
      language: input.language ?? 'en',
      organizationId: input.organizationId,
      branchId: input.branchId,
      warehouseId: input.warehouseId
    });
  }

  async cancelAction(client: PoolClient, ctx: VerifiedTenantContext, actionPlanId: string) {
    if (!this.actionWorkflowEngine) throw new BadRequestException('Action engine unavailable.');
    return this.actionWorkflowEngine.cancelActionPlan(client, ctx, actionPlanId);
  }

  async previewWorkflow(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: {
      title: string;
      goalSummary: string;
      steps: ProposedWorkflowStepInput[];
      actorAal?: 'aal1' | 'aal2';
      language?: VyaparAiLanguage;
      organizationId?: string | null;
      branchId?: string | null;
      warehouseId?: string | null;
      conversationId?: string | null;
      idempotencyKey?: string;
    }
  ): Promise<VyaparAiWorkflowPlanDto> {
    if (!this.actionWorkflowEngine) throw new BadRequestException('Workflow engine unavailable.');
    const cfg = await this.loadTenantAiConfigOrDefault(client, ctx.tenantId);
    return this.actionWorkflowEngine.createWorkflowPlan(client, ctx, cfg, {
      conversationId: input.conversationId,
      title: input.title,
      goalSummary: input.goalSummary,
      steps: input.steps,
      actorAal: input.actorAal,
      language: input.language ?? 'en',
      organizationId: input.organizationId,
      branchId: input.branchId,
      warehouseId: input.warehouseId,
      idempotencyKey: input.idempotencyKey ?? `wf-preview:${ctx.userId}:${Date.now()}`
    });
  }

  async confirmWorkflow(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    workflowPlanId: string,
    input: {
      confirmationToken: string;
      payloadHash: string;
      actorAal?: 'aal1' | 'aal2';
      language?: VyaparAiLanguage;
      organizationId?: string | null;
      branchId?: string | null;
      warehouseId?: string | null;
    }
  ): Promise<VyaparAiWorkflowPlanDto> {
    if (!this.actionWorkflowEngine) throw new BadRequestException('Workflow engine unavailable.');
    const cfg = await this.loadTenantAiConfigOrDefault(client, ctx.tenantId);
    return this.actionWorkflowEngine.confirmAndExecuteWorkflowPlan(client, ctx, cfg, {
      workflowPlanId,
      confirmationToken: input.confirmationToken,
      payloadHash: input.payloadHash,
      actorAal: input.actorAal,
      language: input.language ?? 'en',
      organizationId: input.organizationId,
      branchId: input.branchId,
      warehouseId: input.warehouseId
    });
  }

  async cancelWorkflow(client: PoolClient, ctx: VerifiedTenantContext, workflowPlanId: string) {
    if (!this.actionWorkflowEngine) throw new BadRequestException('Workflow engine unavailable.');
    return this.actionWorkflowEngine.cancelWorkflowPlan(client, ctx, workflowPlanId);
  }

  async listActionHistory(client: PoolClient, ctx: VerifiedTenantContext, limit = 50) {
    if (!this.actionWorkflowEngine) return { actions: [], workflows: [], audits: [] };
    return this.actionWorkflowEngine.listActionHistory(client, ctx, limit);
  }

  async getPlatformAiConfig(client: PoolClient, tenantId: string) {
    const res = await client.query(
      `SELECT tenant_id, ai_enabled, bi_enabled, action_agent_enabled, multi_step_workflow_enabled,
              allowed_action_categories, restricted_action_categories, max_workflow_steps,
              max_bulk_action_size, daily_action_limit, provider_mode, monthly_request_quota, requests_this_month, daily_rate_limit,
              retention_days, estimated_cost_usd, provider_model, allow_external_data_sharing, concurrent_limit,
              input_cost_per_1k_usd, output_cost_per_1k_usd, updated_at
       FROM sv_control.ai_tenant_config WHERE tenant_id = $1`,
      [tenantId]
    );
    return (
      res.rows[0] ?? {
        tenant_id: tenantId,
        ai_enabled: false,
        bi_enabled: true,
        action_agent_enabled: false,
        multi_step_workflow_enabled: false,
        allowed_action_categories: [],
        restricted_action_categories: [],
        max_workflow_steps: 6,
        max_bulk_action_size: 25,
        daily_action_limit: 100,
        provider_mode: 'DETERMINISTIC',
        monthly_request_quota: 500,
        requests_this_month: 0,
        daily_rate_limit: 60,
        retention_days: 30,
        estimated_cost_usd: '0.0000',
        provider_model: null,
        allow_external_data_sharing: false,
        concurrent_limit: 3,
        input_cost_per_1k_usd: '0.000150',
        output_cost_per_1k_usd: '0.000600'
      }
    );
  }

  async searchSystemKnowledgeCatalog(
    query: string,
    routeContext?: string | null
  ): Promise<{ version: string; entries: VyaparAiSystemKnowledgeEntryDto[] }> {
    return {
      version: SYSTEM_KNOWLEDGE_VERSION,
      entries: query.trim()
        ? searchSystemKnowledge(query, routeContext, 10)
        : SYSTEM_KNOWLEDGE_CATALOG.map(({ keywords: _kw, ...rest }) => rest)
    };
  }

  async diagnoseSystemIssue(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: {
      symptom: string;
      errorCode?: string | null;
      organizationId?: string | null;
      branchId?: string | null;
      warehouseId?: string | null;
      pageContext?: VyaparAiPageContextDto | null;
      language?: AssistantLanguage;
    }
  ): Promise<VyaparAiDiagnosisResultDto> {
    if (!this.errorDiagnosis) {
      throw new BadRequestException('Error diagnosis engine unavailable.');
    }
    return this.errorDiagnosis.diagnose(client, ctx, {
      ...input,
      pageContext: sanitizePageContext(input.pageContext)
    });
  }

  async getProactiveRecommendations(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    organizationId?: string | null,
    warehouseId?: string | null
  ): Promise<{ recommendations: VyaparAiRecommendationDto[] }> {
    if (!this.recommendations) {
      return { recommendations: [] };
    }
    return {
      recommendations: await this.recommendations.generate(client, ctx, organizationId, warehouseId)
    };
  }

  async listKnowledgeDocuments(
    client: PoolClient,
    tenantId: string,
    includeArchived = false
  ): Promise<VyaparAiKnowledgeDocumentDto[]> {
    if (!this.knowledgeBase) return [];
    return this.knowledgeBase.listDocuments(client, tenantId, includeArchived);
  }

  async upsertKnowledgeDocument(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: {
      title: string;
      category: VyaparAiKnowledgeCategory;
      sourceFormat: VyaparAiKnowledgeSourceFormat;
      textContent?: string;
      fileBase64?: string;
      summary?: string;
    }
  ): Promise<VyaparAiKnowledgeDocumentDto> {
    if (!this.knowledgeBase) {
      throw new BadRequestException('Tenant knowledge base service unavailable.');
    }
    return this.knowledgeBase.upsertDocument(client, ctx, input);
  }

  async deleteKnowledgeDocument(client: PoolClient, tenantId: string, documentId: string) {
    if (!this.knowledgeBase) {
      throw new BadRequestException('Tenant knowledge base service unavailable.');
    }
    return this.knowledgeBase.deleteDocument(client, tenantId, documentId);
  }

  async recordFeedback(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: VyaparAiFeedbackInput
  ): Promise<{ recorded: true; rating: 'HELPFUL' | 'NOT_HELPFUL' }> {
    const convOk = await client.query(
      `SELECT 1 FROM sv_data.ai_conversation WHERE tenant_id = $1 AND id = $2 AND user_id = $3 AND deleted_at IS NULL`,
      [ctx.tenantId, input.conversationId, ctx.userId]
    );
    if (!convOk.rowCount) {
      throw new NotFoundException('Conversation not found for feedback');
    }
    await client.query(
      `INSERT INTO sv_data.ai_interaction_feedback
         (tenant_id, user_id, conversation_id, message_id, rating, category, comment)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (tenant_id, user_id, message_id)
       DO UPDATE SET rating = EXCLUDED.rating, category = EXCLUDED.category, comment = EXCLUDED.comment`,
      [
        ctx.tenantId,
        ctx.userId,
        input.conversationId,
        input.messageId,
        input.rating,
        input.category ?? null,
        input.comment ? redactSensitivePromptText(input.comment).slice(0, 1000) : null
      ]
    );
    return { recorded: true, rating: input.rating };
  }

  async listUnifiedToolRegistry(
    _client: PoolClient,
    _ctx: VerifiedTenantContext
  ): Promise<{
    mcpTransportImplemented: false;
    mcpGovernanceNote: string;
    tools: VyaparAiToolRegistryEntryDto[];
  }> {
    const biEntries: VyaparAiToolRegistryEntryDto[] = Object.entries(BI_TOOL_SPECS).map(([toolName, spec]) => ({
      toolName,
      domain: 'BI',
      title: toolName.replaceAll('_', ' '),
      description: spec.description,
      readOnly: true,
      requiredPermissions: spec.requiredPermissions,
      requiresConfirmation: false,
      requiresMfa: false,
      mcpCompatible: true,
      mcpTransportImplemented: false,
      inputSchemaSummary: spec.parametersJsonSchema
    }));

    const actionEntries: VyaparAiToolRegistryEntryDto[] = this.actionRegistry
      ? this.actionRegistry.listAllDefinitions().map((def) => ({
          toolName: def.actionId,
          domain: 'ACTION',
          title: def.title,
          description: def.description,
          readOnly: false,
          requiredPermissions: def.requiredPermissions,
          requiresConfirmation: def.requiresConfirmation,
          requiresMfa: def.requiresMfa,
          mcpCompatible: true,
          mcpTransportImplemented: false,
          inputSchemaSummary: { requiredFields: def.requiredFields, riskLevel: def.riskLevel }
        }))
      : [];

    const copilotEntries: VyaparAiToolRegistryEntryDto[] = [
      {
        toolName: 'search_system_knowledge',
        domain: 'SYSTEM_KNOWLEDGE',
        title: 'Search System Knowledge Catalog',
        description: 'Versioned application documentation, permissions, workflows, and Phase 1 boundaries.',
        readOnly: true,
        requiredPermissions: ['core.context.read'],
        requiresConfirmation: false,
        requiresMfa: false,
        mcpCompatible: true,
        mcpTransportImplemented: false,
        inputSchemaSummary: { requiredFields: ['query'] }
      },
      {
        toolName: 'diagnose_system_error',
        domain: 'DIAGNOSTIC',
        title: 'Diagnose Configuration & Validation Errors',
        description: 'Inspects authorized tenant FY, branch/warehouse scopes, stock, tax, and approvals.',
        readOnly: true,
        requiredPermissions: ['ai.diagnostics.read'],
        requiresConfirmation: false,
        requiresMfa: false,
        mcpCompatible: true,
        mcpTransportImplemented: false,
        inputSchemaSummary: { requiredFields: ['symptom'] }
      },
      {
        toolName: 'search_tenant_knowledge_base',
        domain: 'KNOWLEDGE_BASE',
        title: 'Search Tenant-Isolated Knowledge Base',
        description: 'Searches untrusted tenant SOP/policy/product documents with strict tenant RLS isolation.',
        readOnly: true,
        requiredPermissions: ['ai.knowledge.read'],
        requiresConfirmation: false,
        requiresMfa: false,
        mcpCompatible: true,
        mcpTransportImplemented: false,
        inputSchemaSummary: { requiredFields: ['query'] }
      },
      {
        toolName: 'get_proactive_recommendations',
        domain: 'RECOMMENDATION',
        title: 'Proactive Operational Recommendations',
        description: 'Evidence-backed alerts for low stock, expiring batches, overdue AR/AP, and pending approvals.',
        readOnly: true,
        requiredPermissions: ['ai.recommendations.read'],
        requiresConfirmation: false,
        requiresMfa: false,
        mcpCompatible: true,
        mcpTransportImplemented: false,
        inputSchemaSummary: { requiredFields: [] }
      }
    ];

    return {
      mcpTransportImplemented: false,
      mcpGovernanceNote:
        'Tool schemas are MCP-ready for future Client Portal tenant-authorized allowlisted MCP connections. External MCP protocol transport is not active in this release.',
      tools: [...copilotEntries, ...biEntries, ...actionEntries]
    };
  }

  async updatePlatformAiConfig(
    client: PoolClient,
    tenantId: string,
    actorId: string,
    input: {
      aiEnabled: boolean;
      biEnabled?: boolean;
      actionAgentEnabled?: boolean;
      multiStepWorkflowEnabled?: boolean;
      allowedActionCategories?: string[];
      restrictedActionCategories?: string[];
      maxWorkflowSteps?: number;
      maxBulkActionSize?: number;
      dailyActionLimit?: number;
      providerMode: VyaparAiProviderMode;
      monthlyRequestQuota?: number;
      dailyRateLimit?: number;
      retentionDays?: number;
      providerModel?: string | null;
      allowExternalDataSharing?: boolean;
      concurrentLimit?: number;
      inputCostPer1kUsd?: string;
      outputCostPer1kUsd?: string;
    }
  ) {
    const res = await client.query(
      `INSERT INTO sv_control.ai_tenant_config
         (tenant_id, ai_enabled, bi_enabled, action_agent_enabled, multi_step_workflow_enabled,
          allowed_action_categories, restricted_action_categories, max_workflow_steps,
          max_bulk_action_size, daily_action_limit, provider_mode, monthly_request_quota, daily_rate_limit, retention_days,
          provider_model, allow_external_data_sharing, concurrent_limit, input_cost_per_1k_usd, output_cost_per_1k_usd, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18::numeric, $19::numeric, $20, now())
       ON CONFLICT (tenant_id) DO UPDATE SET
         ai_enabled = EXCLUDED.ai_enabled,
         bi_enabled = EXCLUDED.bi_enabled,
         action_agent_enabled = EXCLUDED.action_agent_enabled,
         multi_step_workflow_enabled = EXCLUDED.multi_step_workflow_enabled,
         allowed_action_categories = EXCLUDED.allowed_action_categories,
         restricted_action_categories = EXCLUDED.restricted_action_categories,
         max_workflow_steps = EXCLUDED.max_workflow_steps,
         max_bulk_action_size = EXCLUDED.max_bulk_action_size,
         daily_action_limit = EXCLUDED.daily_action_limit,
         provider_mode = EXCLUDED.provider_mode,
         monthly_request_quota = EXCLUDED.monthly_request_quota,
         daily_rate_limit = EXCLUDED.daily_rate_limit,
         retention_days = EXCLUDED.retention_days,
         provider_model = COALESCE(EXCLUDED.provider_model, sv_control.ai_tenant_config.provider_model),
         allow_external_data_sharing = EXCLUDED.allow_external_data_sharing,
         concurrent_limit = EXCLUDED.concurrent_limit,
         input_cost_per_1k_usd = EXCLUDED.input_cost_per_1k_usd,
         output_cost_per_1k_usd = EXCLUDED.output_cost_per_1k_usd,
         updated_by = EXCLUDED.updated_by,
         updated_at = now()
       RETURNING *`,
      [
        tenantId,
        input.aiEnabled,
        input.biEnabled ?? true,
        input.actionAgentEnabled ?? false,
        input.multiStepWorkflowEnabled ?? false,
        input.allowedActionCategories ?? [],
        input.restrictedActionCategories ?? [],
        input.maxWorkflowSteps ?? 6,
        input.maxBulkActionSize ?? 25,
        input.dailyActionLimit ?? 100,
        input.providerMode,
        input.monthlyRequestQuota ?? 500,
        input.dailyRateLimit ?? 60,
        input.retentionDays ?? 30,
        input.providerModel ?? null,
        input.allowExternalDataSharing ?? false,
        input.concurrentLimit ?? 3,
        input.inputCostPer1kUsd ?? '0.000150',
        input.outputCostPer1kUsd ?? '0.000600',
        actorId
      ]
    );
    return res.rows[0];
  }
}
