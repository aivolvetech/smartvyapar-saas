import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { ONBOARDING_WIZARD_STEPS, INTERACTIVE_TOURS } from '../../apps/api/dist/onboarding-readiness/guidance-registry.js';

const evidence = 'docs/qa/evidence/premium-v3-ux-audit';
mkdirSync(`${evidence}/screenshots`, { recursive: true });
const baseline = 'e8f9be6a47f883cdb5aa1d9bafc56f58d9c3d212';
const inventory = JSON.parse(readFileSync(`${evidence}/source-inventory.json`, 'utf8'));
const report = { baseline, environment: 'Local Chromium; intercepted synthetic APIs; no authenticated session or database. Workflow timings are automation elapsed time, not human task completion.', started: new Date().toISOString(), browser: '', screens: [], routes: [], workflows: [], probes: {}, requests: [], pageErrors: [], notes: [] };
const viewports = [[1920,1080],[1440,900],[1366,768],[1024,768],[768,1024],[390,844],[360,800]];
const preferences = { theme: 'light', density: 'comfortable', open_tabs_json: [] };
const product = index => ({ id: `product-${index}`, product_code: `AUDIT-${String(index).padStart(4,'0')}`, name: `Synthetic FMCG product ${index}`, sku: `SKU-${index}`, active: true, archived: false, product_type: 'GOODS', base_uom_id: 'uom-1', base_uom_code: 'PCS', selling_price: '10.0000', purchase_price: '8.0000', custom_data_json: {}, uoms: [], barcodes: [] });
const products = Array.from({ length: 1000 }, (_, i) => product(i + 1));
const org = { id:'org-1', code:'QA', name:'Synthetic Audit Organization', active:true };
const branch = { id:'branch-1', organization_id:'org-1', code:'QA-B', name:'Synthetic audit branch', active:true };
const warehouse = { id:'warehouse-1', branch_id:'branch-1', organization_id:'org-1', code:'QA-W', name:'Synthetic audit warehouse', active:true };
const party = (mode, index) => ({ id:`${mode}-${index}`, [`${mode}_code`]:`AUDIT-${mode}-${index}`, name:`Synthetic ${mode} ${index}`, active:true, archived:false, customer_type:'RETAILER', credit_limit:'0.0000', credit_period_days:0, custom_data_json:{}, addresses:[], supplied_products:[] });
let browser;
const server = await createServer({ configFile:false, root:process.cwd(), publicDir:'apps/client-web/public', plugins:[react()], server:{host:'127.0.0.1',port:5195,strictPort:true,hmr:false,watch:{ignored:['**/docs/qa/evidence/**']}} });
const base = 'http://127.0.0.1:5195';

async function inspect(page) {
  return page.evaluate(() => {
    const visible = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
    const bounds = el => { const b=el.getBoundingClientRect(); return {x:+b.x.toFixed(1),y:+b.y.toFixed(1),width:+b.width.toFixed(1),height:+b.height.toFixed(1),right:+b.right.toFixed(1),bottom:+b.bottom.toFixed(1)}; };
    const name = el => el.getAttribute('aria-label') || (el.getAttribute('aria-labelledby') || '').split(' ').map(id=>document.getElementById(id)?.textContent||'').join(' ').trim() || el.innerText?.trim() || el.textContent?.trim() || el.getAttribute('title') || '';
    const controls=[...document.querySelectorAll('button,input,select,textarea,a[href],summary,[role="tab"]')].filter(visible);
    const unnamed=controls.filter(el=>!el.disabled && !name(el) && !el.labels?.length && !['hidden','submit'].includes(el.type)).map(el=>({tag:el.tagName,type:el.type,placeholder:el.getAttribute('placeholder'),html:el.outerHTML.slice(0,240)}));
    const small=controls.filter(el=>!el.disabled && (el.getBoundingClientRect().width<24 || el.getBoundingClientRect().height<24)).slice(0,25).map(el=>({name:name(el).slice(0,60),tag:el.tagName,...bounds(el)}));
    const clipped=controls.filter(el=>{const b=el.getBoundingClientRect();return b.x<-.5 || b.right>innerWidth+.5;}).slice(0,25).map(el=>({name:name(el).slice(0,65),tag:el.tagName,...bounds(el)}));
    const luminance = rgb => rgb.slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
    const parse = color => (color.match(/[\d.]+/g)||[]).map(Number);
    const bg = el => {let result=[255,255,255];const chain=[];for(let n=el;n;n=n.parentElement)chain.unshift(n);for(const n of chain){const c=parse(getComputedStyle(n).backgroundColor);if(c.length>=3){const alpha=c[3]??1;result=result.map((v,i)=>c[i]*alpha+v*(1-alpha));}}return result;};
    const contrast=[];
    for(const el of [...document.querySelectorAll('body *')].filter(el=>visible(el) && [...el.childNodes].some(n=>n.nodeType===Node.TEXT_NODE&&n.textContent.trim())).slice(0,350)) {
      if(el.closest('button:disabled')||el.disabled||el.tagName==='OPTION')continue;
      const style=getComputedStyle(el);if(style.backgroundImage!=='none'||Number(style.opacity)<1)continue;
      const fg=parse(style.color), back=bg(el);if(fg.length<3||(fg[3]??1)<1)continue;
      const a=luminance(fg),b=luminance(back),ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
      const size=parseFloat(style.fontSize), required=size>=24 || size>=18.66&&Number(style.fontWeight)>=700?3:4.5;
      if(ratio<required)contrast.push({text:el.textContent.trim().slice(0,70),tag:el.tagName,class:el.className,ratio:+ratio.toFixed(2),required,color:style.color,background:back.map(Math.round),fontSize:size});
    }
    return {width:innerWidth,scrollWidth:document.documentElement.scrollWidth,pageOverflow:document.documentElement.scrollWidth>innerWidth,controls:controls.length,unnamedControls:unnamed,smallTargets:small,tallButtons:controls.filter(el=>el.tagName==='BUTTON'&&el.getBoundingClientRect().height>72).slice(0,8).map(el=>({name:name(el).slice(0,60),...bounds(el)})),clippedControls:clipped,contrastCandidates:contrast,headings:[...document.querySelectorAll('h1,h2,h3,h4')].filter(visible).map(el=>({level:el.tagName,text:el.textContent.trim().slice(0,80)})),domNodes:document.getElementsByTagName('*').length,heap:performance.memory?.usedJSHeapSize??null,fonts:document.fonts.status};
  });
}
async function capture(page, name, sizes=viewports) {
  for(const [width,height] of sizes){await page.setViewportSize({width,height});await page.evaluate(()=>document.fonts.ready);const data=await inspect(page);const file=`screenshots/${name}-${width}x${height}.png`;await page.screenshot({path:`${evidence}/${file}`,fullPage:false});report.screens.push({name,width,height,file,...data});}
}
async function navigate(page,label) {
  const search=page.getByRole('textbox',{name:'Global search',exact:true});await search.fill(label);
  await page.locator('.rdms-search-results').getByRole('button',{name:label,exact:true}).click();
  await page.waitForTimeout(320); // Existing search/list effects debounce for 180–200ms.
}
async function reset(page, query='') {
  preferences.theme='light';preferences.density='comfortable';preferences.open_tabs_json=[];
  await page.goto(`${base}/tests/ux-audit/workspace.html${query}`);await page.locator('.rdms-app').waitFor();await page.waitForLoadState('networkidle');
}
async function workflow(page,id,role,fn) {
  const start=performance.now();const actions=[];
  const action=async(type,label,run)=>{const begin=performance.now();await run();actions.push({type,label,elapsedMs:+(performance.now()-begin).toFixed(1)});};
  try {const result=await fn(action);report.workflows.push({id,role,elapsedMs:+(performance.now()-start).toFixed(1),actions,...result});}
  catch(error){report.workflows.push({id,role,elapsedMs:+(performance.now()-start).toFixed(1),actions,status:'BLOCKED',reason:String(error).slice(0,600)});}
}
try {
  await server.listen();
  const executablePath=process.env.CHROMIUM_EXECUTABLE_PATH||['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
  browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{})});report.browser=browser.version();
  const context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'});
  await context.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin===base&&!url.pathname.startsWith('/v1/'))return route.continue();
    if(!['127.0.0.1','localhost'].includes(url.hostname))return route.abort('blockedbyclient');
    const pathname=url.pathname, body=request.postDataJSON();let status=200,data=[];const started=performance.now();
    if(pathname.endsWith('/organizations')&&(request.headers().referer||'').includes('fault=context')){status=503;data={message:'Synthetic context outage'};}
    else if(pathname.endsWith('/organizations'))data=[org];
    else if(pathname.endsWith('/branches'))data=[branch];
    else if(pathname.endsWith('/warehouses'))data=[warehouse];
    else if(pathname.endsWith('/branding'))data={primary_color:'#665084',default_theme:'light',default_density:'comfortable'};
    else if(pathname.endsWith('/preferences')){if(body?.openTabsJson)preferences.open_tabs_json=body.openTabsJson;if(body?.theme)preferences.theme=body.theme;if(body?.density)preferences.density=body.density;data=preferences;}
    else if(pathname.endsWith('/inventory/dashboard'))data={settings:{allow_negative_stock:false,enforce_financial_year_opening:true,default_reservation_expiry_hours:72,near_expiry_alert_days:30,default_valuation_method:'FIFO'},summary:{total_on_hand_qty:'100.000000',total_available_qty:'100.000000',total_reserved_qty:'0.000000',total_in_transit_qty:'0.000000',total_damaged_qty:'0.000000',total_expired_qty:'0.000000'},low_stock_alerts:[],expiry_alerts:[],cost_visible:false};
    else if(pathname.endsWith('/inventory/balances'))data={items:[],total:0};
    else if(pathname.endsWith('/products')&&request.method()==='GET'){const search=(url.searchParams.get('search')||'').toLowerCase(),rows=products.filter(p=>`${p.name} ${p.product_code}`.toLowerCase().includes(search));const offset=Number(url.searchParams.get('offset')||0),limit=Number(url.searchParams.get('limit')||25);data={items:rows.slice(offset,offset+limit),total:rows.length,hasMore:offset+limit<rows.length};}
    else if(/\/products\/product-\d+$/.test(pathname))data=product(Number(pathname.match(/product-(\d+)$/)[1]));
    else if(pathname.includes('/barcode/')){status=404;data={message:'Synthetic audit: barcode not found'};}
    else if(pathname.endsWith('/customers')&&request.method()==='GET')data={items:[party('customer',1)],total:1,hasMore:false};
    else if(pathname.endsWith('/suppliers')&&request.method()==='GET')data={items:[party('supplier',1)],total:1,hasMore:false};
    else if(pathname.endsWith('/customer-1'))data=party('customer',1);
    else if(pathname.endsWith('/supplier-1'))data=party('supplier',1);
    else if(pathname.endsWith('/units'))data=[{id:'uom-1',code:'PCS',name:'Pieces',active:true,unit_category:'COUNT',decimal_precision:0}];
    else if(pathname.endsWith('/metadata'))data={object:{id:'audit-object',api_name:'product',label:'Product'},fields:[],recordTypes:[],layouts:[]};
    else if(pathname.includes('/sales/documents')||pathname.includes('/purchase/documents'))data={items:[],total:0,hasMore:false};
    else if(pathname.endsWith('/sales/dashboard'))data={items:[]};
    else if(pathname.endsWith('/m11/wizard'))data={businessType:body?.businessType||'DISTRIBUTOR',currentStepKey:body?.currentStepKey||'products',completionPercent:0,overallReady:false,steps:ONBOARDING_WIZARD_STEPS.map(step=>({...step,status:'PENDING'}))};
    else if(pathname.endsWith('/m11/tours'))data=INTERACTIVE_TOURS;
    else if(pathname.includes('/help'))data=[];
    else if(pathname.includes('/templates/'))data={filename:'audit.csv',content:'product_code,name,base_uom_code\n',mimeType:'text/csv'};
    else if(pathname.endsWith('/health'))data={status:'ok'};
    else if(request.method()!=='GET'){status=503;data={message:'Synthetic audit: no persistence backend is connected. No business operation was executed.'};}
    else if(/\/workspace\/(apps|dashboards)$|\/customization\/(tabs|objects)$|\/profiles$|\/notifications$|\/approvals|\/tasks|\/users$|\/categories$|\/brands$|\/tax-rates$|\/price-books$|\/locations$|\/batches$|\/m11\/jobs$|\/addresses$|\/supplied-products$/.test(pathname))data=[];
    else {status=403;data={message:'Synthetic audit: this endpoint is not configured in the isolated fixture (not a server authorization finding).'};}
    report.requests.push({path:pathname,query:url.search,method:request.method(),status,atMs:+started.toFixed(1)});
    await route.fulfill({status,json:data});
  });
  const page=await context.newPage();page.setDefaultTimeout(6500);page.on('pageerror',error=>report.pageErrors.push({url:page.url(),message:error.message}));
  await reset(page);report.probes.dashboardInitial=await inspect(page);await capture(page,'dashboard');
  const searchTrigger=page.locator('.rdms-search > button');await searchTrigger.focus();await page.keyboard.press('Alt+k');const dialog=page.getByRole('dialog',{name:'Universal Workspace Search',exact:true});await dialog.waitFor();await page.keyboard.press('Tab');await page.keyboard.press('Escape');const escapeFromCloseRetainsModal=await dialog.count()===1;await page.keyboard.press('Tab');const focusEscaped=await page.evaluate(()=>!document.querySelector('.rdms-search-backdrop')?.contains(document.activeElement));await capture(page,'universal-search-focus',[[1440,900],[360,800]]);await dialog.locator('input').press('Escape');report.probes.universalSearchFocus={escapeFromCloseRetainsModal,focusEscaped,focusReturned:await searchTrigger.evaluate(el=>el===document.activeElement)};
  // Popup placement, keyboard and focus checks: record failures without changing runtime CSS.
  for(const width of [1440,1024,768,390,360]){
    await page.setViewportSize({width,height:844});
    for(const label of ['Workspace context','Open Setup']){
      const trigger=page.getByRole('button',{name:label,exact:true});if(!await trigger.isVisible())continue;
      await trigger.click();const selector=label==='Open Setup'?'.enterprise-menu-panel':'.rdms-context-panel';
      const panel=page.locator(selector).filter({visible:true}).last();
      const bounds=await panel.boundingBox();report.probes[`popup-${width}-${label}`]={bounds,viewport:width,clipped:bounds.x<0||bounds.x+bounds.width>width};
      if(width===390||width===360)await capture(page,`${label==='Open Setup'?'setup-menu':'context-menu'}`,[[width,844]]);
      await page.keyboard.press('Escape');report.probes[`focus-return-${width}-${label}`]=await trigger.evaluate(el=>el===document.activeElement);
    }
  }
  await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:'Toggle navigation',exact:true}).click();
  report.probes.mobileDrawer=await page.locator('.rdms-main').evaluate(el=>({mainInert:el.inert,focusInDrawer:document.getElementById('rdms-navigation').contains(document.activeElement)}));
  await capture(page,'mobile-navigation',[[390,844],[360,800]]);await page.keyboard.press('Escape');
  await page.setViewportSize({width:1440,height:900});
  const representatives=[['Products','products'],['Customers','customers'],['Suppliers','suppliers'],['Stock Overview','inventory'],['Sales Orders','sales'],['Purchase Orders','purchase'],['POS Billing','pos'],['Goods Receipts','goods-receipts'],['Accounting Dashboard','accounting'],['Business Reports','reports'],['My Approvals & Tasks','approvals']];
  for(const [label,name] of representatives){await reset(page);await navigate(page,label);await capture(page,name);}
  await reset(page);await navigate(page,'Products');await page.getByRole('button',{name:'+ New Product',exact:true}).click();await capture(page,'product-form');
  await reset(page);await navigate(page,'Customers');await page.getByRole('button',{name:'+ New Customer',exact:true}).click();await capture(page,'customer-form');
  await reset(page);await navigate(page,'Sales Orders');await page.locator('.sales-workspace:visible').getByRole('button',{name:'New draft',exact:true}).click();await page.locator('.sales-product-grid button').first().waitFor();await page.locator('.sales-product-grid button').first().click();await capture(page,'sales-entry');
  await workflow(page,'sale-draft-guard','Sales executive',async action=>{await action('fill','Edit quantity',()=>page.getByLabel('Quantity 1',{exact:true}).fill('7'));let dialogs=0;const handle=async d=>{dialogs++;await d.dismiss();};page.on('dialog',handle);await action('click','Close unsaved sales tab',()=>page.getByRole('button',{name:'Close Sales Orders',exact:true}).click());page.off('dialog',handle);const retained=await page.locator('.sales-entry').count();return {status:retained&&dialogs?'PASS':'FAIL',dialogs,retained,meaning:'Synthetic local draft guard only; no posting attempted'};});
  await reset(page);await navigate(page,'Sales Orders');await page.locator('.sales-workspace:visible').getByRole('button',{name:'New draft',exact:true}).click();const barcode=page.locator('.sales-entry').getByLabel('Search products / barcode',{exact:true});await barcode.fill('UNKNOWN-AUDIT-BARCODE');await page.waitForTimeout(350);await barcode.press('Enter');await page.waitForTimeout(250);report.probes.unknownBarcode={lineCount:await page.locator('.sales-entry fieldset').count(),text:await page.locator('.sales-entry').innerText()};await capture(page,'unknown-barcode',[[1440,900]]);
  await reset(page);await navigate(page,'Purchase Orders');await page.getByRole('button',{name:'New purchase order',exact:true}).click();await capture(page,'purchase-entry');
  await workflow(page,'purchase-draft-guard','Distributor',async action=>{const form=page.locator('form').filter({has:page.getByRole('heading',{name:'New purchase order',exact:true})});await action('fill','Edit remarks',()=>form.getByLabel('Remarks',{exact:true}).fill('Unsaved synthetic purchase'));let dialogs=0;const handle=async d=>{dialogs++;await d.dismiss();};page.on('dialog',handle);await action('click','Close unsaved purchase tab',()=>page.getByRole('button',{name:'Close Purchase Orders',exact:true}).click());page.off('dialog',handle);return {status:dialogs?'PASS':'FAIL',dialogs,retained:await form.count(),meaning:'No purchase was submitted'};});
  const entryPaths=[
    ['create-customer','Retail shop owner','Customers','+ New Customer'],
    ['create-product','Tenant administrator','Products','+ New Product'],
    ['create-purchase-order','Distributor','Purchase Orders','New purchase order'],
    ['receive-stock','Warehouse operator','Goods Receipts',null],
    ['create-sales-order','Sales executive','Sales Orders','New draft'],
    ['create-invoice','Sales executive','Sales Invoices','New draft'],
    ['pos-billing','Retail cashier','POS Billing','New cart'],
    ['payment-voucher','Accountant','Payment Vouchers','Initialize book'],
    ['receipt-voucher','Accountant','Receipt Vouchers','Initialize book'],
    ['check-inventory','Warehouse operator','Stock Overview',null],
    ['outstanding-balances','Accountant','Outstanding Balances',null],
    ['view-reports','Accountant','Business Reports',null]
  ];
  for(const [id,role,label,button] of entryPaths){await reset(page);await page.setViewportSize({width:1440,height:900});await workflow(page,id,role,async action=>{
    const search=page.getByRole('textbox',{name:'Global search',exact:true});await action('click','Focus screen search',()=>search.click());await action('fill',`Type ${label}`,()=>search.fill(label));await action('click',`Open ${label}`,()=>page.locator('.rdms-search-results').getByRole('button',{name:label,exact:true}).click());await page.waitForTimeout(320);
    if(button){const target=page.getByRole('button',{name:button,exact:true}).filter({visible:true}).first();if(await target.count())await action('click',button,()=>target.click());}
    const actions=await page.locator('main button:visible').allTextContents();return {status:'ENTRY_ONLY',persistence:'BLOCKED — no authenticated disposable backend',visibleActions:actions.map(text=>text.trim()).filter(Boolean).slice(0,18),comingSoon:await page.getByText('COMING SOON',{exact:true}).count()};
  });}
  await reset(page);await navigate(page,'Products');await page.getByRole('button',{name:'+ New Product',exact:true}).click();
  let tabsToProductCode=0;while(tabsToProductCode<35){const reached=await page.getByLabel('Product Code *',{exact:true}).evaluate(el=>el===document.activeElement);if(reached)break;await page.keyboard.press('Tab');tabsToProductCode++;}report.probes.newProductKeyboard={tabsToProductCode};
  report.probes.fastBarcode=[];
  for(let trial=0;trial<3;trial++){await reset(page);await navigate(page,'Sales Orders');await page.locator('.sales-workspace:visible').getByRole('button',{name:'New draft',exact:true}).click();await page.locator('.sales-product-grid button').first().waitFor();const input=page.locator('.sales-entry').getByLabel('Search products / barcode',{exact:true});await input.fill('UNKNOWN-AUDIT-BARCODE');await input.press('Enter');await page.waitForTimeout(320);report.probes.fastBarcode.push({trial,lineCount:await page.locator('.sales-entry fieldset').count(),legends:await page.locator('.sales-entry legend').allTextContents()});}
  await capture(page,'fast-barcode-race',[[1440,900]]);
  await reset(page);await page.getByRole('button',{name:'Open Setup',exact:true}).click();await page.getByRole('menuitem',{name:'Setup Home',exact:true}).click();
  report.probes.setupSections=[];
  for(const section of inventory.setupSections){try{await page.locator('.setup-rail').getByRole('button',{name:section.title,exact:true}).click();await page.waitForTimeout(180);report.probes.setupSections.push({...section,status:'RENDERED'});if(['home','users','company','security'].includes(section.id))await capture(page,`setup-${section.id}`,[[1440,900],[768,1024],[360,800]]);await page.setViewportSize({width:1440,height:900});}catch(error){report.probes.setupSections.push({...section,status:'FIXTURE_BLOCKED',reason:String(error).slice(0,180)});}}
  await reset(page);await workflow(page,'configure-users','Tenant administrator',async action=>{await action('click','Open Setup gear',()=>page.getByRole('button',{name:'Open Setup',exact:true}).click());await action('click','User Management',()=>page.getByRole('menuitem',{name:'User Management',exact:true}).click());return {status:'ENTRY_ONLY',persistence:'BLOCKED — administrative MFA/session not established in fixture'};});
  // Exhaustive standard-route render sweep. Fixture errors are not classified as backend defects.
  await reset(page);const beforeHeap=await inspect(page);
  for(const item of inventory.routes.filter(item=>!['dashboard','administration'].includes(item.route))){const start=performance.now();try{await page.setViewportSize({width:1440,height:900});await navigate(page,item.label);report.routes.push({...item,status:'RENDERED',elapsedMs:+(performance.now()-start).toFixed(1),visibleHeadings:(await inspect(page)).headings,comingSoon:await page.getByText('COMING SOON',{exact:true}).count(),openTabs:preferences.open_tabs_json.length});}catch(error){report.routes.push({...item,status:'FIXTURE_BLOCKED',error:String(error).slice(0,220)});await reset(page);}}
  report.probes.tabPressure={before:beforeHeap,after:await inspect(page),savedTabs:preferences.open_tabs_json.map(tab=>({route:tab.route,pinned:tab.pinned}))};await capture(page,'tab-pressure',[[1440,900]]);
  await reset(page,'?m11');await capture(page,'m11');await workflow(page,'complete-setup-wizard','Tenant administrator',async action=>{await action('click','Refresh setup',()=>page.getByRole('button',{name:'Refresh setup',exact:true}).click());await page.waitForLoadState('networkidle');return {status:'ENTRY_ONLY',stepOptions:await page.getByLabel('Setup steps',{exact:true}).locator('option').count(),persistence:'BLOCKED — completion and saved resume require authenticated API'};});await workflow(page,'import-supported-data','Tenant administrator',async action=>{await action('click','Blank template CSV',()=>page.getByRole('button',{name:'Blank template CSV',exact:true}).click());return {status:'ENTRY_ONLY',persistence:'BLOCKED — no upload validation or import commit executed'};});await page.getByRole('button',{name:'Assistant',exact:true}).click();await capture(page,'assistant',[[1440,900],[768,1024],[390,844],[360,800]]);
  await reset(page,'?fault=context');await page.setViewportSize({width:1440,height:900});report.probes.contextFailure={inspection:await inspect(page),organization:await page.getByRole('combobox',{name:'Organization',exact:true}).textContent(),visibleAlerts:await page.getByRole('alert').count(),directory:await page.locator('.rdms-content').innerText()};await capture(page,'context-outage',[[1440,900]]);
  await reset(page,'?table');const perf=[];for(let i=0;i<7;i++){const start=performance.now();await page.getByLabel('Search records',{exact:true}).fill(i%2?'AUDIT-099':'Synthetic');await page.locator('table tbody tr').first().waitFor();perf.push(+(performance.now()-start).toFixed(2));}report.probes.table1000={samplesMs:perf,...await inspect(page)};await capture(page,'table-1000',[[1440,900],[360,800]]);
  const cdp=await context.newCDPSession(page);await cdp.send('Accessibility.enable');const ax=await cdp.send('Accessibility.getFullAXTree');writeFileSync(`${evidence}/accessibility-tree-sample.json`,JSON.stringify(ax,null,2));
  await page.goto(`${base}/tests/ux-audit/platform.html`);await page.waitForLoadState('networkidle');await capture(page,'platform-login');
  const assets=[];for(const app of ['client-web','platform-admin']){const root=`apps/${app}/dist/assets`;if(existsSync(root))for(const file of readdirSync(root)){const bytes=readFileSync(`${root}/${file}`);assets.push({app,file,bytes:statSync(`${root}/${file}`).size,gzipBytes:gzipSync(bytes).length});}}report.probes.productionAssets=assets;
  report.status='COMPLETED_WITH_FINDINGS';
}catch(error){report.status='HARNESS_INCOMPLETE';report.fatal=String(error);console.error(report.fatal);process.exitCode=1;}
finally{report.finished=new Date().toISOString();writeFileSync(`${evidence}/browser-results.json`,JSON.stringify(report,null,2));await browser?.close();await server.close();console.info(JSON.stringify({status:report.status,screens:report.screens.length,routes:report.routes.length,workflows:report.workflows.length,pageErrors:report.pageErrors.length}));}
