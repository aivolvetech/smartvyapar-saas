import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { VyaparAiLanguage, VyaparAiProviderMode } from '@sv/shared-types';
import { APP_ENV, type AppEnv } from '../config/env.js';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import {
  BI_TOOL_NAMES,
  BI_TOOL_SPECS,
  type BiToolName
} from './bi-tool-registry.service.js';
import { sanitizeBusinessTextForPrompt } from './bi-date-scope.helper.js';

export interface TenantAiConfigRecord {
  tenant_id: string;
  ai_enabled: boolean;
  bi_enabled?: boolean;
  action_agent_enabled?: boolean;
  multi_step_workflow_enabled?: boolean;
  allowed_action_categories?: string[];
  restricted_action_categories?: string[];
  max_workflow_steps?: number;
  max_bulk_action_size?: number;
  daily_action_limit?: number;
  provider_mode: VyaparAiProviderMode;
  monthly_request_quota: number;
  requests_this_month: number;
  daily_rate_limit: number;
  retention_days: number;
  estimated_cost_usd: string;
  provider_model: string | null;
  allow_external_data_sharing: boolean;
  concurrent_limit: number;
  input_cost_per_1k_usd: string;
  output_cost_per_1k_usd: string;
}

export interface ProviderToolProposal {
  toolName: BiToolName;
  args: Record<string, unknown>;
}

export interface ProviderPlanOutcome {
  providerUsed: VyaparAiProviderMode;
  fallbackUsed: boolean;
  fallbackReason?: string;
  proposal?: ProviderToolProposal;
  directAnswer?: string;
  tokensIn: number;
  tokensOut: number;
}

export interface ProviderSynthesisOutcome {
  text: string | null;
  tokensIn: number;
  tokensOut: number;
  error?: string;
}

@Injectable()
export class AiProviderAdapterService {
  constructor(@Inject(APP_ENV) private readonly env: AppEnv) {}

  isGeminiConfigured(): boolean {
    return Boolean(this.env.GEMINI_API_KEY);
  }

  isOpenAiCompatibleConfigured(): boolean {
    return Boolean(this.env.OPENAI_COMPATIBLE_API_KEY && this.env.OPENAI_COMPATIBLE_BASE_URL);
  }

  computeCostUsd(
    tokensIn: number,
    tokensOut: number,
    inputPer1k = '0.000150',
    outputPer1k = '0.000600'
  ): string {
    const inRate = Number(inputPer1k) || 0;
    const outRate = Number(outputPer1k) || 0;
    const cost = (tokensIn / 1000) * inRate + (tokensOut / 1000) * outRate;
    return cost.toFixed(6);
  }

  buildActionSystemInstruction(language: VyaparAiLanguage, allowedActionIds: string[]): string {
    const langHint =
      language === 'hi'
        ? 'Respond in Devanagari Hindi.'
        : language === 'hinglish'
          ? 'Respond in natural Hinglish.'
          : 'Respond in clear business English.';
    return [
      'You are Vyapar AI Business Action Planner for Smart Vyapar RDMS.',
      langHint,
      `Allowed actionIds: ${allowedActionIds.join(', ')}.`,
      'Propose ONLY an allowlisted actionId and structured arguments. Never execute mutations directly, never invent IDs or totals, and never bypass confirmation or MFA.'
    ].join(' ');
  }

  async proposeActionWithExternalProvider(
    cfg: TenantAiConfigRecord,
    redactedQuestion: string,
    language: VyaparAiLanguage,
    allowedActionIds: string[]
  ): Promise<{
    providerUsed: VyaparAiProviderMode;
    fallbackUsed: boolean;
    fallbackReason?: string;
    actionId?: string;
    rawInput?: Record<string, unknown>;
    tokensIn: number;
    tokensOut: number;
  }> {
    if (!cfg.allow_external_data_sharing || cfg.provider_mode === 'DETERMINISTIC' || cfg.provider_mode === 'DISABLED') {
      return { providerUsed: 'DETERMINISTIC', fallbackUsed: false, tokensIn: 0, tokensOut: 0 };
    }
    if (cfg.provider_mode === 'GEMINI' && !this.isGeminiConfigured()) {
      return {
        providerUsed: 'DETERMINISTIC',
        fallbackUsed: true,
        fallbackReason: 'GEMINI_API_KEY is not configured; using deterministic action planner.',
        tokensIn: 0,
        tokensOut: 0
      };
    }
    if (cfg.provider_mode === 'OPENAI_COMPATIBLE' && !this.isOpenAiCompatibleConfigured()) {
      return {
        providerUsed: 'DETERMINISTIC',
        fallbackUsed: true,
        fallbackReason: 'OpenAI-compatible provider is not configured; using deterministic action planner.',
        tokensIn: 0,
        tokensOut: 0
      };
    }

    const toolSpec = {
      name: 'propose_business_action',
      description: 'Propose a single allowlisted Smart Vyapar business action for server-side validation and user confirmation.',
      parameters: {
        type: 'object',
        properties: {
          actionId: { type: 'string', enum: allowedActionIds },
          rawInput: { type: 'object' }
        },
        required: ['actionId', 'rawInput']
      }
    };

    try {
      if (cfg.provider_mode === 'GEMINI') {
        const model = cfg.provider_model || this.env.GEMINI_MODEL;
        const url = `${this.env.GEMINI_API_BASE_URL.replace(/\/+$/, '')}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(this.env.GEMINI_API_KEY!)}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(this.env.AI_PROVIDER_TIMEOUT_MS),
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: this.buildActionSystemInstruction(language, allowedActionIds) }] },
            contents: [{ role: 'user', parts: [{ text: redactedQuestion }] }],
            tools: [{ functionDeclarations: [toolSpec] }],
            generationConfig: { temperature: 0 }
          })
        });
        if (!res.ok) {
          return {
            providerUsed: 'DETERMINISTIC',
            fallbackUsed: true,
            fallbackReason: `Gemini HTTP ${res.status}; fell back to deterministic action planner.`,
            tokensIn: 0,
            tokensOut: 0
          };
        }
        const json = (await res.json()) as {
          candidates?: Array<{
            content?: {
              parts?: Array<{ functionCall?: { name?: string; args?: Record<string, unknown> } }>;
            };
          }>;
          usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
        };
        const fc = json.candidates?.[0]?.content?.parts?.find((p) => p.functionCall)?.functionCall;
        const tokensIn = json.usageMetadata?.promptTokenCount ?? 0;
        const tokensOut = json.usageMetadata?.candidatesTokenCount ?? 0;
        if (fc?.name === 'propose_business_action' && typeof fc.args?.actionId === 'string' && allowedActionIds.includes(fc.args.actionId)) {
          return {
            providerUsed: 'GEMINI',
            fallbackUsed: false,
            actionId: fc.args.actionId,
            rawInput: (fc.args.rawInput ?? {}) as Record<string, unknown>,
            tokensIn,
            tokensOut
          };
        }
        return { providerUsed: 'GEMINI', fallbackUsed: false, tokensIn, tokensOut };
      }

      const model = cfg.provider_model || this.env.OPENAI_COMPATIBLE_MODEL;
      const base = this.env.OPENAI_COMPATIBLE_BASE_URL!.replace(/\/+$/, '');
      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.env.OPENAI_COMPATIBLE_API_KEY!}`
        },
        signal: AbortSignal.timeout(this.env.AI_PROVIDER_TIMEOUT_MS),
        body: JSON.stringify({
          model,
          temperature: 0,
          messages: [
            { role: 'system', content: this.buildActionSystemInstruction(language, allowedActionIds) },
            { role: 'user', content: redactedQuestion }
          ],
          tools: [{ type: 'function', function: toolSpec }]
        })
      });
      if (!res.ok) {
        return {
          providerUsed: 'DETERMINISTIC',
          fallbackUsed: true,
          fallbackReason: `OpenAI-compatible HTTP ${res.status}; fell back to deterministic action planner.`,
          tokensIn: 0,
          tokensOut: 0
        };
      }
      const json = (await res.json()) as {
        choices?: Array<{
          message?: {
            tool_calls?: Array<{ function?: { name?: string; arguments?: string } }>;
          };
        }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const tc = json.choices?.[0]?.message?.tool_calls?.[0]?.function;
      const tokensIn = json.usage?.prompt_tokens ?? 0;
      const tokensOut = json.usage?.completion_tokens ?? 0;
      if (tc?.name === 'propose_business_action') {
        const parsedArgs = JSON.parse(tc.arguments || '{}');
        if (typeof parsedArgs.actionId === 'string' && allowedActionIds.includes(parsedArgs.actionId)) {
          return {
            providerUsed: 'OPENAI_COMPATIBLE',
            fallbackUsed: false,
            actionId: parsedArgs.actionId,
            rawInput: (parsedArgs.rawInput ?? {}) as Record<string, unknown>,
            tokensIn,
            tokensOut
          };
        }
      }
      return { providerUsed: 'OPENAI_COMPATIBLE', fallbackUsed: false, tokensIn, tokensOut };
    } catch (err) {
      return {
        providerUsed: 'DETERMINISTIC',
        fallbackUsed: true,
        fallbackReason: err instanceof Error ? err.message : 'External provider error; fell back to deterministic planner.',
        tokensIn: 0,
        tokensOut: 0
      };
    }
  }

  private buildSystemInstruction(language: VyaparAiLanguage): string {
    return [
      'You are Vyapar AI Business Intelligence Assistant for Smart Vyapar RDMS.',
      'You are STRICTLY READ-ONLY. Never propose creating, modifying, posting, or deleting records.',
      'You NEVER generate SQL. Select at most one appropriate read-only business tool from the provided schema.',
      `Respond concisely in ${language === 'hi' ? 'Hindi (Devanagari)' : language === 'hinglish' ? 'Hinglish' : 'English'}.`,
      'Use ONLY exact figures from tool results. Never guess or fabricate financial numbers.'
    ].join(' ');
  }

  async proposeToolWithExternalProvider(
    cfg: TenantAiConfigRecord,
    redactedQuestion: string,
    language: VyaparAiLanguage,
    recentTurnSummary: string
  ): Promise<ProviderPlanOutcome> {
    if (cfg.provider_mode === 'DETERMINISTIC' || cfg.provider_mode === 'DISABLED') {
      return { providerUsed: cfg.provider_mode, fallbackUsed: false, tokensIn: 0, tokensOut: 0 };
    }

    if (!cfg.allow_external_data_sharing) {
      return {
        providerUsed: 'DETERMINISTIC',
        fallbackUsed: true,
        fallbackReason: 'External AI provider data-sharing is disabled in tenant AI settings; executed using deterministic engine.',
        tokensIn: 0,
        tokensOut: 0
      };
    }

    if (cfg.provider_mode === 'GEMINI') {
      if (!this.isGeminiConfigured()) {
        return {
          providerUsed: 'DETERMINISTIC',
          fallbackUsed: true,
          fallbackReason: 'GEMINI_API_KEY is not configured on the server; fell back safely to deterministic BI engine.',
          tokensIn: 0,
          tokensOut: 0
        };
      }
      return this.callGeminiToolPlanner(cfg, redactedQuestion, language, recentTurnSummary);
    }

    if (cfg.provider_mode === 'OPENAI_COMPATIBLE') {
      if (!this.isOpenAiCompatibleConfigured()) {
        return {
          providerUsed: 'DETERMINISTIC',
          fallbackUsed: true,
          fallbackReason:
            'OPENAI_COMPATIBLE_API_KEY / OPENAI_COMPATIBLE_BASE_URL not configured on server; fell back safely to deterministic BI engine.',
          tokensIn: 0,
          tokensOut: 0
        };
      }
      return this.callOpenAiToolPlanner(cfg, redactedQuestion, language, recentTurnSummary);
    }

    return { providerUsed: 'DETERMINISTIC', fallbackUsed: false, tokensIn: 0, tokensOut: 0 };
  }

  async synthesizeAnswerWithExternalProvider(
    cfg: TenantAiConfigRecord,
    redactedQuestion: string,
    language: VyaparAiLanguage,
    toolName: BiToolName,
    sanitizedPayloadForModel: Record<string, unknown>
  ): Promise<ProviderSynthesisOutcome> {
    if (!cfg.allow_external_data_sharing) {
      return { text: null, tokensIn: 0, tokensOut: 0 };
    }
    const prompt = [
      `User question: "${sanitizeBusinessTextForPrompt(redactedQuestion, 300)}"`,
      `Authoritative tool "${toolName}" returned (all metrics exact, pre-computed by backend):`,
      JSON.stringify(sanitizedPayloadForModel),
      'Summarize the answer accurately without changing any numbers or currencies.'
    ].join('\n');

    if (cfg.provider_mode === 'GEMINI' && this.isGeminiConfigured()) {
      const model = cfg.provider_model || this.env.GEMINI_MODEL;
      const url = `${this.env.GEMINI_API_BASE_URL.replace(/\/+$/, '')}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(this.env.GEMINI_API_KEY!)}`;
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(this.env.AI_PROVIDER_TIMEOUT_MS),
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: this.buildSystemInstruction(language) }] },
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.1, maxOutputTokens: 450 }
          })
        });
        if (!res.ok) return { text: null, tokensIn: 0, tokensOut: 0, error: `Gemini HTTP ${res.status}` };
        const json = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
        };
        const text = json.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('').trim() || null;
        return {
          text,
          tokensIn: json.usageMetadata?.promptTokenCount ?? 0,
          tokensOut: json.usageMetadata?.candidatesTokenCount ?? 0
        };
      } catch (err) {
        return { text: null, tokensIn: 0, tokensOut: 0, error: err instanceof Error ? err.message : 'Gemini timeout/network error' };
      }
    }

    if (cfg.provider_mode === 'OPENAI_COMPATIBLE' && this.isOpenAiCompatibleConfigured()) {
      const model = cfg.provider_model || this.env.OPENAI_COMPATIBLE_MODEL;
      const base = this.env.OPENAI_COMPATIBLE_BASE_URL!.replace(/\/+$/, '');
      try {
        const res = await fetch(`${base}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.env.OPENAI_COMPATIBLE_API_KEY!}`
          },
          signal: AbortSignal.timeout(this.env.AI_PROVIDER_TIMEOUT_MS),
          body: JSON.stringify({
            model,
            temperature: 0.1,
            max_tokens: 450,
            messages: [
              { role: 'system', content: this.buildSystemInstruction(language) },
              { role: 'user', content: prompt }
            ]
          })
        });
        if (!res.ok) return { text: null, tokensIn: 0, tokensOut: 0, error: `OpenAI-compatible HTTP ${res.status}` };
        const json = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        return {
          text: json.choices?.[0]?.message?.content?.trim() || null,
          tokensIn: json.usage?.prompt_tokens ?? 0,
          tokensOut: json.usage?.completion_tokens ?? 0
        };
      } catch (err) {
        return { text: null, tokensIn: 0, tokensOut: 0, error: err instanceof Error ? err.message : 'Provider timeout/network error' };
      }
    }

    return { text: null, tokensIn: 0, tokensOut: 0 };
  }

  private async callGeminiToolPlanner(
    cfg: TenantAiConfigRecord,
    redactedQuestion: string,
    language: VyaparAiLanguage,
    recentTurnSummary: string
  ): Promise<ProviderPlanOutcome> {
    const model = cfg.provider_model || this.env.GEMINI_MODEL;
    const url = `${this.env.GEMINI_API_BASE_URL.replace(/\/+$/, '')}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(this.env.GEMINI_API_KEY!)}`;
    const functionDeclarations = BI_TOOL_NAMES.map((name) => ({
      name,
      description: BI_TOOL_SPECS[name].description,
      parameters: BI_TOOL_SPECS[name].parametersJsonSchema
    }));

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(this.env.AI_PROVIDER_TIMEOUT_MS),
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: this.buildSystemInstruction(language) }] },
          contents: [
            {
              role: 'user',
              parts: [{ text: `${recentTurnSummary ? `Prior context: ${recentTurnSummary}\n` : ''}Question: ${redactedQuestion}` }]
            }
          ],
          tools: [{ functionDeclarations }],
          generationConfig: { temperature: 0 }
        })
      });
      if (!res.ok) {
        return {
          providerUsed: 'DETERMINISTIC',
          fallbackUsed: true,
          fallbackReason: `Gemini returned HTTP ${res.status}; fell back safely to deterministic BI engine.`,
          tokensIn: 0,
          tokensOut: 0
        };
      }
      const json = (await res.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ functionCall?: { name: string; args?: Record<string, unknown> }; text?: string }> };
        }>;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      };
      const parts = json.candidates?.[0]?.content?.parts ?? [];
      const fc = parts.find((p) => p.functionCall)?.functionCall;
      const tokensIn = json.usageMetadata?.promptTokenCount ?? 0;
      const tokensOut = json.usageMetadata?.candidatesTokenCount ?? 0;

      if (fc && BI_TOOL_NAMES.includes(fc.name as BiToolName)) {
        return {
          providerUsed: 'GEMINI',
          fallbackUsed: false,
          proposal: { toolName: fc.name as BiToolName, args: fc.args ?? {} },
          tokensIn,
          tokensOut
        };
      }
      return {
        providerUsed: 'GEMINI',
        fallbackUsed: false,
        directAnswer: parts.map((p) => p.text ?? '').join('').trim() || undefined,
        tokensIn,
        tokensOut
      };
    } catch (err) {
      return {
        providerUsed: 'DETERMINISTIC',
        fallbackUsed: true,
        fallbackReason: `Gemini request failed (${err instanceof Error ? err.message : 'network error'}); fell back safely to deterministic BI engine.`,
        tokensIn: 0,
        tokensOut: 0
      };
    }
  }

  private async callOpenAiToolPlanner(
    cfg: TenantAiConfigRecord,
    redactedQuestion: string,
    language: VyaparAiLanguage,
    recentTurnSummary: string
  ): Promise<ProviderPlanOutcome> {
    const model = cfg.provider_model || this.env.OPENAI_COMPATIBLE_MODEL;
    const base = this.env.OPENAI_COMPATIBLE_BASE_URL!.replace(/\/+$/, '');
    const tools = BI_TOOL_NAMES.map((name) => ({
      type: 'function',
      function: {
        name,
        description: BI_TOOL_SPECS[name].description,
        parameters: BI_TOOL_SPECS[name].parametersJsonSchema
      }
    }));

    try {
      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.env.OPENAI_COMPATIBLE_API_KEY!}`
        },
        signal: AbortSignal.timeout(this.env.AI_PROVIDER_TIMEOUT_MS),
        body: JSON.stringify({
          model,
          temperature: 0,
          tools,
          tool_choice: 'auto',
          messages: [
            { role: 'system', content: this.buildSystemInstruction(language) },
            {
              role: 'user',
              content: `${recentTurnSummary ? `Prior context: ${recentTurnSummary}\n` : ''}Question: ${redactedQuestion}`
            }
          ]
        })
      });
      if (!res.ok) {
        return {
          providerUsed: 'DETERMINISTIC',
          fallbackUsed: true,
          fallbackReason: `OpenAI-compatible provider returned HTTP ${res.status}; fell back safely to deterministic BI engine.`,
          tokensIn: 0,
          tokensOut: 0
        };
      }
      const json = (await res.json()) as {
        choices?: Array<{
          message?: {
            content?: string | null;
            tool_calls?: Array<{ function?: { name?: string; arguments?: string } }>;
          };
        }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const msg = json.choices?.[0]?.message;
      const call = msg?.tool_calls?.[0]?.function;
      const tokensIn = json.usage?.prompt_tokens ?? 0;
      const tokensOut = json.usage?.completion_tokens ?? 0;
      if (call?.name && BI_TOOL_NAMES.includes(call.name as BiToolName)) {
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = call.arguments ? (JSON.parse(call.arguments) as Record<string, unknown>) : {};
        } catch {
          parsedArgs = {};
        }
        return {
          providerUsed: 'OPENAI_COMPATIBLE',
          fallbackUsed: false,
          proposal: { toolName: call.name as BiToolName, args: parsedArgs },
          tokensIn,
          tokensOut
        };
      }
      return {
        providerUsed: 'OPENAI_COMPATIBLE',
        fallbackUsed: false,
        directAnswer: msg?.content?.trim() || undefined,
        tokensIn,
        tokensOut
      };
    } catch (err) {
      return {
        providerUsed: 'DETERMINISTIC',
        fallbackUsed: true,
        fallbackReason: `OpenAI-compatible request failed (${err instanceof Error ? err.message : 'network error'}); fell back safely to deterministic BI engine.`,
        tokensIn: 0,
        tokensOut: 0
      };
    }
  }

  async enforceAndReserveQuota(client: PoolClient, ctx: VerifiedTenantContext): Promise<TenantAiConfigRecord> {
    // Cleanup expired active request locks (>60s) and check concurrent limit inside tenant transaction
    await client.query(`DELETE FROM sv_data.ai_active_request WHERE tenant_id = $1 AND expires_at < now()`, [
      ctx.tenantId
    ]);
    const aiCfgRes = await client.query<TenantAiConfigRecord>(
      `SELECT tenant_id, ai_enabled, provider_mode, monthly_request_quota, requests_this_month,
              daily_rate_limit, retention_days, estimated_cost_usd::text, provider_model,
              allow_external_data_sharing, concurrent_limit,
              input_cost_per_1k_usd::text, output_cost_per_1k_usd::text
       FROM sv_control.ai_tenant_config
       WHERE tenant_id = $1`,
      [ctx.tenantId]
    );
    const cfg: TenantAiConfigRecord = aiCfgRes.rows[0] ?? {
      tenant_id: ctx.tenantId,
      ai_enabled: true,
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

    if (aiCfgRes.rows[0]) {
      const inflightRes = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM sv_data.ai_active_request WHERE tenant_id = $1`,
        [ctx.tenantId]
      );
      if ((inflightRes.rows[0]?.cnt ?? 0) >= cfg.concurrent_limit) {
        throw new Error('CONCURRENT_LIMIT_REACHED');
      }
    }
    return cfg;
  }
}
