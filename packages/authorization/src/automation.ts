import type { ValidationRuleNode, WorkflowGraphDto, WorkflowNodeDto } from '@sv/shared-types';
import { validateRuleExpressionAst } from './customization.js';

export interface WorkflowGraphValidationResult {
  valid: boolean;
  errors: string[];
}

const VALID_NODE_TYPES = new Set(['START', 'DECISION', 'ACTION', 'APPROVAL', 'WAIT', 'END']);
const EXTERNAL_MESSAGING_ACTIONS = new Set(['EMAIL_STUB', 'SMS_STUB', 'WHATSAPP_STUB']);

/**
 * Validates Visual Flow Builder graphs before activation or publication.
 * Prevents invalid node types, dangling connections, uncontrolled cycles,
 * unreachable nodes, missing END paths, and unsafe condition expressions.
 */
export function validateWorkflowGraph(
  graph: WorkflowGraphDto,
  allowedFieldNames: ReadonlySet<string> = new Set(['name', 'record_number'])
): WorkflowGraphValidationResult {
  const errors: string[] = [];

  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    return { valid: false, errors: ['Workflow graph must provide nodes and edges arrays'] };
  }
  if (graph.nodes.length === 0 || graph.nodes.length > 60) {
    return { valid: false, errors: ['Workflow graph must contain between 1 and 60 nodes'] };
  }
  if (graph.edges.length > 120) {
    return { valid: false, errors: ['Workflow graph exceeds maximum 120 edges'] };
  }

  const nodeMap = new Map<string, WorkflowNodeDto>();
  const startNodes: WorkflowNodeDto[] = [];
  const endNodes: WorkflowNodeDto[] = [];

  for (const node of graph.nodes) {
    if (!node.id || !/^[A-Za-z0-9_-]{1,64}$/.test(node.id)) {
      errors.push(`Invalid node id: ${String(node.id)}`);
      continue;
    }
    if (nodeMap.has(node.id)) {
      errors.push(`Duplicate node id: ${node.id}`);
      continue;
    }
    if (!VALID_NODE_TYPES.has(node.type)) {
      errors.push(`Invalid node type: ${String(node.type)}`);
      continue;
    }
    nodeMap.set(node.id, node);
    if (node.type === 'START') startNodes.push(node);
    if (node.type === 'END') endNodes.push(node);

    // Validate condition ASTs and action configurations per node
    if (node.type === 'DECISION') {
      const outcomes = node.config?.outcomes ?? [];
      if (outcomes.length === 0 && node.config?.conditionAst) {
        const res = validateRuleExpressionAst(node.config.conditionAst, allowedFieldNames);
        if (!res.valid) errors.push(`Decision ${node.id}: ${res.error}`);
      }
      for (const out of outcomes) {
        if (out.conditionAst) {
          const res = validateRuleExpressionAst(out.conditionAst as ValidationRuleNode, allowedFieldNames);
          if (!res.valid) errors.push(`Decision ${node.id} outcome "${out.name}": ${res.error}`);
        }
      }
    }
    if (node.type === 'ACTION') {
      const kind = node.config?.actionKind;
      if (!kind) {
        errors.push(`Action node ${node.id} is missing actionKind`);
      } else if (EXTERNAL_MESSAGING_ACTIONS.has(kind)) {
        errors.push(
          `Action node ${node.id} (${kind}) cannot be activated because external messaging providers are not configured`
        );
      }
    }
    if (node.type === 'APPROVAL' && !node.config?.approvalProcessId) {
      errors.push(`Approval node ${node.id} requires approvalProcessId`);
    }
    if (node.type === 'WAIT') {
      const waitMins = node.config?.waitMinutes ?? 0;
      if (typeof waitMins !== 'number' || waitMins < 0 || waitMins > 43200) {
        errors.push(`Wait node ${node.id} waitMinutes must be between 0 and 43200 minutes`);
      }
    }
  }

  if (startNodes.length !== 1) {
    errors.push(`Workflow must have exactly 1 START node (found ${startNodes.length})`);
  }
  if (endNodes.length < 1) {
    errors.push('Workflow must have at least 1 END node');
  }

  const outAdj = new Map<string, string[]>();
  const inCount = new Map<string, number>();
  for (const id of nodeMap.keys()) {
    outAdj.set(id, []);
    inCount.set(id, 0);
  }

  const edgeIds = new Set<string>();
  for (const edge of graph.edges) {
    if (!edge.id || edgeIds.has(edge.id)) {
      errors.push(`Duplicate or empty edge id: ${String(edge.id)}`);
      continue;
    }
    edgeIds.add(edge.id);
    const src = nodeMap.get(edge.source);
    const dst = nodeMap.get(edge.target);
    if (!src || !dst) {
      errors.push(`Edge ${edge.id} connects unknown nodes (${edge.source} -> ${edge.target})`);
      continue;
    }
    if (edge.source === edge.target) {
      errors.push(`Edge ${edge.id} forms an invalid self-loop on ${edge.source}`);
      continue;
    }
    if (src.type === 'END') {
      errors.push(`END node ${src.id} cannot have outgoing edges`);
    }
    if (dst.type === 'START') {
      errors.push(`START node ${dst.id} cannot have incoming edges`);
    }
    outAdj.get(src.id)!.push(dst.id);
    inCount.set(dst.id, (inCount.get(dst.id) ?? 0) + 1);
  }

  if (startNodes[0]) {
    const startId = startNodes[0].id;
    if ((outAdj.get(startId)?.length ?? 0) === 0) {
      errors.push('START node must connect to at least one downstream node');
    }

    // BFS reachability from START
    const reachable = new Set<string>();
    const queue = [startId];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      if (reachable.has(curr)) continue;
      reachable.add(curr);
      for (const next of outAdj.get(curr) ?? []) {
        if (!reachable.has(next)) queue.push(next);
      }
    }
    for (const id of nodeMap.keys()) {
      if (!reachable.has(id)) {
        errors.push(`Unreachable node detected: ${id}`);
      }
    }

    // Reject cycles via 3-color DFS
    const state = new Map<string, 0 | 1 | 2>();
    for (const id of nodeMap.keys()) state.set(id, 0);
    let cycleFound = false;
    function dfs(u: string) {
      if (cycleFound) return;
      state.set(u, 1);
      for (const v of outAdj.get(u) ?? []) {
        const s = state.get(v);
        if (s === 1) {
          cycleFound = true;
          errors.push(`Uncontrolled cycle detected involving node ${v}`);
          return;
        }
        if (s === 0) dfs(v);
      }
      state.set(u, 2);
    }
    dfs(startId);

    // Every reachable non-END node should have at least 1 outgoing edge (or lead to END)
    for (const node of graph.nodes) {
      if (reachable.has(node.id) && node.type !== 'END' && (outAdj.get(node.id)?.length ?? 0) === 0) {
        errors.push(`Node ${node.id} has no outgoing edge to an END node`);
      }
    }
  }

  return { valid: errors.length === 0, errors };
}
