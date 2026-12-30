import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import ts from 'typescript';
const baseline = 'e8f9be6a47f883cdb5aa1d9bafc56f58d9c3d212';
const source = readFileSync('apps/client-web/src/RdmsWorkspace.tsx', 'utf8');
const tree = ts.createSourceFile('workspace.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function literal(node) {
  if (ts.isStringLiteral(node)) return node.text;
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(literal);
  if (ts.isObjectLiteralExpression(node)) return Object.fromEntries(node.properties.filter(ts.isPropertyAssignment).map(property => [property.name.getText(tree).replaceAll("'", ''), literal(property.initializer)]));
  return node.getText(tree);
}
let groups;
function visit(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(tree) === 'NAVIGATION') groups = literal(node.initializer);
  ts.forEachChild(node, visit);
}
visit(tree);
const components = execFileSync('git', ['ls-tree','-r','--name-only',baseline,'apps/client-web/src','apps/platform-admin/src','packages/ui/src'], { encoding: 'utf8' }).trim().split('\n').filter(path => /\.tsx$/.test(path));
const inventory = components.map(path => {
  const text = readFileSync(path, 'utf8');
  return { path, lines: text.split('\n').length, controls: (text.match(/<(input|select|textarea|button)\b/g) ?? []).length, apiCalls: [...new Set([...text.matchAll(/\bapi\s*\.\s*(\w+)\s*\(/g)].map(match => match[1]))], keyboardHandlers: (text.match(/onKeyDown|addEventListener\(['"]keydown/g) ?? []).length, dirtySignals: (text.match(/onDirtyChange|beforeunload|window\.confirm/g) ?? []).length };
});
const evidence = 'docs/qa/evidence/premium-v3-ux-audit'; mkdirSync(evidence, { recursive: true });
const setupSource=readFileSync('apps/client-web/src/setup/SetupWorkspace.tsx','utf8').split('export const SETUP_ITEMS:')[1].split('interface SetupStats')[0];
const setupSections=[...setupSource.matchAll(/id: '([^']+)'[\s\S]*?title: '([^']+)'/g)].map(match=>({id:match[1],title:match[2]}));
writeFileSync(`${evidence}/source-inventory.json`, JSON.stringify({ baseline, groups, setupSections, routes: groups.flatMap(group => group.items.map(item => ({ ...item, group: group.label }))), components: inventory }, null, 2));
console.info(`${inventory.length} components; ${groups.flatMap(group => group.items).length} standard routes inventoried`);
