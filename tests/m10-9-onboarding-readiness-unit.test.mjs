import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const {
  MAX_CSV_ROWS,
  normalizeCsvHeader,
  parseCsvBoolean,
  parseCsvText,
  sanitizeCsvCell
} = await import('../apps/api/dist/onboarding-readiness/csv-import.helper.js');

test('M10.9 unit: parseCsvText parses RFC 4180 quoted fields, escaped quotes, and BOM', () => {
  const csv = '\uFEFFProduct Code,Name,Description\r\nPRD-1,"Rice, 5kg","Best ""A+"" Grade"\r\n';
  const parsed = parseCsvText(csv);
  assert.deepEqual(parsed.headers, ['product_code', 'name', 'description']);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].rowNumber, 2);
  assert.deepEqual(parsed.rows[0].values, {
    product_code: 'PRD-1',
    name: 'Rice, 5kg',
    description: 'Best "A+" Grade'
  });
});

test('M10.9 unit: parseCsvText rejects empty, duplicate headers, unterminated quotes, and row overflow', () => {
  assert.throws(() => parseCsvText(''), /empty/);
  assert.throws(() => parseCsvText('a,b\n'), /at least one data row/);
  assert.throws(() => parseCsvText('Code,code\n1,2\n'), /Duplicate CSV header/);
  assert.throws(() => parseCsvText('a,b\n"unterminated,2\n'), /Unterminated/);

  const tooManyRows = ['code', ...Array.from({ length: MAX_CSV_ROWS + 1 }, (_, i) => `C-${i}`)].join('\n');
  assert.throws(() => parseCsvText(tooManyRows), /exceeds maximum/);
});

test('M10.9 unit: sanitizeCsvCell neutralizes spreadsheet formula prefixes', () => {
  assert.equal(sanitizeCsvCell('=CMD()'), "'=CMD()");
  assert.equal(sanitizeCsvCell('+1+1'), "'+1+1");
  assert.equal(sanitizeCsvCell('-2+3'), "'-2+3");
  assert.equal(sanitizeCsvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(sanitizeCsvCell('hello, world'), '"hello, world"');
  assert.equal(normalizeCsvHeader('  Base-UOM Code '), 'base_uom_code');
  assert.equal(parseCsvBoolean('YES'), true);
  assert.equal(parseCsvBoolean('0'), false);
  assert.throws(() => parseCsvBoolean('maybe'), /Invalid boolean/);
});

test('M10.9 unit: controller enforces verifyTenantContext and service never mutates inventory_balance directly', () => {
  const ctrlSrc = fs.readFileSync(
    path.resolve('apps/api/src/onboarding-readiness/onboarding-readiness.controller.ts'),
    'utf8'
  );
  const svcSrc = fs.readFileSync(
    path.resolve('apps/api/src/onboarding-readiness/onboarding-readiness.service.ts'),
    'utf8'
  );

  const routeCount = (ctrlSrc.match(/@(Get|Post|Patch|Put|Delete)\(/g) ?? []).length;
  const guardCount = (ctrlSrc.match(/verifyTenantContext\(/g) ?? []).length;
  assert.equal(routeCount, 5);
  assert.equal(guardCount, 5);

  assert.match(ctrlSrc, /category:\s*'CORE_ADMIN'/);
  assert.match(ctrlSrc, /category:\s*'COMMERCIAL_MODULE'/);
  assert.match(ctrlSrc, /requireModuleImplemented:\s*true/);
  assert.match(ctrlSrc, /targetOrganizationId:/);
  assert.match(ctrlSrc, /targetWarehouseId:\s*data\.warehouseId/);

  assert.match(svcSrc, /executeIdempotent\(/);
  assert.match(svcSrc, /this\.inventoryTx\.createTransaction\(/);
  assert.doesNotMatch(svcSrc, /INSERT\s+INTO\s+sv_data\.inventory_balance/i);
  assert.doesNotMatch(svcSrc, /UPDATE\s+sv_data\.inventory_balance/i);
});
