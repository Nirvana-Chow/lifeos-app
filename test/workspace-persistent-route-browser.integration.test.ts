import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {on} from 'node:events';
import {cp,mkdir,mkdtemp,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {chromium,expect,type Browser,type BrowserServer,type Page} from '@playwright/test';
import {journalFixture,journalStatus} from './helpers/journal-history.ts';
import {cleanupAuthThemeFixture,trackAuthThemeProcess,type FixtureProcess} from './helpers/auth-theme-fixture-lifecycle.ts';

test('OPT-IN actual tasks and journal navigation preserve the owner shell across route commits',{
 skip:process.env.RUN_WORKSPACE_PERSISTENT_ROUTE_BROWSER_TESTS!=='1'&&'Requires synthetic Next and Chromium',timeout:180_000,
},async t=>{
 const source=resolve(import.meta.dirname,'..'), root=await mkdtemp(join(tmpdir(),'lifeos-auth-theme-persistent-route-'));
 let server:FixtureProcess|undefined,browserProcess:FixtureProcess|undefined,browser:Browser|undefined,browserServer:BrowserServer|undefined;
 t.after(()=>cleanupAuthThemeFixture({root,server,browserProcess,browser,browserServer}));
 await mkdir(join(root,'app/personal/journal'),{recursive:true});
 await mkdir(join(root,'app/login'),{recursive:true});
 await Promise.all([
  ...['layout.tsx','globals.css','theme.css','personal/layout.tsx','personal/page.tsx','personal/journal/page.tsx'].map(file=>cp(join(source,'app',file),join(root,'app',file))),
  cp(join(source,'postcss.config.mjs'),join(root,'postcss.config.mjs')),cp(join(source,'src'),join(root,'src'),{recursive:true}),
  symlink(join(source,'node_modules'),join(root,'node_modules')),symlink(join(source,'components'),join(root,'components')),
 ]);
 await writeFile(join(root,'app/login/page.tsx'),'export default function Page(){return <h1>Synthetic login</h1>}');
 await writeFile(join(root,'next.config.mjs'),'export default {devIndicators:false};\n');
 await writeFile(join(root,'src/platform/runtime.ts'),`
 export const readPlatformLoginCapability=async()=>({mode:'personal',enabled:true,sessionDuration:true,ownerAlias:'owner'});
 export const readPlatformPasswordCapability=async()=>false;
 export const readPlatformPagePrincipal=async(headers)=>{
  if(headers.get('x-synthetic-first-entry')==='principal-count')console.log('SYNTHETIC_FIRST_ENTRY_PRINCIPAL');
  const cookies=headers.get('cookie')??'';
  if(cookies.includes('synthetic-deny=1'))return null;
  return cookies.includes('synthetic-owner=switch')?{userId:'synthetic-owner-switch'}:
   cookies.includes('synthetic-owner=1')?{userId:'synthetic-owner'}:null;
 };
 `);
 const child=spawn(process.execPath,[join(source,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','0'],{
  cwd:root,detached:true,env:{PATH:process.env.PATH,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe'],
 });
 server=trackAuthThemeProcess(child,true);
 child.stderr.resume();
 let origin='',output='';
 for await(const [chunk] of on(child.stdout,'data',{signal:AbortSignal.timeout(30000)})){
  output=(output+String(chunk)).slice(-4000);
  const match=output.match(/Local:\s+(http:\/\/127\.0\.0\.1:\d+)/)?.[1];
  if(match&&/Ready in\b/.test(output)){origin=match;break;}
 }
 assert.ok(origin);
 let principalReads=0;
 child.stdout.on('data',chunk=>{principalReads+=String(chunk).split('SYNTHETIC_FIRST_ENTRY_PRINCIPAL').length-1;});
 child.stdout.resume();
 browserServer=await chromium.launchServer({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH});
 browserProcess=trackAuthThemeProcess(browserServer.process());
 browser=await chromium.connect(browserServer.wsEndpoint());
 const artifactDir=process.env.LIFEOS_PERSISTENT_ROUTE_ARTIFACT_DIR;
 if(artifactDir)await mkdir(artifactDir,{recursive:true});
 const before=process.env.LIFEOS_PERSISTENT_ROUTE_EXPECT_RELOAD==='1';
 for(const width of [1365,390,430]){
  const page:Page=await browser.newPage({viewport:{width,height:900}});
  await page.context().addCookies([{name:'synthetic-owner',value:'1',url:origin}]);
  const documents:string[]=[],errors:string[]=[],writes:string[]=[],authPosts:string[]=[];
  let ownerId='synthetic-owner',spaceId=journalStatus.spaceId,mfaVerified=true,thoughtOverview=false;
  let resumeReads:number|null=null;
  const firstOwnerStatus=Promise.withResolvers<void>();
  const entryReads:string[]=[];
  let traceEntry=true;
  page.on('request',request=>{if(request.resourceType()==='document')documents.push(new URL(request.url()).pathname);});
  page.on('pageerror',error=>errors.push(error.message));
  const fixture=journalFixture(25,'2030-11-26','Synthetic journal body');
  const tasksForSpace=()=>Array.from({length:55},(_,index)=>{
   const entry=journalFixture(100+index,null);
   const fields={title:'合成待办长标题 保留日记导航与滚动 '.repeat(3)+index,notes:'',dueOn:null,status:'open'};
   return {...entry,kind:'todo',draft:fields,source:{...entry.source,original:{marker:'personal-manual-v1',
    type:'todo',spaceId,input:{spaceId,confirmed:true,fields}}}};
  });
  await page.route('**/api/platform/**',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.origin!==origin)return route.abort();
   if(request.method()==='POST'&&url.pathname==='/api/platform/auth/sign-in/email'){
    authPosts.push(url.pathname);
    return route.fulfill({json:{twoFactorRedirect:true}});
   }
   if(request.method()==='POST'&&url.pathname==='/api/platform/auth/two-factor/verify-totp'){
    authPosts.push(url.pathname);
    assert.equal(request.postDataJSON().code,'123456');
    mfaVerified=true;
    return route.fulfill({json:{user:{id:ownerId}}});
   }
   if(request.method()!=='GET'){writes.push(request.method());return route.fulfill({status:405,json:{}});}
   const path=url.pathname;
   if(traceEntry)entryReads.push(path);
   if(traceEntry&&path==='/api/platform/status')await firstOwnerStatus.promise;
   if(path.endsWith('/availability'))return route.fulfill({json:{configured:true,loginAllowed:true,transport:'ssh-loopback',origin}});
   if(path.endsWith('/auth/get-session'))return route.fulfill({json:{user:{id:ownerId},session:{mfaVerified,sessionDurationMode:'fixed',sessionDurationSeconds:1800,expiresAt:new Date(Date.now()+600000).toISOString()}}});
   const access={...journalStatus,ownerId,spaceId,scope:'personal-manual-candidate',writable:true,allowedTypes:thoughtOverview?['todo','journal','topic']:['todo','journal']};
   if(path==='/api/platform/status'&&resumeReads!==null){
    resumeReads++;
    if(resumeReads>1)return route.fulfill({status:429,body:'Synthetic duplicate status request'});
   }
   if(path.endsWith('/status'))return route.fulfill({json:access});
   if(path.endsWith('/overview')||path.endsWith('/workspace-snapshot')){
    const tasks=tasksForSpace();
    const includeAccess=path==='/api/platform/personal/todo/workspace-snapshot'&&url.searchParams.get('include')==='access';
    return route.fulfill({json:{...(includeAccess?{access}:{}),scope:path.endsWith('/overview')?'full-current-snapshot':'task-workspace-current-snapshot',truncated:false,total:tasks.length,items:tasks,today:url.searchParams.get('today'),observedAt:'2030-11-26T00:00:00.000Z'}});
   }
   if(thoughtOverview&&path.endsWith('/journal/recent-memos')){
    return route.fulfill({json:{scope:'recent-memos-v1',ownerId,spaceId,rows:[],classificationPending:false}});
   }
   if(thoughtOverview&&path.endsWith('/topic/snapshot')){
    return route.fulfill({json:{scope:'full-current-snapshot',truncated:false,total:0,items:[]}});
   }
   if(path.endsWith('/journal/snapshot')){
    const original={marker:'personal-manual-v1',type:'journal',spaceId,input:{spaceId,confirmed:true,
     fields:{title:'Synthetic diary 25',text:'Synthetic journal body',occurredOn:'2030-11-26'}}};
    const items=[{...fixture,source:{...fixture.source,original}}];
    return route.fulfill({json:{scope:'full-current-snapshot',truncated:false,total:1,items,observedAt:'2030-11-26T00:00:00.000Z'}});
   }
   return route.fulfill({status:404,json:{}});
  });
  const coldStart=performance.now();
  const priorPrincipalReads=principalReads;
  await page.setExtraHTTPHeaders({'x-synthetic-first-entry':'principal-count'});
  await page.goto(origin+'/personal?page=tasks',{waitUntil:'domcontentloaded',timeout:60000});
  try {
   await expect.poll(()=>entryReads.includes('/api/platform/status')).toBe(true);
   await expect.poll(()=>entryReads.includes('/api/platform/personal/todo/workspace-snapshot')).toBe(true);
   await expect(page.getByRole('heading',{name:'正在核对登录状态…'})).toBeVisible();
   await expect(page.getByRole('heading',{name:'待办',exact:true,level:1})).toBeHidden();
   assert.ok(entryReads.indexOf('/api/platform/auth/get-session')<entryReads.indexOf('/api/platform/status'));
   assert.equal(authPosts.length,0);
   await expect.poll(()=>principalReads-priorPrincipalReads).toBeGreaterThan(0);
   assert.equal(principalReads-priorPrincipalReads,1,'the layout and page share one server identity read');
   t.diagnostic('Cold /personal: '+entryReads.join(' → '));
  } finally {
   traceEntry=false;
   firstOwnerStatus.resolve();
   await page.setExtraHTTPHeaders({});
  }
  const menuButton=page.getByRole('button',{name:'打开导航',exact:true});
  const openNav=async()=>{
   if(await menuButton.isVisible()){
    await menuButton.click();
    return page.getByRole('dialog',{name:'LifeOS',exact:true}).getByRole('navigation',{name:'主导航',exact:true});
   }
   return page.locator('aside.lo-sidebar').getByRole('navigation',{name:'主导航',exact:true});
  };
  await expect(page.getByRole('heading',{name:'待办',exact:true,level:1})).toBeVisible({timeout:30000});
  const header=page.locator('header.lo-header');
  const globalSearch={name:'搜索本人记录',exact:true};
  await expect(header.getByRole('link',globalSearch).or(header.getByRole('button',globalSearch))).toBeVisible();
  await page.getByRole('button',{name:'列表',exact:true}).click();
  const taskRows=page.locator('.lo-list-rows');
  await expect(taskRows).toBeVisible();
  await expect(taskRows.locator('.lo-task-row')).toHaveCount(tasksForSpace().length);
  const taskDataReadyMs=Math.round(performance.now()-coldStart);
  await taskRows.evaluate(region=>{region.scrollTop=240;});
  await expect.poll(()=>taskRows.evaluate(region=>region.scrollTop)).toBe(240);
  const nodes=['.lo-shell','.lo-header','aside.lo-sidebar','.lo-header nav[aria-label="切换模块"]','#personal-main'];
  const capture=()=>page.evaluate((selectors)=>{
   const refs=selectors.map(selector=>document.querySelector(selector));
   Object.assign(window,{shellRouteProof:{document,refs}});
   return refs.map(node=>node&&[node.getBoundingClientRect().x,node.getBoundingClientRect().y,node.getBoundingClientRect().width,node.getBoundingClientRect().height]);
  },nodes);
  const compare=()=>page.evaluate((selectors)=>{
   const proof=(window as Window&{shellRouteProof?:{document:Document;refs:(Element|null)[]}}).shellRouteProof;
   return {sameDocument:proof?.document===document,sameNodes:selectors.map((selector,index)=>!!proof?.refs[index]&&proof.refs[index]===document.querySelector(selector))};
  },nodes);
  const initialFrame=await capture();
  if(artifactDir)await page.screenshot({path:join(artifactDir,`${before?'before':'after'}-tasks-${width}.png`)});
  const taskNav=await openNav();
  const link=taskNav.getByRole('link',{name:/^(日记|记录)$/});
  if(!before){
   for(const control of [taskNav.getByRole('button',{name:'待办',exact:true}),link]){
    const longLabel=await control.evaluate(row=>{
     const label=row.querySelector('span')!;
     const icon=row.querySelector('svg')!;
     const nav=row.closest('nav')!;
     const original=label.textContent;
     const initial=row.getBoundingClientRect();
     const iconWidth=icon.getBoundingClientRect().width;
     try{
      label.textContent='用于验证侧栏不会横向滚动的超长中文导航标签'.repeat(3);
      const bounds=row.getBoundingClientRect();
      const style=getComputedStyle(label);
      return {
       sameRow:bounds.width===initial.width&&bounds.height===initial.height,
       sameIcon:icon.getBoundingClientRect().width===iconWidth,
       contained:nav.scrollWidth===nav.clientWidth&&label.getBoundingClientRect().right<=bounds.right,
       truncated:label.scrollWidth>label.clientWidth&&style.overflowX==='hidden'&&style.textOverflow==='ellipsis',
      };
     }finally{label.textContent=original;}
    });
    assert.deepEqual(longLabel,{sameRow:true,sameIcon:true,contained:true,truncated:true},`long daily label at ${width}px: ${await control.getAttribute('aria-label')}`);
   }
  }
  await expect(link).toHaveAttribute('href','/personal/journal');
  await link.focus();
  const journalStart=performance.now();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(origin+'/personal/journal',{timeout:30000});
  await expect(page.getByRole('heading',{name:'记录',exact:true,level:1})).toBeVisible({timeout:30000});
  await expect(page.getByRole('link',{name:'Synthetic diary 25',exact:true})).toBeVisible({timeout:30000});
  const journalDataReadyMs=Math.round(performance.now()-journalStart);
  const journal=await compare();
  const journalFrame=await page.evaluate((selectors)=>selectors.map(selector=>{
   const box=document.querySelector(selector)?.getBoundingClientRect();
   return box&&[box.x,box.y,box.width,box.height];
  }),nodes);
  if(!before){
   assert.deepEqual(journalFrame.slice(0,4),initialFrame.slice(0,4));
   assert.deepEqual(journalFrame[4]?.slice(0,3),initialFrame[4]?.slice(0,3));
   await expect(page.getByRole('heading',{name:'记录',exact:true,level:1})).toBeFocused();
   const nav=await openNav();
   await expect(nav.getByRole('link',{name:/^(日记|记录)$/})).toHaveAttribute('aria-current','page');
   if(await page.getByRole('button',{name:'关闭导航',exact:true}).isVisible())await page.keyboard.press('Escape');
  }
  if(artifactDir)await page.screenshot({path:join(artifactDir,`${before?'before':'after'}-journal-${width}.png`)});
  let backStart=performance.now();
  if(!before&&width===1365){
   await page.getByText('管理日记',{exact:true}).click();
   await page.getByRole('button',{name:'新增日记',exact:true}).click();
   const draft=page.getByRole('textbox',{name:'正文',exact:true});
   await draft.fill('只保留在合成日记中的草稿');
   backStart=performance.now();
   await page.evaluate(()=>{setTimeout(()=>history.back(),0);});
  }else if(!before&&width===430){
   await (await openNav()).getByRole('button',{name:'待办',exact:true}).click();
  }else await page.goBack();
  await expect(page).toHaveURL(origin+'/personal?page=tasks');
  await expect(page.getByRole('heading',{name:'待办',exact:true,level:1})).toBeVisible();
  await expect(page.locator('[data-workspace-state="ready"]')).toHaveCount(1);
  const returnDataReadyMs=Math.round(performance.now()-backStart);
  const back=await compare();
  console.log('WORKSPACE_PERSISTENT_ROUTE '+JSON.stringify({width,documents,journal,back,initialFrame,taskDataReadyMs,journalDataReadyMs,returnDataReadyMs}));
  assert.equal(journal.sameDocument,!before);
  if(!before){
   assert.deepEqual(journal.sameNodes,[true,true,true,true,true]);
   assert.equal(back.sameDocument,true);
   assert.deepEqual(back.sameNodes,[true,true,true,true,true]);
   assert.deepEqual(documents,['/personal']);
   await expect.poll(()=>taskRows.evaluate(region=>region.scrollTop)).toBe(240);
   const taskHeading=page.getByRole('heading',{name:'待办',exact:true,level:1});
   await expect(width===1365?link:width===390?menuButton:taskHeading).toBeFocused();
   const nav=await openNav();
   await expect(nav.getByRole('button',{name:'待办',exact:true})).toHaveAttribute('aria-current','page');
   if(await page.getByRole('button',{name:'关闭导航',exact:true}).isVisible())await page.keyboard.press('Escape');
   console.log('WORKSPACE_ROUTE_RETURN '+JSON.stringify({width,restoredScrollTop:240,nativeBack:width!==430}));
   if(width===1365){
    await nav.getByRole('link',{name:/^(日记|记录)$/}).click();
    await expect(page.getByRole('heading',{name:'记录',exact:true,level:1})).toBeVisible();
    await page.getByText('草稿',{exact:true}).click();
    await page.getByRole('button',{name:'未命名日记',exact:true}).click();
    await expect(page.getByRole('textbox',{name:'正文',exact:true})).toHaveValue('只保留在合成日记中的草稿');
    await page.getByRole('button',{name:'关闭编辑',exact:true}).click();
    assert.deepEqual(writes,[]);
   }
   if(width===430){
    await page.getByRole('button',{name:'LifeOS 总览',exact:true}).click();
    await expect(page.getByRole('heading',{name:'总览',exact:true,level:1})).toBeVisible();
    const overviewUrl=page.url();
    await (await openNav()).getByRole('link',{name:/^(日记|记录)$/}).click();
    await expect(page.getByRole('link',{name:'Synthetic diary 25',exact:true})).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(overviewUrl);
    await expect(page.getByRole('heading',{name:'总览',exact:true,level:1})).toBeVisible();
    await expect(menuButton).toBeFocused();
    assert.deepEqual(await compare(),{sameDocument:true,sameNodes:[true,true,true,true,true]});
    assert.deepEqual(documents,['/personal']);
    console.log('WORKSPACE_OVERVIEW_RETURN '+JSON.stringify({width,restoredFocus:'打开导航',documents}));
   }
  }
  if(!before&&width===1365){
   // Give these checks their own history, after the guarded Back/Forward case above.
   await page.goto(origin+'/personal?page=tasks',{waitUntil:'domcontentloaded'});
   await expect(page.locator('[data-workspace-state="ready"]')).toHaveCount(1);
   await capture();
   resumeReads=0;
   await page.evaluate(()=>{
    let visibility='hidden';
    Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>visibility});
    try{
     window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
     document.dispatchEvent(new Event('visibilitychange'));
     visibility='visible';
     document.dispatchEvent(new Event('visibilitychange'));
     window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
    }finally{Reflect.deleteProperty(document,'visibilityState');}
   });
   await expect.poll(()=>resumeReads).toBe(1);
   await expect(page.getByRole('heading',{name:'待办',exact:true,level:1})).toBeVisible();
   assert.equal(resumeReads,1);
   assert.deepEqual(await compare(),{sameDocument:true,sameNodes:[true,true,true,true,true]});
   resumeReads=null;
   const filter=page.getByRole('textbox',{name:'搜索待办',exact:true});
   const openJournal=async()=>{
    const journalLink=(await openNav()).getByRole('link',{name:/^(日记|记录)$/});
    await journalLink.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(origin+'/personal/journal',{timeout:30000});
    await expect(page.getByRole('heading',{name:'记录',exact:true,level:1})).toBeVisible();
    await expect(page.getByRole('link',{name:'Synthetic diary 25',exact:true})).toBeVisible();
   };
   const returnToTasks=async()=>{
    await page.evaluate(()=>{setTimeout(()=>history.back(),0);});
    await expect(page).toHaveURL(origin+'/personal?page=tasks');
    await expect(page.locator('[data-workspace-state="ready"]')).toHaveCount(1);
   };
   const receivedFilters:string[]=[];
   for(const change of ['same','owner','space'] as const){
    await filter.fill('合成筛选词 保留日记导航与滚动');
    await openJournal();
    if(change!=='same'){
     if(change==='owner')ownerId='synthetic-owner-switch';else spaceId='synthetic-space-switch';
     await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
     await expect(page.getByRole('button',{name:'重新登录',exact:true})).toBeVisible();
     await expect(page.getByRole('heading',{name:'记录',exact:true,level:1})).toBeHidden();
     assert.deepEqual(await compare(),{sameDocument:true,sameNodes:[true,true,true,true,true]});
     await page.context().addCookies([{name:'synthetic-owner',value:'switch',url:origin}]);
     await page.goto(origin+'/personal?page=tasks',{waitUntil:'domcontentloaded'});
     await expect(filter).toHaveValue('');
     receivedFilters.push(await filter.inputValue());
     await capture();
     continue;
    }
    await page.evaluate(()=>{
     const proof=window as Window&{firstVisibleTaskFilter?:string|null};
     proof.firstVisibleTaskFilter=null;
     const observer=new MutationObserver(()=>{
      const input=document.querySelector<HTMLInputElement>('[data-workspace-state="ready"] input[aria-label="搜索待办"]');
      if(location.pathname==='/personal'&&input&&input.getClientRects().length){
       observer.disconnect();
       proof.firstVisibleTaskFilter=input.value;
      }
     });
     observer.observe(document.body,{subtree:true,childList:true,attributes:true});
    });
    await returnToTasks();
    const firstVisibleFilter=()=>page.evaluate(()=>(window as Window&{firstVisibleTaskFilter?:string|null}).firstVisibleTaskFilter??null);
    await expect.poll(firstVisibleFilter).not.toBeNull();
    receivedFilters.push((await firstVisibleFilter())!);
   }
   await openJournal();
   const journalQuery='/personal/journal?record=synthetic-review&view=%E6%97%A5%E8%AE%B0';
   await page.evaluate(path=>history.replaceState(history.state,'',path+'#synthetic-fragment'),journalQuery);
   mfaVerified=false;
   await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
   await expect(page.getByRole('heading',{name:'登录已到期或需要重新验证'})).toBeVisible();
   await page.getByRole('button',{name:'重新登录',exact:true}).click();
   await page.getByLabel('密码',{exact:true}).fill('Synthetic-browser-password');
   await page.getByLabel('验证器动态码',{exact:true}).fill('123456');
   await page.getByRole('button',{name:'登录',exact:true}).click();
   await expect(page.getByRole('heading',{name:'记录',exact:true,level:1})).toBeVisible();
   await expect(page).toHaveURL(origin+journalQuery+'#synthetic-fragment');
   assert.deepEqual(await compare(),{sameDocument:true,sameNodes:[true,true,true,true,true]});
   assert.deepEqual(receivedFilters,['合成筛选词 保留日记导航与滚动','','']);
   assert.deepEqual(authPosts,['/api/platform/auth/sign-in/email','/api/platform/auth/two-factor/verify-totp']);
   console.log('WORKSPACE_SCOPE_AND_SESSION '+JSON.stringify({sameScopePreserved:true,ownerCleared:true,spaceCleared:true,returnTo:journalQuery}));
  }
  if(!before&&width===390){
   thoughtOverview=true;
   await page.goto(origin+'/personal?page=tasks',{waitUntil:'domcontentloaded'});
   await expect(page.locator('[data-workspace-state="ready"]')).toHaveCount(1);
   await capture();
   await page.getByRole('button',{name:'LifeOS 总览',exact:true}).click();
   await expect(page).toHaveURL(origin+'/personal');
   await page.getByRole('button',{name:'新增思考',exact:true}).click();
   const thought=page.getByRole('dialog',{name:'新增思考',exact:true});
   const text=thought.getByRole('textbox',{name:'正文',exact:true});
   await text.fill('合成首页草稿 · 不应丢失');
   await page.evaluate(()=>{setTimeout(()=>history.back(),0);});
   await expect(page).toHaveURL(origin+'/personal?page=tasks');
   await expect(thought).toHaveCount(0);
   const recordsLink=(await openNav()).getByRole('link',{name:/^(日记|记录)$/});
   await recordsLink.click();
   await expect(page.getByRole('heading',{name:'记录',exact:true,level:1})).toBeVisible();
   await page.getByText('草稿',{exact:true}).click();
   await page.getByRole('button',{name:'未命名思考',exact:true}).click();
   await expect(text).toHaveValue('合成首页草稿 · 不应丢失');
   assert.equal((await compare()).sameDocument,true);
  }
  assert.deepEqual(errors,[]);
  assert.deepEqual(writes,[]);
  await page.close();
 }
 if(!before){
  const signedOut=await browser.newPage();
  await signedOut.goto(origin+'/personal/journal?record=bad');
  await expect(signedOut).toHaveURL(origin+'/login?return_to='+encodeURIComponent('/personal/journal?record=bad'));
  await expect(signedOut.getByRole('heading',{name:'Synthetic login'})).toBeVisible();
  await expect(signedOut.locator('.lo-shell')).toHaveCount(0);
  await signedOut.close();
 }
});
