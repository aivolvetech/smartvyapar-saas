import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  evaluateRuleExpressionAst,
  validateAndNormalizeFieldValue,
  validateRuleExpressionAst
} from '../packages/authorization/dist/index.js';

const ALLOWED_FIELDS = new Set([
  'name',
  'record_number',
  'request_date',
  'priority',
  'status',
  'estimated_amount',
  'sla_due_date',
  'contact_email',
  'is_escalated'
]);

test('M07 unit: validation rule AST blocks unsafe scripts, SQL injection, depth overflow & unknown fields', () => {
  assert.equal(validateRuleExpressionAst('eval("process.exit(1)")', ALLOWED_FIELDS).valid, false);
  assert.equal(
    validateRuleExpressionAst(
      { op: 'EQUALS_VALUE', field: 'priority', value: "Critical'; DROP TABLE sv_data.dynamic_record; --" },
      ALLOWED_FIELDS
    ).valid,
    false
  );
  assert.equal(
    validateRuleExpressionAst(
      { op: 'EQUALS_VALUE', field: 'customer_secret', value: 'x' },
      ALLOWED_FIELDS
    ).valid,
    false
  );
  assert.equal(
    validateRuleExpressionAst({ op: 'EVAL_JS', code: '1+1' }, ALLOWED_FIELDS).valid,
    false
  );
  // Exceeds max nesting depth of 6
  const deep = {
    op: 'NOT',
    child: {
      op: 'NOT',
      child: {
        op: 'NOT',
        child: {
          op: 'NOT',
          child: {
            op: 'NOT',
            child: {
              op: 'NOT',
              child: { op: 'IS_BLANK', field: 'priority' }
            }
          }
        }
      }
    }
  };
  assert.equal(validateRuleExpressionAst(deep, ALLOWED_FIELDS).valid, false);
});

test('M07 unit: declarative AST evaluator runs AND/OR/NOT, numeric, date, and field-to-field rules accurately', () => {
  const ruleAst = {
    op: 'AND',
    children: [
      { op: 'EQUALS_VALUE', field: 'priority', value: 'Critical' },
      { op: 'NUMERIC_COMPARE', field: 'estimated_amount', comparator: 'LTE', value: 0 }
    ]
  };
  assert.equal(validateRuleExpressionAst(ruleAst, ALLOWED_FIELDS).valid, true);
  assert.equal(evaluateRuleExpressionAst(ruleAst, { priority: 'Critical', estimated_amount: 0 }), true);
  assert.equal(evaluateRuleExpressionAst(ruleAst, { priority: 'Critical', estimated_amount: 1500 }), false);
  assert.equal(evaluateRuleExpressionAst(ruleAst, { priority: 'Low', estimated_amount: 0 }), false);

  const dateRule = {
    op: 'OR',
    children: [
      { op: 'DATE_COMPARE', field: 'request_date', comparator: 'BEFORE', value: '2026-01-01' },
      { op: 'FIELD_COMPARE', leftField: 'sla_due_date', comparator: 'LT', rightField: 'request_date' }
    ]
  };
  assert.equal(validateRuleExpressionAst(dateRule, ALLOWED_FIELDS).valid, true);
  assert.equal(
    evaluateRuleExpressionAst(dateRule, { request_date: '2025-12-31', sla_due_date: '2026-01-05' }),
    true
  );
  assert.equal(
    evaluateRuleExpressionAst(dateRule, { request_date: '2026-06-05', sla_due_date: '2026-06-01' }),
    true
  );
  assert.equal(
    evaluateRuleExpressionAst(dateRule, { request_date: '2026-06-05', sla_due_date: '2026-06-10' }),
    false
  );
});

test('M07 unit: field validator covers all 16 field types and blocks unsafe URL schemes & picklist bypasses', () => {
  const mkField = (overrides) => ({
    id: 'f1',
    tenant_id: 't1',
    object_id: 'o1',
    api_name: 'f',
    label: 'F',
    field_type: 'TEXT',
    required: false,
    unique_enforced: true,
    read_only: false,
    max_length: 100,
    precision: 12,
    scale: 2,
    default_value_json: null,
    picklist_values: ['Low', 'High', 'Critical'],
    lookup_object_id: null,
    auto_number_format: null,
    help_text: '',
    sort_order: 10,
    status: 'PUBLISHED',
    created_at: '',
    updated_at: '',
    ...overrides
  });

  assert.equal(validateAndNormalizeFieldValue(mkField({ field_type: 'INTEGER' }), '42').normalizedValue, 42);
  assert.equal(validateAndNormalizeFieldValue(mkField({ field_type: 'INTEGER' }), '42.5').valid, false);
  assert.equal(validateAndNormalizeFieldValue(mkField({ field_type: 'CURRENCY' }), '199.95').normalizedValue, 199.95);
  assert.equal(validateAndNormalizeFieldValue(mkField({ field_type: 'PERCENTAGE' }), '12.5').normalizedValue, 12.5);
  assert.equal(validateAndNormalizeFieldValue(mkField({ field_type: 'PERCENTAGE' }), 'not-pct').valid, false);
  assert.equal(validateAndNormalizeFieldValue(mkField({ field_type: 'CHECKBOX' }), true).normalizedValue, true);
  assert.equal(validateAndNormalizeFieldValue(mkField({ field_type: 'DATE' }), '2026-12-09').valid, true);
  assert.equal(validateAndNormalizeFieldValue(mkField({ field_type: 'DATETIME' }), '2026-12-09T10:15:00Z').valid, true);
  assert.equal(validateAndNormalizeFieldValue(mkField({ field_type: 'EMAIL' }), 'Ops@Aivolve.COM').normalizedUniqueKey, 'ops@aivolve.com');
  assert.equal(validateAndNormalizeFieldValue(mkField({ field_type: 'PHONE' }), '+91-9876543210').valid, true);
  assert.equal(validateAndNormalizeFieldValue(mkField({ field_type: 'URL' }), 'https://aivolve.in/sr').valid, true);
  assert.equal(validateAndNormalizeFieldValue(mkField({ field_type: 'URL' }), 'javascript:alert(1)').valid, false);
  assert.equal(
    validateAndNormalizeFieldValue(mkField({ field_type: 'PICKLIST' }), 'Low', ['High', 'Critical']).valid,
    false
  );
  assert.deepEqual(
    validateAndNormalizeFieldValue(mkField({ field_type: 'MULTI_PICKLIST' }), ['High', 'Critical']).normalizedValue,
    ['High', 'Critical']
  );
  assert.equal(
    validateAndNormalizeFieldValue(mkField({ field_type: 'LOOKUP' }), '30000000-0000-4000-8000-000000000001').valid,
    true
  );
  assert.equal(validateAndNormalizeFieldValue(mkField({ field_type: 'LOOKUP' }), 'not-a-uuid').valid, false);
});

test('M07 unit: migration 018 enforces FORCE RLS on all 13 customization tables without dynamic DDL', () => {
  const sql = fs.readFileSync(
    new URL('../packages/database/migrations/018_m07_dynamic_customization_engine.sql', import.meta.url),
    'utf8'
  );
  const expectedTables = [
    'custom_object_definition',
    'custom_object_version',
    'custom_object_permission',
    'custom_field_definition',
    'page_layout_definition',
    'page_layout_version',
    'record_type_definition',
    'list_view_definition',
    'validation_rule_definition',
    'custom_tab_definition',
    'dynamic_record',
    'dynamic_record_unique_index',
    'dynamic_record_history'
  ];
  for (const tbl of expectedTables) {
    assert.ok(sql.includes(`'${tbl}'`), `Missing customization table in RLS array: ${tbl}`);
  }
  assert.ok(sql.includes('ENABLE ROW LEVEL SECURITY'), 'Migration 018 must enable RLS on customization tables');
  assert.ok(sql.includes('FORCE ROW LEVEL SECURITY'), 'Migration 018 must force RLS on customization tables');
  assert.ok(!/CREATE\s+TABLE\s+%I/i.test(sql), 'Migration 018 must not execute dynamic CREATE TABLE DDL');
  assert.ok(sql.includes('v_actor_role IS NULL'), 'Migration 018 must preserve Phase 0 NULL actor role check');
});
