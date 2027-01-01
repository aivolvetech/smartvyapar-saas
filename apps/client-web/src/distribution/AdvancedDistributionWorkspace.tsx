import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { createApiClient } from '@sv/api-client';
import { ObjectListView, RecordDetail } from '@sv/ui';
import type { BranchDto, OrganizationDto, WarehouseDto } from '@sv/shared-types';

type Api = ReturnType<typeof createApiClient>;
type Row = Record<string, unknown>;
export type AdvancedRoute = 'distribution-hierarchy' | 'distribution-field-force' | 'distribution-schemes' |
  'distribution-claims' | 'distribution-targets' | 'distribution-replenishment' | 'distribution-reports';

const reportKinds = ['PRIMARY_SALES','SECONDARY_SALES','DISTRIBUTOR_PERFORMANCE','RETAILER_PERFORMANCE',
  'TERRITORY_PERFORMANCE','REPRESENTATIVE_PRODUCTIVITY','BEAT_PRODUCTIVITY','OUTLET_COVERAGE',
  'TARGETS_VS_ACHIEVEMENT','SCHEME_UTILIZATION','CLAIMS_SETTLEMENTS','STOCK_REPLENISHMENT',
  'OUTSTANDING_COLLECTIONS','RETURNS_EXPIRY'];
const labels: Record<AdvancedRoute,string> = {
  'distribution-hierarchy':'Distribution hierarchy', 'distribution-field-force':'Sales force and outlet visits',
  'distribution-schemes':'Schemes and promotions', 'distribution-claims':'Claims and settlements',
  'distribution-targets':'Sales targets', 'distribution-replenishment':'Stock replenishment',
  'distribution-reports':'Distribution reports'
};
const str = (value: unknown) => String(value ?? '');
const displayValue = (key: string, value: unknown) => {
  const text = str(value);
  if (key.includes('date') || key.endsWith('_on')) return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0,10) : text;
  if (key==='status' || key.endsWith('_type')) return text.replaceAll('_',' ');
  return text;
};
const today = () => new Date().toISOString().slice(0,10);
const csvCell = (value: unknown) => {
  const raw = str(value);
  const safe = /^[=+@\-\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replaceAll('"','""')}"`;
};

export function AdvancedDistributionWorkspace({ api, tenantId, route, organizations, branches, warehouses, onMessage }: {
  api: Api; tenantId: string; route: AdvancedRoute; organizations: OrganizationDto[]; branches: BranchDto[];
  warehouses: WarehouseDto[]; onMessage: (message: string, kind?: 'success'|'error') => void;
}) {
  const [rows,setRows] = useState<Row[]>([]);
  const [selectedRecordId,setSelectedRecordId] = useState<string | null>(null);
  useEffect(() => setSelectedRecordId(null), [route]);
  const [extra,setExtra] = useState<Row[]>([]);
  const [levels,setLevels] = useState<Row[]>([]);
  const [customers,setCustomers] = useState<Row[]>([]);
  const [products,setProducts] = useState<Row[]>([]);
  const [categories,setCategories] = useState<Row[]>([]);
  const [brands,setBrands] = useState<Row[]>([]);
  const [suppliers,setSuppliers] = useState<Row[]>([]);
  const [territories,setTerritories] = useState<Row[]>([]);
  const [routes,setRoutes] = useState<Row[]>([]);
  const [users,setUsers] = useState<Row[]>([]);
  const [visits,setVisits] = useState<Row[]>([]);
  const [orders,setOrders] = useState<Row[]>([]);
  const [collections,setCollections] = useState<Row[]>([]);
  const [expenseAccounts,setExpenseAccounts] = useState<Row[]>([]);
  const [busy,setBusy] = useState(false);
  const [reportOffset,setReportOffset] = useState(0);
  const [hasMore,setHasMore] = useState(false);
  const [reportDetail,setReportDetail] = useState<Row|null>(null);
  const [lookupSearch,setLookupSearch] = useState<Record<string,string>>({});
  const [selectedPlan,setSelectedPlan] = useState('');
  const [form,setForm] = useState<Record<string,string>>({ organizationId:organizations[0]?.id ?? '', branchId:branches[0]?.id ?? '',
    warehouseId:warehouses[0]?.id ?? '', startsOn:today(), endsOn:today(), date:today(), claimDate:today(), from:today().slice(0,7)+'-01',to:today(),
    metric:'REVENUE',subjectType:'RETAILER',periodType:'DAILY',schemeType:'PERCENT',claimType:'DAMAGE',
    reportKind:'SECONDARY_SALES',channel:'SECONDARY',priority:'100',exclusive:'true',stackable:'false',targetAmount:'1',claimedAmount:'1',quantity:'1',
    minStock:'0',maxStock:'10',safetyStock:'0',reorderLevel:'5',reorderQuantity:'0',supplierLeadDays:'0' });
  const get = (key:string) => form[key] ?? '';
  const set = (key:string,value:string) => setForm((old)=>({ ...old,[key]:value }));
  const choose = (key:string,label:string,items:Row[],display='name',optional=false) =>
    <label>{label}{items.length>10 && <input aria-label={`Search ${label}`} placeholder={`Search ${label.toLowerCase()}`} value={lookupSearch[key]??''} onChange={(e)=>setLookupSearch((old)=>({...old,[key]:e.target.value}))}/>}
      <select aria-label={label} value={get(key)} onChange={(e)=>set(key,e.target.value)}>
      <option value="">{optional ? 'None' : `Select ${label.toLowerCase()}`}</option>
      {items.filter((item)=>str(item.id)===get(key) || str(item[display] ?? item.code ?? item.id).toLowerCase().includes((lookupSearch[key]??'').toLowerCase())).map((item)=><option key={str(item.id)} value={str(item.id)}>{str(item[display] ?? item.code ?? item.id)}</option>)}
    </select></label>;
  const input = (key:string,label:string,kind='text') =>
    <label>{label}<input aria-label={label} type={kind} value={get(key)} onChange={(e)=>set(key,e.target.value)}/></label>;
  const select = (key:string,label:string,items:string[]) =>
    <label>{label}<select aria-label={label} value={get(key)} onChange={(e)=>set(key,e.target.value)}>
      {items.map((item)=><option key={item} value={item}>{item.replaceAll('_',' ')}</option>)}
    </select></label>;
  const orgBranch = <>{choose('organizationId','Organization',organizations as unknown as Row[])}{choose('branchId','Branch',branches as unknown as Row[])}</>;

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const org = form.organizationId || organizations[0]?.id || '';
      const data = route==='distribution-hierarchy' ? await api.listDistributionHierarchyNodes(tenantId,org) :
        route==='distribution-field-force' ? await api.listDistributionBeatPlans(tenantId,form.from ?? '',form.to ?? '') :
        route==='distribution-schemes' ? await api.listDistributionSchemes(tenantId,org) :
        route==='distribution-claims' ? await api.listDistributionClaims(tenantId) :
        route==='distribution-targets' ? await api.listDistributionTargets(tenantId) :
        route==='distribution-replenishment' ? await api.listDistributionStockPolicies(tenantId) : [];
      if (route!=='distribution-reports') setRows(data as Row[]);
      if (route==='distribution-reports') {
        const page=await api.distributionReport(tenantId,form.reportKind ?? '',form.from ?? '',form.to ?? '',reportOffset);
        setRows(page.rows);setHasMore(page.hasMore);setReportDetail(null);
      }
      if (route==='distribution-hierarchy') setLevels(await api.listDistributionHierarchyLevels(tenantId,org));
      if (route==='distribution-replenishment') setExtra(await api.listDistributionReplenishments(tenantId));
      if (route==='distribution-field-force' && selectedPlan)
        setVisits(await api.listDistributionOutletVisits(tenantId,selectedPlan));
    } catch (error) { onMessage(error instanceof Error?error.message:'Advanced distribution data could not be loaded.','error'); }
    finally { setBusy(false); }
  },[api,tenantId,route,organizations,form.organizationId,form.from,form.to,form.reportKind,selectedPlan,reportOffset,onMessage]);
  useEffect(()=>{ void load(); },[load]);
  useEffect(()=>{setReportOffset(0);},[form.reportKind,form.from,form.to]);
  useEffect(()=>{
    let active=true;
    void Promise.allSettled([
      api.listCustomers(tenantId,{activeOnly:true,limit:500}),api.listProducts(tenantId,{activeOnly:true,limit:500}),
      api.listSuppliers(tenantId,{activeOnly:true,limit:500}),api.listDistributionTerritories(tenantId),
      api.listDistributionRoutes(tenantId),api.listTenantUsers(tenantId),api.listProductCategories(tenantId,{activeOnly:true}),
      api.listBrands(tenantId,{activeOnly:true}),api.listDistributionOrders(tenantId),api.listDistributionCollections(tenantId)
    ]).then((result)=>{
      if (!active) return;
      if (result[0]?.status==='fulfilled') setCustomers(result[0].value.items as unknown as Row[]);
      if (result[1]?.status==='fulfilled') setProducts(result[1].value.items as unknown as Row[]);
      if (result[2]?.status==='fulfilled') setSuppliers(result[2].value.items as unknown as Row[]);
      if (result[3]?.status==='fulfilled') setTerritories(result[3].value as Row[]);
      if (result[4]?.status==='fulfilled') setRoutes(result[4].value as Row[]);
      if (result[5]?.status==='fulfilled') setUsers((result[5].value as unknown as Row[]).map((user)=>({
        ...user,id:user.user_id,name:user.display_name || user.email || user.user_id
      })));
      if (result[6]?.status==='fulfilled') setCategories(result[6].value as unknown as Row[]);
      if (result[7]?.status==='fulfilled') setBrands(result[7].value as unknown as Row[]);
      if (result[8]?.status==='fulfilled') setOrders(result[8].value as Row[]);
      if (result[9]?.status==='fulfilled') setCollections(result[9].value as Row[]);
    });
    return ()=>{ active=false; };
  },[api,tenantId]);
  const act = async (work:()=>Promise<unknown>,message:string) => {
    try { await work(); onMessage(message,'success'); await load(); }
    catch(error) { onMessage(error instanceof Error?error.message:'Action failed.','error'); }
  };
  const reason = (action:string) => window.prompt(`${action} reason (required)`)?.trim() ?? '';
  const retailers = useMemo(()=>customers.filter((row)=>row.customer_type==='RETAILER'),[customers]);
  const distributors = useMemo(()=>customers.filter((row)=>row.customer_type==='DISTRIBUTOR'),[customers]);
  const reportColumns = rows.length ? Object.keys(rows[0]!).filter((key)=>!['tenant_id','custom_data_json','supporting_references','snapshot_json'].includes(key)).slice(0,12) : [];
  const printColumns = reportColumns.filter((key)=>key!=='id' && !key.endsWith('_id'));
  const visibleColumns = route==='distribution-reports' ? printColumns : reportColumns;
  const exportCsv = () => {
    if (!rows.length) return;
    const csv = [reportColumns.map(csvCell).join(','),...rows.map((row)=>reportColumns.map((key)=>csvCell(row[key])).join(','))].join('\r\n');
    const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
    const link=document.createElement('a'); link.href=url;link.download=`distribution-${get('reportKind').toLowerCase()}-${today()}.csv`;
    document.body.appendChild(link); link.click();
    window.setTimeout(()=>{link.remove();URL.revokeObjectURL(url);},60_000);
  };
  const statusActions = (row:Row) => {
    const id=str(row.id),status=str(row.status);
    if (route==='distribution-schemes') {
      const next = status==='DRAFT'?'SUBMIT':status==='PENDING_APPROVAL'?'APPROVE':status==='APPROVED'?'ACTIVATE':status==='ACTIVE'?'EXPIRE':'';
      return next && <button type="button" onClick={()=>{ const why=reason(next); if (why) void act(()=>api.transitionDistributionScheme(tenantId,id,{action:next,reason:why}),`Scheme ${next.toLowerCase()}.`); }}>{next}</button>;
    }
    if (route==='distribution-claims') {
      const next=status==='DRAFT'?'SUBMIT':status==='SUBMITTED'?'APPROVE':'';
      return <>{next && <button type="button" onClick={()=>{ const why=reason(next); if (why) void act(()=>api.transitionDistributionClaim(tenantId,id,{action:next,reason:why,...(next==='APPROVE'?{approvedAmount:get('approvedAmount')||str(row.claimed_amount)}:{})}),`Claim ${next.toLowerCase()}.`); }}>{next}</button>}
        {status==='SUBMITTED' && <button type="button" onClick={()=>{const why=reason('Reject');if(why) void act(()=>api.transitionDistributionClaim(tenantId,id,{action:'REJECT',reason:why}),'Claim rejected.');}}>Reject</button>}
        {status==='DRAFT' && <button type="button" onClick={()=>{const why=reason('Cancel');if(why) void act(()=>api.transitionDistributionClaim(tenantId,id,{action:'CANCEL',reason:why}),'Claim cancelled.');}}>Cancel</button>}
        {['APPROVED','PARTIALLY_SETTLED'].includes(status) && <button type="button" onClick={()=>{ const accountId=get('expenseAccountId');if (!accountId) return onMessage('Load and select an expense account.','error');void act(()=>api.createDistributionClaimSettlement(tenantId,id,{idempotencyKey:crypto.randomUUID(),amount:get('settlementAmount'),expenseAccountId:accountId,settlementDate:today()}),'Claim reimbursement voucher created.'); }}>Settle</button>}</>;
    }
    if (route==='distribution-targets') {
      const next=status==='DRAFT'?'SUBMIT':status==='SUBMITTED'?'APPROVE':'';
      return next && <button type="button" onClick={()=>{ const why=reason(next);if(why) void act(()=>api.transitionDistributionTarget(tenantId,id,{action:next,reason:why}),`Target ${next.toLowerCase()}.`); }}>{next}</button>;
    }
    if (route==='distribution-replenishment') return <button type="button" onClick={()=>void act(()=>api.suggestDistributionStock(tenantId,id),'Shortage suggestion created.')}>Suggest order</button>;
    if (route==='distribution-field-force') return <button type="button" onClick={()=>setSelectedPlan(id)}>Visits</button>;
    return null;
  };

  return <section className="panel" data-testid="advanced-distribution-workspace">
    {route==='distribution-reports' && <style>{`.distribution-print-overlay {display:none;} @media print { @page {size:A4;margin:12mm;} body > :not(.distribution-print-overlay) {display:none!important;} body > .distribution-print-overlay {display:block!important;background:#fff!important;color:#111!important;font:9pt Arial,sans-serif;} .distribution-print-overlay h1 {font-size:15pt;} .distribution-print-overlay table {width:100%;border-collapse:collapse;table-layout:auto;word-break:normal;} .distribution-print-overlay th,.distribution-print-overlay td {border:1px solid #888;padding:5px;text-align:left;white-space:normal;} .distribution-print-overlay tr {break-inside:avoid;} }`}</style>}
    {route==='distribution-reports' && createPortal(<div className="distribution-print-overlay">
      <h1>Distribution report: {get('reportKind').replaceAll('_',' ')}</h1><p>{get('from')} to {get('to')} • {rows.length} displayed records</p>
      <table><thead><tr>{printColumns.map((key)=><th key={key}>{key.replaceAll('_',' ')}</th>)}</tr></thead>
        <tbody>{rows.map((row,index)=><tr key={str(row.id||index)}>{printColumns.map((key)=><td key={key}>{displayValue(key,row[key])}</td>)}</tr>)}</tbody></table>
    </div>,document.body)}
    <div className="actions" style={{justifyContent:'space-between'}}><div><h2>{labels[route]}</h2><p className="rdms-muted">{route==='distribution-reports'?`${get('reportKind').replaceAll('_',' ')} • ${get('from')} to ${get('to')}`:'Authorized, API-backed distribution workflows.'}</p></div><span>{busy?'Loading…':'Live data'}</span></div>
    {route==='distribution-hierarchy' && <>
      <div className="accounting-form-grid">{orgBranch}{select('levelCode','Level',['COMPANY','CF_AGENT','SUPER_STOCKIST','DISTRIBUTOR','SUB_DISTRIBUTOR','WHOLESALER','RETAILER','OUTLET'])}
        {input('levelPosition','Position','number')}<button type="button" onClick={()=>void act(()=>api.createDistributionHierarchyLevel(tenantId,{organizationId:get('organizationId'),code:get('levelCode'),position:Number(get('levelPosition')),active:true}),'Hierarchy level configured.')}>Add level</button></div>
      <div className="accounting-form-grid">{choose('levelId','Node level',levels,'code')}{choose('customerId','Customer',customers,'name',true)}
        {input('nodeCode','Node code')}{input('nodeName','Node name')}{input('date','Effective from','date')}
        <button type="button" onClick={()=>void act(()=>api.createDistributionHierarchyNode(tenantId,{organizationId:get('organizationId'),branchId:get('branchId'),levelId:get('levelId'),customerId:get('customerId')||null,code:get('nodeCode'),name:get('nodeName'),effectiveFrom:get('date')}),'Hierarchy node created.')}>Add node</button></div>
      <div className="accounting-form-grid">{choose('nodeId','Node',rows,'name')}{choose('parentNodeId','Parent node',rows,'name',true)}
        {choose('territoryId','Territory',territories,'name',true)}{choose('warehouseId','Warehouse',warehouses as unknown as Row[],'name',true)}
        <button type="button" onClick={()=>void act(()=>api.assignDistributionHierarchyNode(tenantId,get('nodeId'),{parentNodeId:get('parentNodeId')||null,territoryId:get('territoryId')||null,warehouseId:get('warehouseId')||null,effectiveFrom:get('date'),reason:'Authorized hierarchy assignment'}),'Dated hierarchy assignment saved.')}>Assign node</button>
        <button type="button" onClick={()=>{ const why=reason('Suspend');if(why) void act(()=>api.setDistributionHierarchyStatus(tenantId,get('nodeId'),{status:'SUSPENDED',reason:why}),'Node suspended.'); }}>Suspend node</button></div>
      <div className="accounting-form-grid">{choose('nodeId','Node',rows,'name')}{choose('productId','Authorized product',products)}
        <button type="button" onClick={()=>void act(()=>api.authorizeDistributionHierarchyProduct(tenantId,get('nodeId'),{productId:get('productId'),effectiveFrom:get('date')}),'Product authorized for node.')}>Authorize product</button></div>
    </>}
    {route==='distribution-field-force' && <>
      <div className="accounting-form-grid">{choose('territoryId','Territory',territories)}{choose('userId','Representative',users,'name')}
        {select('assignmentRole','Role',['REPRESENTATIVE','SUPERVISOR'])}{input('date','Effective from','date')}
        <button type="button" onClick={()=>void act(()=>api.assignDistributionSalesForce(tenantId,{territoryId:get('territoryId'),userId:get('userId'),assignmentRole:get('assignmentRole')||'REPRESENTATIVE',effectiveFrom:get('date'),reason:'Authorized sales force assignment'}),'Sales force assigned.')}>Assign</button></div>
      <div className="accounting-form-grid">{choose('routeId','Route',routes)}{choose('representativeUserId','Representative',users,'name')}{input('date','Visit date','date')}
        <button type="button" onClick={()=>void act(()=>api.createDistributionBeatPlan(tenantId,{routeId:get('routeId'),representativeUserId:get('representativeUserId'),visitDate:get('date'),notes:get('notes')}),'Beat plan created.')}>Plan visits</button></div>
      <div className="accounting-form-grid">{select('productive','Productive',['false','true'])}
        {choose('visitOrderId','Linked order',orders,'order_number',true)}{choose('visitCollectionId','Linked collection',collections,'reference',true)}{input('rescheduledDate','Rescheduled date','date')}</div>
      {selectedPlan && <div className="accounting-table-wrap"><h3>Outlet visits</h3><table className="accounting-table"><thead><tr><th>Stop</th><th>Status</th><th>Actions</th></tr></thead><tbody>{visits.map((visit)=><tr key={str(visit.id)}><td>{str(visit.stop_id)}</td><td>{str(visit.status)}</td><td className="actions">
        {['CHECK_IN','COMPLETE','MISS','RESCHEDULE'].map((action)=><button key={action} type="button" onClick={()=>{ const why=reason(action);if(why) void act(()=>api.transitionDistributionOutletVisit(tenantId,str(visit.id),{action,remarks:why,...(action==='COMPLETE'?{productive:get('productive')==='true',orderId:get('visitOrderId')||null,collectionId:get('visitCollectionId')||null}:action==='RESCHEDULE'?{rescheduledDate:get('rescheduledDate')}:{})}),`Visit ${action.toLowerCase()}.`); }}>{action}</button>)}
        <button type="button" onClick={()=>{ const why=reason('Review');if(why) void act(()=>api.reviewDistributionOutletVisit(tenantId,str(visit.id),{notes:why}),'Visit reviewed.'); }}>Review</button>
      </td></tr>)}</tbody></table></div>}
    </>}
    {route==='distribution-schemes' && <div className="accounting-form-grid">{orgBranch}{input('code','Scheme code')}{input('name','Scheme name')}
      {select('schemeType','Scheme type',['PERCENT','FIXED','QUANTITY_SLAB','VALUE_SLAB','BUY_X_GET_Y','FREE_PRODUCT'])}
      {select('channel','Channel',['PRIMARY','SECONDARY','BOTH'])}
      {choose('productId','Product',products,'name',true)}{choose('categoryId','Category',categories,'name',true)}{choose('brandId','Brand',brands,'name',true)}{choose('freeProductId','Free product',products,'name',true)}
      {choose('distributorId','Distributor',distributors,'name',true)}{choose('retailerId','Retailer',retailers,'name',true)}
      {input('startsOn','Starts on','date')}{input('endsOn','Ends on','date')}
      {input('discountPercent','Discount percent')}{input('discountAmount','Discount amount')}{input('minQuantity','Minimum quantity')}{input('minValue','Minimum value')}
      {input('buyQuantity','Buy quantity')}{input('freeQuantity','Free quantity')}{input('maximumBenefit','Maximum benefit')}{input('budgetAmount','Budget amount')}
      {input('priority','Priority','number')}{select('exclusive','Exclusive',['true','false'])}{select('stackable','Stackable',['false','true'])}
      <button type="button" onClick={()=>void act(()=>api.createDistributionScheme(tenantId,{organizationId:get('organizationId'),branchId:get('branchId'),code:get('code'),name:get('name'),schemeType:get('schemeType'),channel:get('channel'),productId:get('productId')||null,categoryId:get('categoryId')||null,brandId:get('brandId')||null,freeProductId:get('freeProductId')||null,distributorId:get('distributorId')||null,retailerId:get('retailerId')||null,startsOn:get('startsOn'),endsOn:get('endsOn'),discountPercent:get('discountPercent')||'0',discountAmount:get('discountAmount')||'0',minQuantity:get('minQuantity')||'0',minValue:get('minValue')||'0',buyQuantity:get('buyQuantity')||null,freeQuantity:get('freeQuantity')||null,maximumBenefit:get('maximumBenefit')||null,budgetAmount:get('budgetAmount')||null,priority:Number(get('priority')||100),exclusive:get('exclusive')==='true',stackable:get('stackable')==='true'}),'Scheme created for separate approval.')}>Create scheme</button></div>}
    {route==='distribution-claims' && <>
      <div className="accounting-form-grid">{orgBranch}{choose('claimantCustomerId','Claimant',customers)}
        {select('claimType','Claim type',['DAMAGE','EXPIRY','SHORTAGE','SCHEME','PROMOTIONAL_REIMBURSEMENT','DISTRIBUTOR_ADJUSTMENT'])}
        {choose('sourceOrderId','Source order',orders,'order_number',true)}{input('claimDate','Claim date','date')}
        {input('claimedAmount','Claim amount')}{input('approvedAmount','Approved amount for review')}{input('description','Claim description')}{input('supportingReferences','Supporting references (comma separated)')}
        <button type="button" onClick={()=>void act(()=>api.createDistributionClaim(tenantId,{organizationId:get('organizationId'),branchId:get('branchId'),claimantCustomerId:get('claimantCustomerId'),sourceOrderId:get('sourceOrderId')||null,claimType:get('claimType'),claimDate:get('claimDate'),claimedAmount:get('claimedAmount'),description:get('description'),supportingReferences:get('supportingReferences').split(',').map((value)=>value.trim()).filter(Boolean)}),'Claim created.')}>Create claim</button></div>
      <div className="accounting-form-grid"><button type="button" onClick={()=>void act(async()=>{ const result=await api.initializeAccounting(tenantId,get('organizationId'));setExpenseAccounts(result.accounts.filter((account)=>account.classification==='EXPENSE'&&account.code!=='5000')); },'Eligible expense accounts loaded.')}>Load claim expense accounts</button>
        {choose('expenseAccountId','Expense account',expenseAccounts,'name')}{input('settlementAmount','Settlement amount')}</div>
      {rows.filter((row)=>['APPROVED','PARTIALLY_SETTLED','SETTLED'].includes(str(row.status))).map((claim)=><div key={str(claim.id)} className="actions"><strong>{str(claim.description)}</strong><button type="button" onClick={()=>void act(async()=>{const detail=await api.distributionClaimDetail(tenantId,str(claim.id));setExtra((detail.settlements as Row[])??[]);},'Settlement history loaded.')}>Settlement history</button></div>)}
      {extra.map((settlement)=><div key={str(settlement.id)} className="actions"><span>{str(settlement.amount)} — {str(settlement.status)}</span>
        {['PENDING_APPROVAL','APPROVED','POSTED'].includes(str(settlement.status)) && <button type="button" onClick={()=>{const action=str(settlement.status)==='PENDING_APPROVAL'?'APPROVE':str(settlement.status)==='APPROVED'?'POST':'REVERSE';const why=reason(action);if(why) void act(()=>api.transitionDistributionClaimSettlement(tenantId,str(settlement.id),{action,reason:why}),`Settlement ${action.toLowerCase()}.`);}}>{str(settlement.status)==='PENDING_APPROVAL'?'Approve':str(settlement.status)==='APPROVED'?'Post':'Reverse'}</button>}</div>)}
    </>}
    {route==='distribution-targets' && <div className="accounting-form-grid">{orgBranch}{input('code','Target code')}
      {select('metric','Metric',['QUANTITY','REVENUE','COLLECTION','OUTLET_COVERAGE','PRODUCTIVE_VISIT'])}
      {select('subjectType','Subject type',['REPRESENTATIVE','DISTRIBUTOR','RETAILER','TERRITORY','PRODUCT','CATEGORY','BRAND'])}
      {choose('subjectId','Subject',get('subjectType')==='REPRESENTATIVE'?users:get('subjectType')==='DISTRIBUTOR'?distributors:get('subjectType')==='RETAILER'?retailers:get('subjectType')==='TERRITORY'?territories:get('subjectType')==='CATEGORY'?categories:get('subjectType')==='BRAND'?brands:products)}
      {select('periodType','Period',['DAILY','WEEKLY','MONTHLY','QUARTERLY','ANNUAL'])}{input('startsOn','Starts on','date')}{input('endsOn','Ends on','date')}
      {input('targetAmount','Target amount')}<button type="button" onClick={()=>void act(()=>api.createDistributionTarget(tenantId,{organizationId:get('organizationId'),branchId:get('branchId'),code:get('code'),metric:get('metric'),subjectType:get('subjectType'),subjectId:get('subjectId'),periodType:get('periodType'),startsOn:get('startsOn'),endsOn:get('endsOn'),targetAmount:get('targetAmount')}),'Target created for approval.')}>Create target</button></div>}
    {route==='distribution-replenishment' && <>
      <div className="accounting-form-grid">{orgBranch}{choose('warehouseId','Warehouse',warehouses as unknown as Row[])}
        {choose('productId','Product',products)}{choose('supplierId','Supplier',suppliers)}
        {input('minStock','Minimum stock')}{input('maxStock','Maximum stock')}{input('safetyStock','Safety stock')}
        {input('reorderLevel','Reorder level')}{input('reorderQuantity','Reorder quantity')}{input('supplierLeadDays','Supplier lead days','number')}
        <button type="button" onClick={()=>void act(()=>api.createDistributionStockPolicy(tenantId,{organizationId:get('organizationId'),branchId:get('branchId'),warehouseId:get('warehouseId'),productId:get('productId'),supplierId:get('supplierId'),minStock:get('minStock'),maxStock:get('maxStock'),safetyStock:get('safetyStock'),reorderLevel:get('reorderLevel'),reorderQuantity:get('reorderQuantity'),supplierLeadDays:Number(get('supplierLeadDays'))}),'Warehouse stock policy saved.')}>Create stock policy</button></div>
      <h3>Suggestions</h3>{extra.map((item)=><div className="actions" key={str(item.id)}><span>{str(item.quantity)} units — {str(item.status)}</span>
        {str(item.status)==='PENDING_APPROVAL' && <button type="button" onClick={()=>{const why=reason('Approve');if(why) void act(()=>api.transitionDistributionReplenishment(tenantId,str(item.id),{action:'APPROVE',reason:why}),'Suggestion approved.');}}>Approve</button>}
        {str(item.status)==='APPROVED' && <button type="button" onClick={()=>{const why=reason('Convert');if(why) void act(()=>api.transitionDistributionReplenishment(tenantId,str(item.id),{action:'CONVERT',reason:why}),'Draft Purchase Order created.');}}>Create draft PO</button>}
        {!!item.purchase_order_id && <span>PO: {str(item.purchase_order_id)}</span>}</div>)}
    </>}
    {route==='distribution-reports' && <div className="accounting-form-grid">{select('reportKind','Report',reportKinds)}
      {input('from','From','date')}{input('to','To','date')}
      <button type="button" onClick={()=>void load()}>Run report</button><button type="button" onClick={exportCsv} disabled={!rows.length}>Export page CSV</button>
      <button type="button" onClick={()=>window.print()} disabled={!rows.length}>Print</button>
      <button type="button" disabled={reportOffset===0} onClick={()=>setReportOffset((value)=>Math.max(0,value-50))}>Previous</button>
      <button type="button" disabled={!hasMore} onClick={()=>setReportOffset((value)=>value+50)}>Next</button></div>}
    {route!=='distribution-reports' && <div className="actions"><button type="button" onClick={()=>void load()}>Refresh</button></div>}
    {route !== 'distribution-reports' && <ObjectListView
      objectApiName={{ 'distribution-hierarchy': 'distribution_hierarchy_node', 'distribution-field-force': 'distribution_beat_plan', 'distribution-schemes': 'distribution_scheme', 'distribution-claims': 'distribution_claim', 'distribution-targets': 'distribution_target', 'distribution-replenishment': 'distribution_stock_policy' }[route]}
      records={rows.map((row,index)=>({id:str(row.id ?? index),name:str(row.name ?? row.code ?? row.id ?? `Record ${index+1}`),status:str(row.status ?? 'ACTIVE'),fields:Object.fromEntries(Object.entries(row).filter(([key])=>!['tenant_id','custom_data_json','supporting_references','snapshot_json'].includes(key)))}))}
      loading={busy}
      columns={[{id:'name',label:'Record',defaultVisible:true},...visibleColumns.filter((key)=>!['name','status'].includes(key)).map((key)=>({id:key,label:key.replaceAll('_',' '),defaultVisible:true})),{id:'status',label:'Status',defaultVisible:true},{id:'actions',label:'Actions',sortable:false,render:(record:{id:string})=>{const row=rows.find((item)=>str(item.id)===record.id);return row ? statusActions(row) : null;}}]}
      onOpen={(record)=>setSelectedRecordId(record.id)}
    />}
    {route === 'distribution-reports' && <div className="accounting-table-wrap"><table className="accounting-table"><thead><tr>{visibleColumns.map((key)=><th key={key}>{key.replaceAll('_',' ')}</th>)}<th>Detail</th></tr></thead><tbody>{rows.map((row,index)=><tr key={str(row.id||index)}>{visibleColumns.map((key)=><td key={key}>{displayValue(key,row[key])||'—'}</td>)}<td><button type="button" onClick={()=>setReportDetail(row)}>View details</button></td></tr>)}</tbody></table></div>}
    {selectedRecordId && route !== 'distribution-reports' && (()=>{const row=rows.find((item)=>str(item.id)===selectedRecordId);return row ? <RecordDetail objectApiName={{ 'distribution-hierarchy': 'distribution_hierarchy_node', 'distribution-field-force': 'distribution_beat_plan', 'distribution-schemes': 'distribution_scheme', 'distribution-claims': 'distribution_claim', 'distribution-targets': 'distribution_target', 'distribution-replenishment': 'distribution_stock_policy' }[route]} title={str(row.name ?? row.code ?? row.id)} fields={Object.fromEntries(Object.entries(row).filter(([key,value])=>!['tenant_id','custom_data_json'].includes(key)&&value!==null&&typeof value!=='object').map(([key,value])=>[key.replaceAll('_',' '),str(value)]))} actions={<button type="button" onClick={()=>setSelectedRecordId(null)}>Close detail</button>} /> : null;})()}
    {route==='distribution-reports' && reportDetail && <section className="panel" aria-label="Report detail"><div className="actions"><h3>Report detail</h3><button type="button" onClick={()=>setReportDetail(null)}>Close</button></div><dl>{reportColumns.map((key)=><div key={key}><dt>{key.replaceAll('_',' ')}</dt><dd>{displayValue(key,reportDetail[key])||'—'}</dd></div>)}</dl></section>}
  </section>;
}
