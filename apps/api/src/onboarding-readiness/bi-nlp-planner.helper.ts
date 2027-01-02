import type { VyaparAiLanguage } from '@sv/shared-types';
import type { BiToolName } from './bi-tool-registry.service.js';
import type { BiToolResult } from './bi-sales-purchase-tools.helper.js';

export interface BiConversationContext {
  lastToolName?: BiToolName;
  lastArgs?: Record<string, unknown>;
  lastDateRange?: { from: string; to: string; label: string };
  lastBranchHint?: string;
  lastWarehouseHint?: string;
  lastDomain?: 'sales' | 'purchase' | 'inventory' | 'accounting' | 'distribution' | 'lookup';
}

export interface PlannedBiIntent {
  kind: 'BI_TOOL' | 'CLARIFICATION' | 'MUTATION_REFUSED' | 'ONBOARDING_GUIDANCE';
  toolName?: BiToolName;
  args?: Record<string, unknown>;
  clarificationPrompt?: string;
  clarificationOptions?: string[];
  mutationRefusalMessage?: string;
  detectedLanguage: VyaparAiLanguage;
}

export function detectLanguageFromText(text: string, preferred?: VyaparAiLanguage): VyaparAiLanguage {
  if (/[\u0900-\u097F]/.test(text)) return 'hi';
  if (
    /\b(aaj|kal|kitna|kitni|kitne|becha|bikri|kharida|kharch|mahine|hafte|batao|dikhao|chahiye|kaun|kya|kyu|udhar|baaki|baki|munafa|nuksan|sabse|zyada)\b/i.test(
      text
    )
  ) {
    return 'hinglish';
  }
  return preferred ?? 'en';
}

function extractTopLimit(text: string): number | undefined {
  const wordMap: Record<string, number> = {
    one: 1, two: 2, three: 3, four: 4, five: 5,
    six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    paanch: 5, das: 10
  };
  const numMatch = text.match(/\b(?:top|bottom|first|pehli|sabse)\s+(\d{1,2})\b/i);
  if (numMatch) {
    const n = Number(numMatch[1]);
    if (n >= 1 && n <= 25) return n;
  }
  const wordMatch = text.match(/\b(?:top|first)\s+(one|two|three|four|five|six|seven|eight|nine|ten)\b/i);
  if (wordMatch) return wordMap[wordMatch[1]!.toLowerCase()];
  return undefined;
}

function extractBranchHint(text: string): string | undefined {
  const m1 = text.match(
    /\bwhat\s+about\s+([a-zA-Z0-9\s-]{2,40}?)(?:\s+(?:branch|shakh|sales|purchase)\b.*|\?|$|\b(?:this|last|today|month|week))/i
  );
  if (m1?.[1]) return m1[1].trim();
  const m2 = text.match(/\b(?:for|in|at)\s+([a-zA-Z0-9\s-]{2,35}?)\s+branch\b/i);
  if (m2?.[1]) return m2[1].trim();
  const m3 = text.match(/\bbranch\s+([a-zA-Z0-9_-]{2,35})\b/i);
  if (m3?.[1] && !/wise|breakdown|comparison/i.test(m3[1])) return m3[1].trim();
  const m4 = text.match(/\b([a-zA-Z0-9-]{2,35})\s+ka\b/i);
  if (m4?.[1] && !/^(aaj|kal|mahine|saal|company|tax|gst|stock|sales|purchase|kya|kitna)$/i.test(m4[1])) {
    return m4[1].trim();
  }
  return undefined;
}

function hasExplicitPeriod(text: string): boolean {
  return (
    /\b(today|yesterday|aaj|kal|week|hafte|saptah|month|mahine|mahina|year|saal|fy|financial|quarter|\d{4}-\d{2}-\d{2})\b/i.test(
      text
    ) || /आज|कल|हफ्ते|सप्ताह|महीने|महीना|साल|वित्तीय/.test(text)
  );
}

export function planBiIntentDeterministically(
  rawText: string,
  preferredLang: VyaparAiLanguage | undefined,
  prevContext: BiConversationContext
): PlannedBiIntent {
  const text = rawText.trim();
  const lower = text.toLowerCase();
  const detectedLanguage = detectLanguageFromText(text, preferredLang);

  // 1. Refuse write/mutation requests deterministically
  if (
    /\b(create|make|generate|post|update|modify|edit|change|delete|remove|cancel|reverse|transfer)\s+(?:a|an|the|new)?\s*(?:sales|purchase|tax|gst|stock|opening|customer|supplier)?\s*(invoice|bill|order|po|voucher|journal|product|customer|supplier|stock|payment|receipt)\b/i.test(
      lower
    ) ||
    /\b(invoice|bill|order|voucher)\s+(banao|bana\s+do|delete\s+karo|cancel\s+karo|hata\s+do)\b/i.test(lower)
  ) {
    const refusal =
      detectedLanguage === 'hi'
        ? 'मैं केवल रीड-ऑनली (read-only) बिज़नेस इंटेलिजेंस सहायक हूँ। मैं इनवॉइस, ऑर्डर, स्टॉक ट्रांसफ़र, जर्नल या मास्टर रिकॉर्ड बना, बदल या डिलीट नहीं कर सकता।'
        : detectedLanguage === 'hinglish'
          ? 'Main abhi sirf read-only Business Intelligence assistant hoon. Main invoice, order, stock transfer, ya master record create, update, post, ya delete nahi kar sakta.'
          : 'Vyapar AI Business Intelligence is strictly read-only. I cannot create, modify, post, delete invoices, orders, stock transfers, or accounting entries.';
    return { kind: 'MUTATION_REFUSED', mutationRefusalMessage: refusal, detectedLanguage };
  }

  // 2. Onboarding / import / help guidance / system knowledge / diagnosis / KB / recommendations detection
  const isCopilotNonBiQuestion =
    /\b(e-invoice|einvoice|e-way|eway|irn|gstn|mcp|limitation|supported|implemented|permissions?\s+(?:needed|required)|what\s+permissions?|how\s+(?:do|to)\s+(?:use|enable|configure|fix|resolve)|diagnos|troubleshoot|why\s+(?:did|is|does|am)\b.*\b(?:fail|failed|error|blocked|denied|unable)|insufficient\s+stock|overlapping\s+(?:financial|fy|period)|policy|sop|company\s+rule|our\s+(?:policy|process|sop|guideline|product)|handbook|knowledge\s+base|recommend|recommendation|recommendations|kya\s+dhyan)\b/i.test(
      lower
    );
  const isOnboardingQuestion =
    isCopilotNonBiQuestion ||
    (/\b(wizard|onboarding|checklist|csv|xlsx|excel|import|template|practice\s+mode|tour|setup|step|how\s+to\s+(?:add|import|setup|configure)|kaise\s+(?:import|setup|banaye))\b/i.test(
      lower
    ) && !/\b(sales|purchase|stock|inventory|profit|revenue|outstanding|invoice\s+count)\b/i.test(lower));
  if (isOnboardingQuestion) {
    return { kind: 'ONBOARDING_GUIDANCE', detectedLanguage };
  }

  const carryDate =
    !hasExplicitPeriod(text) && prevContext.lastDateRange
      ? { from: prevContext.lastDateRange.from, to: prevContext.lastDateRange.to }
      : {};
  const explicitBranchHint = extractBranchHint(text);
  const carryBranch = explicitBranchHint
    ? { branchHint: explicitBranchHint }
    : prevContext.lastBranchHint && /\b(compare|top|breakdown|wise|last\s+month|previous|what\s+about|uske|iska)\b/i.test(lower)
      ? { branchHint: prevContext.lastBranchHint }
      : {};
  const limit = extractTopLimit(text);

  // 3. Document / master lookup by explicit number or "details of ..."
  const docNumberMatch = text.match(/\b((?:INV|SI|SO|PO|PR|GRN|BILL|DN|CN)-[A-Z0-9-]{2,40})\b/i);
  if (docNumberMatch) {
    const code = docNumberMatch[1]!.toUpperCase();
    const entityType = code.startsWith('PO')
      ? 'PURCHASE_ORDER'
      : code.startsWith('SO')
        ? 'SALES_ORDER'
        : 'SALES_INVOICE';
    return {
      kind: 'BI_TOOL',
      toolName: 'lookup_business_record',
      args: { entityType, query: code },
      detectedLanguage
    };
  }

  if (/\b(product\s+details|customer\s+details|supplier\s+details|invoice\s+details|lookup|find\s+(?:product|customer|supplier|invoice))\b/i.test(lower)) {
    const entityType = /customer/i.test(lower)
      ? 'CUSTOMER'
      : /supplier|vendor/i.test(lower)
        ? 'SUPPLIER'
        : /purchase\s+order|\bpo\b/i.test(lower)
          ? 'PURCHASE_ORDER'
          : /sales\s+order|\bso\b/i.test(lower)
            ? 'SALES_ORDER'
            : /invoice/i.test(lower)
              ? 'SALES_INVOICE'
              : 'PRODUCT';
    const qMatch = text.match(/(?:details\s+(?:of|for)|find\s+(?:product|customer|supplier|invoice)|lookup)\s+(.+)$/i);
    if (!qMatch?.[1]?.trim()) {
      return {
        kind: 'CLARIFICATION',
        clarificationPrompt:
          detectedLanguage === 'hinglish'
            ? 'Kis product, customer, supplier ya invoice number ki details chahiye? Kripya naam ya number likhein.'
            : 'Please share the product name/code, customer name, supplier name, or document number you want to look up.',
        clarificationOptions: ['Look up product', 'Look up customer', 'Look up invoice number'],
        detectedLanguage
      };
    }
    return {
      kind: 'BI_TOOL',
      toolName: 'lookup_business_record',
      args: { entityType, query: qMatch[1].trim() },
      detectedLanguage
    };
  }

  // 4. Period & sales-vs-purchase comparisons
  if (
    /\b(compare|comparison|versus|\bvs\b|growth|tulna|farq)\b/i.test(lower) ||
    /तुलना|अंतर/.test(text)
  ) {
    const isSalesVsPur =
      (/\b(sale|sales|bikri)\b/i.test(lower) || /बिक्री|सेल/.test(text)) &&
      (/\b(purchase|purchases|kharid)\b/i.test(lower) || /खरीद/.test(text));
    const domain: 'sales' | 'purchase' | 'sales_vs_purchase' = isSalesVsPur
      ? 'sales_vs_purchase'
      : /\b(purchase|kharid)\b/i.test(lower) || prevContext.lastDomain === 'purchase'
        ? 'purchase'
        : 'sales';
    // When user says "Compare with last month / yesterday / last week", "last month" is the baseline;
    // keep the active current period (prevContext.lastDateRange or current period) as `from`/`to`.
    const baselineComparison = /\b(?:with|against|than|versus|vs|se)\s+(last\s+month|previous\s+month|yesterday|last\s+week)\b/i.test(
      lower
    );
    const compareDates = baselineComparison && prevContext.lastDateRange
      ? { from: prevContext.lastDateRange.from, to: prevContext.lastDateRange.to }
      : carryDate;
    return {
      kind: 'BI_TOOL',
      toolName: 'compare_business_periods',
      args: { domain, ...compareDates, ...carryBranch },
      detectedLanguage
    };
  }

  // 5. Sales intent (including follow-ups like "branch-wise breakdown", "what about Gwalior", "top five products")
  const hasSalesWords =
    /\b(sale|sales|sell|sold|invoice|invoices|billing|bikri|becha|bechi|return|credit\s+note|gst|average\s+invoice|top\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+products?|best\s+selling)\b/i.test(
      lower
    ) || /बिक्री|सेल|बेचा|इनवॉइस/.test(text);
  const isFollowUpBreakdown =
    prevContext.lastDomain === 'sales' &&
    (/\b(branch|customer|product|item|sku|daily|day|breakdown|top|what\s+about)\b/i.test(lower) || Boolean(explicitBranchHint));

  if (hasSalesWords || isFollowUpBreakdown) {
    const groupBy = /\b(branch|branches|shakh)\b/i.test(lower)
      ? 'branch'
      : /\b(customer|customers|party|parties|grahak)\b/i.test(lower)
        ? 'customer'
        : /\b(product|products|item|items|sku|top)\b/i.test(lower)
          ? 'product'
          : /\b(trend|daily|day\s+wise|har\s+din)\b/i.test(lower)
            ? 'day'
            : 'none';
    return {
      kind: 'BI_TOOL',
      toolName: 'get_sales_summary',
      args: {
        groupBy,
        ...carryDate,
        ...carryBranch,
        ...(limit ? { limit } : {})
      },
      detectedLanguage
    };
  }

  // 6. Purchase intent
  if (
    /\b(purchase|purchases|procurement|buy|bought|grn|goods\s+receipt|debit\s+note|kharid|kharidi|purchase\s+order|\bpo\b)\b/i.test(
      lower
    ) ||
    /खरीद|पीओ/.test(text)
  ) {
    const groupBy = /\b(supplier|suppliers|vendor|vendors)\b/i.test(lower) ? 'supplier' : 'none';
    return {
      kind: 'BI_TOOL',
      toolName: 'get_purchase_summary',
      args: { groupBy, ...carryDate, ...carryBranch, ...(limit ? { limit } : {}) },
      detectedLanguage
    };
  }

  // 7. Accounting / Profit & Loss / Cash & Bank / Cash Flow (prioritized when P&L, cash flow, bank, or combined AR+AP+revenue is asked)
  if (
    /\b(accounting|account|profit|profitability|margin|loss|cogs|revenue|expense|expenses|cash\s*flow|cash|bank|balance\s+sheet|trial\s+balance|pnl|p&l|voucher|munafa|kharcha)\b/i.test(
      lower
    ) ||
    /मुनाफा|नफा|खर्च|कैश|बैंक|लाभ/.test(text)
  ) {
    const focus = /\b(balance\s+sheet)\b/i.test(lower)
      ? 'balance_sheet'
      : /\b(pnl|p&l|profit\s+and\s+loss|profitability|margin)\b/i.test(lower)
        ? 'pnl'
        : /\b(cash|cash\s*flow|bank)\b/i.test(lower)
          ? 'cash_bank'
          : 'overview';
    return {
      kind: 'BI_TOOL',
      toolName: 'get_accounting_summary',
      args: { focus, ...carryDate, ...carryBranch },
      detectedLanguage
    };
  }

  // 8. Party Outstanding / Overdue / Receivables / Payables (skip if asking specifically about stock/inventory remaining)
  if (
    (/\b(outstanding|receivable|receivables|payable|payables|overdue|udhar|baaki|baki|due|aging|customer\s+balance|supplier\s+balance|pending\s+payment)\b/i.test(
      lower
    ) ||
      /बकाया|उधार/.test(text)) &&
    !/\b(stock|inventory|godown|warehouse)\b/i.test(lower)
  ) {
    const mentionsSupplier = /\b(supplier|suppliers|vendor|vendors|payable|payables)\b/i.test(lower);
    const mentionsCustomer = /\b(customer|customers|retailer|receivable|receivables)\b/i.test(lower);
    if (!mentionsSupplier && !mentionsCustomer && /\b(outstanding|due|overdue|balance|baki|baaki)\b/i.test(lower)) {
      if (!/\b(receivable|payable)\b/i.test(lower)) {
        return {
          kind: 'CLARIFICATION',
          clarificationPrompt:
            detectedLanguage === 'hi'
              ? 'क्या आप ग्राहकों से बकाया (Accounts Receivable) देखना चाहते हैं या सप्लायर का बकाया (Accounts Payable)?'
              : detectedLanguage === 'hinglish'
                ? 'Kya aapko Customers ka receivable (udhar aana hai) dekhna hai ya Suppliers ka payable (dena baki hai)?'
                : 'Would you like Customer Receivable outstanding or Supplier Payable outstanding?',
          clarificationOptions: [
            'Customer Receivable Outstanding',
            'Supplier Payable Outstanding',
            'Full Accounting Summary (AR + AP + Cash)'
          ],
          detectedLanguage
        };
      }
    }
    return {
      kind: 'BI_TOOL',
      toolName: 'get_party_outstanding',
      args: {
        partyType: mentionsSupplier ? 'SUPPLIER' : 'CUSTOMER',
        overdueOnly: /\b(overdue|pending\s+overdue)\b/i.test(lower),
        ...(limit ? { limit } : {})
      },
      detectedLanguage
    };
  }

  // 9. Inventory / Stock intent
  if (
    /\b(stock|inventory|godown|warehouse|low\s+stock|out\s+of\s+stock|expiry|expiring|batch|valuation|fast\s+moving|slow\s+moving|transfer|reserved|maal)\b/i.test(
      lower
    ) ||
    /स्टॉक|इन्वेंटरी|गोदाम|माल/.test(text)
  ) {
    const focus = /\b(out\s+of\s+stock|zero\s+stock|khatam)\b/i.test(lower)
      ? 'out_of_stock'
      : /\b(low\s+stock|kam\s+stock|reorder|below\s+min)\b/i.test(lower)
        ? 'low_stock'
        : /\b(expir|batch|batches)\b/i.test(lower)
          ? 'expiring_batches'
          : /\b(warehouse|godown)\b/i.test(lower)
            ? 'warehouse'
            : /\b(fast\s+moving|fast-moving)\b/i.test(lower)
              ? 'fast_moving'
              : /\b(slow\s+moving|slow-moving|dead\s+stock)\b/i.test(lower)
                ? 'slow_moving'
                : /\b(movement|ledger|history)\b/i.test(lower)
                  ? 'movements'
                  : 'overview';
    return {
      kind: 'BI_TOOL',
      toolName: 'get_inventory_summary',
      args: { focus, ...(limit ? { limit } : {}) },
      detectedLanguage
    };
  }

  // 10. Distribution (distributors, retailers, routes, schemes, claims, targets, beats, collections)
  if (
    /\b(distribution|distributor|retailer|secondary|primary|route|beat|outlet|visit|scheme|claim|target|achievement|collection)\b/i.test(
      lower
    )
  ) {
    const focus = /\b(distributor)\b/i.test(lower)
      ? 'distributor'
      : /\b(retailer)\b/i.test(lower)
        ? 'retailer'
        : /\b(route)\b/i.test(lower)
          ? 'route'
          : /\b(scheme)\b/i.test(lower)
            ? 'schemes'
            : /\b(claim)\b/i.test(lower)
              ? 'claims'
              : /\b(target|achievement)\b/i.test(lower)
                ? 'targets'
                : /\b(outlet|visit|beat)\b/i.test(lower)
                  ? 'outlet_coverage'
                  : /\b(collection)\b/i.test(lower)
                    ? 'collections'
                    : 'overview';
    return {
      kind: 'BI_TOOL',
      toolName: 'get_distribution_performance',
      args: { focus, ...carryDate, ...carryBranch, ...(limit ? { limit } : {}) },
      detectedLanguage
    };
  }

  // 11. Ambiguous general query -> ask clarification rather than guessing
  if (
    /\b(summary|report|status|details|top|how\s+much|kitna|batao|dikhao|show\s+me)\b/i.test(lower) ||
    /कितना|बताओ|दिखाओ/.test(text)
  ) {
    return {
      kind: 'CLARIFICATION',
      clarificationPrompt:
        detectedLanguage === 'hi'
          ? 'कृपया स्पष्ट करें कि आप किस विषय की जानकारी चाहते हैं — बिक्री (Sales), खरीद (Purchase), स्टॉक (Inventory), खाता बही (Accounting), या डिस्ट्रीब्यूशन?'
          : detectedLanguage === 'hinglish'
            ? 'Kripya clear karein aap kya dekhna chahte hain — Sales, Purchase, Stock/Inventory, Accounting (Profit/AR/AP/Cash), ya Distribution?'
            : 'Please clarify which business area or period you would like to analyze so I can fetch exact authorized figures.',
      clarificationOptions: [
        'Show this month sales summary',
        'Show current low-stock inventory',
        'Show customer outstanding receivables',
        'Show revenue, expenses, and net profit'
      ],
      detectedLanguage
    };
  }

  return { kind: 'ONBOARDING_GUIDANCE', detectedLanguage };
}

export function formatGroundedAnswerForLanguage(
  result: BiToolResult,
  language: VyaparAiLanguage,
  scopeLabel: string
): string {
  if (language === 'hi') {
    if (result.responseType === 'NO_DATA') {
      return `${scopeLabel} के लिए चयनित अवधि में कोई अधिकृत डेटा नहीं मिला। (${result.summaryText})`;
    }
    return `${scopeLabel} — ${result.summaryText}`;
  }
  if (language === 'hinglish') {
    if (result.responseType === 'NO_DATA') {
      return `${scopeLabel} ke liye selected period mein koi record nahi mila. (${result.summaryText})`;
    }
    return `${scopeLabel} — ${result.summaryText}`;
  }
  return result.summaryText;
}

export function buildFollowUpSuggestions(
  toolName: BiToolName | undefined,
  language: VyaparAiLanguage
): string[] {
  if (toolName === 'get_sales_summary') {
    return language === 'hinglish'
      ? ['Branch-wise breakdown dikhao', 'Compare with last month', 'Top 5 products dikhao']
      : ['Show branch-wise breakdown', 'Compare with last month', 'Show top 5 products'];
  }
  if (toolName === 'get_purchase_summary') {
    return ['Show supplier-wise purchases', 'Compare purchases with last month', 'Show pending supplier payables'];
  }
  if (toolName === 'get_inventory_summary') {
    return ['Show low-stock products', 'Show warehouse-wise stock', 'Show expiring batches'];
  }
  if (toolName === 'get_accounting_summary' || toolName === 'get_party_outstanding') {
    return ['Show overdue customer invoices', 'Show supplier payables', 'Compare sales vs purchases'];
  }
  if (toolName === 'get_distribution_performance') {
    return ['Show scheme utilization', 'Show claims status', 'Show route-wise sales'];
  }
  return ['How much did we sell this month?', 'Show current stock summary', 'Show cash and bank balances'];
}
