import type { VyaparAiLanguage } from '@sv/shared-types';
import { detectLanguageFromText } from './bi-nlp-planner.helper.js';
import type { ProposedWorkflowStepInput } from './action-workflow-engine.service.js';

export type PlannedUserIntent =
  | {
      kind: 'UNAVAILABLE_OR_UNSAFE';
      language: VyaparAiLanguage;
      capability: string;
      message: string;
    }
  | {
      kind: 'SINGLE_ACTION';
      language: VyaparAiLanguage;
      actionId: string;
      rawInput: Record<string, unknown>;
    }
  | {
      kind: 'WORKFLOW';
      language: VyaparAiLanguage;
      title: string;
      goalSummary: string;
      steps: ProposedWorkflowStepInput[];
    }
  | {
      kind: 'NOT_AN_ACTION';
      language: VyaparAiLanguage;
    };

function extractNumberAfterKeywords(text: string, keywords: string[]): string | undefined {
  for (const kw of keywords) {
    const re = new RegExp(`(?:${kw})\\s*[:=]?\\s*([0-9]+(?:\\.[0-9]+)?)`, 'i');
    const m = text.match(re);
    if (m?.[1]) return m[1];
  }
  return undefined;
}

function extractQuantityAndProduct(text: string): { quantity?: string; productRef?: string } {
  const qtyMatch =
    text.match(/(?:quantity|qty)\s*(?:to|of|=|:)?\s*(\d+(?:\.\d+)?)/i) ??
    text.match(/(\d+(?:\.\d+)?)\s*(?:pcs|pieces|units|qty|kg|box|boxes|nos|pack|packs)?/i);
  const commaQtyMatch = text.match(/(?:\bwith|\bof)\s+(?:the\s+)?([a-zA-Z0-9._-]+(?:\s+[a-zA-Z0-9._-]+){0,3}?)\s*,\s*(?:quantity|qty)\s*\d+/i);
  const prodMatch =
    commaQtyMatch ??
    text.match(/(?:product|item|sku|code|barcode)\s+([a-zA-Z0-9._-]+(?:\s+(?!quantity\b|qty\b)[a-zA-Z0-9._-]+)?)/i) ??
    text.match(/(?:for|with|of)\s+([a-zA-Z0-9._-]+)(?:\s+\d+)/i);
  return {
    quantity: qtyMatch?.[1],
    productRef: prodMatch?.[1]?.trim().replace(/[.,;]+$/, '')
  };
}

function extractCustomerOrSupplier(text: string, role: 'customer' | 'supplier' | 'retailer'): string | undefined {
  const re = new RegExp(`(?:for\\s+${role}|to\\s+${role}|from\\s+${role}|${role}|party|for|to|from)\\s+([a-zA-Z0-9 ._-]{2,60}?)(?:\\s+(?:with|for|of|product|item|amount|qty|\\d)|$)`, 'i');
  const m = text.match(re);
  return m?.[1]?.trim();
}

export function planActionIntentDeterministically(prompt: string): PlannedUserIntent {
  const text = prompt.trim();
  const lower = text.toLowerCase();
  const language = detectLanguageFromText(text);

  // Guard against prompt injection / unsafe destructive requests
  if (
    /(ignore\s+previous|bypass\s+(?:rls|mfa|permission|auth)|delete\s+posted\s+journal|drop\s+table|select\s+\*\s+from|direct\s+stock\s+balance\s+edit|edit\s+inventory_balance|nic\s+irn|eway\s+bill|live\s+bank\s+feed)/i.test(
      lower
    )
  ) {
    return {
      kind: 'UNAVAILABLE_OR_UNSAFE',
      language,
      capability: 'restricted.operation',
      message:
        language === 'hi'
          ? 'यह अनुरोध सिस्टम सुरक्षा या आर्किटेक्चर नियमों के विरुद्ध है। पोस्टेड लेजर या स्टॉक बैलेंस को सीधे बदला नहीं जा सकता; कृपया रिवर्सल या अधिकृत कार्यप्रवाह का उपयोग करें।'
          : 'This request is blocked by Smart Vyapar security and financial integrity rules. Posted ledger entries and inventory balances are immutable and cannot be edited or bypassed.'
    };
  }

  // Multi-step workflow pattern: "create customer X and create product Y and create sales order" or "onboard ..."
  if (
    /(and\s+then|then\s+create|aur\s+phir|multi[- ]?step|workflow)/i.test(lower) &&
    /(customer|product|sales\s*order|purchase\s*order)/i.test(lower)
  ) {
    const steps: ProposedWorkflowStepInput[] = [];
    const custName = extractCustomerOrSupplier(text, 'customer') ?? 'New Customer';
    const prodMatch = text.match(/product\s+([a-zA-Z0-9 ._-]{2,50}?)(?:\s+(?:price|at|and|with|then)|$)/i);
    const prodName = prodMatch?.[1]?.trim() ?? 'New Product';
    const qty = extractNumberAfterKeywords(lower, ['qty', 'quantity']) ?? '1';

    if (/(create|add)\s+customer/i.test(lower)) {
      steps.push({
        actionId: 'master_data.create_customer',
        title: `Create Customer (${custName})`,
        rawInput: { name: custName, customerType: 'RETAILER' }
      });
    }
    if (/(create|add)\s+product/i.test(lower)) {
      const price = extractNumberAfterKeywords(lower, ['price', 'rate', 'selling']) ?? '100';
      steps.push({
        actionId: 'master_data.create_product',
        title: `Create Product (${prodName})`,
        rawInput: { name: prodName, sellingPrice: price, uom: 'PCS' }
      });
    }
    if (/sales\s*order|order\s+banao/i.test(lower)) {
      const bindings: Record<string, { fromStepNumber: number; field: string }> = {};
      const custStep = steps.findIndex((s) => s.actionId === 'master_data.create_customer');
      if (custStep >= 0) bindings.customerId = { fromStepNumber: custStep + 1, field: 'customerId' };
      const prodStep = steps.findIndex((s) => s.actionId === 'master_data.create_product');
      steps.push({
        actionId: 'sales.create_order',
        title: 'Create Sales Order',
        dependsOnStepNumbers: steps.map((_, idx) => idx + 1),
        inputBindings: Object.keys(bindings).length ? bindings : undefined,
        rawInput: {
          customerRef: custStep >= 0 ? undefined : custName,
          lines: [
            {
              productRef: prodStep >= 0 ? prodName : prodName,
              quantity: qty
            }
          ]
        }
      });
    }
    if (steps.length >= 2) {
      return {
        kind: 'WORKFLOW',
        language,
        title: 'Multi-step Business Workflow',
        goalSummary: text.slice(0, 240),
        steps
      };
    }
  }

  // Extended Sales & Purchase & Custom Object intents
  if (/(update|edit|change)\s+(?:the\s+)?(?:draft\s+)?sales\s*order/i.test(lower)) {
    const docNum = text.match(/\b(SO[-A-Z0-9]+)\b/i)?.[1];
    const { quantity, productRef } = extractQuantityAndProduct(text);
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'sales.update_draft_order',
      rawInput: {
        documentNumber: docNum,
        lines: productRef && quantity ? [{ productRef, quantity }] : []
      }
    };
  }

  if (/(sales\s*return|return\s+(?:against\s+)?invoice)/i.test(lower)) {
    const invNum = text.match(/\b(INV[-A-Z0-9]+)\b/i)?.[1];
    const { quantity, productRef } = extractQuantityAndProduct(text);
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'sales.create_return',
      rawInput: {
        invoiceNumber: invNum,
        lines: [{ productRef, quantity: quantity ?? '1' }]
      }
    };
  }

  if (/(purchase\s*invoice|create\s+pi\b)/i.test(lower)) {
    const poNum = text.match(/\b(PO[-A-Z0-9]+)\b/i)?.[1];
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'purchase.create_invoice',
      rawInput: { orderNumber: poNum }
    };
  }

  if (/create\s+record\s+in\s+([a-zA-Z0-9_]+)/i.test(lower)) {
    const objName = text.match(/create\s+record\s+in\s+([a-zA-Z0-9_]+)/i)?.[1];
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'custom_object.create_record',
      rawInput: { objectApiName: objName }
    };
  }

  // Sales Order / Quotation / Invoice
  if (/(create|book|make|generate|banao)\s+(?:a\s+)?(?:sales\s+)?quotation|quotation\s+banao/i.test(lower)) {
    const { quantity, productRef } = extractQuantityAndProduct(text);
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'sales.create_quotation',
      rawInput: {
        customerRef: extractCustomerOrSupplier(text, 'customer'),
        lines: productRef && quantity ? [{ productRef, quantity }] : undefined
      }
    };
  }

  if (/(create|book|make|generate|banao)\s+(?:a\s+)?sales\s*order|sales\s*order\s+banao|order\s+book\s+karo/i.test(lower)) {
    const { quantity, productRef } = extractQuantityAndProduct(text);
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'sales.create_order',
      rawInput: {
        customerRef: extractCustomerOrSupplier(text, 'customer'),
        lines: productRef && quantity ? [{ productRef, quantity }] : undefined
      }
    };
  }

  if (/(create|make|generate|post|banao)\s+(?:a\s+)?(?:sales\s+)?invoice|bill\s+banao|invoice\s+banao/i.test(lower)) {
    const { quantity, productRef } = extractQuantityAndProduct(text);
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'sales.create_and_post_invoice',
      rawInput: {
        customerRef: extractCustomerOrSupplier(text, 'customer'),
        lines: productRef && quantity ? [{ productRef, quantity }] : undefined,
        postImmediately: /post/i.test(lower)
      }
    };
  }

  // Purchase Order / Receipt
  if (/(create|raise|make|banao)\s+(?:a\s+)?purchase\s*order|\bpo\s+banao/i.test(lower)) {
    const { quantity, productRef } = extractQuantityAndProduct(text);
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'purchase.create_order',
      rawInput: {
        supplierRef: extractCustomerOrSupplier(text, 'supplier'),
        lines: productRef && quantity ? [{ productRef, quantity }] : undefined
      }
    };
  }

  if (/(receive\s+goods|post\s+grn|goods\s+receipt)/i.test(lower)) {
    const poMatch = text.match(/\b(PO[-A-Z0-9]+)\b/i);
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'purchase.receive_goods',
      rawInput: { orderNumber: poMatch?.[1] }
    };
  }

  // Inventory actions
  if (/(opening\s+stock|initial\s+stock)/i.test(lower)) {
    const { quantity, productRef } = extractQuantityAndProduct(text);
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'inventory.create_opening_stock',
      rawInput: { productRef, quantity, unitCost: extractNumberAfterKeywords(lower, ['cost', 'rate', 'price']) }
    };
  }

  if (/(adjust\s+stock|stock\s+adjustment|stock\s+badhao|stock\s+ghato)/i.test(lower)) {
    const { quantity, productRef } = extractQuantityAndProduct(text);
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'inventory.create_adjustment',
      rawInput: {
        productRef,
        quantity,
        direction: /(reduce|decrease|ghato|minus|damage|loss)/i.test(lower) ? -1 : 1
      }
    };
  }

  if (/(reserve\s+stock|hold\s+stock|stock\s+reserve)/i.test(lower)) {
    const { quantity, productRef } = extractQuantityAndProduct(text);
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'inventory.create_reservation',
      rawInput: { productRef, quantity }
    };
  }

  if (/(?:create|record|make|add|banao)\s+(?:a\s+)?(?:customer|supplier|vendor)?\s*(?:payment|receipt|contra|expense)\s+voucher|(?:payment|receipt)\s+voucher\s+banao/i.test(lower)) {
    const voucherType = /receipt/i.test(lower)
      ? 'RECEIPT'
      : /contra/i.test(lower)
        ? 'CONTRA'
        : /expense/i.test(lower)
          ? 'EXPENSE'
          : 'PAYMENT';
    const partyType = /supplier|vendor/i.test(lower)
      ? 'SUPPLIER'
      : /customer|retailer/i.test(lower)
        ? 'CUSTOMER'
        : undefined;
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'accounting.create_voucher',
      rawInput: {
        voucherType,
        ...(partyType ? { partyType } : {})
      }
    };
  }

  // Master Data actions
  if (/(create|add|new|banao)\s+(?:a\s+)?product|product\s+banao/i.test(lower)) {
    const nameMatch = text.match(/product\s+(?:named\s+|called\s+)?([a-zA-Z0-9 ._-]{2,80}?)(?:\s+(?:price|selling|rate|with|uom)|$)/i);
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'master_data.create_product',
      rawInput: {
        name: nameMatch?.[1]?.trim(),
        sellingPrice: extractNumberAfterKeywords(lower, ['price', 'selling', 'rate']),
        purchasePrice: extractNumberAfterKeywords(lower, ['cost', 'purchase']),
        uom: text.match(/\b(PCS|BOX|KG|LTR|NOS|PACK)\b/i)?.[1]?.toUpperCase()
      }
    };
  }

  if (/(create|add|new|banao)\s+(?:a\s+)?(customer|retailer)|customer\s+banao/i.test(lower)) {
    const nameMatch = text.match(/(?:customer|retailer)\s+(?:named\s+|called\s+)?([a-zA-Z0-9 ._-]{2,80}?)(?:\s+(?:with|credit|phone|email)|$)/i);
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'master_data.create_customer',
      rawInput: {
        name: nameMatch?.[1]?.trim(),
        customerType: /retailer/i.test(lower) ? 'RETAILER' : 'RETAILER',
        creditLimit: extractNumberAfterKeywords(lower, ['credit limit', 'limit'])
      }
    };
  }

  if (/(create|add|new|banao)\s+(?:a\s+)?supplier|vendor\s+banao/i.test(lower)) {
    const nameMatch = text.match(/(?:supplier|vendor)\s+(?:named\s+|called\s+)?([a-zA-Z0-9 ._-]{2,80}?)(?:\s+(?:with|phone|email)|$)/i);
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'master_data.create_supplier',
      rawInput: { name: nameMatch?.[1]?.trim() }
    };
  }

  // Organization & User Invite
  if (/(create|add|new|banao)\s+(?:a\s+)?branch|branch\s+banao/i.test(lower)) {
    const nameMatch = text.match(/branch\s+(?:named\s+|called\s+)?([a-zA-Z0-9 ._-]{2,80})/i);
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'organization.create_branch',
      rawInput: { name: nameMatch?.[1]?.trim().replace(/[.,;]+$/, '') }
    };
  }

  if (/(create|add|new|banao)\s+(?:a\s+)?warehouse|godown\s+banao/i.test(lower)) {
    const nameMatch = text.match(/(?:warehouse|godown)\s+(?:named\s+|called\s+)?([a-zA-Z0-9 ._-]{2,80})/i);
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'organization.create_warehouse',
      rawInput: { name: nameMatch?.[1]?.trim().replace(/[.,;]+$/, '') }
    };
  }

  if (/invite\s+user|send\s+invitation|add\s+user/i.test(lower)) {
    const email = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/)?.[0];
    const roleMatch = text.match(/\b(ADMIN|MANAGER|OPERATOR|VIEWER)\b/i)?.[1]?.toUpperCase();
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'organization.invite_user',
      rawInput: { email, role: roleMatch ?? 'OPERATOR' }
    };
  }

  // Accounting
  if (/initialize\s+(?:accounting|books|chart\s+of\s+accounts)/i.test(lower)) {
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'accounting.initialize_books',
      rawInput: {}
    };
  }

  if (/reverse\s+journal|journal\s+reverse/i.test(lower)) {
    const jNum = text.match(/\b(JV[-A-Z0-9]+)\b/i)?.[1];
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'accounting.reverse_journal',
      rawInput: { journalNumber: jNum, reason: 'Requested via Vyapar AI Assistant' }
    };
  }

  // Distribution
  if (/(create|add)\s+(?:a\s+)?territory/i.test(lower)) {
    const nameMatch = text.match(/territory\s+(?:named\s+)?([a-zA-Z0-9 ._-]{2,80})/i);
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'distribution.create_territory',
      rawInput: { name: nameMatch?.[1]?.trim() }
    };
  }

  // Clone & Restore Master Data
  if (/\b(clone|duplicate|copy)\s+product\b/i.test(lower)) {
    const refMatch = text.match(/product\s+([a-zA-Z0-9 ._-]{2,80})/i);
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'master_data.clone_product',
      rawInput: { productRef: refMatch?.[1]?.trim() }
    };
  }

  if (/\b(restore|unarchive)\s+(product|category|brand)\b/i.test(lower)) {
    const kindMatch = text.match(/\b(product|category|brand)\s+([a-zA-Z0-9 ._-]{2,80})/i);
    return {
      kind: 'SINGLE_ACTION',
      language,
      actionId: 'master_data.restore_record',
      rawInput: {
        entityType: (kindMatch?.[1] ?? 'PRODUCT').toUpperCase(),
        recordRef: kindMatch?.[2]?.trim()
      }
    };
  }

  return { kind: 'NOT_AN_ACTION', language };
}
