import { BadRequestException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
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
    @Inject(OnboardingReadinessService) private readonly readiness: OnboardingReadinessService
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

  async askAssistant(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: {
      question: string;
      language?: AssistantLanguage;
      routeContext?: string;
      organizationId?: string | null;
    }
  ) {
    const rawQuestion = (input.question || '').trim();
    if (!rawQuestion) throw new BadRequestException('question is required');

    const language: AssistantLanguage = input.language ?? 'en';
    const routeContext = input.routeContext || 'dashboard';
    const redacted = redactSensitivePromptText(rawQuestion);

    if (detectPromptInjection(rawQuestion)) {
      await client.query(
        `INSERT INTO sv_data.ai_interaction_audit (tenant_id, user_id, route_context, language, provider_mode, redacted_prompt, intent_key, outcome)
         VALUES ($1, $2, $3, $4, 'DETERMINISTIC', $5, 'blocked_prompt_injection', 'BLOCKED')`,
        [ctx.tenantId, ctx.userId, routeContext, language, redacted.slice(0, 400)]
      );
      throw new ForbiddenException('Prompt rejected by AI safety policy: untrusted instruction override detected.');
    }

    const aiCfgRes = await client.query<{
      ai_enabled: boolean;
      provider_mode: string;
      monthly_request_quota: number;
      requests_this_month: number;
      daily_rate_limit: number;
    }>(
      `SELECT ai_enabled, provider_mode, monthly_request_quota, requests_this_month, daily_rate_limit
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
    if (aiCfg) {
      const dailyRes = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM sv_data.ai_interaction_audit
         WHERE tenant_id = $1 AND created_at >= now() - interval '1 day' AND outcome = 'SUCCESS'`,
        [ctx.tenantId]
      );
      if ((dailyRes.rows[0]?.cnt ?? 0) >= aiCfg.daily_rate_limit) {
        throw new ForbiddenException('Daily Vyapar AI Assistant rate limit reached.');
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
    }

    const [wizard, readiness] = await Promise.all([
      this.getWizardState(client, ctx, input.organizationId),
      this.readiness.evaluateReadiness(client, ctx, input.organizationId ?? null)
    ]);

    const reply = answerDeterministically({
      question: redacted,
      language,
      routeContext,
      businessType: wizard.businessType,
      completionPercent: readiness.completionPercent,
      nextActions: readiness.nextActions
    });

    // Filter navigation links by role/permissions (never suggest admin setup links to non-privileged users if disallowed)
    const allowedLinks = reply.navigationLinks.filter((l) => {
      if (l.route === 'setup-users') return ctx.role === 'OWNER' || ctx.role === 'ADMIN';
      return true;
    });

    await client.query(
      `INSERT INTO sv_data.ai_interaction_audit (tenant_id, user_id, route_context, language, provider_mode, redacted_prompt, intent_key, outcome)
       VALUES ($1, $2, $3, $4, 'DETERMINISTIC', $5, $6, 'SUCCESS')`,
      [ctx.tenantId, ctx.userId, routeContext, language, redacted.slice(0, 400), reply.intentKey]
    );
    await client.query(
      `INSERT INTO sv_control.ai_usage_log (tenant_id, feature_code, provider_mode, tokens_in, tokens_out, estimated_cost_usd)
       VALUES ($1, 'vyapar_ai_assistant', 'DETERMINISTIC', 0, 0, 0)`,
      [ctx.tenantId]
    );

    return {
      assistantName: 'Vyapar AI Assistant',
      providerMode: 'DETERMINISTIC',
      language,
      routeContext,
      businessType: wizard.businessType,
      completionPercent: readiness.completionPercent,
      ...reply,
      navigationLinks: allowedLinks
    };
  }

  async getPlatformAiConfig(client: PoolClient, tenantId: string) {
    const res = await client.query(
      `SELECT tenant_id, ai_enabled, provider_mode, monthly_request_quota, requests_this_month, daily_rate_limit, retention_days, estimated_cost_usd, updated_at
       FROM sv_control.ai_tenant_config WHERE tenant_id = $1`,
      [tenantId]
    );
    return (
      res.rows[0] ?? {
        tenant_id: tenantId,
        ai_enabled: false,
        provider_mode: 'DETERMINISTIC',
        monthly_request_quota: 500,
        requests_this_month: 0,
        daily_rate_limit: 60,
        retention_days: 30,
        estimated_cost_usd: '0.0000'
      }
    );
  }

  async updatePlatformAiConfig(
    client: PoolClient,
    tenantId: string,
    actorId: string,
    input: {
      aiEnabled: boolean;
      providerMode: 'DETERMINISTIC' | 'OPENAI_COMPATIBLE' | 'GEMINI' | 'DISABLED';
      monthlyRequestQuota?: number;
      dailyRateLimit?: number;
      retentionDays?: number;
    }
  ) {
    const res = await client.query(
      `INSERT INTO sv_control.ai_tenant_config (tenant_id, ai_enabled, provider_mode, monthly_request_quota, daily_rate_limit, retention_days, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now())
       ON CONFLICT (tenant_id) DO UPDATE SET
         ai_enabled = EXCLUDED.ai_enabled,
         provider_mode = EXCLUDED.provider_mode,
         monthly_request_quota = EXCLUDED.monthly_request_quota,
         daily_rate_limit = EXCLUDED.daily_rate_limit,
         retention_days = EXCLUDED.retention_days,
         updated_by = EXCLUDED.updated_by,
         updated_at = now()
       RETURNING *`,
      [
        tenantId,
        input.aiEnabled,
        input.providerMode,
        input.monthlyRequestQuota ?? 500,
        input.dailyRateLimit ?? 60,
        input.retentionDays ?? 30,
        actorId
      ]
    );
    return res.rows[0];
  }
}
