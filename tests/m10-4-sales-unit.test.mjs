import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateGstTaxBreakdown,
  parseDecimalScaled
} from '../packages/shared-types/dist/index.js';
import { allocateSalesSnapshot } from '../apps/api/dist/sales/sales-amounts.js';
const tax = (unitPrice, quantity, taxInclusive = false, supplyType = 'INTRA_STATE') =>
  calculateGstTaxBreakdown({
    taxRateId: 'qa',
    taxCode: 'GST18',
    taxType: 'GST',
    ratePercent: '18',
    cgstPercent: '9',
    sgstPercent: '9',
    igstPercent: '18',
    cessPercent: '0',
    roundingMode: 'HALF_UP',
    roundingScale: 2,
    unitPrice,
    quantity,
    taxInclusive,
    supplyType
  });
test('sales GST preserves paise for inclusive, exclusive and interstate goods', () => {
  const exclusive = tax('10.25', '3');
  assert.equal(exclusive.gross_amount, '36.29');
  assert.equal(exclusive.taxable_amount, '30.75');
  const inclusive = tax('118', '2', true);
  assert.equal(inclusive.taxable_amount, '200.00');
  assert.equal(inclusive.cgst_amount, '18.00');
  assert.equal(inclusive.sgst_amount, '18.00');
  const interstate = tax('100', '1', false, 'INTER_STATE');
  assert.equal(interstate.igst_amount, '18.00');
  assert.equal(interstate.cgst_amount, '0.00');
});
test('partial sales snapshot allocation conserves every original component and final remainder', () => {
  const source = tax('0.07', '3');
  const allocated = [];
  for (let i = 0; i < 3; i++)
    allocated.push(allocateSalesSnapshot(source, allocated, BigInt(3 - i) * 1000000n, 1000000n));
  for (const f of [
    'taxable_amount',
    'cgst_amount',
    'sgst_amount',
    'igst_amount',
    'cess_amount',
    'total_tax_amount',
    'gross_amount'
  ])
    assert.equal(
      allocated.reduce((s, p) => s + parseDecimalScaled(p[f], 4), 0n),
      parseDecimalScaled(source[f], 4)
    );
  for (const p of allocated)
    assert.equal(
      parseDecimalScaled(p.gross_amount, 4),
      parseDecimalScaled(p.taxable_amount, 4) + parseDecimalScaled(p.total_tax_amount, 4)
    );
});
test('sales snapshot allocation rejects over-credit and zero quantities', () => {
  const s = tax('100', '1');
  assert.throws(() => allocateSalesSnapshot(s, [], 1000000n, 1000001n), RangeError);
  assert.throws(() => allocateSalesSnapshot(s, [], 1000000n, 0n), RangeError);
});

test('monthly orders aggregate every record by calendar month, exact decimal values, and only linked posted invoices', async () => {
  const { SalesDocumentService } = await import('../apps/api/dist/sales/sales-document.service.js');
  const calls = [];
  const ctx = { tenantId: 'tenant-a' };
  const service = {
    common: { assertScope: async (_c, x, warehouse) => { assert.equal(x, ctx); assert.equal(warehouse, 'wh-a'); } },
    metadata: async (_c, _x, kind) => ({ flsMap: kind }),
    adapter: { isCoreFieldReadable: () => true }
  };
  const c = { query: async (sql, args) => {
    calls.push({sql,args});
    return { rows: calls.length === 1 ? [
      {month: 1, status: 'DRAFT', count: 2, total: '10.0001'},
      {month: 1, status: 'CONFIRMED', count: 3, total: '20.0002'},
      {month: 12, status: 'CANCELLED', count: 1, total: '15.0000'}
    ] : [{month: 2, total: '50.1234'}] };
  }};
  const result = await SalesDocumentService.prototype.monthlyOrders.call(service,c,ctx,'wh-a',2026);
  assert.equal(result.months.length,12);
  assert.deepEqual(result.months[0],{month:1,states:[{status:'DRAFT',count:2},{status:'CONFIRMED',count:3}],orderAmount:'30.0003',linkedPostedInvoiceAmount:'0.0000'});
  assert.equal(result.months[1].linkedPostedInvoiceAmount,'50.1234');
  assert.equal(result.months[11].orderAmount,'15.0000');
  assert.deepEqual(calls[0].args,['tenant-a','wh-a','2026-01-01','2027-01-01',true]);
  assert.match(calls[0].sql,/tenant_id=\$1 AND warehouse_id=\$2 AND kind='ORDER'/);
  assert.match(calls[1].sql,/inv.status='POSTED'/);
  assert.match(calls[1].sql,/ord.id=inv.order_id/);
  assert.match(calls[1].sql,/ord.warehouse_id=inv.warehouse_id/);
});

test('monthly orders enforce warehouse and invoice/total permissions instead of fabricating zero', async () => {
  const { SalesDocumentService } = await import('../apps/api/dist/sales/sales-document.service.js');
  const { ForbiddenException } = await import('@nestjs/common');
  let queries = 0;
  const c = { query: async (_s, args) => { queries++; assert.equal(args[4],false); return {rows: [{month:1,status:'DRAFT',count:1,total:null}]}; }};
  const service = {
    common: { assertScope: async () => {} },
    metadata: async (_c, _x, kind) => { if(kind === 'INVOICE') throw new ForbiddenException(); return {flsMap:{}}; },
    adapter: { isCoreFieldReadable: () => false }
  };
  const summary = await SalesDocumentService.prototype.monthlyOrders.call(service,c,{tenantId:'a'},'w',2026);
  assert.equal(queries,1);
  assert.equal(summary.months[0].states[0].count,1);
  assert.ok(summary.months.every(m => m.orderAmount === null && m.linkedPostedInvoiceAmount === null));
  service.common.assertScope = async () => { throw new ForbiddenException(); };
  await assert.rejects(SalesDocumentService.prototype.monthlyOrders.call(service,c,{tenantId:'a'},'w',2026), ForbiddenException);
  assert.equal(queries,1);
});
