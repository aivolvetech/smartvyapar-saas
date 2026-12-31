import { navigateWorkspace } from './helpers/workspace-navigation.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { chromium } from 'playwright';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { fixture } from './helpers/sales-fixture.mjs';

const clientUrl=process.env.CLIENT_URL??'http://127.0.0.1:5173';
const apiOrigin=process.env.API_ORIGIN??'http://127.0.0.1:3344';
const apiBase=process.env.API_URL??`${apiOrigin}/v1`;
const artifactDir=path.resolve(process.env.SCREENSHOT_DIR??'docs/evidence/m10-6-1/browser');
fs.mkdirSync(artifactDir,{recursive:true});
const admin=new pg.Pool({connectionString:process.env.ADMIN_DATABASE_URL});
const auth=createBetterAuthInstance(parseEnv({...process.env,BETTER_AUTH_URL:apiOrigin}));
let f;
for(let i=0;i<4;i++) { try { f=await fixture(admin,auth);break; } catch(error) { if(i===3) throw error; await sleep(2000*(i+1)); } }
const date=new Date().toISOString().slice(0,10);
await admin.query(`INSERT INTO sv_control.entitlement(tenant_id,feature_code,enabled) VALUES($1,'distribution_management',true)
  ON CONFLICT(tenant_id,feature_code) DO UPDATE SET enabled=true`,[f.tenant]);
await admin.query(`UPDATE sv_control.membership SET grants=grants || ARRAY[
  'distribution.read','distribution.hierarchy.read','distribution.hierarchy.manage','distribution.salesforce.manage','distribution.visit.read','distribution.visit.manage','distribution.visit.review',
  'distribution.scheme.read','distribution.scheme.manage','distribution.scheme.approve','distribution.scheme.activate',
  'distribution.claim.read','distribution.claim.create','distribution.claim.review','distribution.claim.settle','distribution.claim.reverse',
  'distribution.target.read','distribution.target.manage','distribution.target.approve',
  'distribution.replenishment.read','distribution.replenishment.manage','distribution.replenishment.approve','distribution.replenishment.convert',
  'distribution.report.read','distribution.territory.manage','distribution.route.manage','purchase.order.create','accounting.accounts.manage','accounting.voucher.create',
  'accounting.journal.approve','accounting.voucher.post','accounting.journal.post','accounting.journal.reverse']::text[]
  WHERE tenant_id=$1 AND user_id=ANY($2::uuid[])`,[f.tenant,[f.owner.id,f.approver.id]]);
await admin.query(`INSERT INTO sv_data.user_branch_assignment(tenant_id,user_id,branch_id)
  VALUES($1,$2,$4),($1,$3,$4) ON CONFLICT DO NOTHING`,[f.tenant,f.owner.id,f.approver.id,f.branch]);
const request=async(actor,module,route,body,method=body===undefined?'GET':'POST')=>{
  const response=await fetch(`${apiBase}/tenants/${f.tenant}${module}${route}`,{method,headers:{Cookie:actor.cookie,Origin:clientUrl,'Content-Type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body)});
  const payload=await response.json();
  assert.ok(response.ok,`${module}${route}: ${response.status} ${JSON.stringify(payload)}`);
  return payload;
};
const setup=await request(f.owner,'/accounting','/initialize',{organizationId:f.organization});
const account=(code)=>setup.accounts.find((row)=>row.code===code).id;
const periodId=setup.periods.find((row)=>row.status==='OPEN').id;
const opening=await request(f.owner,'/accounting','/vouchers',{bookId:setup.book.id,organizationId:f.organization,branchId:f.branch,
  periodId,voucherType:'OPENING_BALANCE',voucherDate:date,lines:[{accountId:account('1000'),debit:'1000'},{accountId:account('3000'),credit:'1000'}]});
await request(f.approver,'/accounting',`/vouchers/${opening.voucherId}/approve`,{});
await request(f.approver,'/accounting',`/vouchers/${opening.voucherId}/post`,{});
const expenseGroup=(await admin.query("SELECT id FROM sv_data.account_group WHERE tenant_id=$1 AND book_id=$2 AND code='EXPENSE'",[f.tenant,setup.book.id])).rows[0].id;
const expense=await request(f.owner,'/accounting','/accounts',{bookId:setup.book.id,groupId:expenseGroup,code:'5100',name:'Synthetic claim expense',classification:'EXPENSE',normalBalance:'DEBIT'});
const territory=await request(f.owner,'/distribution','/territories',{organizationId:f.organization,branchId:f.branch,code:'BROWSER-TERRITORY',name:'Synthetic territory'});
const route=await request(f.owner,'/distribution','/routes',{territoryId:territory.id,code:'BROWSER-ROUTE',name:'Synthetic route',dayOfWeek:new Date().getUTCDay()});
await request(f.owner,'/distribution','/route-stops',{routeId:route.id,customerId:f.customer,stopSequence:1});

const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE_PATH||undefined});
const cookie=(value)=>{const [name,...rest]=value.split('=');return {name,value:rest.join('='),url:clientUrl};};
const waitDb=async(query,params,predicate,label)=>{for(let i=0;i<40;i++){const rows=(await admin.query(query,params)).rows;if(predicate(rows))return rows;await sleep(250);}throw new Error(`Timed out: ${label}`);};
const panel=(page)=>page.locator('[data-testid="advanced-distribution-workspace"]:visible').last();
const open=async(page,label)=>{await navigateWorkspace(page,label);await panel(page).waitFor();await page.waitForLoadState('networkidle');};
const ready=async(page)=>{const prefsLoaded=page.waitForResponse((r)=>r.url().includes('/workspace/preferences')&&r.request().method()==='GET',{timeout:10000}).catch(()=>null);const orgsLoaded=page.waitForResponse((r)=>r.url().includes('/organizations')&&r.request().method()==='GET',{timeout:10000}).catch(()=>null);await page.goto(clientUrl,{waitUntil:'networkidle'});const picker=page.locator('.workspace-picker-list button').first();if(await picker.count())await picker.click();await page.locator('.rdms-app').waitFor();await Promise.all([prefsLoaded,orgsLoaded]);await page.waitForLoadState('networkidle');};
try {
  const owner=await browser.newContext({viewport:{width:1440,height:1000},colorScheme:'light',acceptDownloads:true});
  await owner.addCookies([cookie(f.owner.cookie)]);
  const page=await owner.newPage();page.on('dialog',(dialog)=>void dialog.accept('Synthetic browser review reason'));
  await ready(page);
  await open(page,'Hierarchy');
  await panel(page).getByLabel('Organization', { exact: true }).selectOption(f.organization);
  await panel(page).getByLabel('Branch', { exact: true }).selectOption(f.branch);
  await panel(page).getByLabel('Level',{exact:true}).selectOption('COMPANY');
  await panel(page).getByLabel('Position').fill('1');
  await panel(page).getByRole('button',{name:'Add level'}).click();
  await waitDb('SELECT code FROM sv_data.distribution_hierarchy_level WHERE tenant_id=$1',[f.tenant],(rows)=>rows.some((r)=>r.code==='COMPANY'),'company hierarchy');
  await panel(page).getByLabel('Level',{exact:true}).selectOption('RETAILER');
  await panel(page).getByLabel('Position').fill('2');
  await panel(page).getByRole('button',{name:'Add level'}).click();
  const levels=await waitDb('SELECT id,code FROM sv_data.distribution_hierarchy_level WHERE tenant_id=$1',[f.tenant],(rows)=>rows.length===2,'retailer hierarchy');
  await panel(page).getByLabel('Node level', { exact: true }).selectOption(levels.find((r)=>r.code==='COMPANY').id);
  await panel(page).getByLabel('Node code').fill('HQ');await panel(page).getByLabel('Node name').fill('Synthetic company');
  await panel(page).getByRole('button',{name:'Add node'}).click();
  const root=(await waitDb('SELECT id,code FROM sv_data.distribution_hierarchy_node WHERE tenant_id=$1',[f.tenant],(rows)=>rows.some((r)=>r.code==='HQ'),'company node')).find((r)=>r.code==='HQ');
  await panel(page).getByLabel('Node level', { exact: true }).selectOption(levels.find((r)=>r.code==='RETAILER').id);
  await panel(page).getByLabel('Customer', { exact: true }).selectOption(f.customer);
  await panel(page).getByLabel('Node code').fill('OUTLET');await panel(page).getByLabel('Node name').fill('Synthetic outlet');
  await panel(page).getByRole('button',{name:'Add node'}).click();
  const outlet=(await waitDb('SELECT id,code FROM sv_data.distribution_hierarchy_node WHERE tenant_id=$1',[f.tenant],(rows)=>rows.some((r)=>r.code==='OUTLET'),'retailer node')).find((r)=>r.code==='OUTLET');
  await panel(page).getByLabel('Node',{exact:true}).first().selectOption(outlet.id);
  await panel(page).getByLabel('Parent node', { exact: true }).selectOption(root.id);
  await panel(page).getByRole('button',{name:'Assign node'}).click();
  await waitDb('SELECT id FROM sv_data.distribution_hierarchy_assignment WHERE tenant_id=$1 AND node_id=$2',[f.tenant,outlet.id],(rows)=>rows.length===1,'dated hierarchy assignment');
  await page.screenshot({path:path.join(artifactDir,'hierarchy-desktop-light.png'),fullPage:true});

  await open(page,'Sales Force & Visits');
  await panel(page).getByLabel('Territory', { exact: true }).selectOption(territory.id);
  await panel(page).getByLabel('Representative', { exact: true }).first().selectOption(f.owner.id);
  await panel(page).getByLabel('Role', { exact: true }).selectOption('REPRESENTATIVE');
  await panel(page).getByRole('button',{name:'Assign',exact:true}).click();
  await waitDb('SELECT id FROM sv_data.distribution_sales_force_assignment WHERE tenant_id=$1 AND user_id=$2',[f.tenant,f.owner.id],(rows)=>rows.length===1,'representative assignment');
  await panel(page).getByLabel('Representative', { exact: true }).first().selectOption(f.approver.id);
  await panel(page).getByLabel('Role', { exact: true }).selectOption('SUPERVISOR');
  await panel(page).getByRole('button',{name:'Assign',exact:true}).click();
  await waitDb('SELECT id FROM sv_data.distribution_sales_force_assignment WHERE tenant_id=$1 AND user_id=$2',[f.tenant,f.approver.id],(rows)=>rows.length===1,'supervisor assignment');
  await panel(page).getByLabel('Route', { exact: true }).selectOption(route.id);
  await panel(page).getByLabel('Representative', { exact: true }).last().selectOption(f.owner.id);
  await panel(page).getByRole('button',{name:'Plan visits'}).click();
  const plan=(await waitDb('SELECT id FROM sv_data.distribution_beat_plan WHERE tenant_id=$1',[f.tenant],(rows)=>rows.length===1,'beat plan'))[0];
  await panel(page).getByRole('button',{name:'Visits',exact:true}).click();
  await panel(page).getByRole('button',{name:'CHECK_IN'}).click();
  await waitDb('SELECT status FROM sv_data.distribution_outlet_visit WHERE tenant_id=$1 AND plan_id=$2',[f.tenant,plan.id],(rows)=>rows[0]?.status==='CHECKED_IN','visit check-in');
  await panel(page).getByRole('button',{name:'COMPLETE'}).click();
  await waitDb('SELECT status FROM sv_data.distribution_outlet_visit WHERE tenant_id=$1 AND plan_id=$2',[f.tenant,plan.id],(rows)=>rows[0]?.status==='NONPRODUCTIVE','visit completion');
  await page.screenshot({path:path.join(artifactDir,'visits-desktop-light.png'),fullPage:true});

  await open(page,'Schemes & Promotions');
  await panel(page).getByLabel('Organization', { exact: true }).selectOption(f.organization);
  await panel(page).getByLabel('Branch', { exact: true }).selectOption(f.branch);
  await panel(page).getByLabel('Scheme code').fill('BROWSER-TEN');
  await panel(page).getByLabel('Scheme name').fill('Synthetic ten percent');
  await panel(page).getByLabel('Product',{exact:true}).selectOption(f.product);
  await panel(page).getByLabel('Discount percent').fill('10');
  await panel(page).getByRole('button',{name:'Create scheme'}).click();
  const scheme=(await waitDb('SELECT id,status FROM sv_data.distribution_scheme WHERE tenant_id=$1',[f.tenant],(rows)=>rows.length===1,'scheme creation'))[0];
  await panel(page).getByRole('button',{name:'SUBMIT'}).click();
  await waitDb('SELECT status FROM sv_data.distribution_scheme WHERE tenant_id=$1 AND id=$2',[f.tenant,scheme.id],(rows)=>rows[0]?.status==='PENDING_APPROVAL','scheme submission');

  await open(page,'Sales Targets');
  await panel(page).getByLabel('Organization', { exact: true }).selectOption(f.organization);
  await panel(page).getByLabel('Branch', { exact: true }).selectOption(f.branch);
  await panel(page).getByLabel('Target code').fill('BROWSER-REVENUE');
  await panel(page).getByLabel('Subject',{exact:true}).selectOption(f.customer);
  await panel(page).getByLabel('Target amount').fill('300');
  await panel(page).getByRole('button',{name:'Create target'}).click();
  const target=(await waitDb('SELECT id,status FROM sv_data.distribution_target WHERE tenant_id=$1',[f.tenant],(rows)=>rows.length===1,'target creation'))[0];
  await panel(page).getByRole('button',{name:'SUBMIT'}).click();
  await waitDb('SELECT status FROM sv_data.distribution_target WHERE tenant_id=$1 AND id=$2',[f.tenant,target.id],(rows)=>rows[0]?.status==='SUBMITTED','target submission');

  const approver=await browser.newContext({viewport:{width:390,height:844},colorScheme:'dark'});
  await approver.addCookies([cookie(f.approver.cookie)]);
  const mobile=await approver.newPage();mobile.on('dialog',(dialog)=>void dialog.accept('Synthetic browser approval reason'));
  await ready(mobile);
  await open(mobile,'Sales Force & Visits');
  await panel(mobile).getByRole('button',{name:'Visits',exact:true}).click();
  await panel(mobile).getByRole('button',{name:'Review'}).click();
  await waitDb('SELECT reviewed_by FROM sv_data.distribution_outlet_visit WHERE tenant_id=$1 AND plan_id=$2',[f.tenant,plan.id],(rows)=>rows[0]?.reviewed_by===f.approver.id,'supervisor review');
  await open(mobile,'Schemes & Promotions');
  await panel(mobile).getByRole('button',{name:'APPROVE'}).click();
  await waitDb('SELECT status FROM sv_data.distribution_scheme WHERE tenant_id=$1 AND id=$2',[f.tenant,scheme.id],(rows)=>rows[0]?.status==='APPROVED','scheme approval');
  await panel(mobile).getByRole('button',{name:'ACTIVATE'}).click();
  await waitDb('SELECT status FROM sv_data.distribution_scheme WHERE tenant_id=$1 AND id=$2',[f.tenant,scheme.id],(rows)=>rows[0]?.status==='ACTIVE','scheme activation');
  await mobile.screenshot({path:path.join(artifactDir,'schemes-mobile-dark.png'),fullPage:true});
  await open(mobile,'Sales Targets');
  await panel(mobile).getByRole('button',{name:'APPROVE'}).click();
  await waitDb('SELECT status FROM sv_data.distribution_target WHERE tenant_id=$1 AND id=$2',[f.tenant,target.id],(rows)=>rows[0]?.status==='APPROVED','target approval');
  await mobile.screenshot({path:path.join(artifactDir,'targets-mobile-dark.png'),fullPage:true});

  await open(page,'Stock Replenishment');
  await panel(page).getByLabel('Organization', { exact: true }).selectOption(f.organization);
  await panel(page).getByLabel('Branch', { exact: true }).selectOption(f.branch);
  await panel(page).getByLabel('Warehouse', { exact: true }).selectOption(f.warehouse);
  await panel(page).getByLabel('Product', { exact: true }).selectOption(f.product);
  await panel(page).getByLabel('Supplier',{exact:true}).selectOption(f.supplier);
  await panel(page).getByRole('button',{name:'Create stock policy'}).click();
  const policy=(await waitDb('SELECT id FROM sv_data.distribution_stock_policy WHERE tenant_id=$1',[f.tenant],(rows)=>rows.length===1,'stock policy'))[0];
  await panel(page).getByRole('button',{name:'Suggest order'}).click();
  const suggestion=(await waitDb('SELECT id,status FROM sv_data.distribution_replenishment WHERE tenant_id=$1',[f.tenant],(rows)=>rows.length===1,'stock suggestion'))[0];
  await open(mobile,'Stock Replenishment');
  await panel(mobile).getByRole('button',{name:'Approve',exact:true}).click();
  await waitDb('SELECT status FROM sv_data.distribution_replenishment WHERE tenant_id=$1 AND id=$2',[f.tenant,suggestion.id],(rows)=>rows[0]?.status==='APPROVED','replenishment approval');
  await panel(page).getByRole('button',{name:'Refresh'}).click();
  await panel(page).getByRole('button',{name:'Create draft PO'}).click();
  const converted=(await waitDb('SELECT status,purchase_order_id FROM sv_data.distribution_replenishment WHERE tenant_id=$1 AND id=$2',[f.tenant,suggestion.id],(rows)=>rows[0]?.status==='CONVERTED','purchase conversion'))[0];
  assert.ok(converted.purchase_order_id);
  assert.equal((await admin.query('SELECT status FROM sv_data.purchase_document WHERE tenant_id=$1 AND id=$2',[f.tenant,converted.purchase_order_id])).rows[0].status,'DRAFT');
  await page.screenshot({path:path.join(artifactDir,'replenishment-desktop-light.png'),fullPage:true});

  await open(page,'Claims & Settlements');
  await panel(page).getByLabel('Organization', { exact: true }).selectOption(f.organization);
  await panel(page).getByLabel('Branch', { exact: true }).selectOption(f.branch);
  await panel(page).getByLabel('Claimant', { exact: true }).selectOption(f.customer);
  await panel(page).getByLabel('Claim amount').fill('20');
  await panel(page).getByLabel('Supporting references (comma separated)').fill('QA-DOC-001');
  await panel(page).getByLabel('Claim description').fill('Synthetic browser promotional claim');
  await panel(page).getByRole('button',{name:'Create claim'}).click();
  const claim=(await waitDb('SELECT id,status FROM sv_data.distribution_claim WHERE tenant_id=$1',[f.tenant],(rows)=>rows.length===1,'claim creation'))[0];
  assert.deepEqual((await admin.query('SELECT supporting_references FROM sv_data.distribution_claim WHERE tenant_id=$1 AND id=$2',[f.tenant,claim.id])).rows[0].supporting_references,['QA-DOC-001']);
  await panel(page).getByRole('button',{name:'SUBMIT'}).click();
  await waitDb('SELECT status FROM sv_data.distribution_claim WHERE tenant_id=$1 AND id=$2',[f.tenant,claim.id],(rows)=>rows[0]?.status==='SUBMITTED','claim submission');
  await open(mobile,'Claims & Settlements');
  await panel(mobile).getByLabel('Approved amount for review').fill('15');
  await panel(mobile).getByRole('button',{name:'APPROVE',exact:true}).click();
  await waitDb('SELECT status,approved_amount::text FROM sv_data.distribution_claim WHERE tenant_id=$1 AND id=$2',[f.tenant,claim.id],(rows)=>rows[0]?.status==='APPROVED'&&rows[0]?.approved_amount==='15.0000','partial claim approval');
  await panel(page).getByRole('button',{name:'Refresh',exact:true}).click();
  await panel(page).getByRole('button',{name:'Load claim expense accounts',exact:true}).click();
  await panel(page).getByLabel('Expense account', { exact: true }).selectOption(expense.id);
  await panel(page).getByLabel('Settlement amount').fill('10');
  await panel(page).getByRole('button',{name:'Settle',exact:true}).click();
  const settlement=(await waitDb('SELECT id,status,voucher_id FROM sv_data.distribution_claim_settlement WHERE tenant_id=$1',[f.tenant],(rows)=>rows.length===1,'claim settlement'))[0];
  await panel(mobile).getByRole('button',{name:'Refresh',exact:true}).click();
  await panel(mobile).getByRole('button',{name:'Settlement history',exact:true}).click();
  await panel(mobile).getByRole('button',{name:'Approve',exact:true}).click();
  await waitDb('SELECT status FROM sv_data.distribution_claim_settlement WHERE tenant_id=$1 AND id=$2',[f.tenant,settlement.id],(rows)=>rows[0]?.status==='APPROVED','settlement approval');
  await panel(mobile).getByRole('button',{name:'Settlement history',exact:true}).click();
  await panel(mobile).getByRole('button',{name:'Post',exact:true}).click();
  await waitDb('SELECT status FROM sv_data.distribution_claim_settlement WHERE tenant_id=$1 AND id=$2',[f.tenant,settlement.id],(rows)=>rows[0]?.status==='POSTED','settlement posting');
  const gl=(await admin.query(`SELECT a.code,coalesce(sum(l.debit-l.credit),0)::text balance FROM sv_data.journal_entry_line l
    JOIN sv_data.journal_entry j ON j.tenant_id=l.tenant_id AND j.id=l.journal_id
    JOIN sv_data.account a ON a.tenant_id=l.tenant_id AND a.id=l.account_id
    WHERE j.tenant_id=$1 AND j.status IN ('POSTED','REVERSED') AND a.code IN ('1000','5100') GROUP BY a.code`,[f.tenant])).rows;
  assert.equal(gl.find((r)=>r.code==='1000').balance,'990.0000');
  assert.equal(gl.find((r)=>r.code==='5100').balance,'10.0000');
  await mobile.screenshot({path:path.join(artifactDir,'claim-posted-mobile-dark.png'),fullPage:true});

  await open(page,'Distribution Reports');
  await panel(page).getByLabel('Report', { exact: true }).selectOption('CLAIMS_SETTLEMENTS');
  await panel(page).getByRole('button',{name:'Run report',exact:true}).click();
  await panel(page).getByText('10.0000').first().waitFor();
  await panel(page).getByRole('button',{name:'View details',exact:true}).click();
  await panel(page).getByRole('heading',{name:'Report detail'}).waitFor();
  await panel(page).getByRole('button',{name:'Close',exact:true}).click();
  const downloadPromise=page.waitForEvent('download');
  await panel(page).getByRole('button',{name:'Export page CSV',exact:true}).click();
  const download=await downloadPromise;
  assert.equal(await download.failure(),null,'Chromium must complete the report CSV download');
  assert.match(download.suggestedFilename(),/^distribution-claims_settlements-\d{4}-\d{2}-\d{2}\.csv$/);
  const csvPath=path.join(artifactDir,'claims-report.csv');
  const csv=await page.evaluate(async()=>{
    const link=[...document.querySelectorAll('a[download]')].find((node)=>node.download.startsWith('distribution-claims_settlements-'));
    if (!link) throw new Error('Report export link is missing');
    const response=await fetch(link.href);
    if (!response.ok) throw new Error(`Report export Blob returned ${response.status}`);
    return response.text();
  });
  fs.writeFileSync(csvPath,csv);
  assert.ok(csv.includes('10.0000'));
  await page.pdf({path:path.join(artifactDir,'claims-report-a4.pdf'),format:'A4',printBackground:true});
  await page.screenshot({path:path.join(artifactDir,'claims-report-desktop-light.png'),fullPage:true});

  await page.getByRole('button',{name:'Use modern workspace'}).click();
  await page.locator('.rdms-app[data-ui-mode="MODERN"]').waitFor();
  await page.getByRole('button',{name:'Dark theme'}).click();
  await page.locator('.rdms-app.rdms-dark').waitFor();
  await page.screenshot({path:path.join(artifactDir,'reports-modern-dark.png'),fullPage:true});
  await panel(page).getByRole('button',{name:'Print',exact:true}).click();
  assert.equal((await admin.query('SELECT count(*)::int n FROM sv_data.distribution_stock_policy WHERE tenant_id=$1 AND id=$2',[f.tenant,policy.id])).rows[0].n,1);
} finally { await browser.close(); await admin.end(); }
