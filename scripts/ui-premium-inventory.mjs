import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import ts from 'typescript';

// Inventory the immutable baseline rather than whichever files are currently edited.
const baseline = '91e685e891eb72eec3bd91871485c3c2f2207b8c';
const files = execFileSync(
  'git',
  ['ls-tree', '-r', '--name-only', baseline, 'apps/client-web/src', 'packages/ui/src'],
  { encoding: 'utf8' }
)
  .trim()
  .split('\n')
  .filter((f) => /\.tsx$/.test(f));
const inventory = files.map((path) => {
  const source = execFileSync('git', ['show', `${baseline}:${path}`], { encoding: 'utf8' });
  const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const labels = new Set(),
    controls = [],
    requests = new Set();
  function visit(node) {
    if (ts.isJsxText(node) && node.text.trim()) labels.add(node.text.trim().replace(/\s+/g, ' '));
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(tree);
      if (['input', 'select', 'textarea', 'button', 'form', 'fieldset'].includes(tag))
        controls.push(node.getText(tree));
    }
    if (ts.isCallExpression(node) && /\bapi\./.test(node.expression.getText(tree)))
      requests.add(node.getText(tree));
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return {
    path,
    sha256: createHash('sha256').update(source).digest('hex'),
    labels: [...labels],
    controls,
    requests: [...requests]
  };
});
mkdirSync('docs/qa/evidence/premium-v3', { recursive: true });
writeFileSync(
  'docs/qa/evidence/premium-v3/baseline-inventory.json',
  JSON.stringify(
    {
      baseline,
      scope:
        'Every baseline Client Portal/shared JSX label, form control/validation expression, API call expression and file digest. Server authorization remains authoritative.',
      files: inventory
    },
    null,
    2
  )
);
console.info(`Inventoried ${inventory.length} baseline components`);
