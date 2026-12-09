import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  evaluateRuleExpressionAst,
  validateRuleExpressionAst,
  validateWorkflowGraph
} from '../packages/authorization/dist/index.js';

const ALLOWED_FIELDS = new Set([
  'name',
  'record_number',
  'estimated_amount',
  'status',
  'priority',
  'request_date'
]);

test('M08 unit: validateWorkflowGraph accepts valid branching Service Request flow', () => {
  const validGraph = {
    nodes: [
      { id: 'start_1', type: 'START', label: 'Start', x: 40, y: 100, config: {} },
      {
        id: 'dec_1',
        type: 'DECISION',
        label: 'Amount > 50000',
        x: 220,
        y: 100,
        config: {
          outcomes: [
            {
              name: 'HIGH',
              label: 'High Value',
              conditionAst: { op: 'NUMERIC_COMPARE', field: 'estimated_amount', comparator: 'GT', value: 50000 }
            }
          ]
        }
      },
      {
        id: 'app_1',
        type: 'APPROVAL',
        label: 'Manager Approval',
        x: 420,
        y: 60,
        config: { approvalProcessId: '11111111-1111-4111-8111-111111111111' }
      },
      {
        id: 'act_1',
        type: 'ACTION',
        label: 'Auto Approve',
        x: 420,
        y: 180,
        config: { actionKind: 'UPDATE_RECORD', fieldValuesJson: { status: 'Approved' } }
      },
      { id: 'end_1', type: 'END', label: 'End', x: 640, y: 120, config: {} }
    ],
    edges: [
      { id: 'e1', source: 'start_1', target: 'dec_1' },
      { id: 'e2', source: 'dec_1', target: 'app_1', outcome: 'HIGH' },
      { id: 'e3', source: 'dec_1', target: 'act_1', outcome: 'DEFAULT' },
      { id: 'e4', source: 'app_1', target: 'end_1' },
      { id: 'e5', source: 'act_1', target: 'end_1' }
    ]
  };
  const res = validateWorkflowGraph(validGraph, ALLOWED_FIELDS);
  assert.equal(res.valid, true, res.errors.join('; '));
  assert.equal(res.errors.length, 0);
});

test('M08 unit: validateWorkflowGraph rejects cycles, unreachable nodes, dangling edges, stub messaging & unsafe AST', () => {
  // Cycle
  const cyclic = validateWorkflowGraph(
    {
      nodes: [
        { id: 's', type: 'START', label: 'S', x: 0, y: 0, config: {} },
        { id: 'a', type: 'ACTION', label: 'A', x: 10, y: 0, config: { actionKind: 'SET_VARIABLE', variableName: 'x' } },
        { id: 'b', type: 'ACTION', label: 'B', x: 20, y: 0, config: { actionKind: 'SET_VARIABLE', variableName: 'y' } },
        { id: 'e', type: 'END', label: 'E', x: 30, y: 0, config: {} }
      ],
      edges: [
        { id: 'e1', source: 's', target: 'a' },
        { id: 'e2', source: 'a', target: 'b' },
        { id: 'e3', source: 'b', target: 'a' },
        { id: 'e4', source: 'b', target: 'e' }
      ]
    },
    ALLOWED_FIELDS
  );
  assert.equal(cyclic.valid, false);
  assert.ok(cyclic.errors.some((e) => e.toLowerCase().includes('cycle')));

  // Unreachable node & dangling edge
  const unreachable = validateWorkflowGraph(
    {
      nodes: [
        { id: 's', type: 'START', label: 'S', x: 0, y: 0, config: {} },
        { id: 'orphan', type: 'ACTION', label: 'Orphan', x: 10, y: 10, config: { actionKind: 'CREATE_NOTIFICATION' } },
        { id: 'e', type: 'END', label: 'E', x: 20, y: 0, config: {} }
      ],
      edges: [
        { id: 'e1', source: 's', target: 'e' },
        { id: 'e2', source: 'orphan', target: 'missing_node' }
      ]
    },
    ALLOWED_FIELDS
  );
  assert.equal(unreachable.valid, false);
  assert.ok(unreachable.errors.length >= 2);

  // Disabled external messaging stubs
  for (const kind of ['EMAIL_STUB', 'SMS_STUB', 'WHATSAPP_STUB']) {
    const stubRes = validateWorkflowGraph(
      {
        nodes: [
          { id: 's', type: 'START', label: 'S', x: 0, y: 0, config: {} },
          { id: 'a', type: 'ACTION', label: 'Stub', x: 10, y: 0, config: { actionKind: kind } },
          { id: 'e', type: 'END', label: 'E', x: 20, y: 0, config: {} }
        ],
        edges: [
          { id: 'e1', source: 's', target: 'a' },
          { id: 'e2', source: 'a', target: 'e' }
        ]
      },
      ALLOWED_FIELDS
    );
    assert.equal(stubRes.valid, false, `${kind} should fail validation when unconfigured`);
  }

  // Unsafe SQL / eval injection in decision outcome
  const unsafeAst = validateWorkflowGraph(
    {
      nodes: [
        { id: 's', type: 'START', label: 'S', x: 0, y: 0, config: {} },
        {
          id: 'd',
          type: 'DECISION',
          label: 'Unsafe',
          x: 10,
          y: 0,
          config: {
            outcomes: [
              {
                name: 'BAD',
                label: 'SQL Injection',
                conditionAst: { op: 'EQUALS_VALUE', field: 'status', value: "Approved'; DROP TABLE users; --" }
              }
            ]
          }
        },
        { id: 'e', type: 'END', label: 'E', x: 20, y: 0, config: {} }
      ],
      edges: [
        { id: 'e1', source: 's', target: 'd' },
        { id: 'e2', source: 'd', target: 'e', outcome: 'BAD' }
      ]
    },
    ALLOWED_FIELDS
  );
  assert.equal(unsafeAst.valid, false);
});

test('M08 unit: condition evaluator handles FIELD_CHANGED, PREVIOUS_VALUE & IN_LIST accurately', () => {
  const ast = {
    op: 'AND',
    children: [
      { op: 'FIELD_CHANGED', field: 'status' },
      { op: 'PREVIOUS_VALUE', field: 'status', value: 'Pending Approval' },
      { op: 'IN_LIST', field: 'priority', values: ['High', 'Critical'] }
    ]
  };
  assert.equal(validateRuleExpressionAst(ast, ALLOWED_FIELDS).valid, true);
  assert.equal(
    evaluateRuleExpressionAst(
      ast,
      { status: 'Approved', priority: 'High' },
      { status: 'Pending Approval', priority: 'High' }
    ),
    true
  );
  assert.equal(
    evaluateRuleExpressionAst(
      ast,
      { status: 'Pending Approval', priority: 'High' },
      { status: 'Pending Approval', priority: 'High' }
    ),
    false
  );
  assert.equal(
    evaluateRuleExpressionAst(
      ast,
      { status: 'Approved', priority: 'Low' },
      { status: 'Pending Approval', priority: 'Low' }
    ),
    false
  );
});

test('M08 unit: migrations 019-021 enforce FORCE RLS, least-privilege worker policies & monthly automation quota', () => {
  const sql = fs.readFileSync('packages/database/migrations/019_m08_workflow_approval_engine.sql', 'utf8');
  const sql20 = fs.readFileSync('packages/database/migrations/020_m08_1_worker_rls_and_grants.sql', 'utf8');
  const sql21 = fs.readFileSync('packages/database/migrations/021_m08_2_approval_member_resolver.sql', 'utf8');
  for (const tbl of [
    'workflow_definition',
    'workflow_version',
    'automation_outbox',
    'workflow_execution',
    'workflow_execution_step',
    'approval_process_definition',
    'approval_request',
    'approval_step_instance',
    'workflow_task',
    'in_app_notification'
  ]) {
    assert.ok(sql.includes(`'${tbl}'`), `Missing ${tbl} in migration 019 m08_tables RLS array`);
  }
  assert.ok(sql.includes("ALTER TABLE sv_data.%I FORCE ROW LEVEL SECURITY"));
  assert.ok(sql.includes("session_user <> 'sv_worker_api'"));
  assert.ok(sql.includes("'automation_executions'"));
  assert.ok(sql.includes('sv_worker_api'));
  assert.ok(!/ALTER ROLE\b.*\bBYPASSRLS/i.test(sql));
  assert.ok(sql20.includes('GRANT EXECUTE ON FUNCTION sv_control.request_user() TO sv_worker_api'));
  assert.ok(sql20.includes('GRANT EXECUTE ON FUNCTION sv_auth.is_user_active(uuid) TO sv_worker_api'));
  assert.ok(sql20.includes('CREATE POLICY worker_audit_insert ON sv_control.audit'));
  assert.ok(sql21.includes('sv_control.is_active_tenant_member'));
  assert.ok(sql21.includes('sv_control.resolve_role_approver_user_id'));
});
