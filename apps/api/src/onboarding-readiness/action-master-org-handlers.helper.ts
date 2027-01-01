/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { assertAndConsumeQuota } from '../common/quota.helper.js';

function hashInvitationToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}
import type { MasterDataCatalogService } from '../master-data/master-data-catalog.service.js';
import type { MasterDataPartyService } from '../master-data/master-data-party.service.js';
import type { OnboardingReadinessService } from './onboarding-readiness.service.js';
import {
  resolveActionOrganization,
  resolvePartyRef,
  resolveProductRef,
  resolveUomId
} from './action-entity-resolver.helper.js';
import type { BusinessActionDefinition } from './action-registry.types.js';

export interface MasterOrgHandlerDeps {
  catalog: MasterDataCatalogService;
  party: MasterDataPartyService;
  onboarding: OnboardingReadinessService;
}

const createProductSchema = z.object({
  productCode: z.string().trim().min(1).max(64).optional(),
  name: z.string().trim().min(1).max(200).optional(),
  uom: z.string().trim().min(1).max(40).optional(),
  baseUomId: z.string().uuid().optional(),
  sellingPrice: z.string().trim().optional(),
  purchasePrice: z.string().trim().optional(),
  mrp: z.string().trim().optional(),
  gstRatePercent: z.string().trim().optional(),
  hsnCode: z.string().trim().max(20).optional(),
  barcode: z.string().trim().max(80).optional(),
  organizationId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional()
});

const updateProductSchema = z.object({
  productRef: z.string().trim().min(1).max(160).optional(),
  productId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(200).optional(),
  sellingPrice: z.string().trim().optional(),
  purchasePrice: z.string().trim().optional(),
  mrp: z.string().trim().optional(),
  active: z.boolean().optional()
});

const toggleProductStatusSchema = z.object({
  productRef: z.string().trim().min(1).max(160).optional(),
  productId: z.string().uuid().optional(),
  archived: z.boolean()
});

const cloneProductSchema = z.object({
  productRef: z.string().trim().min(1).max(160).optional(),
  sourceProductId: z.string().uuid().optional(),
  newProductCode: z.string().trim().min(1).max(64).optional(),
  newName: z.string().trim().min(1).max(200).optional()
});

const restoreRecordSchema = z.object({
  entityType: z.enum(['PRODUCT', 'CATEGORY', 'BRAND']).default('PRODUCT'),
  recordId: z.string().uuid().optional(),
  recordRef: z.string().trim().min(1).max(160).optional()
});

const createCustomerSchema = z.object({
  customerCode: z.string().trim().min(1).max(64).optional(),
  name: z.string().trim().min(1).max(200).optional(),
  customerType: z.enum(['RETAILER', 'WHOLESALER', 'DISTRIBUTOR', 'DIRECT']).default('RETAILER'),
  phone: z.string().trim().max(30).optional(),
  email: z.string().trim().email().optional(),
  gstin: z.string().trim().max(20).optional(),
  creditLimit: z.string().trim().optional(),
  creditPeriodDays: z.number().int().min(0).max(365).optional(),
  organizationId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional()
});

const updateCustomerSchema = z.object({
  customerRef: z.string().trim().min(1).max(160).optional(),
  customerId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(200).optional(),
  creditLimit: z.string().trim().optional(),
  creditPeriodDays: z.number().int().min(0).max(365).optional(),
  active: z.boolean().optional()
});

const createSupplierSchema = z.object({
  supplierCode: z.string().trim().min(1).max(64).optional(),
  name: z.string().trim().min(1).max(200).optional(),
  phone: z.string().trim().max(30).optional(),
  email: z.string().trim().email().optional(),
  gstin: z.string().trim().max(20).optional(),
  paymentTermsDays: z.number().int().min(0).max(365).optional(),
  organizationId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional()
});

const updateSupplierSchema = z.object({
  supplierRef: z.string().trim().min(1).max(160).optional(),
  supplierId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(200).optional(),
  paymentTermsDays: z.number().int().min(0).max(365).optional(),
  active: z.boolean().optional()
});

const createCategorySchema = z.object({
  code: z.string().trim().min(1).max(40).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(500).optional()
});

const createBrandSchema = z.object({
  code: z.string().trim().min(1).max(40).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(500).optional()
});

const createOrgSchema = z.object({
  code: z.string().trim().min(2).max(30).optional(),
  name: z.string().trim().min(2).max(160).optional(),
  legalName: z.string().trim().min(2).max(200).optional(),
  taxId: z.string().trim().max(30).optional()
});

const createBranchSchema = z.object({
  organizationId: z.string().uuid().optional(),
  code: z.string().trim().min(2).max(30).optional(),
  name: z.string().trim().min(2).max(160).optional()
});

const createWarehouseSchema = z.object({
  organizationId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  code: z.string().trim().min(2).max(30).optional(),
  name: z.string().trim().min(2).max(160).optional()
});

const createFinancialYearSchema = z.object({
  organizationId: z.string().uuid().optional(),
  code: z.string().trim().min(2).max(30).optional(),
  startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  endsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  setActive: z.boolean().default(true)
});

const inviteUserSchema = z.object({
  email: z.string().trim().email().optional(),
  recipientName: z.string().trim().min(1).max(160).optional(),
  role: z.enum(['ADMIN', 'MANAGER', 'OPERATOR', 'VIEWER']).default('OPERATOR')
});

const csvImportActionSchema = z.object({
  entity: z.enum(['PRODUCT', 'CUSTOMER', 'SUPPLIER']),
  csvText: z.string().trim().min(1).max(500_000),
  mode: z.enum(['VALIDATE', 'COMMIT']).default('COMMIT')
});

function autoCode(prefix: string, name: string): string {
  const clean = name.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 14) || 'ITEM';
  return `${prefix}-${clean}-${Math.floor(100 + Math.random() * 900)}`;
}

function defaultExpiresAt(): string {
  return new Date(Date.now() + 15 * 60_000).toISOString();
}

export function buildMasterOrgActionDefinitions(deps: MasterOrgHandlerDeps): BusinessActionDefinition<any>[] {
  return [
    {
      actionId: 'master_data.create_product',
      version: '1.0.0',
      category: 'MASTER_DATA',
      title: 'Create Product',
      description: 'Create a new product in the master catalog with authoritative UOM and pricing.',
      supportedIntents: ['create product', 'add product', 'new product', 'product banao', 'naya product'],
      inputSchema: createProductSchema,
      requiredFields: ['name'],
      requiredPermissions: ['products.create'],
      requiredFeature: null,
      requiredModule: 'master_data',
      riskLevel: 'LOW',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: true,
      reversalActionId: 'master_data.toggle_product_status',
      async resolveAndValidate(runtime, raw) {
        const parsed = createProductSchema.safeParse(raw);
        if (!parsed.success) {
          return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        }
        const d = parsed.data;
        if (!d.name) {
          return {
            valid: false,
            missingFields: ['name'],
            clarificationPrompt: 'Please provide the product name (and optionally selling price, purchase price, or UOM).'
          };
        }
        const uom = await resolveUomId(runtime.client, runtime.ctx.tenantId, d.baseUomId ?? d.uom);
        if (!uom) {
          return { valid: false, missingFields: ['uom'], clarificationPrompt: 'Could not resolve a valid active Unit of Measure (e.g. PCS, KG, BOX).' };
        }
        const orgId = d.organizationId ?? runtime.organizationId ?? undefined;
        let taxRateId: string | undefined;
        if (d.gstRatePercent) {
          const pct = Number(d.gstRatePercent);
          const tr = (
            await runtime.client.query<{ id: string }>(
              `SELECT id FROM sv_data.tax_rate WHERE tenant_id = $1 AND rate_percent = $2::numeric AND active = true LIMIT 1`,
              [runtime.ctx.tenantId, pct]
            )
          ).rows[0];
          if (tr) taxRateId = tr.id;
        }
        return {
          valid: true,
          normalizedInput: {
            ...d,
            productCode: d.productCode ?? autoCode('PRD', d.name),
            baseUomId: uom.id,
            uomCode: uom.code,
            organizationId: orgId,
            taxRateId
          }
        };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'master_data.create_product',
          actionVersion: '1.0.0',
          category: 'MASTER_DATA',
          riskLevel: 'LOW',
          title: 'Create Product',
          summary: `Create product "${input.name}" (Code: ${input.productCode}, Base UOM: ${input.uomCode}${input.sellingPrice ? `, Selling Price: ${input.sellingPrice}` : ''}).`,
          resolvedRecords: [],
          financialImpact: input.sellingPrice ? { currency: 'INR', totalAmount: String(input.sellingPrice), accountingImpactNote: 'Default selling price; no ledger posting.' } : undefined,
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const created = await deps.catalog.createProduct(runtime.client, runtime.ctx.tenantId, runtime.ctx, {
          productCode: input.productCode,
          name: input.name,
          baseUomId: input.baseUomId,
          taxRateId: input.taxRateId,
          hsnSacCode: input.hsnCode,
          primaryBarcode: input.barcode,
          sellingPrice: input.sellingPrice ?? '0',
          purchasePrice: input.purchasePrice ?? '0',
          mrp: input.mrp ?? input.sellingPrice ?? '0',
          organizationId: input.organizationId,
          branchId: input.branchId
        });
        return {
          recordReferences: [{ entityType: 'product', id: created.id, codeOrNumber: created.product_code, label: created.name }],
          data: { productId: created.id, productCode: created.product_code, name: created.name },
          message: `Product "${created.name}" (${created.product_code}) created successfully.`
        };
      }
    },
    {
      actionId: 'master_data.update_product',
      version: '1.0.0',
      category: 'MASTER_DATA',
      title: 'Update Product',
      description: 'Update product name, prices, or active status.',
      supportedIntents: ['update product', 'change product price', 'edit product', 'product update'],
      inputSchema: updateProductSchema,
      requiredFields: ['productRef'],
      requiredPermissions: ['products.update'],
      requiredFeature: null,
      requiredModule: 'master_data',
      riskLevel: 'LOW',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = updateProductSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const d = parsed.data;
        const ref = d.productId ?? d.productRef;
        if (!ref) {
          return { valid: false, missingFields: ['productRef'], clarificationPrompt: 'Which product should be updated? Specify product name, code, or barcode.' };
        }
        const prod = await resolveProductRef(runtime.client, runtime.ctx.tenantId, ref);
        if (prod.status === 'NOT_FOUND') {
          return { valid: false, missingFields: ['productRef'], clarificationPrompt: `No active product matched "${ref}".` };
        }
        if (prod.status === 'AMBIGUOUS') {
          return { valid: false, missingFields: ['productRef'], clarificationPrompt: `Multiple products matched "${ref}". Please choose one:`, clarificationOptions: prod.options };
        }
        return { valid: true, normalizedInput: { ...d, productId: prod.product.id, currentProduct: prod.product } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'master_data.update_product',
          actionVersion: '1.0.0',
          category: 'MASTER_DATA',
          riskLevel: 'LOW',
          title: 'Update Product',
          summary: `Update product "${input.currentProduct.name}" (${input.currentProduct.product_code}).`,
          resolvedRecords: [{ entityType: 'product', id: input.productId, codeOrNumber: input.currentProduct.product_code, label: input.currentProduct.name }],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: { productId: input.productId, name: input.name, sellingPrice: input.sellingPrice, purchasePrice: input.purchasePrice, mrp: input.mrp, active: input.active }
        };
      },
      async execute(runtime, input) {
        const ver = (
          await runtime.client.query<{ version: number }>(
            `SELECT version FROM sv_data.product WHERE tenant_id = $1 AND id = $2`,
            [runtime.ctx.tenantId, input.productId]
          )
        ).rows[0]?.version ?? 1;
        const updated = await deps.catalog.updateProduct(runtime.client, runtime.ctx.tenantId, runtime.ctx, input.productId, {
          version: ver,
          name: input.name,
          sellingPrice: input.sellingPrice,
          purchasePrice: input.purchasePrice,
          mrp: input.mrp,
          active: input.active
        });
        return {
          recordReferences: [{ entityType: 'product', id: updated.id, codeOrNumber: updated.product_code, label: updated.name }],
          data: { productId: updated.id, productCode: updated.product_code },
          message: `Product "${updated.name}" (${updated.product_code}) updated.`
        };
      }
    },
    {
      actionId: 'master_data.toggle_product_status',
      version: '1.0.0',
      category: 'MASTER_DATA',
      title: 'Archive or Unarchive Product',
      description: 'Safely archive or restore a product without deleting historical records.',
      supportedIntents: ['archive product', 'deactivate product', 'unarchive product'],
      inputSchema: toggleProductStatusSchema,
      requiredFields: ['productRef', 'archived'],
      requiredPermissions: ['products.update'],
      requiredFeature: null,
      requiredModule: 'master_data',
      riskLevel: 'MEDIUM',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: true,
      reversalActionId: 'master_data.toggle_product_status',
      async resolveAndValidate(runtime, raw) {
        const parsed = toggleProductStatusSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const ref = parsed.data.productId ?? parsed.data.productRef;
        if (!ref) return { valid: false, missingFields: ['productRef'], clarificationPrompt: 'Specify the product to archive or unarchive.' };
        const prod = await resolveProductRef(runtime.client, runtime.ctx.tenantId, ref);
        if (prod.status === 'NOT_FOUND') return { valid: false, missingFields: ['productRef'], clarificationPrompt: `No product matched "${ref}".` };
        if (prod.status === 'AMBIGUOUS') return { valid: false, missingFields: ['productRef'], clarificationPrompt: `Multiple products matched "${ref}".`, clarificationOptions: prod.options };
        return { valid: true, normalizedInput: { ...parsed.data, productId: prod.product.id, currentProduct: prod.product } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'master_data.toggle_product_status',
          actionVersion: '1.0.0',
          category: 'MASTER_DATA',
          riskLevel: 'MEDIUM',
          title: input.archived ? 'Archive Product' : 'Restore Product',
          summary: `${input.archived ? 'Archive' : 'Unarchive'} product "${input.currentProduct.name}" (${input.currentProduct.product_code}).`,
          resolvedRecords: [{ entityType: 'product', id: input.productId, codeOrNumber: input.currentProduct.product_code, label: input.currentProduct.name }],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: { productId: input.productId, archived: input.archived }
        };
      },
      async execute(runtime, input) {
        const res = await deps.catalog.setProductArchived(runtime.client, runtime.ctx.tenantId, runtime.ctx, input.productId, input.archived);
        return {
          recordReferences: [{ entityType: 'product', id: res.id, codeOrNumber: res.product_code, label: res.name }],
          data: { productId: res.id, archived: res.archived },
          message: `Product "${res.name}" ${res.archived ? 'archived' : 'restored'}.`
        };
      }
    },
    {
      actionId: 'master_data.clone_product',
      version: '1.0.0',
      category: 'MASTER_DATA',
      title: 'Clone Product',
      description: 'Clone an existing product catalog item with a new unique product code and name.',
      supportedIntents: ['clone product', 'duplicate product', 'copy product'],
      inputSchema: cloneProductSchema,
      requiredFields: ['productRef'],
      requiredPermissions: ['products.create'],
      requiredFeature: null,
      requiredModule: 'master_data',
      riskLevel: 'LOW',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = cloneProductSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const ref = parsed.data.sourceProductId ?? parsed.data.productRef;
        if (!ref) return { valid: false, missingFields: ['productRef'], clarificationPrompt: 'Which product should be cloned?' };
        const prod = await resolveProductRef(runtime.client, runtime.ctx.tenantId, ref);
        if (prod.status === 'NOT_FOUND') return { valid: false, missingFields: ['productRef'], clarificationPrompt: `No product matched "${ref}".` };
        if (prod.status === 'AMBIGUOUS') return { valid: false, missingFields: ['productRef'], clarificationPrompt: `Multiple products matched "${ref}".`, clarificationOptions: prod.options };
        const suffix = randomBytes(2).toString('hex').toUpperCase();
        const newProductCode = parsed.data.newProductCode || `${prod.product.product_code}-COPY-${suffix}`;
        const newName = parsed.data.newName || `${prod.product.name} (Copy ${suffix})`;
        return {
          valid: true,
          normalizedInput: {
            sourceProductId: prod.product.id,
            sourceProduct: prod.product,
            newProductCode,
            newName
          }
        };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'master_data.clone_product',
          actionVersion: '1.0.0',
          category: 'MASTER_DATA',
          riskLevel: 'LOW',
          title: 'Clone Product',
          summary: `Clone "${input.sourceProduct.name}" (${input.sourceProduct.product_code}) into new code ${input.newProductCode}.`,
          resolvedRecords: [{ entityType: 'product', id: input.sourceProductId, codeOrNumber: input.sourceProduct.product_code, label: input.sourceProduct.name }],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: { sourceProductId: input.sourceProductId, newProductCode: input.newProductCode, newName: input.newName }
        };
      },
      async execute(runtime, input) {
        const cloned = await deps.catalog.cloneProduct(
          runtime.client,
          runtime.ctx.tenantId,
          runtime.ctx,
          input.sourceProductId,
          { newProductCode: input.newProductCode, newName: input.newName }
        );
        return {
          recordReferences: [{ entityType: 'product', id: cloned.id, codeOrNumber: cloned.product_code, label: cloned.name }],
          data: { productId: cloned.id, productCode: cloned.product_code },
          message: `Product cloned cleanly as "${cloned.name}" (${cloned.product_code}).`
        };
      }
    },
    {
      actionId: 'master_data.restore_record',
      version: '1.0.0',
      category: 'MASTER_DATA',
      title: 'Restore Archived Master Record',
      description: 'Safely unarchive an archived Product, Category, or Brand without bypassing duplicate checks.',
      supportedIntents: ['restore product', 'unarchive category', 'restore brand'],
      inputSchema: restoreRecordSchema,
      requiredFields: ['entityType', 'recordId'],
      requiredPermissions: ['products.update'],
      requiredFeature: null,
      requiredModule: 'master_data',
      riskLevel: 'MEDIUM',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = restoreRecordSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const { entityType, recordId, recordRef } = parsed.data;
        if (entityType === 'PRODUCT' && !recordId && recordRef) {
          const r = (
            await runtime.client.query<{ id: string; code: string; name: string }>(
              `SELECT id, product_code AS code, name FROM sv_data.product
               WHERE tenant_id = $1 AND archived = true AND (lower(product_code) = lower($2) OR name ILIKE '%' || $2 || '%')
               LIMIT 2`,
              [runtime.ctx.tenantId, recordRef]
            )
          ).rows;
          if (r.length === 1) {
            return { valid: true, normalizedInput: { entityType, recordId: r[0]!.id, label: `${r[0]!.name} (${r[0]!.code})` } };
          }
          return { valid: false, missingFields: ['recordId'], clarificationPrompt: `Archived product "${recordRef}" not uniquely found.` };
        }
        if (!recordId) return { valid: false, missingFields: ['recordId'], clarificationPrompt: 'Provide the archived record ID to restore.' };
        return { valid: true, normalizedInput: { entityType, recordId, label: recordId } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'master_data.restore_record',
          actionVersion: '1.0.0',
          category: 'MASTER_DATA',
          riskLevel: 'MEDIUM',
          title: `Restore Archived ${input.entityType}`,
          summary: `Restore archived ${input.entityType} (${input.label}) to active status.`,
          resolvedRecords: [],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: { entityType: input.entityType, recordId: input.recordId }
        };
      },
      async execute(runtime, input) {
        if (input.entityType === 'CATEGORY') {
          await deps.catalog.setCategoryArchived(runtime.client, runtime.ctx.tenantId, runtime.ctx, input.recordId, false);
        } else if (input.entityType === 'BRAND') {
          await deps.catalog.setBrandArchived(runtime.client, runtime.ctx.tenantId, runtime.ctx, input.recordId, false);
        } else {
          await deps.catalog.setProductArchived(runtime.client, runtime.ctx.tenantId, runtime.ctx, input.recordId, false);
        }
        return {
          recordReferences: [{ entityType: input.entityType.toLowerCase(), id: input.recordId, codeOrNumber: input.recordId.slice(0, 8), label: `Restored ${input.entityType}` }],
          data: { restored: true, entityType: input.entityType, recordId: input.recordId },
          message: `Archived ${input.entityType} restored cleanly.`
        };
      }
    },
    {
      actionId: 'master_data.create_customer',
      version: '1.0.0',
      category: 'MASTER_DATA',
      title: 'Create Customer',
      description: 'Create a customer or retailer/distributor master record.',
      supportedIntents: ['create customer', 'add customer', 'new customer', 'add retailer', 'customer banao'],
      inputSchema: createCustomerSchema,
      requiredFields: ['name'],
      requiredPermissions: ['customers.create'],
      requiredFeature: null,
      requiredModule: 'master_data',
      riskLevel: 'LOW',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = createCustomerSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const d = parsed.data;
        if (!d.name) return { valid: false, missingFields: ['name'], clarificationPrompt: 'Please provide the customer name.' };
        return {
          valid: true,
          normalizedInput: {
            ...d,
            customerCode: d.customerCode ?? autoCode('CUST', d.name),
            organizationId: d.organizationId ?? runtime.organizationId ?? undefined,
            branchId: d.branchId ?? runtime.branchId ?? undefined
          }
        };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'master_data.create_customer',
          actionVersion: '1.0.0',
          category: 'MASTER_DATA',
          riskLevel: 'LOW',
          title: 'Create Customer',
          summary: `Create ${input.customerType.toLowerCase()} customer "${input.name}" (Code: ${input.customerCode}).`,
          resolvedRecords: [],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const created = await deps.party.createCustomer(runtime.client, runtime.ctx.tenantId, runtime.ctx, {
          customerCode: input.customerCode,
          name: input.name,
          customerType: input.customerType,
          mobile: input.phone,
          email: input.email,
          gstin: input.gstin,
          creditLimit: input.creditLimit ?? '0',
          creditPeriodDays: input.creditPeriodDays ?? 0,
          organizationId: input.organizationId,
          branchId: input.branchId
        });
        return {
          recordReferences: [{ entityType: 'customer', id: created.id, codeOrNumber: created.customer_code, label: created.name }],
          data: { customerId: created.id, customerCode: created.customer_code, name: created.name },
          message: `Customer "${created.name}" (${created.customer_code}) created successfully.`
        };
      }
    },
    {
      actionId: 'master_data.update_customer',
      version: '1.0.0',
      category: 'MASTER_DATA',
      title: 'Update Customer',
      description: 'Update customer details or credit limit.',
      supportedIntents: ['update customer', 'edit customer', 'change credit limit'],
      inputSchema: updateCustomerSchema,
      requiredFields: ['customerRef'],
      requiredPermissions: ['customers.update'],
      requiredFeature: null,
      requiredModule: 'master_data',
      riskLevel: 'LOW',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = updateCustomerSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const ref = parsed.data.customerId ?? parsed.data.customerRef;
        if (!ref) return { valid: false, missingFields: ['customerRef'], clarificationPrompt: 'Which customer should be updated?' };
        const party = await resolvePartyRef(runtime.client, runtime.ctx.tenantId, 'CUSTOMER', ref);
        if (party.status === 'NOT_FOUND') return { valid: false, missingFields: ['customerRef'], clarificationPrompt: `Customer "${ref}" was not found.` };
        if (party.status === 'AMBIGUOUS') return { valid: false, missingFields: ['customerRef'], clarificationPrompt: `Multiple customers matched "${ref}".`, clarificationOptions: party.options };
        return { valid: true, normalizedInput: { ...parsed.data, customerId: party.party.id, currentCustomer: party.party } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'master_data.update_customer',
          actionVersion: '1.0.0',
          category: 'MASTER_DATA',
          riskLevel: 'LOW',
          title: 'Update Customer',
          summary: `Update customer "${input.currentCustomer.name}" (${input.currentCustomer.code}).`,
          resolvedRecords: [{ entityType: 'customer', id: input.customerId, codeOrNumber: input.currentCustomer.code, label: input.currentCustomer.name }],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: { customerId: input.customerId, name: input.name, creditLimit: input.creditLimit, creditPeriodDays: input.creditPeriodDays, active: input.active }
        };
      },
      async execute(runtime, input) {
        const ver = (
          await runtime.client.query<{ version: number }>(
            `SELECT version FROM sv_data.customer WHERE tenant_id = $1 AND id = $2`,
            [runtime.ctx.tenantId, input.customerId]
          )
        ).rows[0]?.version ?? 1;
        const updated = await deps.party.updateCustomer(runtime.client, runtime.ctx.tenantId, runtime.ctx, input.customerId, {
          version: ver,
          name: input.name,
          creditLimit: input.creditLimit,
          creditPeriodDays: input.creditPeriodDays,
          active: input.active
        });
        return {
          recordReferences: [{ entityType: 'customer', id: updated.id, codeOrNumber: updated.customer_code, label: updated.name }],
          data: { customerId: updated.id },
          message: `Customer "${updated.name}" updated.`
        };
      }
    },
    {
      actionId: 'master_data.create_supplier',
      version: '1.0.0',
      category: 'MASTER_DATA',
      title: 'Create Supplier',
      description: 'Create a supplier master record.',
      supportedIntents: ['create supplier', 'add supplier', 'new supplier', 'vendor banao'],
      inputSchema: createSupplierSchema,
      requiredFields: ['name'],
      requiredPermissions: ['suppliers.create'],
      requiredFeature: null,
      requiredModule: 'master_data',
      riskLevel: 'LOW',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = createSupplierSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const d = parsed.data;
        if (!d.name) return { valid: false, missingFields: ['name'], clarificationPrompt: 'Please provide the supplier name.' };
        return {
          valid: true,
          normalizedInput: {
            ...d,
            supplierCode: d.supplierCode ?? autoCode('SUP', d.name),
            organizationId: d.organizationId ?? runtime.organizationId ?? undefined,
            branchId: d.branchId ?? runtime.branchId ?? undefined
          }
        };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'master_data.create_supplier',
          actionVersion: '1.0.0',
          category: 'MASTER_DATA',
          riskLevel: 'LOW',
          title: 'Create Supplier',
          summary: `Create supplier "${input.name}" (Code: ${input.supplierCode}).`,
          resolvedRecords: [],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const created = await deps.party.createSupplier(runtime.client, runtime.ctx.tenantId, runtime.ctx, {
          supplierCode: input.supplierCode,
          name: input.name,
          phone: input.phone,
          email: input.email,
          gstin: input.gstin,
          paymentTerms: input.paymentTermsDays !== undefined ? `${input.paymentTermsDays} days` : undefined,
          organizationId: input.organizationId,
          branchId: input.branchId
        });
        return {
          recordReferences: [{ entityType: 'supplier', id: created.id, codeOrNumber: created.supplier_code, label: created.name }],
          data: { supplierId: created.id, supplierCode: created.supplier_code },
          message: `Supplier "${created.name}" (${created.supplier_code}) created.`
        };
      }
    },
    {
      actionId: 'master_data.update_supplier',
      version: '1.0.0',
      category: 'MASTER_DATA',
      title: 'Update Supplier',
      description: 'Update supplier details.',
      supportedIntents: ['update supplier', 'edit supplier'],
      inputSchema: updateSupplierSchema,
      requiredFields: ['supplierRef'],
      requiredPermissions: ['suppliers.update'],
      requiredFeature: null,
      requiredModule: 'master_data',
      riskLevel: 'LOW',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = updateSupplierSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const ref = parsed.data.supplierId ?? parsed.data.supplierRef;
        if (!ref) return { valid: false, missingFields: ['supplierRef'], clarificationPrompt: 'Which supplier should be updated?' };
        const party = await resolvePartyRef(runtime.client, runtime.ctx.tenantId, 'SUPPLIER', ref);
        if (party.status === 'NOT_FOUND') return { valid: false, missingFields: ['supplierRef'], clarificationPrompt: `Supplier "${ref}" was not found.` };
        if (party.status === 'AMBIGUOUS') return { valid: false, missingFields: ['supplierRef'], clarificationPrompt: `Multiple suppliers matched "${ref}".`, clarificationOptions: party.options };
        return { valid: true, normalizedInput: { ...parsed.data, supplierId: party.party.id, currentSupplier: party.party } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'master_data.update_supplier',
          actionVersion: '1.0.0',
          category: 'MASTER_DATA',
          riskLevel: 'LOW',
          title: 'Update Supplier',
          summary: `Update supplier "${input.currentSupplier.name}" (${input.currentSupplier.code}).`,
          resolvedRecords: [{ entityType: 'supplier', id: input.supplierId, codeOrNumber: input.currentSupplier.code, label: input.currentSupplier.name }],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: { supplierId: input.supplierId, name: input.name, paymentTermsDays: input.paymentTermsDays, active: input.active }
        };
      },
      async execute(runtime, input) {
        const ver = (
          await runtime.client.query<{ version: number }>(
            `SELECT version FROM sv_data.supplier WHERE tenant_id = $1 AND id = $2`,
            [runtime.ctx.tenantId, input.supplierId]
          )
        ).rows[0]?.version ?? 1;
        const updated = await deps.party.updateSupplier(runtime.client, runtime.ctx.tenantId, runtime.ctx, input.supplierId, {
          version: ver,
          name: input.name,
          paymentTerms: input.paymentTermsDays !== undefined ? `${input.paymentTermsDays} days` : undefined,
          active: input.active
        });
        return {
          recordReferences: [{ entityType: 'supplier', id: updated.id, codeOrNumber: updated.supplier_code, label: updated.name }],
          data: { supplierId: updated.id },
          message: `Supplier "${updated.name}" updated.`
        };
      }
    },
    {
      actionId: 'master_data.create_category',
      version: '1.0.0',
      category: 'MASTER_DATA',
      title: 'Create Product Category',
      description: 'Create a product category in the master catalog.',
      supportedIntents: ['create category', 'add category', 'new category'],
      inputSchema: createCategorySchema,
      requiredFields: ['name'],
      requiredPermissions: ['master_data.create'],
      requiredFeature: null,
      requiredModule: 'master_data',
      riskLevel: 'LOW',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(_runtime, raw) {
        const parsed = createCategorySchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        if (!parsed.data.name) return { valid: false, missingFields: ['name'], clarificationPrompt: 'Please provide the category name.' };
        return { valid: true, normalizedInput: { ...parsed.data, code: parsed.data.code ?? autoCode('CAT', parsed.data.name) } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'master_data.create_category',
          actionVersion: '1.0.0',
          category: 'MASTER_DATA',
          riskLevel: 'LOW',
          title: 'Create Product Category',
          summary: `Create category "${input.name}" (${input.code}).`,
          resolvedRecords: [],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const created = await deps.catalog.createCategory(runtime.client, runtime.ctx.tenantId, runtime.ctx, {
          code: input.code,
          name: input.name,
          description: input.description
        });
        return {
          recordReferences: [{ entityType: 'product_category', id: created.id, codeOrNumber: created.code, label: created.name }],
          data: { categoryId: created.id },
          message: `Category "${created.name}" created.`
        };
      }
    },
    {
      actionId: 'master_data.create_brand',
      version: '1.0.0',
      category: 'MASTER_DATA',
      title: 'Create Brand',
      description: 'Create a product brand in the master catalog.',
      supportedIntents: ['create brand', 'add brand', 'new brand'],
      inputSchema: createBrandSchema,
      requiredFields: ['name'],
      requiredPermissions: ['master_data.create'],
      requiredFeature: null,
      requiredModule: 'master_data',
      riskLevel: 'LOW',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(_runtime, raw) {
        const parsed = createBrandSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        if (!parsed.data.name) return { valid: false, missingFields: ['name'], clarificationPrompt: 'Please provide the brand name.' };
        return { valid: true, normalizedInput: { ...parsed.data, code: parsed.data.code ?? autoCode('BRD', parsed.data.name) } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'master_data.create_brand',
          actionVersion: '1.0.0',
          category: 'MASTER_DATA',
          riskLevel: 'LOW',
          title: 'Create Brand',
          summary: `Create brand "${input.name}" (${input.code}).`,
          resolvedRecords: [],
          requiredApprovals: [],
          warnings: [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const created = await deps.catalog.createBrand(runtime.client, runtime.ctx.tenantId, runtime.ctx, {
          code: input.code,
          name: input.name,
          description: input.description
        });
        return {
          recordReferences: [{ entityType: 'brand', id: created.id, codeOrNumber: created.code, label: created.name }],
          data: { brandId: created.id },
          message: `Brand "${created.name}" created.`
        };
      }
    },
    {
      actionId: 'organization.create_organization',
      version: '1.0.0',
      category: 'ORGANIZATION',
      title: 'Create Organization',
      description: 'Create an organization unit within tenant quota limits.',
      supportedIntents: ['create organization', 'add company', 'new organization'],
      inputSchema: createOrgSchema,
      requiredFields: ['name'],
      requiredPermissions: ['admin.organization'],
      requiredFeature: null,
      requiredModule: null,
      riskLevel: 'MEDIUM',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(_runtime, raw) {
        const parsed = createOrgSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        if (!parsed.data.name) return { valid: false, missingFields: ['name'], clarificationPrompt: 'Please specify the organization name.' };
        return {
          valid: true,
          normalizedInput: {
            ...parsed.data,
            code: parsed.data.code ?? autoCode('ORG', parsed.data.name),
            legalName: parsed.data.legalName ?? parsed.data.name
          }
        };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'organization.create_organization',
          actionVersion: '1.0.0',
          category: 'ORGANIZATION',
          riskLevel: 'MEDIUM',
          title: 'Create Organization',
          summary: `Create organization "${input.name}" (${input.code}). Consumes 1 organization quota slot.`,
          resolvedRecords: [],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2) verification for organization setup.'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        await assertAndConsumeQuota(runtime.client, runtime.ctx.tenantId, 'organizations', 1);
        const created = (
          await runtime.client.query<{ id: string; code: string; name: string }>(
            `INSERT INTO sv_data.organization (tenant_id, code, name, legal_name, tax_id)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING id, code, name`,
            [runtime.ctx.tenantId, input.code, input.name, input.legalName, input.taxId ?? null]
          )
        ).rows[0]!;
        await runtime.client.query(
          `INSERT INTO sv_data.organization_settings (tenant_id, organization_id) VALUES ($1, $2)`,
          [runtime.ctx.tenantId, created.id]
        );
        return {
          recordReferences: [{ entityType: 'organization', id: created.id, codeOrNumber: created.code, label: created.name }],
          data: { organizationId: created.id, code: created.code },
          message: `Organization "${created.name}" (${created.code}) created.`
        };
      }
    },
    {
      actionId: 'organization.create_branch',
      version: '1.0.0',
      category: 'ORGANIZATION',
      title: 'Create Branch',
      description: 'Create a branch under an active organization within tenant quota limits.',
      supportedIntents: ['create branch', 'add branch', 'new branch', 'branch banao'],
      inputSchema: createBranchSchema,
      requiredFields: ['name'],
      requiredPermissions: ['admin.organization'],
      requiredFeature: null,
      requiredModule: null,
      riskLevel: 'MEDIUM',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = createBranchSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        if (!parsed.data.name) return { valid: false, missingFields: ['name'], clarificationPrompt: 'Please specify the branch name.' };
        const org = await resolveActionOrganization(runtime.client, runtime.ctx, parsed.data.organizationId ?? runtime.organizationId);
        if (!org.ok) return { valid: false, missingFields: ['organizationId'], clarificationPrompt: org.prompt, clarificationOptions: org.options };
        return {
          valid: true,
          normalizedInput: {
            ...parsed.data,
            organizationId: org.id,
            organizationName: org.name,
            code: parsed.data.code ?? autoCode('BR', parsed.data.name)
          }
        };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'organization.create_branch',
          actionVersion: '1.0.0',
          category: 'ORGANIZATION',
          riskLevel: 'MEDIUM',
          title: 'Create Branch',
          summary: `Create branch "${input.name}" (${input.code}) under organization "${input.organizationName}".`,
          resolvedRecords: [{ entityType: 'organization', id: input.organizationId, codeOrNumber: input.organizationId, label: input.organizationName }],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2) verification.'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        await assertAndConsumeQuota(runtime.client, runtime.ctx.tenantId, 'branches', 1);
        const created = (
          await runtime.client.query<{ id: string; code: string; name: string }>(
            `INSERT INTO sv_data.branch (tenant_id, organization_id, code, name)
             VALUES ($1, $2, $3, $4)
             RETURNING id, code, name`,
            [runtime.ctx.tenantId, input.organizationId, input.code, input.name]
          )
        ).rows[0]!;
        return {
          recordReferences: [{ entityType: 'branch', id: created.id, codeOrNumber: created.code, label: created.name }],
          data: { branchId: created.id, organizationId: input.organizationId },
          message: `Branch "${created.name}" (${created.code}) created.`
        };
      }
    },
    {
      actionId: 'organization.create_warehouse',
      version: '1.0.0',
      category: 'ORGANIZATION',
      title: 'Create Warehouse',
      description: 'Create a warehouse under an organization and branch within quota limits.',
      supportedIntents: ['create warehouse', 'add warehouse', 'new warehouse', 'godown banao'],
      inputSchema: createWarehouseSchema,
      requiredFields: ['name'],
      requiredPermissions: ['admin.organization'],
      requiredFeature: null,
      requiredModule: null,
      riskLevel: 'MEDIUM',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = createWarehouseSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        if (!parsed.data.name) return { valid: false, missingFields: ['name'], clarificationPrompt: 'Please specify the warehouse name.' };
        const org = await resolveActionOrganization(runtime.client, runtime.ctx, parsed.data.organizationId ?? runtime.organizationId);
        if (!org.ok) return { valid: false, missingFields: ['organizationId'], clarificationPrompt: org.prompt };
        let branchId = parsed.data.branchId ?? runtime.branchId;
        if (!branchId) {
          const br = (
            await runtime.client.query<{ id: string }>(
              `SELECT id FROM sv_data.branch WHERE tenant_id = $1 AND organization_id = $2 AND active = true ORDER BY created_at ASC LIMIT 2`,
              [runtime.ctx.tenantId, org.id]
            )
          ).rows;
          if (br.length === 1) branchId = br[0]!.id;
        }
        if (!branchId) return { valid: false, missingFields: ['branchId'], clarificationPrompt: 'Please specify which branch this warehouse belongs to.' };
        return {
          valid: true,
          normalizedInput: {
            ...parsed.data,
            organizationId: org.id,
            branchId,
            code: parsed.data.code ?? autoCode('WH', parsed.data.name)
          }
        };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'organization.create_warehouse',
          actionVersion: '1.0.0',
          category: 'ORGANIZATION',
          riskLevel: 'MEDIUM',
          title: 'Create Warehouse',
          summary: `Create warehouse "${input.name}" (${input.code}).`,
          resolvedRecords: [],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2) verification.'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        await assertAndConsumeQuota(runtime.client, runtime.ctx.tenantId, 'warehouses', 1);
        const created = (
          await runtime.client.query<{ id: string; code: string; name: string }>(
            `INSERT INTO sv_data.warehouse (tenant_id, organization_id, branch_id, code, name)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING id, code, name`,
            [runtime.ctx.tenantId, input.organizationId, input.branchId, input.code, input.name]
          )
        ).rows[0]!;
        return {
          recordReferences: [{ entityType: 'warehouse', id: created.id, codeOrNumber: created.code, label: created.name }],
          data: { warehouseId: created.id, branchId: input.branchId },
          message: `Warehouse "${created.name}" (${created.code}) created.`
        };
      }
    },
    {
      actionId: 'organization.create_financial_year',
      version: '1.0.0',
      category: 'ORGANIZATION',
      title: 'Create Financial Year',
      description: 'Create a financial year for an organization.',
      supportedIntents: ['create financial year', 'add financial year', 'new fy'],
      inputSchema: createFinancialYearSchema,
      requiredFields: ['code', 'startsOn', 'endsOn'],
      requiredPermissions: ['admin.organization'],
      requiredFeature: null,
      requiredModule: null,
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(runtime, raw) {
        const parsed = createFinancialYearSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        const d = parsed.data;
        if (!d.code || !d.startsOn || !d.endsOn) {
          return {
            valid: false,
            missingFields: [!d.code ? 'code' : '', !d.startsOn ? 'startsOn' : '', !d.endsOn ? 'endsOn' : ''].filter(Boolean),
            clarificationPrompt: 'Please provide financial year code (e.g. FY26-27), startsOn (YYYY-MM-DD), and endsOn (YYYY-MM-DD).'
          };
        }
        const org = await resolveActionOrganization(runtime.client, runtime.ctx, d.organizationId ?? runtime.organizationId);
        if (!org.ok) return { valid: false, missingFields: ['organizationId'], clarificationPrompt: org.prompt };
        return { valid: true, normalizedInput: { ...d, organizationId: org.id } };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'organization.create_financial_year',
          actionVersion: '1.0.0',
          category: 'ORGANIZATION',
          riskLevel: 'HIGH',
          title: 'Create Financial Year',
          summary: `Create financial year ${input.code} (${input.startsOn} to ${input.endsOn}).`,
          resolvedRecords: [],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['Requires MFA (AAL2) verification.'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const created = (
          await runtime.client.query<{ id: string; code: string }>(
            `INSERT INTO sv_data.financial_year (tenant_id, organization_id, code, starts_on, ends_on, status)
             VALUES ($1, $2, $3, $4::date, $5::date, $6)
             RETURNING id, code`,
            [runtime.ctx.tenantId, input.organizationId, input.code, input.startsOn, input.endsOn, input.setActive === false ? 'CLOSED' : 'OPEN']
          )
        ).rows[0]!;
        return {
          recordReferences: [{ entityType: 'financial_year', id: created.id, codeOrNumber: created.code, label: created.code }],
          data: { financialYearId: created.id, code: created.code },
          message: `Financial year ${created.code} created.`
        };
      }
    },
    {
      actionId: 'organization.invite_user',
      version: '1.0.0',
      category: 'ORGANIZATION',
      title: 'Invite Tenant User',
      description: 'Generate a secure single-use invitation without plaintext passwords.',
      supportedIntents: ['invite user', 'add user', 'send invitation', 'naya user invite'],
      inputSchema: inviteUserSchema,
      requiredFields: ['email'],
      requiredPermissions: ['admin.users'],
      requiredFeature: null,
      requiredModule: null,
      riskLevel: 'HIGH',
      requiresConfirmation: true,
      requiresMfa: true,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(_runtime, raw) {
        const parsed = inviteUserSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        if (!parsed.data.email) return { valid: false, missingFields: ['email'], clarificationPrompt: 'Please provide the invitee email address and role.' };
        return { valid: true, normalizedInput: parsed.data };
      },
      async buildPreview(_runtime, input) {
        return {
          actionId: 'organization.invite_user',
          actionVersion: '1.0.0',
          category: 'ORGANIZATION',
          riskLevel: 'HIGH',
          title: 'Invite User',
          summary: `Create secure single-use invitation for ${input.email} with role ${input.role}.`,
          resolvedRecords: [],
          requiredApprovals: ['MFA (AAL2)'],
          warnings: ['No plaintext password is created or returned; invitee sets their password via single-use activation link.'],
          dependencies: [],
          requiresMfa: true,
          expiresAt: defaultExpiresAt(),
          payload: input
        };
      },
      async execute(runtime, input) {
        const seatStats = (
          await runtime.client.query<{ seats: number; assigned: number }>(
            `SELECT l.seats,
                    (SELECT count(*)::int FROM sv_control.membership m WHERE m.tenant_id = $1 AND m.active) AS assigned
             FROM sv_control.license l WHERE l.tenant_id = $1`,
            [runtime.ctx.tenantId]
          )
        ).rows[0];
        if (!seatStats || seatStats.assigned >= seatStats.seats) {
          throw new Error('No available license seats for this tenant');
        }
        const rawToken = randomBytes(32).toString('base64url');
        const tokenHash = hashInvitationToken(rawToken);
        const inserted = (
          await runtime.client.query<{ id: string; expires_at: string }>(
            `INSERT INTO sv_auth.user_invitation
               (tenant_id, email, recipient_name, role, token_hash, status, invited_by, expires_at)
             VALUES ($1, lower($2), $3, $4, $5, 'PENDING', $6, now() + interval '72 hours')
             RETURNING id, expires_at`,
            [runtime.ctx.tenantId, input.email, input.recipientName ?? null, input.role, tokenHash, runtime.ctx.userId]
          )
        ).rows[0]!;
        return {
          recordReferences: [{ entityType: 'user_invitation', id: inserted.id, codeOrNumber: inserted.id.slice(0, 8), label: input.email }],
          data: { invitationId: inserted.id, email: input.email, role: input.role, expiresAt: inserted.expires_at },
          message: `Secure invitation created for ${input.email} (${input.role}). Activation token is never exposed in AI responses.`
        };
      }
    },
    {
      actionId: 'data_import.csv_import',
      version: '1.0.0',
      category: 'IMPORT_REPORTS',
      title: 'Smart CSV Import',
      description: 'Validate and commit Product, Customer, or Supplier CSV rows via Smart Import.',
      supportedIntents: ['import csv', 'bulk import', 'upload csv'],
      inputSchema: csvImportActionSchema,
      requiredFields: ['entity', 'csvText'],
      requiredPermissions: ['import.execute'],
      requiredFeature: null,
      requiredModule: null,
      riskLevel: 'MEDIUM',
      requiresConfirmation: true,
      requiresMfa: false,
      supportsApprovalWorkflow: false,
      supportsReversal: false,
      reversalActionId: null,
      async resolveAndValidate(_runtime, raw) {
        const parsed = csvImportActionSchema.safeParse(raw);
        if (!parsed.success) return { valid: false, validationErrors: parsed.error.issues.map((i) => i.message) };
        return { valid: true, normalizedInput: parsed.data };
      },
      async buildPreview(runtime, input) {
        const dryRun = await deps.onboarding.importMasterDataCsv(runtime.client, runtime.ctx, {
          entity: input.entity,
          mode: 'VALIDATE',
          csvText: input.csvText,
          idempotencyKey: `${runtime.idempotencyKey}:dryrun`
        });
        return {
          actionId: 'data_import.csv_import',
          actionVersion: '1.0.0',
          category: 'IMPORT_REPORTS',
          riskLevel: 'MEDIUM',
          title: `Smart CSV Import (${input.entity})`,
          summary: `Dry-run validated ${dryRun.totalRows} rows: ${dryRun.validCount} valid, ${dryRun.errorCount} errors.`,
          resolvedRecords: [],
          requiredApprovals: [],
          warnings: dryRun.errorCount > 0 ? [`${dryRun.errorCount} rows have validation errors and will be rejected.`] : [],
          dependencies: [],
          requiresMfa: false,
          expiresAt: defaultExpiresAt(),
          payload: { entity: input.entity, mode: input.mode, validCount: dryRun.validCount, errorCount: dryRun.errorCount }
        };
      },
      async execute(runtime, input) {
        const result = await deps.onboarding.importMasterDataCsv(runtime.client, runtime.ctx, {
          entity: input.entity,
          mode: input.mode,
          csvText: input.csvText,
          idempotencyKey: runtime.idempotencyKey
        });
        return {
          recordReferences: result.createdIds.slice(0, 10).map((id) => ({ entityType: input.entity.toLowerCase(), id, codeOrNumber: id.slice(0, 8), label: id })),
          data: { ...result },
          message: `CSV import (${result.entity}) finished: ${result.validCount} valid, ${result.errorCount} errors.`
        };
      }
    }
  ];
}
