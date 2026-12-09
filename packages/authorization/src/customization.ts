import type { CustomFieldDto, ValidationRuleNode } from '@sv/shared-types';

const MAX_AST_DEPTH = 6;
const MAX_AST_NODES = 32;
const DISALLOWED_PATTERNS = /(\beval\b|\bFunction\b|__proto__|constructor|;\s*(SELECT|DROP|DELETE|INSERT|UPDATE|ALTER)\b|\bUNION\s+SELECT\b)/i;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_REGEX = /^[+0-9()\-\s]{7,20}$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export interface AstValidationResult {
  valid: boolean;
  error?: string;
}

/**
 * Validates declarative Validation Rule AST before publishing.
 * Rejects arbitrary expressions, script payloads, SQL keywords, excessive depth,
 * unknown operators, and references to undeclared field API names.
 */
export function validateRuleExpressionAst(
  node: unknown,
  allowedFieldNames: ReadonlySet<string>
): AstValidationResult {
  const serialized = JSON.stringify(node ?? null);
  if (!serialized || serialized.length > 8192 || DISALLOWED_PATTERNS.test(serialized)) {
    return { valid: false, error: 'Expression contains unsafe or prohibited tokens' };
  }

  let visitedNodes = 0;

  function walk(curr: unknown, depth: number): AstValidationResult {
    if (depth > MAX_AST_DEPTH) {
      return { valid: false, error: `Expression exceeds maximum nesting depth (${MAX_AST_DEPTH})` };
    }
    visitedNodes += 1;
    if (visitedNodes > MAX_AST_NODES) {
      return { valid: false, error: `Expression exceeds maximum node limit (${MAX_AST_NODES})` };
    }
    if (!curr || typeof curr !== 'object' || Array.isArray(curr)) {
      return { valid: false, error: 'Expression node must be a structured object' };
    }
    const obj = curr as Record<string, unknown>;
    const op = obj['op'];
    if (typeof op !== 'string') {
      return { valid: false, error: 'Expression node missing op discriminator' };
    }

    if (op === 'AND' || op === 'OR') {
      const children = obj['children'];
      if (!Array.isArray(children) || children.length === 0 || children.length > 10) {
        return { valid: false, error: `${op} requires between 1 and 10 child nodes` };
      }
      for (const ch of children) {
        const res = walk(ch, depth + 1);
        if (!res.valid) return res;
      }
      return { valid: true };
    }

    if (op === 'NOT') {
      return walk(obj['child'], depth + 1);
    }

    if (op === 'IS_BLANK' || op === 'IS_NOT_BLANK') {
      const field = obj['field'];
      if (typeof field !== 'string' || !allowedFieldNames.has(field)) {
        return { valid: false, error: `Unknown field referenced: ${String(field)}` };
      }
      return { valid: true };
    }

    if (op === 'EQUALS_VALUE') {
      const field = obj['field'];
      const val = obj['value'];
      if (typeof field !== 'string' || !allowedFieldNames.has(field)) {
        return { valid: false, error: `Unknown field referenced: ${String(field)}` };
      }
      if (!['string', 'number', 'boolean'].includes(typeof val)) {
        return { valid: false, error: 'EQUALS_VALUE requires primitive string/number/boolean literal' };
      }
      return { valid: true };
    }

    if (op === 'NUMERIC_COMPARE') {
      const field = obj['field'];
      const cmp = obj['comparator'];
      const val = obj['value'];
      if (typeof field !== 'string' || !allowedFieldNames.has(field)) {
        return { valid: false, error: `Unknown field referenced: ${String(field)}` };
      }
      if (!['GT', 'GTE', 'LT', 'LTE', 'EQ', 'NEQ'].includes(String(cmp))) {
        return { valid: false, error: `Unsupported numeric comparator: ${String(cmp)}` };
      }
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        return { valid: false, error: 'NUMERIC_COMPARE value must be a finite number' };
      }
      return { valid: true };
    }

    if (op === 'DATE_COMPARE') {
      const field = obj['field'];
      const cmp = obj['comparator'];
      const val = obj['value'];
      if (typeof field !== 'string' || !allowedFieldNames.has(field)) {
        return { valid: false, error: `Unknown field referenced: ${String(field)}` };
      }
      if (!['BEFORE', 'AFTER', 'ON_OR_BEFORE', 'ON_OR_AFTER', 'EQUALS'].includes(String(cmp))) {
        return { valid: false, error: `Unsupported date comparator: ${String(cmp)}` };
      }
      if (typeof val !== 'string' || (val !== 'TODAY' && !DATE_REGEX.test(val) && !Number.isFinite(Date.parse(val)))) {
        return { valid: false, error: 'DATE_COMPARE value must be ISO date or TODAY' };
      }
      return { valid: true };
    }

    if (op === 'FIELD_COMPARE') {
      const leftField = obj['leftField'];
      const rightField = obj['rightField'];
      const cmp = obj['comparator'];
      if (
        typeof leftField !== 'string' ||
        !allowedFieldNames.has(leftField) ||
        typeof rightField !== 'string' ||
        !allowedFieldNames.has(rightField)
      ) {
        return { valid: false, error: 'FIELD_COMPARE references undeclared field(s)' };
      }
      if (!['EQ', 'NEQ', 'GT', 'GTE', 'LT', 'LTE'].includes(String(cmp))) {
        return { valid: false, error: `Unsupported field comparator: ${String(cmp)}` };
      }
      return { valid: true };
    }

    if (op === 'FIELD_CHANGED') {
      const field = obj['field'];
      if (typeof field !== 'string' || !allowedFieldNames.has(field)) {
        return { valid: false, error: `Unknown field referenced: ${String(field)}` };
      }
      return { valid: true };
    }

    if (op === 'PREVIOUS_VALUE') {
      const field = obj['field'];
      const val = obj['value'];
      if (typeof field !== 'string' || !allowedFieldNames.has(field)) {
        return { valid: false, error: `Unknown field referenced: ${String(field)}` };
      }
      if (!['string', 'number', 'boolean'].includes(typeof val)) {
        return { valid: false, error: 'PREVIOUS_VALUE requires primitive literal' };
      }
      return { valid: true };
    }

    if (op === 'IN_LIST') {
      const field = obj['field'];
      const values = obj['values'];
      if (typeof field !== 'string' || !allowedFieldNames.has(field)) {
        return { valid: false, error: `Unknown field referenced: ${String(field)}` };
      }
      if (!Array.isArray(values) || values.length === 0 || values.length > 50) {
        return { valid: false, error: 'IN_LIST requires 1 to 50 literal values' };
      }
      return { valid: true };
    }

    return { valid: false, error: `Prohibited or unknown rule operator: ${op}` };
  }

  return walk(node, 1);
}

function isBlankValue(v: unknown): boolean {
  if (v === undefined || v === null) return true;
  if (typeof v === 'string') return v.trim().length === 0;
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

function toFiniteNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function toDateMs(v: unknown): number | null {
  if (v === 'TODAY') {
    const today = new Date().toISOString().slice(0, 10);
    return Date.parse(today);
  }
  if (typeof v !== 'string' || !v.trim()) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Deterministically evaluates a validated declarative AST against record fields.
 * Returns `true` when the validation rule condition fires (meaning the error triggers and save is blocked).
 */
export function evaluateRuleExpressionAst(
  node: ValidationRuleNode,
  recordData: Readonly<Record<string, unknown>>,
  previousData?: Readonly<Record<string, unknown>> | null
): boolean {
  let steps = 0;

  function evalNode(curr: ValidationRuleNode): boolean {
    steps += 1;
    if (steps > MAX_AST_NODES * 2) {
      throw new Error('Validation rule evaluation budget exceeded');
    }

    switch (curr.op) {
      case 'AND':
        return curr.children.every((child) => evalNode(child));
      case 'OR':
        return curr.children.some((child) => evalNode(child));
      case 'NOT':
        return !evalNode(curr.child);
      case 'IS_BLANK':
        return isBlankValue(recordData[curr.field]);
      case 'IS_NOT_BLANK':
        return !isBlankValue(recordData[curr.field]);
      case 'EQUALS_VALUE':
        return recordData[curr.field] === curr.value;
      case 'IN_LIST':
        return curr.values.includes(recordData[curr.field] as string | number | boolean);
      case 'FIELD_CHANGED': {
        if (!previousData) return false;
        return JSON.stringify(previousData[curr.field] ?? null) !== JSON.stringify(recordData[curr.field] ?? null);
      }
      case 'PREVIOUS_VALUE': {
        if (!previousData) return false;
        return previousData[curr.field] === curr.value;
      }
      case 'NUMERIC_COMPARE': {
        const num = toFiniteNumber(recordData[curr.field]);
        if (num === null) return false;
        switch (curr.comparator) {
          case 'GT':
            return num > curr.value;
          case 'GTE':
            return num >= curr.value;
          case 'LT':
            return num < curr.value;
          case 'LTE':
            return num <= curr.value;
          case 'EQ':
            return num === curr.value;
          case 'NEQ':
            return num !== curr.value;
          default:
            return false;
        }
      }
      case 'DATE_COMPARE': {
        const left = toDateMs(recordData[curr.field]);
        const right = toDateMs(curr.value);
        if (left === null || right === null) return false;
        switch (curr.comparator) {
          case 'BEFORE':
            return left < right;
          case 'ON_OR_BEFORE':
            return left <= right;
          case 'AFTER':
            return left > right;
          case 'ON_OR_AFTER':
            return left >= right;
          case 'EQUALS':
            return left === right;
          default:
            return false;
        }
      }
      case 'FIELD_COMPARE': {
        const l = recordData[curr.leftField];
        const r = recordData[curr.rightField];
        const ln = toFiniteNumber(l);
        const rn = toFiniteNumber(r);
        if (ln !== null && rn !== null) {
          switch (curr.comparator) {
            case 'EQ':
              return ln === rn;
            case 'NEQ':
              return ln !== rn;
            case 'GT':
              return ln > rn;
            case 'GTE':
              return ln >= rn;
            case 'LT':
              return ln < rn;
            case 'LTE':
              return ln <= rn;
          }
        }
        const ld = toDateMs(l);
        const rd = toDateMs(r);
        if (ld !== null && rd !== null) {
          switch (curr.comparator) {
            case 'EQ':
              return ld === rd;
            case 'NEQ':
              return ld !== rd;
            case 'GT':
              return ld > rd;
            case 'GTE':
              return ld >= rd;
            case 'LT':
              return ld < rd;
            case 'LTE':
              return ld <= rd;
          }
        }
        if (curr.comparator === 'EQ') return l === r;
        if (curr.comparator === 'NEQ') return l !== r;
        return false;
      }
    }
  }

  return evalNode(node);
}

export interface FieldValidationResult {
  valid: boolean;
  normalizedValue?: unknown;
  normalizedUniqueKey?: string | null;
  error?: string;
}

export function validateAndNormalizeFieldValue(
  field: Pick<
    CustomFieldDto,
    'api_name' | 'label' | 'field_type' | 'max_length' | 'precision' | 'scale' | 'picklist_values'
  >,
  rawValue: unknown,
  allowedPicklistOverride?: readonly string[]
): FieldValidationResult {
  if (rawValue === undefined || rawValue === null || rawValue === '') {
    return { valid: true, normalizedValue: null, normalizedUniqueKey: null };
  }

  switch (field.field_type) {
    case 'TEXT': {
      if (typeof rawValue !== 'string') return { valid: false, error: `${field.label} must be text` };
      const trimmed = rawValue.trim();
      const maxLen = field.max_length ?? 255;
      if (trimmed.length > maxLen) {
        return { valid: false, error: `${field.label} exceeds max length ${maxLen}` };
      }
      return { valid: true, normalizedValue: trimmed, normalizedUniqueKey: trimmed.toLowerCase() };
    }
    case 'LONG_TEXT': {
      if (typeof rawValue !== 'string') return { valid: false, error: `${field.label} must be text` };
      const maxLen = field.max_length ?? 32000;
      if (rawValue.length > maxLen) {
        return { valid: false, error: `${field.label} exceeds max length ${maxLen}` };
      }
      return { valid: true, normalizedValue: rawValue, normalizedUniqueKey: null };
    }
    case 'INTEGER': {
      const n = typeof rawValue === 'number' ? rawValue : Number(rawValue);
      if (!Number.isSafeInteger(n)) {
        return { valid: false, error: `${field.label} must be a whole integer` };
      }
      return { valid: true, normalizedValue: n, normalizedUniqueKey: String(n) };
    }
    case 'DECIMAL':
    case 'CURRENCY':
    case 'PERCENTAGE': {
      const n = typeof rawValue === 'number' ? rawValue : Number(rawValue);
      if (!Number.isFinite(n)) {
        return { valid: false, error: `${field.label} must be a valid number` };
      }
      const scale = field.scale ?? 2;
      const precision = field.precision ?? 14;
      const factor = 10 ** scale;
      const rounded = Math.round(n * factor) / factor;
      const digits = Math.abs(rounded).toString().replace('.', '');
      if (digits.length > precision) {
        return { valid: false, error: `${field.label} exceeds precision (${precision})` };
      }
      return { valid: true, normalizedValue: rounded, normalizedUniqueKey: rounded.toFixed(scale) };
    }
    case 'CHECKBOX': {
      if (typeof rawValue !== 'boolean') {
        return { valid: false, error: `${field.label} must be true or false` };
      }
      return { valid: true, normalizedValue: rawValue, normalizedUniqueKey: null };
    }
    case 'DATE': {
      if (typeof rawValue !== 'string' || !DATE_REGEX.test(rawValue)) {
        return { valid: false, error: `${field.label} must be YYYY-MM-DD` };
      }
      const parsed = new Date(`${rawValue}T00:00:00Z`);
      if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== rawValue) {
        return { valid: false, error: `${field.label} is not a valid calendar date` };
      }
      return { valid: true, normalizedValue: rawValue, normalizedUniqueKey: rawValue };
    }
    case 'DATETIME': {
      if (typeof rawValue !== 'string' || Number.isNaN(Date.parse(rawValue))) {
        return { valid: false, error: `${field.label} must be a valid ISO timestamp` };
      }
      const iso = new Date(rawValue).toISOString();
      return { valid: true, normalizedValue: iso, normalizedUniqueKey: iso };
    }
    case 'EMAIL': {
      if (typeof rawValue !== 'string' || !EMAIL_REGEX.test(rawValue.trim())) {
        return { valid: false, error: `${field.label} must be a valid email address` };
      }
      const email = rawValue.trim().toLowerCase();
      return { valid: true, normalizedValue: email, normalizedUniqueKey: email };
    }
    case 'PHONE': {
      if (typeof rawValue !== 'string' || !PHONE_REGEX.test(rawValue.trim())) {
        return { valid: false, error: `${field.label} must be a valid phone number` };
      }
      const ph = rawValue.trim();
      return { valid: true, normalizedValue: ph, normalizedUniqueKey: ph };
    }
    case 'URL': {
      if (typeof rawValue !== 'string') return { valid: false, error: `${field.label} must be a URL` };
      try {
        const parsed = new URL(rawValue.trim());
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          return { valid: false, error: `${field.label} must use http:// or https://` };
        }
        return { valid: true, normalizedValue: parsed.toString(), normalizedUniqueKey: parsed.toString().toLowerCase() };
      } catch {
        return { valid: false, error: `${field.label} must be a valid URL` };
      }
    }
    case 'PICKLIST': {
      if (typeof rawValue !== 'string') return { valid: false, error: `${field.label} must be a valid picklist option` };
      const allowed = allowedPicklistOverride ?? field.picklist_values;
      if (!allowed.includes(rawValue)) {
        return { valid: false, error: `Invalid option '${rawValue}' for ${field.label}` };
      }
      return { valid: true, normalizedValue: rawValue, normalizedUniqueKey: rawValue };
    }
    case 'MULTI_PICKLIST': {
      if (!Array.isArray(rawValue) || rawValue.some((x) => typeof x !== 'string')) {
        return { valid: false, error: `${field.label} must be an array of options` };
      }
      const allowed = allowedPicklistOverride ?? field.picklist_values;
      const unique = Array.from(new Set(rawValue));
      if (unique.some((x) => !allowed.includes(x))) {
        return { valid: false, error: `One or more invalid options selected for ${field.label}` };
      }
      return { valid: true, normalizedValue: unique, normalizedUniqueKey: null };
    }
    case 'LOOKUP': {
      if (typeof rawValue !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(rawValue)) {
        return { valid: false, error: `${field.label} must be a valid record UUID` };
      }
      return { valid: true, normalizedValue: rawValue, normalizedUniqueKey: rawValue };
    }
    case 'AUTO_NUMBER':
      return { valid: true, normalizedValue: rawValue, normalizedUniqueKey: typeof rawValue === 'string' ? rawValue : null };
  }
}
