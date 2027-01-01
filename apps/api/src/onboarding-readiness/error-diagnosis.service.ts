import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type {
  VyaparAiDiagnosisFindingDto,
  VyaparAiDiagnosisResultDto,
  VyaparAiLanguage,
  VyaparAiPageContextDto
} from '@sv/shared-types';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';

@Injectable()
export class ErrorDiagnosisService {
  async diagnose(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    input: {
      symptom: string;
      errorCode?: string | null;
      organizationId?: string | null;
      branchId?: string | null;
      warehouseId?: string | null;
      pageContext?: VyaparAiPageContextDto | null;
      language?: VyaparAiLanguage;
    }
  ): Promise<VyaparAiDiagnosisResultDto> {
    const symptomText = `${input.symptom} ${input.errorCode ?? ''} ${(input.pageContext?.validationErrors ?? []).join(' ')}`.toLowerCase();
    const verifiedCauses: VyaparAiDiagnosisFindingDto[] = [];
    const possibleCauses: VyaparAiDiagnosisFindingDto[] = [];

    const orgId = input.organizationId ?? ctx.allowedOrganizations[0] ?? null;
    const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';

    // 1. Check Organization & Financial Year health
    const [fyRes, overlapRes, closedPeriodRes] = await Promise.all([
      client.query<{ cnt: number; active_codes: string[] }>(
        `SELECT count(*)::int AS cnt,
                coalesce(array_agg(code ORDER BY starts_on DESC) FILTER (WHERE status = 'OPEN'), '{}'::text[]) AS active_codes
         FROM sv_data.financial_year
         WHERE tenant_id = $1
           AND ($2::uuid IS NULL OR organization_id = $2)`,
        [ctx.tenantId, orgId]
      ),
      client.query<{ a_code: string; b_code: string }>(
        `SELECT a.code AS a_code, b.code AS b_code
         FROM sv_data.financial_year a
         JOIN sv_data.financial_year b
           ON a.tenant_id = b.tenant_id AND a.organization_id = b.organization_id AND a.id < b.id
         WHERE a.tenant_id = $1
           AND ($2::uuid IS NULL OR a.organization_id = $2)
           AND daterange(a.starts_on, a.ends_on, '[]') && daterange(b.starts_on, b.ends_on, '[]')
         LIMIT 3`,
        [ctx.tenantId, orgId]
      ),
      client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt
         FROM sv_data.accounting_period ap
         JOIN sv_data.financial_year fy ON fy.tenant_id = ap.tenant_id AND fy.id = ap.financial_year_id
         WHERE ap.tenant_id = $1 AND ap.status <> 'OPEN'
           AND ($2::uuid IS NULL OR fy.organization_id = $2)`,
        [ctx.tenantId, orgId]
      )
    ]);

    if ((fyRes.rows[0]?.cnt ?? 0) === 0 || (fyRes.rows[0]?.active_codes?.length ?? 0) === 0) {
      verifiedCauses.push({
        code: 'FINANCIAL_YEAR_MISSING',
        severity: 'ERROR',
        certainty: 'VERIFIED',
        title: 'No active Financial Year found for selected organization',
        explanation:
          'Invoices, stock postings, and accounting vouchers require at least one active Financial Year covering the posting date.',
        resolutionSteps: [
          'Open Setup -> Company & Structure and create an active Financial Year (e.g., 2026-04-01 to 2027-03-31).',
          'Run Operational Bootstrap or initialize Accounting Books.'
        ],
        setupRoute: 'setup-company',
        suggestedActionPrompt: 'Create financial year FY26-27 from 2026-04-01 to 2027-03-31'
      });
    }

    if (overlapRes.rows.length > 0) {
      const pair = overlapRes.rows[0]!;
      verifiedCauses.push({
        code: 'FINANCIAL_YEAR_OVERLAP',
        severity: 'ERROR',
        certainty: 'VERIFIED',
        title: `Overlapping Financial Years detected (${pair.a_code} & ${pair.b_code})`,
        explanation: 'Two financial years overlap on calendar dates, which breaks deterministic period lookup.',
        resolutionSteps: ['Adjust date boundaries cleanly in Setup -> Company & Structure so each FY range is disjoint.'],
        setupRoute: 'setup-company'
      });
    }

    if ((closedPeriodRes.rows[0]?.cnt ?? 0) > 0 && /period|closed|locked|post|date|accounting/i.test(symptomText)) {
      verifiedCauses.push({
        code: 'CLOSED_ACCOUNTING_PERIOD',
        severity: 'ERROR',
        certainty: 'VERIFIED',
        title: 'Closed or locked Accounting Period present',
        explanation: 'Posting transactions into a CLOSED or SOFT_LOCKED accounting period is blocked to preserve financial integrity.',
        resolutionSteps: ['Check Accounting -> Periods, use an OPEN posting date, or request authorized Period Reopen with reason & MFA.'],
        setupRoute: 'accounting-periods'
      });
    }

    // 2. Check Branch & Warehouse assignment for operator
    if (!isAdmin && (ctx.allowedBranches.length === 0 || ctx.allowedWarehouses.length === 0)) {
      verifiedCauses.push({
        code: 'MISSING_BRANCH_OR_WAREHOUSE_SCOPE',
        severity: 'ERROR',
        certainty: 'VERIFIED',
        title: 'User lacks Branch or Warehouse assignment',
        explanation: `Non-admin role "${ctx.role}" requires explicit branch/warehouse assignments (allowedBranches=${ctx.allowedBranches.length}, allowedWarehouses=${ctx.allowedWarehouses.length}).`,
        resolutionSteps: ['Ask a Tenant Admin to assign Branch and Warehouse access under Setup -> Users.'],
        setupRoute: 'setup-users'
      });
    }

    // 3. Warehouse & Tax configuration checks
    const [whCount, taxCount, pendingApprovals, recentFailedImports] = await Promise.all([
      client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM sv_data.warehouse WHERE tenant_id = $1 AND active = true`,
        [ctx.tenantId]
      ),
      client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM sv_data.tax_rate WHERE tenant_id = $1 AND active = true`,
        [ctx.tenantId]
      ),
      client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM sv_data.approval_request WHERE tenant_id = $1 AND status = 'PENDING'`,
        [ctx.tenantId]
      ),
      client.query<{ entity_type: string; error_count: number }>(
        `SELECT entity_type, error_count FROM sv_data.import_job
         WHERE tenant_id = $1 AND (status = 'FAILED' OR error_count > 0)
         ORDER BY created_at DESC LIMIT 3`,
        [ctx.tenantId]
      )
    ]);

    if ((whCount.rows[0]?.cnt ?? 0) === 0) {
      verifiedCauses.push({
        code: 'NO_ACTIVE_WAREHOUSE',
        severity: 'ERROR',
        certainty: 'VERIFIED',
        title: 'No active Warehouse configured',
        explanation: 'Stock opening, purchase GRNs, sales deliveries, and inventory transfers require an active Warehouse.',
        resolutionSteps: ['Create a Warehouse under Setup -> Company & Structure or ask Vyapar AI to preview creating a Warehouse.'],
        setupRoute: 'warehouse-management'
      });
    }

    if ((taxCount.rows[0]?.cnt ?? 0) === 0 && /tax|gst|invoice|product|import/i.test(symptomText)) {
      verifiedCauses.push({
        code: 'MISSING_TAX_CONFIGURATION',
        severity: 'WARNING',
        certainty: 'VERIFIED',
        title: 'No active GST/Tax Rates configured',
        explanation: 'Products or GST invoices referencing tax codes fail until matching active Tax Rates exist.',
        resolutionSteps: ['Run Operational Bootstrap or configure GST_0, GST_5, GST_12, GST_18 in Master Data -> Tax Rates.'],
        setupRoute: 'tax'
      });
    }

    if ((pendingApprovals.rows[0]?.cnt ?? 0) > 0 && /approv|pending|post|status|order|voucher/i.test(symptomText)) {
      verifiedCauses.push({
        code: 'PENDING_APPROVAL_REQUIRED',
        severity: 'INFO',
        certainty: 'VERIFIED',
        title: `${pendingApprovals.rows[0]!.cnt} record(s) awaiting maker-checker approval`,
        explanation: 'Workflow/approval rules hold draft orders or vouchers in PENDING_APPROVAL until an authorized approver approves them.',
        resolutionSteps: ['Open the document or Setup -> Approvals and have an authorized approver approve it.'],
        setupRoute: 'setup-approvals'
      });
    }

    if (recentFailedImports.rows.length > 0 && /import|csv|xlsx|upload|row|fail/i.test(symptomText)) {
      const latest = recentFailedImports.rows[0]!;
      verifiedCauses.push({
        code: 'RECENT_IMPORT_VALIDATION_ERRORS',
        severity: 'WARNING',
        certainty: 'VERIFIED',
        title: `Recent ${latest.entity_type} import had ${latest.error_count} rejected row(s)`,
        explanation: 'Missing referenced master codes (Unit, Category, Brand, Tax Rate) or duplicate keys rejected rows during validation.',
        resolutionSteps: [
          'Open Smart Import History and download the Rejected Rows CSV.',
          'Create missing Units/Categories/Tax Rates first, then re-run Validate before Commit.'
        ],
        setupRoute: 'setup-onboarding'
      });
    }

    // 4. Symptom-driven specific checks (inventory shortage, duplicate code, credit limit, MFA/permission)
    if (/insufficient|stock|qty|quantity|inventory|shortage|कम स्टॉक/i.test(symptomText)) {
      const zeroOrNegative = (
        await client.query<{ code: string; name: string; sellable: string; reserved: string }>(
          `SELECT p.product_code AS code, p.name,
                  coalesce(sum(ib.sellable_qty), 0)::text AS sellable,
                  coalesce(sum(ib.reserved_qty), 0)::text AS reserved
           FROM sv_data.product p
           LEFT JOIN sv_data.inventory_balance ib ON ib.tenant_id = p.tenant_id AND ib.product_id = p.id
             AND ($2::uuid IS NULL OR ib.warehouse_id = $2)
           WHERE p.tenant_id = $1 AND p.archived = false AND p.product_type = 'GOODS'
           GROUP BY p.id, p.product_code, p.name
           HAVING coalesce(sum(ib.sellable_qty), 0) <= coalesce(sum(ib.reserved_qty), 0)
           LIMIT 3`,
          [ctx.tenantId, input.warehouseId ?? null]
        )
      ).rows;
      if (zeroOrNegative.length > 0) {
        verifiedCauses.push({
          code: 'INSUFFICIENT_SELLABLE_STOCK',
          severity: 'WARNING',
          certainty: 'VERIFIED',
          title: `Zero/fully-reserved available stock for ${zeroOrNegative.map((r) => r.code).join(', ')}`,
          explanation: 'Available stock equals sellable_qty minus reserved_qty in the selected warehouse.',
          resolutionSteps: [
            'Verify whether stock exists in another warehouse (create a Stock Transfer) or post a GRN / Opening Stock.',
            'Release stale unfulfilled Sales Reservations if stock is blocked.'
          ],
          setupRoute: 'stock-overview'
        });
      } else {
        possibleCauses.push({
          code: 'WAREHOUSE_STOCK_MISMATCH',
          severity: 'INFO',
          certainty: 'POSSIBLE',
          title: 'Stock may be held in another warehouse or reserved on an open order',
          explanation: 'Verify the selected warehouse on the invoice/delivery matches where Opening Stock or GRN was posted.',
          resolutionSteps: ['Check Stock Overview by warehouse before creating transfers or receipts.'],
          setupRoute: 'stock-overview'
        });
      }
    }

    if (/403|permission|forbidden|unauthorized|denied|mfa|aal2/i.test(symptomText)) {
      if (ctx.effectiveMfaRequired && !isAdmin) {
        possibleCauses.push({
          code: 'MFA_OR_RBAC_GATE',
          severity: 'WARNING',
          certainty: 'POSSIBLE',
          title: 'Operation may require explicit RBAC grant or AAL2 TOTP MFA verification',
          explanation: `Current tenant policy (${ctx.tenantMfaPolicy}) and role "${ctx.role}" enforce strict server-side permission and MFA checks.`,
          resolutionSteps: [
            'Verify Effective Access in Setup -> Security / Users.',
            'If tenant MFA policy is REQUIRED or OPTIONAL+enrolled, verify 6-digit TOTP (aal2) before sensitive mutations.'
          ],
          setupRoute: 'setup-security'
        });
      } else {
        possibleCauses.push({
          code: 'MISSING_ROLE_PERMISSION_GRANT',
          severity: 'WARNING',
          certainty: 'POSSIBLE',
          title: `User role "${ctx.role}" may lack a specific module action permission`,
          explanation: 'Smart Vyapar RDMS denies access by default unless the exact canonical permission code is granted in the active profile/permission set.',
          resolutionSteps: ['Inspect Setup -> Effective Access and assign the required canonical permission set.'],
          setupRoute: 'setup-users'
        });
      }
    }

    if (/duplicate|already exists|product_code|conflict/i.test(symptomText)) {
      possibleCauses.push({
        code: 'DUPLICATE_MASTER_CODE',
        severity: 'WARNING',
        certainty: 'POSSIBLE',
        title: 'Duplicate normalized code in active or archived master records',
        explanation: 'Product, customer, supplier, and tax codes are unique per tenant (case-insensitive trimmed).',
        resolutionSteps: [
          'Search existing active/archived records before creating a new code.',
          'In Smart Import, select UPDATE_EXISTING or SKIP_EXISTING when refreshing existing codes.'
        ],
        setupRoute: 'products'
      });
    }

    if (/credit limit|exceeded/i.test(symptomText)) {
      possibleCauses.push({
        code: 'CUSTOMER_CREDIT_LIMIT_EXCEEDED',
        severity: 'WARNING',
        certainty: 'POSSIBLE',
        title: 'Customer open receivables exceed configured Credit Limit',
        explanation: 'Order/Invoice posting enforces customer credit_limit plus existing unpaid balances unless an authorized credit override is granted.',
        resolutionSteps: ['Record/allocate Customer Receipts or request authorized Sales Credit Override.'],
        setupRoute: 'customers'
      });
    }

    const total = verifiedCauses.length + possibleCauses.length;
    const issueSummary =
      total === 0
        ? 'No verified blocking configuration errors detected in the inspected scope.'
        : `Diagnosed ${verifiedCauses.length} verified root cause(s) and ${possibleCauses.length} possible cause(s).`;

    return { issueSummary, verifiedCauses, possibleCauses };
  }
}
