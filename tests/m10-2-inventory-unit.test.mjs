import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  calculateMovingWeightedAverageInbound,
  calculateMovingWeightedAverageOutbound,
  classifyStockLevel,
  consumeFifoCostLayers,
  convertUomQuantityExact
} from '../packages/shared-types/dist/index.js';

test('M10.2 unit: Moving Weighted Average computes exact BigInt costs and clears residual on full issue', () => {
  // Batch 1: 10 units @ 100.0000 => valuation 1000.0000
  const r1 = calculateMovingWeightedAverageInbound({
    existingQty: '0',
    existingValuationTotal: '0',
    receiptQty: '10',
    receiptUnitCost: '100.0000'
  });
  assert.equal(r1.newQty, '10.000000');
  assert.equal(r1.newValuationTotal, '1000.0000');
  assert.equal(r1.newAvgUnitCost, '100.0000');

  // Batch 2: 20 units @ 130.0000 => total 2600.0000; combined 30 units = 3600.0000 => avg 120.0000
  const r2 = calculateMovingWeightedAverageInbound({
    existingQty: r1.newQty,
    existingValuationTotal: r1.newValuationTotal,
    receiptQty: '20',
    receiptUnitCost: '130.0000'
  });
  assert.equal(r2.newQty, '30.000000');
  assert.equal(r2.newValuationTotal, '3600.0000');
  assert.equal(r2.newAvgUnitCost, '120.0000');

  // Issue 7 units from repeating MWA cost scenario (create repeating fraction first: +3 units @ 100 => 33 units, val 3900 => 118.181818...)
  const r3 = calculateMovingWeightedAverageInbound({
    existingQty: r2.newQty,
    existingValuationTotal: r2.newValuationTotal,
    receiptQty: '3',
    receiptUnitCost: '100.0000'
  });
  assert.equal(r3.newQty, '33.000000');
  assert.equal(r3.newValuationTotal, '3900.0000');

  const out1 = calculateMovingWeightedAverageOutbound({
    existingQty: r3.newQty,
    existingValuationTotal: r3.newValuationTotal,
    issueQty: '11'
  });
  assert.equal(out1.issueTotalCost, '1300.0000');
  assert.equal(out1.newQty, '22.000000');
  assert.equal(out1.newValuationTotal, '2600.0000');

  // Issuing exact remaining balance must drain valuation to exact 0.0000 with zero residual dust
  const outAll = calculateMovingWeightedAverageOutbound({
    existingQty: out1.newQty,
    existingValuationTotal: out1.newValuationTotal,
    issueQty: out1.newQty
  });
  assert.equal(outAll.newQty, '0.000000');
  assert.equal(outAll.newValuationTotal, '0.0000');
  assert.equal(outAll.issueTotalCost, '2600.0000');

  assert.throws(
    () =>
      calculateMovingWeightedAverageOutbound({
        existingQty: '5',
        existingValuationTotal: '500',
        issueQty: '6'
      }),
    /Insufficient stock balance/i
  );
});

test('M10.2 unit: FIFO cost layer allocator consumes oldest layers first and rejects shortage', () => {
  const res = consumeFifoCostLayers({
    layers: [
      { id: 'layer-2', remainingQty: '15.000000', unitCost: '140.0000', receivedAt: '2026-04-02T10:00:00Z' },
      { id: 'layer-1', remainingQty: '10.000000', unitCost: '100.0000', receivedAt: '2026-04-01T09:00:00Z' }
    ],
    requestedQty: '18'
  });

  assert.equal(res.allocations.length, 2);
  assert.equal(res.allocations[0].costLayerId, 'layer-1');
  assert.equal(res.allocations[0].consumedQty, '10.000000');
  assert.equal(res.allocations[0].remainingAfter, '0.000000');
  assert.equal(res.allocations[1].costLayerId, 'layer-2');
  assert.equal(res.allocations[1].consumedQty, '8.000000');
  assert.equal(res.allocations[1].remainingAfter, '7.000000');
  // 10 * 100 + 8 * 140 = 1000 + 1120 = 2120.0000; weighted avg = 2120 / 18 = 117.7778
  assert.equal(res.totalCost, '2120.0000');
  assert.equal(res.weightedAvgUnitCost, '117.7778');

  assert.throws(
    () =>
      consumeFifoCostLayers({
        layers: [{ id: 'l1', remainingQty: '4', unitCost: '50', receivedAt: '2026-04-01T00:00:00Z' }],
        requestedQty: '5'
      }),
    /Insufficient FIFO cost layer quantity/i
  );
});

test('M10.2 unit: Stock threshold alert classification and exact UOM preservation', () => {
  assert.equal(
    classifyStockLevel({ availableQty: '0', minStockLevel: '5', reorderLevel: '10' }),
    'OUT_OF_STOCK'
  );
  assert.equal(
    classifyStockLevel({ availableQty: '5', minStockLevel: '5', reorderLevel: '10' }),
    'LOW_STOCK'
  );
  assert.equal(
    classifyStockLevel({ availableQty: '9', minStockLevel: '5', reorderLevel: '10' }),
    'REORDER'
  );
  assert.equal(
    classifyStockLevel({ availableQty: '25', minStockLevel: '5', reorderLevel: '10', maxStockLevel: '50' }),
    'IN_STOCK'
  );
  assert.equal(
    classifyStockLevel({ availableQty: '60', minStockLevel: '5', reorderLevel: '10', maxStockLevel: '50' }),
    'OVER_STOCK'
  );

  // Conversion from Case (factor 12) to Piece must stay integer exact for whole Piece products
  const uomConv = convertUomQuantityExact({
    quantity: '5',
    fromConversionFactorToBase: '12',
    toConversionFactorToBase: '1',
    toDecimalAllowed: false,
    toDecimalPlaces: 0,
    fromDecimalAllowed: false,
    fromDecimalPlaces: 0,
    fromUomCode: 'CASE',
    toUomCode: 'PCS'
  });
  assert.equal(uomConv.convertedQuantity, '60');
});

test('M10.2 unit: migration 026 enforces FORCE RLS, append-only ledger/valuation triggers, and isolated feature activation', () => {
  const sql = fs.readFileSync(
    path.resolve('packages/database/migrations/026_m10_2_inventory_management.sql'),
    'utf8'
  );
  assert.match(sql, /WHERE code IN \('inventory', 'warehouse_management'\)/);
  assert.doesNotMatch(sql, /sales_invoicing/);
  assert.doesNotMatch(sql, /gst_filing/);
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /trg_stock_ledger_immutable/);
  assert.match(sql, /trg_stock_serial_history_immutable/);
  assert.match(sql, /trg_inventory_valuation_history_immutable/);
  assert.match(sql, /trg_inventory_tx_immutable/);
  assert.match(sql, /REVOKE ALL ON sv_data\.%I FROM PUBLIC, sv_tenant_api, sv_platform_api, sv_auth_api, sv_worker_api/);
});
