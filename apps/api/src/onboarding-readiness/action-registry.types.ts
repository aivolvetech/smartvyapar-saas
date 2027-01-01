import type { PoolClient } from 'pg';
import type { z } from 'zod';
import type {
  VyaparAiActionCategory,
  VyaparAiActionPreviewDto,
  VyaparAiActionRiskLevel,
  VyaparAiLanguage,
  VyaparAiRecordReference
} from '@sv/shared-types';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';

export interface ActionRuntimeContext {
  client: PoolClient;
  ctx: VerifiedTenantContext;
  actorAal?: 'aal1' | 'aal2';
  language: VyaparAiLanguage;
  organizationId: string | null;
  branchId: string | null;
  warehouseId: string | null;
  idempotencyKey: string;
}

export interface ActionValidationResult<T = Record<string, unknown>> {
  valid: boolean;
  normalizedInput?: T;
  clarificationPrompt?: string;
  clarificationOptions?: string[];
  missingFields?: string[];
  validationErrors?: string[];
}

export interface ActionExecutionResult {
  recordReferences: VyaparAiRecordReference[];
  data: Record<string, unknown>;
  message: string;
}

export interface BusinessActionDefinition<T = Record<string, unknown>> {
  actionId: string;
  version: string;
  category: VyaparAiActionCategory;
  title: string;
  description: string;
  supportedIntents: string[];
  inputSchema: z.ZodType<T>;
  requiredFields: string[];
  requiredPermissions: string[];
  requiredFeature: string | null;
  requiredModule: string | null;
  riskLevel: VyaparAiActionRiskLevel;
  requiresConfirmation: boolean;
  requiresMfa: boolean;
  supportsApprovalWorkflow: boolean;
  supportsReversal: boolean;
  reversalActionId: string | null;
  compensationActionId?: string | null;
  resolveAndValidate: (
    runtime: ActionRuntimeContext,
    rawInput: Record<string, unknown>
  ) => Promise<ActionValidationResult<T>>;
  buildPreview: (
    runtime: ActionRuntimeContext,
    validatedInput: T
  ) => Promise<VyaparAiActionPreviewDto>;
  execute: (
    runtime: ActionRuntimeContext,
    validatedInput: T
  ) => Promise<ActionExecutionResult>;
}

export interface DeferredCapabilityEntry {
  capability: string;
  category: VyaparAiActionCategory;
  status: 'RESTRICTED' | 'DEFERRED' | 'UNAVAILABLE';
  reason: string;
}

/**
 * Explicit capability boundary list: AI Agent must never fabricate or expose
 * unsupported statutory portals, bank feeds, or unsafe destructive mutations.
 */
export const DEFERRED_OR_UNAVAILABLE_ACTIONS: readonly DeferredCapabilityEntry[] = [
  {
    capability: 'accounting.delete_posted_journal',
    category: 'ACCOUNTING',
    status: 'UNAVAILABLE',
    reason: 'Posted financial ledger entries are immutable by architecture; use accounting.reverse_journal.'
  },
  {
    capability: 'inventory.direct_balance_edit',
    category: 'INVENTORY',
    status: 'UNAVAILABLE',
    reason: 'Inventory balances are ledger projections and cannot be edited directly; use inventory.create_adjustment or inventory.create_transfer.'
  },
  {
    capability: 'sales.nic_einvoice_irn_submit',
    category: 'SALES',
    status: 'DEFERRED',
    reason: 'Live NIC e-Invoice IRN and e-Way Bill statutory portal integration is outside Phase 1.'
  },
  {
    capability: 'accounting.live_bank_feed_sync',
    category: 'ACCOUNTING',
    status: 'DEFERRED',
    reason: 'Automated live bank-feed API synchronization is deferred; CSV statement import is supported.'
  },
  {
    capability: 'platform.admin_operations',
    category: 'ORGANIZATION',
    status: 'RESTRICTED',
    reason: 'Platform control-plane operations are strictly isolated from tenant AI sessions.'
  },
  {
    capability: 'identity.set_user_password',
    category: 'ORGANIZATION',
    status: 'UNAVAILABLE',
    reason: 'User onboarding uses invitation-only activation; AI never generates or sets user passwords.'
  }
];
