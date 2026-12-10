import {
  divideBigIntWithRounding,
  formatScaledDecimal,
  parseDecimalScaled,
  parseExactDecimalStrict
} from './master-data.js';

export type ValuationMethod = 'FIFO' | 'MOVING_WEIGHTED_AVERAGE';

export type WarehouseLocationType =
  | 'AVAILABLE'
  | 'RESTRICTED'
  | 'DAMAGED'
  | 'EXPIRED'
  | 'QUARANTINE';

export type StockBucket =
  | 'SELLABLE'
  | 'DAMAGED'
  | 'EXPIRED'
  | 'QUARANTINED'
  | 'IN_TRANSIT';

export type InventoryTransactionType =
  | 'OPENING_STOCK'
  | 'GOODS_RECEIPT'
  | 'GOODS_ISSUE'
  | 'STOCK_ADJUSTMENT'
  | 'TRANSFER_DISPATCH'
  | 'TRANSFER_RECEIPT'
  | 'DAMAGE'
  | 'EXPIRY'
  | 'LOSS'
  | 'SALES_RETURN_RECEIPT'
  | 'PURCHASE_RETURN_ISSUE'
  | 'RESERVATION'
  | 'RESERVATION_RELEASE'
  | 'REVERSAL';

export type InventoryTransactionStatus =
  | 'DRAFT'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'POSTED'
  | 'CANCELLED'
  | 'REVERSED';

export type StockBatchStatus = 'ACTIVE' | 'QUARANTINED' | 'EXPIRED' | 'DEPLETED';

export type StockSerialStatus =
  | 'IN_STOCK'
  | 'RESERVED'
  | 'IN_TRANSIT'
  | 'ISSUED'
  | 'DAMAGED'
  | 'EXPIRED'
  | 'LOST'
  | 'QUARANTINED';

export type StockReservationStatus =
  | 'ACTIVE'
  | 'PARTIALLY_CONSUMED'
  | 'CONSUMED'
  | 'RELEASED'
  | 'EXPIRED';

export type StockTransferStatus =
  | 'DRAFT'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'DISPATCHED'
  | 'PARTIALLY_RECEIVED'
  | 'RECEIVED'
  | 'CANCELLED'
  | 'REVERSED';

export type PhysicalCountStatus =
  | 'DRAFT'
  | 'COUNTING'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'COMPLETED'
  | 'CANCELLED';

export type StockAlertStatus = 'OUT_OF_STOCK' | 'LOW_STOCK' | 'REORDER' | 'IN_STOCK' | 'OVER_STOCK';

export interface InventorySettingsDto {
  tenant_id: string;
  default_valuation_method: ValuationMethod;
  valuation_locked: boolean;
  allow_negative_stock: boolean;
  enforce_financial_year_opening: boolean;
  default_reservation_expiry_hours: number;
  near_expiry_alert_days: number;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface WarehouseLocationDto {
  id: string;
  tenant_id: string;
  organization_id: string;
  branch_id: string;
  warehouse_id: string;
  warehouse_name?: string;
  warehouse_code?: string;
  code: string;
  name: string;
  zone: string;
  rack: string;
  bin: string;
  location_type: WarehouseLocationType;
  is_default: boolean;
  record_type_id: string | null;
  owner_user_id: string;
  custom_data_json: Record<string, unknown>;
  active: boolean;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface StockBatchDto {
  id: string;
  tenant_id: string;
  product_id: string;
  product_code?: string;
  product_name?: string;
  batch_number: string;
  manufacturing_date: string | null;
  expiry_date: string | null;
  status: StockBatchStatus;
  notes: string;
  available_qty?: string;
  on_hand_qty?: string;
  created_at: string;
  updated_at: string;
}

export interface StockSerialDto {
  id: string;
  tenant_id: string;
  product_id: string;
  product_code?: string;
  product_name?: string;
  serial_number: string;
  organization_id: string | null;
  branch_id: string | null;
  warehouse_id: string | null;
  warehouse_name?: string | null;
  location_id: string | null;
  location_code?: string | null;
  batch_id: string | null;
  batch_number?: string | null;
  status: StockSerialStatus;
  unit_cost: string | null;
  reservation_id: string | null;
  last_transaction_id: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface StockSerialHistoryDto {
  id: string;
  tenant_id: string;
  serial_id: string;
  serial_number?: string;
  product_id: string;
  ledger_id: string | null;
  transaction_id: string;
  transaction_number?: string;
  from_warehouse_id: string | null;
  from_location_id: string | null;
  to_warehouse_id: string | null;
  to_location_id: string | null;
  from_status: string | null;
  to_status: string;
  actor_user_id: string;
  created_at: string;
}

export interface InventoryBalanceDto {
  id: string;
  tenant_id: string;
  organization_id: string;
  branch_id: string;
  warehouse_id: string;
  warehouse_code?: string;
  warehouse_name?: string;
  location_id: string;
  location_code?: string;
  location_name?: string;
  location_type?: WarehouseLocationType;
  product_id: string;
  product_code?: string;
  product_name?: string;
  base_uom_code?: string;
  batch_id: string | null;
  batch_number?: string | null;
  batch_expiry_date?: string | null;
  sellable_qty: string;
  reserved_qty: string;
  available_qty: string;
  damaged_qty: string;
  expired_qty: string;
  quarantined_qty: string;
  on_hand_qty: string;
  in_transit_qty: string;
  avg_unit_cost: string | null;
  valuation_total: string | null;
  last_movement_at: string | null;
  stock_status?: StockAlertStatus;
  alternate_equivalents?: Array<{ uom_id: string; uom_code: string; converted_available_qty: string }>;
}

export interface InventoryTransactionLineDto {
  id: string;
  tenant_id: string;
  transaction_id: string;
  line_number: number;
  product_id: string;
  product_code?: string;
  product_name?: string;
  location_id: string;
  location_code?: string;
  batch_id: string | null;
  batch_number?: string | null;
  input_uom_id: string;
  input_uom_code?: string;
  input_quantity: string;
  conversion_factor: string;
  base_quantity: string;
  direction: 1 | -1;
  target_bucket: StockBucket;
  unit_cost: string | null;
  total_cost: string | null;
  serial_numbers_json: string[];
  reservation_id: string | null;
  notes: string;
}

export interface InventoryTransactionDto {
  id: string;
  tenant_id: string;
  transaction_number: string;
  idempotency_key: string;
  transaction_type: InventoryTransactionType;
  sub_type: string | null;
  status: InventoryTransactionStatus;
  organization_id: string;
  branch_id: string;
  warehouse_id: string;
  warehouse_name?: string;
  financial_year_id: string | null;
  effective_date: string;
  reference_type: string | null;
  reference_id: string | null;
  reference_number: string | null;
  reversed_transaction_id: string | null;
  reversal_transaction_id: string | null;
  reason: string;
  remarks: string;
  posted_at: string | null;
  posted_by: string | null;
  record_type_id: string | null;
  owner_user_id: string;
  custom_data_json: Record<string, unknown>;
  version: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  lines?: InventoryTransactionLineDto[];
}

export interface StockLedgerDto {
  id: string;
  tenant_id: string;
  transaction_id: string;
  transaction_line_id: string;
  transaction_number: string;
  transaction_type: InventoryTransactionType;
  organization_id: string;
  branch_id: string;
  warehouse_id: string;
  warehouse_name?: string;
  location_id: string;
  location_code?: string;
  product_id: string;
  product_code?: string;
  product_name?: string;
  batch_id: string | null;
  batch_number?: string | null;
  serial_id: string | null;
  serial_number?: string | null;
  bucket: StockBucket;
  quantity_delta: string;
  unit_cost: string | null;
  total_cost: string | null;
  balance_after: string;
  effective_date: string;
  posted_at: string;
  actor_user_id: string;
  reason: string;
  reversed_ledger_id: string | null;
}

export interface InventoryCostLayerDto {
  id: string;
  tenant_id: string;
  organization_id: string;
  branch_id: string;
  warehouse_id: string;
  location_id: string;
  product_id: string;
  product_code?: string;
  product_name?: string;
  batch_id: string | null;
  source_ledger_id: string;
  original_qty: string;
  remaining_qty: string;
  unit_cost: string | null;
  received_at: string;
}

export interface InventoryValuationHistoryDto {
  id: string;
  tenant_id: string;
  ledger_id: string | null;
  transaction_id: string | null;
  warehouse_id: string | null;
  product_id: string | null;
  product_code?: string;
  product_name?: string;
  valuation_method: ValuationMethod;
  event_type:
    | 'RECEIPT'
    | 'ISSUE'
    | 'TRANSFER_IN'
    | 'TRANSFER_OUT'
    | 'REVERSAL'
    | 'METHOD_MIGRATION'
    | 'ROUNDING_RESIDUAL';
  quantity: string;
  unit_cost: string | null;
  total_cost: string | null;
  valuation_after: string | null;
  accounting_event_json: Record<string, unknown>;
  actor_user_id: string;
  created_at: string;
}

export interface StockReservationDto {
  id: string;
  tenant_id: string;
  reservation_number: string;
  organization_id: string;
  branch_id: string;
  warehouse_id: string;
  warehouse_name?: string;
  location_id: string;
  location_code?: string;
  product_id: string;
  product_code?: string;
  product_name?: string;
  batch_id: string | null;
  batch_number?: string | null;
  serial_id: string | null;
  reference_type: string;
  reference_id: string | null;
  reference_number: string | null;
  reserved_qty: string;
  consumed_qty: string;
  remaining_qty: string;
  status: StockReservationStatus;
  expires_at: string;
  created_by: string;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface StockTransferLineDto {
  id: string;
  tenant_id: string;
  transfer_id: string;
  line_number: number;
  product_id: string;
  product_code?: string;
  product_name?: string;
  source_location_id: string;
  source_location_code?: string;
  dest_location_id: string;
  dest_location_code?: string;
  batch_id: string | null;
  batch_number?: string | null;
  input_uom_id: string;
  input_uom_code?: string;
  conversion_factor: string;
  requested_base_qty: string;
  dispatched_base_qty: string;
  received_base_qty: string;
  shortage_base_qty: string;
  damaged_base_qty: string;
  unit_cost: string | null;
  serial_numbers_json: string[];
  dispatched_serial_numbers_json: string[];
  received_serial_numbers_json: string[];
}

export interface StockTransferDto {
  id: string;
  tenant_id: string;
  transfer_number: string;
  idempotency_key: string;
  status: StockTransferStatus;
  organization_id: string;
  source_branch_id: string;
  source_warehouse_id: string;
  source_warehouse_name?: string;
  dest_branch_id: string;
  dest_warehouse_id: string;
  dest_warehouse_name?: string;
  dispatch_transaction_id: string | null;
  dispatched_at: string | null;
  received_at: string | null;
  notes: string;
  record_type_id: string | null;
  owner_user_id: string;
  custom_data_json: Record<string, unknown>;
  version: number;
  created_at: string;
  updated_at: string;
  lines?: StockTransferLineDto[];
}

export interface PhysicalStockCountLineDto {
  id: string;
  tenant_id: string;
  count_id: string;
  product_id: string;
  product_code?: string;
  product_name?: string;
  location_id: string;
  location_code?: string;
  batch_id: string | null;
  batch_number?: string | null;
  expected_qty: string;
  counted_qty: string | null;
  variance_qty: string;
  unit_cost: string | null;
  recount_required: boolean;
  notes: string;
}

export interface PhysicalStockCountDto {
  id: string;
  tenant_id: string;
  count_number: string;
  status: PhysicalCountStatus;
  organization_id: string;
  branch_id: string;
  warehouse_id: string;
  warehouse_name?: string;
  location_id: string | null;
  snapshot_at: string;
  adjustment_transaction_id: string | null;
  notes: string;
  record_type_id: string | null;
  owner_user_id: string;
  custom_data_json: Record<string, unknown>;
  version: number;
  created_at: string;
  updated_at: string;
  lines?: PhysicalStockCountLineDto[];
}

export interface InventoryReconciliationRowDto {
  balance_key: string;
  warehouse_id: string;
  warehouse_name: string;
  location_id: string;
  location_code: string;
  product_id: string;
  product_code: string;
  product_name: string;
  batch_id: string | null;
  batch_number: string | null;
  balance_on_hand_qty: string;
  ledger_sum_qty: string;
  qty_variance: string;
  balance_valuation_total: string | null;
  fifo_open_layers_total: string | null;
  valuation_variance: string | null;
  reconciled: boolean;
}

export interface InventoryDashboardDto {
  settings: InventorySettingsDto;
  cost_visible: boolean;
  summary: {
    total_skus_with_stock: number;
    total_on_hand_qty: string;
    total_available_qty: string;
    total_reserved_qty: string;
    total_in_transit_qty: string;
    total_damaged_qty: string;
    total_expired_qty: string;
    total_quarantined_qty: string;
    total_valuation: string | null;
    low_stock_count: number;
    out_of_stock_count: number;
    near_expiry_count: number;
    expired_batch_count: number;
    active_reservations_count: number;
    open_transfers_count: number;
  };
  low_stock_alerts: Array<{
    product_id: string;
    product_code: string;
    product_name: string;
    total_available_qty: string;
    min_stock_level: string;
    reorder_level: string;
    status: StockAlertStatus;
  }>;
  expiry_alerts: Array<{
    batch_id: string;
    product_id: string;
    product_code: string;
    product_name: string;
    batch_number: string;
    expiry_date: string;
    days_remaining: number;
    available_qty: string;
    is_expired: boolean;
  }>;
}

/**
 * Classifies product stock level against min_stock_level, reorder_level, and max_stock_level
 * using exact scale-6 arithmetic (no JS floating point).
 */
export function classifyStockLevel(params: {
  availableQty: string | number;
  minStockLevel: string | number;
  reorderLevel: string | number;
  maxStockLevel?: string | number | null;
}): StockAlertStatus {
  const avail = parseDecimalScaled(params.availableQty, 6);
  if (avail <= 0n) return 'OUT_OF_STOCK';
  const minLvl = parseDecimalScaled(params.minStockLevel ?? '0', 6);
  const reorderLvl = parseDecimalScaled(params.reorderLevel ?? '0', 6);
  if (minLvl > 0n && avail <= minLvl) return 'LOW_STOCK';
  if (reorderLvl > 0n && avail <= reorderLvl) return 'REORDER';
  if (params.maxStockLevel !== undefined && params.maxStockLevel !== null && String(params.maxStockLevel).trim() !== '') {
    const maxLvl = parseDecimalScaled(params.maxStockLevel, 6);
    if (maxLvl > 0n && avail > maxLvl) return 'OVER_STOCK';
  }
  return 'IN_STOCK';
}

/**
 * Calculates Moving Weighted Average after an INBOUND receipt using exact BigInt math.
 * Quantities are scaled at 10^6, costs at 10^4.
 */
export function calculateMovingWeightedAverageInbound(params: {
  existingQty: string | number;
  existingValuationTotal: string | number;
  receiptQty: string | number;
  receiptUnitCost: string | number;
}): {
  receiptTotalCost: string;
  newQty: string;
  newValuationTotal: string;
  newAvgUnitCost: string;
  roundingResidual: string;
} {
  const oldQty6 = parseExactDecimalStrict(params.existingQty, 6);
  const oldVal4 = parseExactDecimalStrict(params.existingValuationTotal, 4);
  const recQty6 = parseExactDecimalStrict(params.receiptQty, 6);
  const recUnitCost4 = parseExactDecimalStrict(params.receiptUnitCost, 4);
  if (recQty6 <= 0n) {
    throw new Error('Receipt quantity must be greater than zero');
  }
  if (recUnitCost4 < 0n) {
    throw new Error('Receipt unit cost cannot be negative');
  }

  const receiptTotal4 = divideBigIntWithRounding(recQty6 * recUnitCost4, 1_000_000n, 'HALF_UP');
  const newQty6 = oldQty6 + recQty6;
  const newVal4 = oldVal4 + receiptTotal4;
  const newAvg4 =
    newQty6 > 0n
      ? divideBigIntWithRounding(newVal4 * 1_000_000n, newQty6, 'HALF_UP')
      : 0n;
  const impliedTotal4 = divideBigIntWithRounding(newQty6 * newAvg4, 1_000_000n, 'HALF_UP');
  const residual4 = newVal4 - impliedTotal4;

  return {
    receiptTotalCost: formatScaledDecimal(receiptTotal4, 4, 4),
    newQty: formatScaledDecimal(newQty6, 6, 6),
    newValuationTotal: formatScaledDecimal(newVal4, 4, 4),
    newAvgUnitCost: formatScaledDecimal(newAvg4, 4, 4),
    roundingResidual: formatScaledDecimal(residual4, 4, 4)
  };
}

/**
 * Calculates Moving Weighted Average after an OUTBOUND issue.
 * If emitting the exact full remaining quantity, consumes all remaining valuation cleanly
 * so remaining stock value reaches 0.0000 with zero rounding drift.
 */
export function calculateMovingWeightedAverageOutbound(params: {
  existingQty: string | number;
  existingValuationTotal: string | number;
  issueQty: string | number;
}): {
  issueUnitCost: string;
  issueTotalCost: string;
  newQty: string;
  newValuationTotal: string;
  newAvgUnitCost: string;
  roundingResidual: string;
} {
  const oldQty6 = parseExactDecimalStrict(params.existingQty, 6);
  const oldVal4 = parseExactDecimalStrict(params.existingValuationTotal, 4);
  const issueQty6 = parseExactDecimalStrict(params.issueQty, 6);
  if (issueQty6 <= 0n) {
    throw new Error('Issue quantity must be greater than zero');
  }
  if (issueQty6 > oldQty6) {
    throw new Error('Insufficient stock balance for outbound valuation');
  }

  const issueTotal4 =
    issueQty6 === oldQty6
      ? oldVal4
      : divideBigIntWithRounding(oldVal4 * issueQty6, oldQty6, 'HALF_UP');
  const issueUnitCost4 = divideBigIntWithRounding(issueTotal4 * 1_000_000n, issueQty6, 'HALF_UP');
  const newQty6 = oldQty6 - issueQty6;
  const newVal4 = oldVal4 - issueTotal4;
  const newAvg4 =
    newQty6 > 0n
      ? divideBigIntWithRounding(newVal4 * 1_000_000n, newQty6, 'HALF_UP')
      : 0n;
  const unroundedAvgBasedIssue4 = divideBigIntWithRounding(issueQty6 * issueUnitCost4, 1_000_000n, 'HALF_UP');
  const residual4 = issueTotal4 - unroundedAvgBasedIssue4;

  return {
    issueUnitCost: formatScaledDecimal(issueUnitCost4, 4, 4),
    issueTotalCost: formatScaledDecimal(issueTotal4, 4, 4),
    newQty: formatScaledDecimal(newQty6, 6, 6),
    newValuationTotal: formatScaledDecimal(newVal4, 4, 4),
    newAvgUnitCost: formatScaledDecimal(newAvg4, 4, 4),
    roundingResidual: formatScaledDecimal(residual4, 4, 4)
  };
}

export interface FifoLayerInput {
  id: string;
  remainingQty: string | number;
  unitCost: string | number;
  receivedAt: string;
}

export interface FifoConsumptionAllocation {
  costLayerId: string;
  consumedQty: string;
  unitCost: string;
  totalCost: string;
  remainingAfter: string;
}

/**
 * Pure deterministic FIFO cost-layer allocator using exact scale-6 quantity and scale-4 cost math.
 */
export function consumeFifoCostLayers(params: {
  layers: FifoLayerInput[];
  requestedQty: string | number;
}): {
  allocations: FifoConsumptionAllocation[];
  totalCost: string;
  weightedAvgUnitCost: string;
} {
  let remainingNeed6 = parseExactDecimalStrict(params.requestedQty, 6);
  if (remainingNeed6 <= 0n) {
    throw new Error('Requested FIFO quantity must be greater than zero');
  }

  const sorted = [...params.layers].sort((a, b) => {
    const tDiff = new Date(a.receivedAt).getTime() - new Date(b.receivedAt).getTime();
    if (tDiff !== 0) return tDiff;
    return a.id.localeCompare(b.id);
  });

  const allocations: FifoConsumptionAllocation[] = [];
  let totalCost4 = 0n;
  const totalReq6 = remainingNeed6;

  for (const layer of sorted) {
    if (remainingNeed6 <= 0n) break;
    const layerAvail6 = parseExactDecimalStrict(layer.remainingQty, 6);
    if (layerAvail6 <= 0n) continue;
    const layerUnitCost4 = parseExactDecimalStrict(layer.unitCost, 4);

    const take6 = remainingNeed6 < layerAvail6 ? remainingNeed6 : layerAvail6;
    const sliceCost4 = divideBigIntWithRounding(take6 * layerUnitCost4, 1_000_000n, 'HALF_UP');
    totalCost4 += sliceCost4;
    remainingNeed6 -= take6;

    allocations.push({
      costLayerId: layer.id,
      consumedQty: formatScaledDecimal(take6, 6, 6),
      unitCost: formatScaledDecimal(layerUnitCost4, 4, 4),
      totalCost: formatScaledDecimal(sliceCost4, 4, 4),
      remainingAfter: formatScaledDecimal(layerAvail6 - take6, 6, 6)
    });
  }

  if (remainingNeed6 > 0n) {
    throw new Error('Insufficient FIFO cost layer quantity for requested issue');
  }

  const weightedUnitCost4 = divideBigIntWithRounding(totalCost4 * 1_000_000n, totalReq6, 'HALF_UP');
  return {
    allocations,
    totalCost: formatScaledDecimal(totalCost4, 4, 4),
    weightedAvgUnitCost: formatScaledDecimal(weightedUnitCost4, 4, 4)
  };
}
