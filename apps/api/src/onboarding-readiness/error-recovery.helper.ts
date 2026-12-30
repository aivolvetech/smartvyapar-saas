export interface ActionableImportError {
  rowNumber: number;
  code: string | null;
  field: string;
  rejectedValue: string | null;
  message: string;
  suggestedCorrection: string;
  setupRoute: string | null;
  inlineFixable: boolean;
}

export function toActionableImportError(input: {
  rowNumber: number;
  code: string | null;
  field: string;
  rejectedValue?: string | null;
  rawMessage: string;
}): ActionableImportError {
  const msg = input.rawMessage || 'Row validation failed';

  const uomMatch = msg.match(/Unknown base_uom_code:\s*(.+)/i) || msg.match(/Unknown uom_code:\s*(.+)/i);
  if (uomMatch) {
    const val = uomMatch[1]?.trim() ?? '';
    return {
      rowNumber: input.rowNumber,
      code: input.code,
      field: 'base_uom_code',
      rejectedValue: val,
      message: `Row ${input.rowNumber}: The unit "${val}" does not exist in your company.`,
      suggestedCorrection: `Select an existing unit (such as PCS, BOX, KG) or create "${val}" in Units before importing this product.`,
      setupRoute: 'units',
      inlineFixable: true
    };
  }

  const catMatch = msg.match(/Unknown category_code:\s*(.+)/i);
  if (catMatch) {
    const val = catMatch[1]?.trim() ?? '';
    return {
      rowNumber: input.rowNumber,
      code: input.code,
      field: 'category_code',
      rejectedValue: val,
      message: `Row ${input.rowNumber}: The category "${val}" does not exist in your company.`,
      suggestedCorrection: `Map "${val}" to an existing category or create "${val}" in Categories.`,
      setupRoute: 'categories',
      inlineFixable: true
    };
  }

  const brandMatch = msg.match(/Unknown brand_code:\s*(.+)/i);
  if (brandMatch) {
    const val = brandMatch[1]?.trim() ?? '';
    return {
      rowNumber: input.rowNumber,
      code: input.code,
      field: 'brand_code',
      rejectedValue: val,
      message: `Row ${input.rowNumber}: The brand "${val}" does not exist in your company.`,
      suggestedCorrection: `Map "${val}" to an existing brand or create "${val}" in Brands.`,
      setupRoute: 'brands',
      inlineFixable: true
    };
  }

  const taxMatch = msg.match(/Unknown tax_rate_code:\s*(.+)/i);
  if (taxMatch) {
    const val = taxMatch[1]?.trim() ?? '';
    return {
      rowNumber: input.rowNumber,
      code: input.code,
      field: 'tax_rate_code',
      rejectedValue: val,
      message: `Row ${input.rowNumber}: GST/Tax rate "${val}" does not match a configured tax rate.`,
      suggestedCorrection: `Use a configured rate like GST_0, GST_5, GST_12, GST_18, GST_28 or configure "${val}" in Tax Rates.`,
      setupRoute: 'tax',
      inlineFixable: true
    };
  }

  if (/duplicate key|already exists/i.test(msg)) {
    return {
      rowNumber: input.rowNumber,
      code: input.code,
      field: input.field || 'product_code',
      rejectedValue: input.code,
      message: `Row ${input.rowNumber}: Record "${input.code ?? ''}" already exists.`,
      suggestedCorrection: 'Choose "Update existing" or "Skip duplicates" policy, or change the code.',
      setupRoute: null,
      inlineFixable: true
    };
  }

  // Never leak SQL/stack traces
  const safeMsg = /select |insert |update |constraint |violates |pg_/i.test(msg)
    ? `Row ${input.rowNumber}: Invalid data format or missing required reference.`
    : msg;

  return {
    rowNumber: input.rowNumber,
    code: input.code,
    field: input.field,
    rejectedValue: input.rejectedValue ?? null,
    message: safeMsg,
    suggestedCorrection: 'Review the highlighted value and fix it or exclude the row.',
    setupRoute: null,
    inlineFixable: true
  };
}
