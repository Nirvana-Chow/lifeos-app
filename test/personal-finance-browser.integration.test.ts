import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp,mkdir,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {chromium,expect} from '@playwright/test';
import {PersonalFinanceService} from '../src/personal-finance/service.ts';
import {handlePersonalFinance} from '../src/personal-finance/http.ts';
import type {FinanceDraft} from '../src/platform/domain.ts';
import {MemoryPort} from './helpers/platform.ts';

const source=resolve(import.meta.dirname,'..');
const browserGate=process.env.RUN_PERSONAL_FINANCE_BROWSER_TESTS!=='1'&&'Requires disposable internal fixture and native Chrome';

async function startFinanceBrowser(t:TestContext){
 const root=await mkdtemp(join(tmpdir(),'lifeos-personal-finance-browser-'));
 await mkdir(join(root,'app/personal/[...section]'),{recursive:true});
 await mkdir(join(root,'app/login'),{recursive:true});
 await Promise.all([
  ...['layout.tsx','globals.css','theme.css','personal/layout.tsx','personal/[...section]/page.tsx'].map(name=>cp(join(source,'app',name),join(root,'app',name))),
  cp(join(source,'postcss.config.mjs'),join(root,'postcss.config.mjs')),
  cp(join(source,'src'),join(root,'src'),{recursive:true}),
  symlink(join(source,'node_modules'),join(root,'node_modules')),symlink(join(source,'components'),join(root,'components')),
  writeFile(join(root,'app/login/page.tsx'),`export default function Page(){return <h1>Synthetic login</h1>}`),
 ]);
 await writeFile(join(root,'src/platform/runtime.ts'),`
import {headers as readHeaders} from 'next/headers';
export async function readPlatformLoginCapability() {
 const guarded=(await readHeaders()).get('cookie')?.split('; ').includes('finance_guard=1');
 return guarded?{mode:'personal',enabled:true,sessionDuration:true,ownerAlias:'owner'}:{mode:'synthetic',enabled:true,sessionDuration:false};
}
export async function readPlatformPagePrincipal(headers:Headers) {
 return headers.get('cookie')?.split('; ').includes('finance_fixture=isolated')
  ? {userId:'finance-browser-fixture-owner'} : null;
}
`);
 const server=spawn(process.execPath,[join(source,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','0'],{cwd:root,env:{PATH:process.env.PATH,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe']});
 const stopped=once(server,'exit');let log='';server.stderr.on('data',chunk=>{log+=String(chunk);});
 t.after(async()=>{server.kill('SIGTERM');await stopped;await rm(root,{recursive:true,force:true});});
 const origin=await new Promise<string>((accept,reject)=>{const timer=setTimeout(()=>reject(Error('Finance fixture did not start')),30000);server.once('exit',()=>{clearTimeout(timer);reject(Error('Finance fixture exited'));});server.stdout.on('data',chunk=>{log+=String(chunk);const match=log.match(/http:\/\/127\.0\.0\.1:\d+/);if(match){clearTimeout(timer);accept(match[0]);}});});
 const browser=await chromium.launch({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH});t.after(()=>browser.close());
 return {root,origin,browser,getLog:()=>log};
}

test('OPT-IN finance focus-only session lock releases the editor and keeps unconfirmed work',{
 skip:browserGate,timeout:120_000,
},async t=>{
 const {origin,browser}=await startFinanceBrowser(t);
 const page=await browser.newPage({viewport:{width:390,height:850},timezoneId:'Asia/Shanghai'});
 t.after(()=>page.close());
 await page.context().addCookies([{name:'finance_fixture',value:'isolated',url:origin},{name:'finance_guard',value:'1',url:origin}]);
 const ownerId='finance-browser-fixture-owner',spaceId='finance-browser-fixture-space';
 const repo=new MemoryPort();
 repo.readCurrentSnapshot=async owner=>structuredClone([...repo.rows.values()].filter(row=>row.ownerId===owner));
 const service=new PersonalFinanceService(repo,{ownerId,spaceId,enabled:true,writable:true});
 let sessionActive=true,failWriteResponse=false;
 const writes:{key:string|null;body:string|null}[]=[];
 const documents:string[]=[];
 page.on('request',request=>{if(request.resourceType()==='document')documents.push(new URL(request.url()).pathname);});
 await page.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.origin!==origin)return route.abort();
  if(url.pathname==='/api/platform/auth/get-session')return sessionActive?route.fulfill({json:{
   user:{id:ownerId},session:{sessionDurationMode:'fixed',sessionDurationSeconds:3600,mfaVerified:true,expiresAt:new Date(Date.now()+360000).toISOString()},
  }}):route.fulfill({status:401,json:{}});
  if(url.pathname==='/api/platform/status')return route.fulfill({json:{scope:'personal-manual-candidate',ownerId,spaceId}});
  if(url.pathname==='/api/platform/auth/sign-in/email')return route.fulfill({json:{twoFactorRedirect:true}});
  if(url.pathname==='/api/platform/auth/two-factor/verify-totp'){
   sessionActive=true;
   return route.fulfill({json:{user:{id:ownerId}}});
  }
  if(!url.pathname.startsWith('/api/platform/personal/finance'))return route.continue();
  const body=request.postData(),headers=new Headers(request.headers());
  headers.set('host',url.host);
  if(request.method()!=='GET')writes.push({key:headers.get('idempotency-key'),body});
  const response=await handlePersonalFinance(new Request(url,{method:request.method(),headers,...(body?{body}:{})}),
   {ownerId,baseURL:origin,service,assertOwner:async()=>{},guard:async()=>{}});
  assert.ok(response);
  if(failWriteResponse&&request.method()==='POST'&&response.status===201){failWriteResponse=false;return route.abort();}
  return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
 });

 const url=origin+'/personal/finance?return=fixture';
 await page.goto(url,{waitUntil:'domcontentloaded'});
 await expect(page.getByRole('heading',{name:'还没有个人流水',exact:true})).toBeVisible({timeout:30000});
 await page.getByRole('button',{name:'记一笔',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'记一笔',exact:true});
 await dialog.getByLabel('金额（元 · CNY）',{exact:true}).fill('29.01');
 await dialog.getByLabel('摘要 / 备注',{exact:true}).fill('Synthetic finance lock draft');
 async function expire(){
  sessionActive=false;
  const denied=page.waitForResponse(response=>response.url().endsWith('/api/platform/auth/get-session')&&response.status()===401);
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await denied;
 }
 const reauthenticate=page.locator('button').filter({hasText:/^重新登录$/});
 await expire();
 await reauthenticate.click({timeout:2500});
 await expect(dialog).toHaveCount(0);
 await expect(page.getByRole('heading',{name:'登录私人空间'})).toBeVisible();
 await page.getByLabel('密码',{exact:true}).fill('Synthetic-browser-password');
 await page.getByRole('button',{name:'登录',exact:true}).click();
 await page.getByLabel('验证器动态码',{exact:true}).fill('123456');
 await page.getByRole('button',{name:'登录',exact:true}).click();
 await expect(page).toHaveURL(url);
 await expect(dialog.getByLabel('金额（元 · CNY）',{exact:true})).toHaveValue('29.01');
 await expect(dialog.getByLabel('摘要 / 备注',{exact:true})).toHaveValue('Synthetic finance lock draft');
 assert.deepEqual(writes,[]);

 failWriteResponse=true;
 await dialog.getByRole('button',{name:'保存流水',exact:true}).click();
 const pending=page.getByRole('dialog',{name:'待确认的流水',exact:true});
 await expect(pending.getByRole('button',{name:'重试原请求',exact:true})).toBeEnabled();
 assert.equal(repo.rows.size,1);
 assert.equal(writes.length,1);
 await expire();
 await expect(pending).toHaveCount(0);
 assert.equal(writes.length,1);
 sessionActive=true;
 await page.getByRole('button',{name:'已完成登录，继续编辑',exact:true}).click();
 await expect(pending.getByLabel('摘要 / 备注',{exact:true})).toHaveValue('Synthetic finance lock draft');
 await pending.getByRole('button',{name:'重试原请求',exact:true}).click();
 await expect(page.getByText('流水已保存并独立读回。',{exact:true})).toBeVisible();
 assert.equal(writes.length,2);
 assert.deepEqual(writes[0],writes[1]);
 assert.equal(repo.rows.size,1);
 assert.deepEqual(documents,['/personal/finance']);
});

test('OPT-IN personal finance real Chrome flow in the established shell, mobile/desktop themes',{
 skip:browserGate,timeout:180_000,
},async t=>{
 const {root,origin,browser,getLog}=await startFinanceBrowser(t);
 const evidence=join(root,'finance-browser-evidence');await mkdir(evidence,{recursive:true});
 for(const width of [360,1365])for(const theme of ['light','dark'] as const){
  const page=await browser.newPage({viewport:{width,height:900},colorScheme:theme,timezoneId:'Asia/Shanghai'}),errors:string[]=[],writes:{method:string;key:string}[]=[];
  await page.context().addCookies([{name:'finance_fixture',value:'isolated',url:origin}]);
  const repo=new MemoryPort();repo.readCurrentSnapshot=async owner=>structuredClone([...repo.rows.values()].filter(row=>row.ownerId===owner));const ownerId='finance-browser-fixture-owner',spaceId='finance-browser-fixture-space',service=new PersonalFinanceService(repo,{ownerId,spaceId,enabled:true,writable:true});
  let denySnapshot=false;
  let sessionDenial:401|403|undefined;
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async route=>{const request=route.request(),url=new URL(request.url());if(url.origin!==origin)return route.abort();
   if(url.pathname==='/api/platform/status')return route.fulfill({status:sessionDenial??200,json:{synthetic:true}});
   if(!url.pathname.startsWith('/api/platform/personal/finance'))return route.continue();
   if(denySnapshot&&url.pathname.endsWith('/snapshot'))return route.fulfill({status:403,json:{error:{code:'FORBIDDEN',message:'合成验收：快照授权已撤回'}}});
   const headers=new Headers(request.headers());headers.set('host',url.host);const body=request.postData();
   if(!['GET','HEAD'].includes(request.method()))writes.push({method:request.method(),key:headers.get('idempotency-key')!});
   try{const response=await handlePersonalFinance(new Request(url,{method:request.method(),headers,...(body?{body}:{})}),{ownerId,baseURL:origin,service,assertOwner:async()=>{},guard:async()=>{}});assert.ok(response);return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});}
   catch(error:any){return route.fulfill({status:error.status??503,json:{error:{code:error.code??'UNAVAILABLE',message:error.message}}});}
  });
  await page.goto(origin+'/personal/finance',{waitUntil:'domcontentloaded',timeout:60000});await expect(page.getByRole('heading',{name:'还没有个人流水',exact:true})).toBeVisible({timeout:30_000});
  await page.getByRole('button',{name:'记一笔',exact:true}).click();await page.getByLabel('金额（元 · CNY）',{exact:true}).fill('29.01');await page.getByLabel('摘要 / 备注',{exact:true}).fill('Explicit synthetic finance fixture');await page.getByRole('button',{name:'保存流水',exact:true}).click();
  await expect(page.getByText('流水已保存并独立读回。',{exact:true})).toBeVisible();assert.equal(repo.rows.size,1);
  await expect(page.locator('[data-personal-finance-grid="reui"]')).toBeVisible();const rowButton=page.getByRole('button',{name:/^查看流水：/});await rowButton.click();
  await expect(page.getByLabel('金额（元 · CNY）',{exact:true})).toHaveValue('29.01');await page.getByLabel('摘要 / 备注',{exact:true}).fill('Edited synthetic finance fixture');await page.getByRole('button',{name:'保存流水',exact:true}).click();await expect(page.getByText('流水已保存并独立读回。',{exact:true})).toBeVisible();
  await page.reload();await expect(page.getByRole('button',{name:/^查看流水：/})).toContainText('Edited synthetic finance fixture');await page.getByRole('button',{name:/^查看流水：/}).click();await page.getByText('来源与历史',{exact:true}).click();await expect(page.getByText('已读回全部版本',{exact:true})).toBeVisible();await expect(page.getByText('版本 2',{exact:true})).toBeVisible();
  const dialog=page.getByRole('dialog');assert.ok(await dialog.evaluate(element=>element.scrollWidth<=element.clientWidth+1),'dialog must fit mobile width');await page.getByRole('button',{name:'关闭',exact:true}).click();
  await page.getByRole('button',{name:'账户与分类',exact:true}).click();await expect(page.getByText('尚未填写账户引用。',{exact:true})).toBeVisible();await page.getByRole('button',{name:'流水',exact:true}).click();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'page must not overflow the viewport');assert.deepEqual(errors,[]);assert.deepEqual(writes.map(write=>write.method),['POST','PATCH']);assert.notEqual(writes[0].key,writes[1].key);assert.equal([...repo.rows.values()][0].revision,2);
  await expect(page.getByRole('region',{name:'账户间转账'})).toContainText('暂无账户间转账');
  const repayments=page.getByRole('region',{name:'还款',exact:true});
  await expect(repayments).toContainText('已读取流水中暂无还款');
  await expect(repayments.getByRole('button',{name:'查看还款流水'})).toHaveCount(0);
  await service.create(ownerId,{spaceId,confirmed:true,fields:{kind:'transfer',currency:'CNY',amountMinor:2000,occurredOn:'2030-11-05',fromAccountRef:'synthetic-a',toAccountRef:'synthetic-b'}},'finance-chart-transfer');
  const sameAmountTransfer=await service.create(ownerId,{spaceId,confirmed:true,fields:{kind:'transfer',currency:'CNY',amountMinor:2000,occurredOn:'2030-11-05',fromAccountRef:'synthetic-a',toAccountRef:'synthetic-b',notes:'Same amount, separate original'},},'finance-chart-transfer-second');
  await service.create(ownerId,{spaceId,confirmed:true,fields:{kind:'income',currency:'CNY',amountMinor:10000,occurredOn:'2030-11-05',notes:'Isolated chart income'}},'finance-chart-source');
  for(const [fromAccountRef,toAccountRef,amountMinor,occurredOn,notes] of [
   ['synthetic-a','synthetic-card',1234,'2030-11-07','Synthetic repayment to card'],
   ['synthetic-card','synthetic-a',51,'2030-11-06','Synthetic repayment from card'],
   ['synthetic-a','synthetic-card-extra',7,'2030-11-05','Synthetic repayment to another card'],
  ] as const){
   await service.create(ownerId,{spaceId,confirmed:true,fields:{kind:'repayment',currency:'CNY',occurredOn,fromAccountRef,toAccountRef,amountMinor,notes}},'finance-chart-repayment-'+amountMinor);
  }
  await page.getByRole('button',{name:'刷新',exact:true}).click();
  const chart=page.getByRole('img',{name:'记录收支流向图'});
  await expect(chart).toHaveAccessibleDescription(/100\.00.*29\.01.*70\.99/);
  const accountFlow=page.getByRole('region',{name:'账户间转账'});
  await expect(accountFlow).toContainText('已记录 2 笔 · 转出与转入各 CNY 40.00');
  const flowStart=page.getByRole('region',{name:'已记录资金流向',exact:true}).getByLabel('流向起始日期');
  const originalStart=await flowStart.inputValue();
  await flowStart.fill('2030-11-06');
  await expect(accountFlow).toContainText('所选日期内暂无账户间转账');
  await flowStart.fill(originalStart);
  const edge=accountFlow.locator('summary').filter({hasText:/synthetic-a.*synthetic-b.*CNY 40.00/});
  const sourceList=edge.locator('..').locator(':scope > ol');
  await expect(sourceList).toHaveCount(0);
  await edge.focus();
  await page.keyboard.press('Enter');
  await expect(edge.locator('..').getByRole('button')).toHaveCount(2);
  const original=accountFlow.getByRole('button',{name:/Same amount, separate original/});
  await original.focus();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('摘要 / 备注')).toHaveValue('Same amount, separate original');
  await dialog.getByText('来源与历史',{exact:true}).click();
  await expect(dialog).toContainText(sameAmountTransfer.entry.id);
  await page.keyboard.press('Escape');
  await expect(original).toBeFocused();
  await edge.focus();
  await page.keyboard.press('Enter');
  await expect(sourceList).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(original).toBeVisible();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'account chart must fit the viewport');
  assert.deepEqual(writes.map(write=>write.method),['POST','PATCH']);
  await page.getByLabel('搜索',{exact:true}).fill('Isolated chart income');
  const ledgerKind=page.getByRole('combobox',{name:/^流水类型/});
  await ledgerKind.selectOption('income');
  await expect(page.getByText('显示 1 条流水',{exact:false})).toBeVisible();
  await expect(repayments).toContainText('已记录 3 笔 · 合计 CNY 12.92');
  const reviewButton=repayments.getByRole('button',{name:'查看还款流水'});
  await reviewButton.focus();
  await page.keyboard.press('Enter');
  const repaymentFilter=page.getByRole('combobox',{name:/^还款账户引用/});
  await expect(repaymentFilter).toBeFocused();
  await repaymentFilter.selectOption('synthetic-card');
  await expect(page.getByText('显示 2 条还款流水',{exact:false})).toBeVisible();
  await expect(page.getByRole('button',{name:/^查看流水：/})).toHaveText(['Synthetic repayment to card','Synthetic repayment from card']);
  await page.getByRole('button',{name:/^查看流水：.*12\.34元$/}).click();
  await expect(dialog).toBeVisible();
  await expect(page.getByLabel('收款账户',{exact:true})).toHaveValue('synthetic-card');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(repaymentFilter).toBeFocused();
  await expect(repaymentFilter).toHaveValue('synthetic-card');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'repayment filters must fit the viewport');
  const returnButton=page.getByRole('button',{name:'返回原视图'});
  await returnButton.focus();
  await page.keyboard.press('Enter');
  await expect(reviewButton).toBeFocused();
  await expect(page.getByLabel('搜索',{exact:true})).toHaveValue('Isolated chart income');
  await expect(ledgerKind).toHaveValue('income');
  await expect(page.getByRole('button',{name:/^查看流水：/})).toHaveText(['Isolated chart income']);
  await expect(chart).toHaveAccessibleDescription(/100\.00.*29\.01.*70\.99/);
  await expect(page.getByText('暂无已核准的资产及负债快照来源。余额和净资产未知。',{exact:true})).toBeVisible();
  await expect(page.getByRole('region',{name:'资产快照'}).locator('dd')).toHaveText(['未取得','未知','未知','未知']);
  await page.screenshot({path:join(evidence,`finance-${theme}-${width}.png`),fullPage:true});
  if (width===360&&theme==='light') {
   await service.create(ownerId,{spaceId,confirmed:true,fields:{kind:'expense',currency:'CNY',amountMinor:6099,occurredOn:'2030-11-05',notes:'Isolated high expense ratio'}},'finance-chart-high-expense');
   await page.getByRole('button',{name:'刷新',exact:true}).click();
   await expect(chart).toHaveAccessibleDescription(/100\.00.*90\.00.*10\.00/);
   assert.ok(await chart.evaluate(element=>{
    const svg=element as unknown as SVGSVGElement,{y,height}=svg.viewBox.baseVal;
    return Array.from(svg.querySelectorAll<SVGGraphicsElement>('[data-flow-node],[data-flow]')).every(shape=>{
     const box=shape.getBBox();
     return box.y>=y&&box.y+box.height<=y+height;
    });
   }),'the mobile chart must contain every ribbon and node');
   await service.create(ownerId,{spaceId,confirmed:true,fields:{kind:'income',currency:'CNY',amountMinor:1000000000000,occurredOn:'2030-11-05',notes:'Isolated large income'}},'finance-chart-large-income');
   await page.getByRole('button',{name:'刷新',exact:true}).click();
   await expect(chart).toHaveAccessibleDescription(/10000000100\.00/);
   assert.ok(await chart.evaluate(element=>{
    const svg=element as unknown as SVGSVGElement,{x,width}=svg.viewBox.baseVal;
    return Array.from(svg.querySelectorAll('text')).every(label=>{
     const box=label.getBBox();
     return box.x>=x&&box.x+box.width<=x+width;
    });
   }),'full amounts must fit in the SVG without hiding digits');
   await reviewButton.click();
   await repaymentFilter.selectOption('synthetic-card');
   denySnapshot=true;
   await page.getByRole('button',{name:'刷新',exact:true}).click();
   await expect(page.getByRole('region',{name:'财务记录'}).getByRole('alert')).toContainText('合成验收：快照授权已撤回');
   await expect(chart).toHaveCount(0);
   await expect(page.getByRole('region',{name:'账户间转账'})).toHaveCount(0);
   await expect(repayments).toHaveCount(0);
   await expect(repaymentFilter).toHaveCount(0);
   await expect(returnButton).toHaveCount(0);
   await expect(page.getByRole('region',{name:'资产快照'})).toHaveCount(0);
  }
  if(theme==='light'){
   denySnapshot=false;
   await page.getByRole('button',{name:'刷新',exact:true}).click();
   await expect(chart).toBeVisible();
   await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
   await expect(page.locator('html'),'standalone finance privacy boundary must conceal cached data before rechecking').toHaveCSS('visibility','hidden');
   await expect(chart).toBeHidden();
   sessionDenial=width===360?401:403;
   const checked=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/platform/status'&&response.status()===sessionDenial);
   await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
   await checked;
   await expect(page).toHaveURL(origin+'/login');
   await expect(page.getByRole('heading',{name:'Synthetic login',exact:true})).toBeVisible();
   await expect(chart).toHaveCount(0);
   assert.deepEqual(writes.map(write=>write.method),['POST','PATCH']);
   console.log('FINANCE_STANDALONE_PRIVACY '+JSON.stringify({width,sessionDenial,concealedBeforeCheck:true,redirect:'/login'}));
  }
  await page.close();
 }
 const anonymous=await browser.newPage();
 await anonymous.goto(origin+'/personal/finance');
 await expect(anonymous).toHaveURL(origin+'/login?return_to=%2Fpersonal%2Ffinance');
 await expect(anonymous.locator('.lo-shell')).toHaveCount(0);
 await anonymous.close();
 assert.ok(!/Failed to compile|Module not found/.test(getLog()),'fixture compiled actual UI');
});

test('OPT-IN the same finance period and account filter recorded and transfer flows',{
 skip:browserGate,timeout:120_000,
},async t=>{
 const {origin,browser}=await startFinanceBrowser(t);
 const ownerId='finance-browser-fixture-owner',spaceId='finance-browser-fixture-space';
 const repo=new MemoryPort();
 repo.readCurrentSnapshot=async owner=>structuredClone([...repo.rows.values()].filter(row=>row.ownerId===owner));
 const service=new PersonalFinanceService(repo,{ownerId,spaceId,enabled:true,writable:true});
 const day='2030-11-05',previousDay='2030-11-04';
 const seed=(key:string,fields:Partial<FinanceDraft>)=>
  service.create(ownerId,{spaceId,confirmed:true,fields:{currency:'CNY',occurredOn:day,...fields}},key);
 const original=await seed('flow-earlier-expense',{kind:'expense',amountMinor:1500,fromAccountRef:'wallet-main',occurredOn:previousDay});
 const refund=await seed('flow-refund',{kind:'refund',amountMinor:1000,originalEntryId:original.entry.id,notes:'Synthetic in-period refund'});
 await seed('flow-unallocated-refund',{kind:'refund',amountMinor:50,toAccountRef:'wallet-other',originalEntryId:original.entry.id,notes:'Synthetic different refund account'});
 await seed('flow-earlier-income',{kind:'income',amountMinor:5000,toAccountRef:'wallet-main',occurredOn:previousDay});
 const income=await seed('flow-income',{kind:'income',amountMinor:12000,toAccountRef:'wallet-main',notes:'Synthetic selected income'});
 await seed('flow-other-income',{kind:'income',amountMinor:7000,toAccountRef:'wallet-other'});
 await seed('flow-unknown-income',{kind:'income',amountMinor:3000,fromAccountRef:'wallet-main'});
 await seed('flow-expense',{kind:'expense',amountMinor:4500,fromAccountRef:'wallet-main'});
 await seed('flow-transfer',{kind:'transfer',amountMinor:2000,fromAccountRef:'wallet-main',toAccountRef:'wallet-other'});
 await seed('flow-earlier-transfer',{kind:'transfer',amountMinor:3000,fromAccountRef:'wallet-other',toAccountRef:'wallet-main',occurredOn:previousDay});
 await seed('flow-repayment',{kind:'repayment',amountMinor:600,fromAccountRef:'wallet-main',toAccountRef:'wallet-card'});
 const initial=structuredClone([...repo.rows.values()]);
 for(const width of [1365,390])await t.test(`finance account-period flow at ${width}px`,async viewport=>{
  const page=await browser.newPage({viewport:{width,height:900},hasTouch:width===390,timezoneId:'Asia/Shanghai'});
  viewport.after(()=>page.close());
  await page.context().addCookies([{name:'finance_fixture',value:'isolated',url:origin}]);
  const writes:string[]=[],reads:string[]=[];
  await page.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.origin!==origin)return route.abort();
   if(url.pathname==='/api/platform/status')return route.fulfill({json:{synthetic:true}});
   if(!url.pathname.startsWith('/api/platform/personal/finance'))return route.continue();
   if(request.method()!=='GET'){writes.push(request.method()+' '+url.pathname);return route.abort();}
   reads.push(url.pathname);
   const headers=new Headers(request.headers());headers.set('host',url.host);
   const response=await handlePersonalFinance(new Request(url,{headers}),{ownerId,baseURL:origin,service});
   assert.ok(response);
   return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
  });
  await page.goto(origin+'/personal/finance',{waitUntil:'domcontentloaded'});
  const flow=page.getByRole('region',{name:'已记录资金流向',exact:true});
  const chart=flow.getByRole('img',{name:'记录收支流向图'});
  await expect(chart).toHaveAccessibleDescription(/270\.00.*49\.50.*220\.50/);
  const completedReads=reads.length;
  const start=flow.getByLabel('流向起始日期',{exact:true});
  await start.fill(day);
  await expect(chart).toHaveAccessibleDescription(/220\.00.*34\.50.*185\.50/);
  const account=flow.getByRole('combobox',{name:'资金流向账户',exact:true});
  await account.selectOption('wallet-main');
  await expect(chart).toHaveAccessibleDescription(/120\.00.*35\.00.*85\.00/);
  const transfer=flow.getByRole('region',{name:'账户间转账',exact:true});
  await expect(transfer).toContainText('已记录 1 笔 · 转出与转入各 CNY 20.00');
  await expect(flow).toContainText('有 2 笔收支或退款的账户未归属');
  assert.equal(reads.length,completedReads,'filters operate on the already verified snapshot');
  const detail=page.getByRole('dialog',{name:'流水详情',exact:true});
  await flow.getByText(/^查看收入来源/).click();
  const incomeSource=flow.getByRole('button',{name:/Synthetic selected income/});
  await (width===390?incomeSource.tap():incomeSource.click());
  await expect(detail.getByLabel('摘要 / 备注',{exact:true})).toHaveValue('Synthetic selected income');
  await detail.getByText('来源与历史',{exact:true}).click();
  await expect(detail).toContainText(income.entry.id);
  await page.keyboard.press('Escape');
  await expect(incomeSource).toBeFocused();
  await flow.getByText(/^查看净支出来源/).click();
  const source=flow.getByRole('button',{name:/Synthetic in-period refund/});
  await source.focus();
  await page.keyboard.press('Enter');
  await expect(detail.getByLabel('摘要 / 备注',{exact:true})).toHaveValue('Synthetic in-period refund');
  await detail.getByText('来源与历史',{exact:true}).click();
  await expect(detail).toContainText(refund.entry.id);
  await page.keyboard.press('Escape');
  await expect(source).toBeFocused();
  await expect(account).toHaveValue('wallet-main');
  await expect(start).toHaveValue(day);
  await account.selectOption({label:'未归属收支'});
  await expect(flow).toContainText('记录收入 ¥ 30.00 · 净支出 ¥ -0.50');
  await expect(transfer).toContainText('暂无账户间转账');
  await expect(page.getByRole('region',{name:'还款',exact:true})).toContainText('合计 CNY 6.00');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
  assert.deepEqual(writes,[]);
 });
 assert.deepEqual([...repo.rows.values()],initial);
});
