import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';

export type DistributionReportKind =
  | 'PRIMARY_SALES' | 'SECONDARY_SALES' | 'DISTRIBUTOR_PERFORMANCE' | 'RETAILER_PERFORMANCE'
  | 'TERRITORY_PERFORMANCE' | 'REPRESENTATIVE_PRODUCTIVITY' | 'BEAT_PRODUCTIVITY' | 'OUTLET_COVERAGE'
  | 'SCHEME_UTILIZATION' | 'CLAIMS_SETTLEMENTS' | 'OUTSTANDING_COLLECTIONS' | 'RETURNS_EXPIRY';

@Injectable()
export class DistributionReportService {
  async report(client: PoolClient, ctx: VerifiedTenantContext, kind: DistributionReportKind,
    from: string, to: string, offset: number, limit: number) {
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN' && (!ctx.allowedOrganizations.length || !ctx.allowedBranches.length))
      return { kind, rows: [], hasMore: false };
    const base = [ctx.tenantId,from,to,ctx.role==='OWNER'||ctx.role==='ADMIN',ctx.allowedOrganizations,ctx.allowedBranches,
      ctx.allowedWarehouses,limit+1,offset];
    const scope = `($4::boolean OR (organization_id=ANY($5::uuid[]) AND branch_id=ANY($6::uuid[])))`;
    const page = 'LIMIT $8 OFFSET $9';
    let sql: string;
    if (['PRIMARY_SALES','SECONDARY_SALES','DISTRIBUTOR_PERFORMANCE','RETAILER_PERFORMANCE','TERRITORY_PERFORMANCE'].includes(kind)) {
      const facts = `WITH facts AS (
        SELECT s.id,s.number,s.document_date,s.organization_id,s.branch_id,s.warehouse_id,s.customer_id,
          d.distributor_id,d.retailer_id,r.territory_id,
          CASE WHEN d.id IS NOT NULL THEN 'SECONDARY' WHEN c.customer_type='DISTRIBUTOR' THEN 'PRIMARY' ELSE 'OTHER' END channel,
          sum(CASE WHEN s.kind='RETURN' THEN -l.base_quantity ELSE l.base_quantity END) quantity,
          sum(CASE WHEN s.kind='RETURN' THEN -1 ELSE 1 END *
            (l.gross_amount-coalesce((l.tax_snapshot->>'total_tax_amount')::numeric,0))) revenue
        FROM sv_data.sales_document s
        JOIN sv_data.sales_document_line l ON l.tenant_id=s.tenant_id AND l.document_id=s.id
        LEFT JOIN sv_data.customer c ON c.tenant_id=s.tenant_id AND c.id=s.customer_id
        LEFT JOIN sv_data.distribution_order d ON d.tenant_id=s.tenant_id AND s.id IN (d.invoice_document_id,d.return_document_id)
        LEFT JOIN sv_data.distribution_route r ON r.tenant_id=d.tenant_id AND r.id=d.route_id
        WHERE s.tenant_id=$1 AND s.kind IN ('INVOICE','RETURN') AND s.status='POSTED'
          AND s.document_date BETWEEN $2::date AND $3::date
          AND ($4::boolean OR (s.organization_id=ANY($5::uuid[]) AND s.branch_id=ANY($6::uuid[])
            AND s.warehouse_id=ANY($7::uuid[])))
        GROUP BY s.id,d.id,d.distributor_id,d.retailer_id,r.territory_id,c.customer_type
      )`;
      if (kind==='PRIMARY_SALES' || kind==='SECONDARY_SALES') {
        sql = `${facts} SELECT id,number,document_date,customer_id,quantity::text,revenue::text,channel FROM facts
          WHERE channel='${kind==='PRIMARY_SALES'?'PRIMARY':'SECONDARY'}' ORDER BY document_date DESC,id ${page}`;
      } else {
        const key = kind==='DISTRIBUTOR_PERFORMANCE' ? 'coalesce(distributor_id,CASE WHEN channel=\'PRIMARY\' THEN customer_id END)' :
          kind==='RETAILER_PERFORMANCE' ? 'retailer_id' : 'territory_id';
        sql = `${facts} SELECT ${key} subject_id,sum(quantity)::text quantity,sum(revenue)::text revenue,
          count(DISTINCT id)::int document_count FROM facts WHERE ${key} IS NOT NULL
          GROUP BY ${key} ORDER BY sum(revenue) DESC,subject_id ${page}`;
      }
    } else if (kind==='REPRESENTATIVE_PRODUCTIVITY' || kind==='BEAT_PRODUCTIVITY' || kind==='OUTLET_COVERAGE') {
      const key = kind==='REPRESENTATIVE_PRODUCTIVITY' ? 'b.representative_user_id' : 'b.route_id';
      sql = `SELECT ${key} subject_id,count(v.id)::int scheduled_visits,
        count(v.id) FILTER(WHERE v.status='PRODUCTIVE')::int productive_visits,
        count(v.id) FILTER(WHERE v.status='NONPRODUCTIVE')::int nonproductive_visits,
        count(v.id) FILTER(WHERE v.status='MISSED')::int missed_visits,
        count(DISTINCT stop.customer_id) FILTER(WHERE v.status='PRODUCTIVE')::int covered_outlets
        FROM sv_data.distribution_outlet_visit v
        JOIN sv_data.distribution_beat_plan b ON b.tenant_id=v.tenant_id AND b.id=v.plan_id
        JOIN sv_data.distribution_route_stop stop ON stop.tenant_id=v.tenant_id AND stop.id=v.stop_id
        JOIN sv_data.distribution_route r ON r.tenant_id=b.tenant_id AND r.id=b.route_id
        JOIN sv_data.distribution_territory t ON t.tenant_id=r.tenant_id AND t.id=r.territory_id
        WHERE v.tenant_id=$1 AND b.visit_date BETWEEN $2::date AND $3::date AND $7::uuid[] IS NOT NULL
          AND ($4::boolean OR (t.organization_id=ANY($5::uuid[]) AND t.branch_id=ANY($6::uuid[])))
        GROUP BY ${key} ORDER BY productive_visits DESC,subject_id ${page}`;
    } else if (kind==='SCHEME_UTILIZATION') {
      sql = `SELECT s.id scheme_id,s.code,s.name,s.status,
        count(a.id) FILTER(WHERE (d.id IS NOT NULL AND d.status<>'CANCELLED') OR (sd.id IS NOT NULL AND sd.status<>'CANCELLED'))::int applications,
        coalesce(sum(a.monetary_benefit) FILTER(WHERE (d.id IS NOT NULL AND d.status<>'CANCELLED') OR (sd.id IS NOT NULL AND sd.status<>'CANCELLED')),0)::text applied_benefit,
        s.budget_amount::text budget_amount,s.reserved_benefit::text reserved_benefit
        FROM sv_data.distribution_scheme s
        LEFT JOIN sv_data.distribution_applied_scheme a ON a.tenant_id=s.tenant_id AND a.scheme_id=s.id
        LEFT JOIN sv_data.distribution_order d ON d.tenant_id=a.tenant_id AND d.id=a.order_id
          AND d.order_date BETWEEN $2::date AND $3::date
        LEFT JOIN sv_data.sales_document sd ON sd.tenant_id=a.tenant_id AND sd.id=a.sales_document_id
          AND sd.document_date BETWEEN $2::date AND $3::date
        WHERE s.tenant_id=$1 AND s.starts_on<=$3::date AND s.ends_on>=$2::date AND $7::uuid[] IS NOT NULL
          AND ${scope.replaceAll('organization_id','s.organization_id').replaceAll('branch_id','s.branch_id')}
        GROUP BY s.id ORDER BY s.code ${page}`;
    } else if (kind==='CLAIMS_SETTLEMENTS') {
      sql = `SELECT c.id,c.claim_type,c.status,c.claim_date,c.claimant_customer_id,c.claimed_amount::text,
        c.approved_amount::text,coalesce(sum(s.amount) FILTER(WHERE s.status='POSTED'),0)::text posted_settlement
        FROM sv_data.distribution_claim c LEFT JOIN sv_data.distribution_claim_settlement s
          ON s.tenant_id=c.tenant_id AND s.claim_id=c.id
        WHERE c.tenant_id=$1 AND c.claim_date BETWEEN $2::date AND $3::date AND $7::uuid[] IS NOT NULL
          AND ($4::boolean OR (c.organization_id=ANY($5::uuid[]) AND c.branch_id=ANY($6::uuid[])))
        GROUP BY c.id ORDER BY c.claim_date DESC,c.id ${page}`;
    } else if (kind==='OUTSTANDING_COLLECTIONS') {
      sql = `SELECT i.id,i.document_type,i.document_id,i.party_id,i.due_date,
        i.original_amount::text,i.allocated_amount::text,
        (CASE WHEN i.document_type='INVOICE_POSTED' THEN 1 ELSE -1 END * (i.original_amount-i.allocated_amount))::text outstanding
        FROM sv_data.accounting_open_item i JOIN sv_data.journal_entry_line l ON l.tenant_id=i.tenant_id AND l.id=i.journal_line_id
        JOIN sv_data.journal_entry j ON j.tenant_id=l.tenant_id AND j.id=l.journal_id
        WHERE i.tenant_id=$1 AND i.party_type='CUSTOMER' AND i.status IN ('OPEN','PARTIALLY_ALLOCATED')
          AND j.entry_date BETWEEN $2::date AND $3::date AND j.status='POSTED'
          AND $7::uuid[] IS NOT NULL
          AND ($4::boolean OR (i.organization_id=ANY($5::uuid[]) AND j.branch_id=ANY($6::uuid[])))
          AND i.document_type IN ('INVOICE_POSTED','CREDIT_NOTE_POSTED','RECEIPT')
        ORDER BY i.due_date NULLS LAST,i.id ${page}`;
    } else {
      sql = `WITH items AS (
        SELECT s.id,s.number,s.document_date event_date,s.customer_id,s.warehouse_id,'SALES_RETURN' source_type,
          sum(l.base_quantity) quantity FROM sv_data.sales_document s
          JOIN sv_data.sales_document_line l ON l.tenant_id=s.tenant_id AND l.document_id=s.id
          WHERE s.tenant_id=$1 AND s.kind='RETURN' AND s.status='POSTED' AND s.document_date BETWEEN $2::date AND $3::date
            AND ($4::boolean OR (s.organization_id=ANY($5::uuid[]) AND s.branch_id=ANY($6::uuid[]) AND s.warehouse_id=ANY($7::uuid[])))
          GROUP BY s.id
        UNION ALL
        SELECT batch.id,batch.batch_number,batch.expiry_date,NULL::uuid,b.warehouse_id,'EXPIRY_RISK',sum(b.sellable_qty)
          FROM sv_data.inventory_balance b JOIN sv_data.stock_batch batch ON batch.tenant_id=b.tenant_id AND batch.id=b.batch_id
          WHERE b.tenant_id=$1 AND batch.expiry_date BETWEEN $2::date AND $3::date AND b.sellable_qty>0
            AND ($4::boolean OR (b.organization_id=ANY($5::uuid[]) AND b.branch_id=ANY($6::uuid[]) AND b.warehouse_id=ANY($7::uuid[])))
          GROUP BY batch.id,b.warehouse_id
      ) SELECT id,number,event_date,customer_id,warehouse_id,source_type,quantity::text FROM items
        ORDER BY event_date DESC,id ${page}`;
    }
    const rows = (await client.query(sql,base)).rows;
    return { kind,rows:rows.slice(0,limit),hasMore:rows.length>limit,offset,limit };
  }
}
