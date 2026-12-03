import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {on} from 'node:events';
import {cp,mkdir,mkdtemp,readFile,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {chromium,expect,type Browser,type BrowserServer,type Page} from '@playwright/test';
import {normalizePersonalFields} from '../src/personal-candidate/business.ts';
import type {PublicEntry} from '../src/platform/contracts.ts';
import {cleanupAuthThemeFixture,trackAuthThemeProcess,type FixtureProcess} from './helpers/auth-theme-fixture-lifecycle.ts';

test('the private site launches one scoped assistant on mobile and desktop and saves individual suggestions through its existing editors',{
 skip:process.env.RUN_WEB_ASSISTANT_TODO_BROWSER_TESTS!=='1'&&'Requires isolated synthetic Next and Chromium',timeout:120_000,
},async t=>{
 const source=resolve(import.meta.dirname,'..');
 const root=await mkdtemp(join(tmpdir(),'lifeos-auth-theme-web-assistant-'));
 let server:FixtureProcess|undefined,browserProcess:FixtureProcess|undefined,browser:Browser|undefined,browserServer:BrowserServer|undefined,page:Page|undefined;
 t.after(async()=>{
  try{await page?.close();}finally{
   await cleanupAuthThemeFixture({root,server,browserProcess,browser,browserServer},{browserMs:8000,termMs:8000,killMs:4000});
  }
 });
 t.diagnostic('Synthetic fixture '+root);
 await Promise.all(['personal/schedule','personal/journal','login'].map(dir=>mkdir(join(root,'app',dir),{recursive:true})));
 await Promise.all([
  ...['layout.tsx','globals.css','theme.css','personal/layout.tsx','personal/page.tsx','personal/schedule/page.tsx','personal/journal/page.tsx'].map(file=>cp(join(source,'app',file),join(root,'app',file))),
  cp(join(source,'postcss.config.mjs'),join(root,'postcss.config.mjs')),cp(join(source,'src'),join(root,'src'),{recursive:true}),
  symlink(join(source,'node_modules'),join(root,'node_modules')),symlink(join(source,'components'),join(root,'components')),
 ]);
 const layoutPath=join(root,'app/personal/layout.tsx');
 const layout=await readFile(layoutPath,'utf8');
 const children='{children}</PersistentPersonalWorkspace>';
 assert.ok(layout.includes(children));
 await writeFile(layoutPath,"import Link from 'next/link';\n"+
  layout.replace(children,'{children}<Link href="/personal/journal" prefetch={false}>合成站内日记入口</Link>'+
   '<Link href="/personal?page=tasks" prefetch={false}>合成站内事项入口</Link></PersistentPersonalWorkspace>'));
 await writeFile(join(root,'app/login/page.tsx'),'export default function Page(){return <h1>Synthetic login</h1>}');
 await writeFile(join(root,'next.config.mjs'),'export default {devIndicators:false};\n');
 await writeFile(join(root,'src/platform/runtime.ts'),`
 export const readPlatformLoginCapability=async()=>({mode:'personal',enabled:true,sessionDuration:true,ownerAlias:'owner'});
 export const readPlatformPasswordCapability=async()=>false;
 export const readPlatformPagePrincipal=async headers=>headers.get('cookie')?.includes('synthetic-owner=1')?{userId:'synthetic-owner'}:null;
 `);
 const child=spawn(process.execPath,[join(source,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','0'],{
  cwd:root,detached:true,env:{PATH:process.env.PATH,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe'],
 });
 server=trackAuthThemeProcess(child,true);
 t.diagnostic('Synthetic Next PID '+child.pid);
 child.stderr.on('data',chunk=>process.stderr.write(chunk));
 let origin='',output='';
 for await(const [chunk] of on(child.stdout,'data',{signal:AbortSignal.timeout(30_000)})){
  output=(output+String(chunk)).slice(-4000);
  const match=output.match(/Local:\s+(http:\/\/127\.0\.0\.1:\d+)/)?.[1];
  if(match&&/Ready in\b/.test(output)){origin=match;break;}
 }
 child.stdout.on('data',chunk=>process.stdout.write(chunk));
 assert.ok(origin);
 t.diagnostic('Synthetic Next origin '+origin);
 browserServer=await chromium.launchServer({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH,host:'127.0.0.1',args:['--disable-background-networking','--no-proxy-server']});
 browserProcess=trackAuthThemeProcess(browserServer.process());
 t.diagnostic('Synthetic Chromium PID '+browserServer.process().pid);
 browser=await chromium.connect(browserServer.wsEndpoint());
 page=await browser.newPage({viewport:{width:360,height:800}});
 page.setDefaultTimeout(8_000);
 const ownerId='synthetic-owner',observedAt='2030-11-26T00:00:00Z';
 let spaceId='synthetic-assistant-space';
 const errors:string[]=[],network:string[]=[];
 page.on('pageerror',error=>errors.push(error.message));
 const writes:{key:string;body:string}[]=[],reads:string[]=[];
 const receipts=new Map<string,PublicEntry>();
 const calendarWrites:{key:string;body:string}[]=[],calendarReads:string[]=[],calendarReferences:string[]=[];
 const calendarReceipts=new Map<string,{id:string;revision:number;fields:unknown;source:PublicEntry['source'];createdAt:string;updatedAt:string}>();
 const topicId='cf1f352a-45ae-4cd4-a922-ab0a2852fd0b',topicSource='1dd47c5e-ce35-4417-9df6-729188182596';
 const topicFields={title:'思考',text:'',occurredOn:null,personal:{type:'topic'}};
 let calendarSpace=spaceId, denyCalendarReadback=false;
 let holdCalendarStatus:Promise<void>|undefined;
 let holdAssistantStatus:Promise<void>|undefined;
 const memoReads:{path:string;locked:boolean}[]=[];
 let model: 'approved-live' | 'synthetic-sdk-test' | null=null;
 let configurationRevision: string | undefined;
 let previewRevisionOverride: string | undefined;
 let multi=false, locked=false, statusOwner=ownerId, assistantSpace=spaceId;
 let allowedKinds=['todo'],proposalKinds=['todo','calendar','memo'];
 let pendingDevice:Promise<void>|null=null;
 const memoNetwork=await page.context().newCDPSession(page);
 await memoNetwork.send('Network.enable');
 memoNetwork.on('Network.requestWillBeSent',event=>{
  const path=new URL(event.request.url).pathname;
  if(path.endsWith('/topic/snapshot')||(path==='/api/platform/personal/status'&&
   event.initiator.stack?.callFrames.some(frame=>frame.url.includes('/personal-candidate/record-workbench.tsx'))))
   memoReads.push({path,locked});
 });
 const previewBodies:Record<string,unknown>[]=[];
 const submittedPreviewFields=({expectedConfigurationRevision:_revision,...body}:Record<string,unknown>)=>body;
 await page.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname;
  if(url.origin!==origin){network.push('external');return route.abort();}
  if(!path.startsWith('/api/platform/'))return route.continue();
  if (/\/(agent|mcp|capture|chat|ai)(\/|$)/.test(path)) network.push(path);
  if (path.endsWith('/assistant/status')) {
   const json={binding:{ownerId:statusOwner,spaceId:assistantSpace},model:{configured:model==='approved-live',mode:model,...(configurationRevision?{configurationRevision}:{})},allowedKinds,...(multi?{proposalKinds}:{} )};
   const held=holdAssistantStatus;
   holdAssistantStatus=undefined;
   await held;
   return route.fulfill({json});
  }
  if (path.endsWith('/assistant/preview')) {
   previewBodies.push(request.postDataJSON());
   const revision=previewRevisionOverride??configurationRevision;
   if(multi)return route.fulfill({json:{binding:{ownerId:statusOwner,spaceId:assistantSpace},...(revision?{configurationRevision:revision}:{}),preview:{version:'proposal-set-v1',items:[
    {kind:'calendar',title:'合成会面',body:'会面说明',schedule:{kind:'all-day',startDate:'2030-11-26',endDate:'2030-11-27'}},
    {kind:'todo',title:'合成跟进',body:'待办说明',date:'2030-11-27'},
    {kind:'memo',title:'合成想法',body:'随手记内容',date:null},
   ]}}});
   return route.fulfill({json:{binding:{ownerId:statusOwner,spaceId:assistantSpace},...(revision?{configurationRevision:revision}:{}),preview:{fields:{title:'合成模型草稿',body:'核对原文',date:null}}}});
  }
  if(path.endsWith('/calendar/status')){
   const held=holdCalendarStatus;
   holdCalendarStatus=undefined;
   await held;
   return route.fulfill({json:{scope:'personal-calendar-v1',configured:true,writable:true,ownerId,spaceId:calendarSpace,sources:[]}});
  }
  if(path.endsWith('/calendar/references')){
   calendarReferences.push(path);
   return route.fulfill({json:{references:{domains:[],projects:[],people:[]}}});
  }
  if(path==='/api/platform/personal/calendar'&&request.method()==='POST'){
   const key=request.headers()['idempotency-key'],body=request.postData()!;
   calendarWrites.push({key,body});
   const input=request.postDataJSON();
   assert.ok(key);
   assert.equal(input.confirmed,true);
   assert.equal(input.spaceId,spaceId);
   const duplicate=calendarReceipts.has(key);
   let entry=calendarReceipts.get(key);
   if(!entry){
    const id=crypto.randomUUID();
    entry={id,revision:1,fields:input.fields,source:{id:crypto.randomUUID(),system:'website',externalId:id,version:1,asOf:observedAt,
     original:{marker:'personal-manual-v1',spaceId,type:'calendar',input}},createdAt:observedAt,updatedAt:observedAt};
    calendarReceipts.set(key,entry);
   }
   return route.fulfill({status:duplicate?200:201,json:{entry,duplicate}});
  }
  const calendarEntry=[...calendarReceipts.values()].find(record=>path==='/api/platform/personal/calendar/'+record.id);
  if(calendarEntry&&request.method()==='GET'){
   calendarReads.push(calendarEntry.id);
   if(denyCalendarReadback)return route.fulfill({status:503,json:{}});
   return route.fulfill({json:{entry:calendarEntry}});
  }
  if(path==='/api/platform/status')return route.fulfill({json:{scope:'personal-manual-candidate',ownerId,spaceId}});
  if(path.endsWith('/topic/snapshot'))return route.fulfill({json:{scope:'full-current-snapshot',total:1,truncated:false,items:[{
   id:topicId,kind:'inbox',revision:1,draft:{...normalizePersonalFields('topic',topicFields),disposition:'reference'},
   source:{id:topicSource,system:'website',externalId:topicId,version:1,asOf:observedAt,
    original:{marker:'personal-manual-v1',spaceId,type:'topic',input:{spaceId,confirmed:true,fields:topicFields}}},
   createdAt:observedAt,updatedAt:observedAt,syncState:'draft',externalStatus:null,
  }]}});
  const access={scope:'personal-manual-candidate',ownerId,spaceId,storageVerified:true,writable:true,allowedTypes:multi?['todo','journal','topic']:['todo']};
  if(path.endsWith('/auth/get-session')){
   await pendingDevice;
   return locked ? route.fulfill({status:401,json:{}}) : route.fulfill({json:{user:{id:ownerId},session:{mfaVerified:true,sessionDurationMode:'fixed',sessionDurationSeconds:1800,expiresAt:new Date(Date.now()+600000).toISOString()}}});
  }
  if(path.endsWith('/availability'))return route.fulfill({json:{configured:true,loginAllowed:true,transport:'ssh-loopback',origin}});
  if(path.endsWith('/status')&&request.method()==='GET')return route.fulfill({json:access});
  if(path.endsWith('/todo/workspace-snapshot')){
   const items=[...receipts.values()].filter(entry=>entry.kind==='todo'&&(entry.source.original as {spaceId:string}).spaceId===spaceId);
   return route.fulfill({json:{scope:'task-workspace-current-snapshot',...(url.searchParams.get('include')==='access'?{access}:{}),truncated:false,total:items.length,items,today:url.searchParams.get('today'),observedAt}});
  }
  if((path==='/api/platform/personal/todo'||path==='/api/platform/personal/journal')&&request.method()==='POST'){
   const type=path.endsWith('/todo')?'todo':'journal';
   const key=request.headers()['idempotency-key'],body=request.postData()!;
   writes.push({key,body});
   const input=request.postDataJSON();
   assert.ok(key);
   assert.equal(input.confirmed,true);
   assert.equal(input.spaceId,spaceId);
   const duplicate=receipts.has(key);
   let entry=receipts.get(key);
   if(!entry){
    const id=crypto.randomUUID();
    entry={id,kind:type==='todo'?'todo':'inbox',revision:1,draft:(type==='todo'?normalizePersonalFields(type,input.fields):{...normalizePersonalFields(type,input.fields),disposition:'reference'}) as PublicEntry['draft'],
     source:{id:crypto.randomUUID(),system:'website',externalId:id,version:1,asOf:observedAt,original:{marker:'personal-manual-v1',spaceId,type,input}},
     createdAt:observedAt,updatedAt:observedAt,syncState:'draft',externalStatus:null};
    receipts.set(key,entry);
   }
   return route.fulfill({status:duplicate?200:201,json:{entry,duplicate}});
  }
  const entry=[...receipts.values()].find(record=>path==='/api/platform/personal/'+(record.kind==='todo'?'todo':'journal')+'/'+record.id);
  if(entry&&request.method()==='GET'){
   reads.push(entry.id);
   return route.fulfill({json:{entry}});
  }
  return route.fulfill({status:404,json:{}});
 });

 const url=origin+'/personal?page=tasks';
 await page.context().addCookies([{name:'synthetic-owner',value:'1',url:origin}]);
 await page.goto(url,{waitUntil:'domcontentloaded',timeout:60_000});
 const floating=page.locator('[data-assistant-launcher="floating"]');
 const header=page.locator('header [data-assistant-launcher="header"]');
 const assistant=page.getByRole('dialog',{name:'网页助手',exact:true});
 const editor=page.getByRole('dialog',{name:'新建待办',exact:true});
 const input=assistant.getByRole('textbox',{name:'输入内容'});
 const unlock=page.getByRole('button',{name:'已完成登录，继续编辑'});
 const visibility=async (value:'hidden'|'visible')=>page!.evaluate(state=>{
  Object.defineProperty(document,'visibilityState',{configurable:true,value:state});
  document.dispatchEvent(new Event('visibilitychange'));
 },value);
 await expect(page.getByRole('grid')).toBeVisible({timeout:30_000});
 await expect(floating).toBeVisible();
 await expect(header).toBeHidden();
 const bounds=await floating.boundingBox();
 assert.ok(bounds && bounds.x>280 && bounds.y>700 && bounds.x+bounds.width<=360 && bounds.y+bounds.height<=800);
 await floating.click();
 await expect(input).toBeFocused();
 await expect(assistant.getByText('AI 尚未连接。可以先记下文字。')).toBeVisible();
 await expect(assistant.getByRole('button',{name:'发送并生成草稿'})).toHaveCount(0);
 const transcript='我的待办草稿\n保留原文与日期待定';
 await input.fill(transcript);
 await page.keyboard.press('Escape');
 await expect(assistant).toHaveCount(0);
 await expect(floating).toBeFocused();

 await page.setViewportSize({width:1365,height:900});
 await expect(header).toBeVisible();
 await header.focus();
 await page.keyboard.press('Enter');
 await expect(input).toHaveValue(transcript);
 await assistant.getByRole('button',{name:'关闭',exact:true}).click();
 await expect(assistant).toHaveCount(0);
 await expect(header).toBeFocused();
 assert.equal(previewBodies.length,0);
 assert.equal(writes.length,0);

 model='synthetic-sdk-test';
 await floating.click();
 await expect(assistant).toHaveAccessibleDescription('当前使用测试模型。');
 await expect(input).toHaveValue(transcript);
 await expect(assistant).not.toContainText('OpenAI');
 await page.keyboard.press('Escape');

 configurationRevision='fixture-revision-A';
 model='approved-live';
 await floating.click();
 await expect(assistant).toHaveAccessibleDescription('本次输入会发送给已配置的 AI 服务。确认保存后才会写入记录。');
 await expect(input).toHaveValue(transcript);
 await input.press('End');
 await input.press('Enter');
 await expect(input).not.toHaveValue(transcript);
 assert.equal(previewBodies.length,0);
 assert.equal(writes.length,0);
 await input.fill(transcript);
 const sendDraft=assistant.getByRole('button',{name:'发送并生成草稿'});
 await sendDraft.focus();
 await sendDraft.press('Enter');
 await expect(assistant.getByRole('region',{name:'待办草稿'})).toContainText('合成模型草稿');
 assert.deepEqual(previewBodies.map(submittedPreviewFields),[{text:transcript,kind:'todo',timeZone:await page.evaluate(()=>Intl.DateTimeFormat().resolvedOptions().timeZone),confirmSend:true}]);
 await page.keyboard.press('Escape');
 await expect(assistant).toHaveCount(0);
 await floating.click();
 await expect(assistant.getByRole('region',{name:'待办草稿'})).toContainText('合成模型草稿');
 assert.equal(previewBodies.length,1);
 assert.equal(writes.length,0);
 await assistant.getByRole('button',{name:'核对待办'}).click();
 await expect(assistant).toHaveCount(0);
 await expect(editor.getByRole('textbox',{name:'标题',exact:true})).toHaveValue('合成模型草稿');
 await expect(editor.getByRole('textbox',{name:'正文'})).toHaveValue('核对原文');
 assert.equal(writes.length,0);
 await editor.getByRole('button',{name:'保存待办',exact:true}).click();
 await expect(editor).toHaveCount(0);
 await expect(floating).toBeFocused();
 assert.equal(writes.length,1);
 assert.equal(reads.length,1);

 await floating.click();
 await expect(input).toHaveValue('');
 await page.keyboard.press('Escape');
 multi=true;
 configurationRevision='fixture-revision-A';
 await page.setViewportSize({width:360,height:800});
 await floating.click();
 await expect(assistant).toHaveAccessibleDescription('本次输入会发送给 OpenAI。确认保存后才会写入记录。');
 await input.fill('一段合成原文包含日程、待办和随手记');
 assert.equal(previewBodies.length,1);
 assert.equal(writes.length,1);
 await assistant.getByRole('button',{name:'发送并生成建议'}).click();
 const proposals=assistant.getByRole('region',{name:'记录建议'});
 await expect(proposals.getByRole('heading')).toHaveText(['日程','待办','随手记']);
 assert.deepEqual(submittedPreviewFields(previewBodies.at(-1)!),{
  text:'一段合成原文包含日程、待办和随手记',kinds:['todo','calendar','memo'],
  timeZone:await page.evaluate(()=>Intl.DateTimeFormat().resolvedOptions().timeZone),confirmSend:true,
 });
 for(const [label,title] of [['日程','合成会面已编辑'],['待办','合成跟进已编辑'],['随手记','合成想法已编辑']])
  await proposals.getByRole('group',{name:label,exact:true}).getByRole('textbox',{name:'标题'}).fill(title);
 calendarSpace='wrong-space';
 await proposals.getByRole('button',{name:'核对日程'}).click();
 await expect(page.getByText('当前无法核对日程编辑权限，助手建议已保留。')).toBeVisible();
 await page.getByRole('button',{name:'关闭日程编辑'}).click();
 await expect(floating).toBeFocused();
 assert.equal(calendarWrites.length,0);
 calendarSpace=spaceId;
 await floating.click();
 await proposals.getByRole('button',{name:'核对日程'}).click();
 const calendar=page.getByRole('dialog',{name:'新建日程'});
 await expect(calendar.getByRole('textbox',{name:'名称'})).toHaveValue('合成会面已编辑');
 await expect(calendar.getByLabel('开始日期',{exact:true})).toHaveValue('2030-11-26');
 await expect(page).toHaveURL(url);
 assert.equal(calendarWrites.length,0);
 const calendarPreflight=Promise.withResolvers<void>();
 holdCalendarStatus=calendarPreflight.promise;
 const preflightStarted=page.waitForRequest(request=>request.url().endsWith('/calendar/status'));
 await calendar.getByRole('button',{name:'保存日程'}).click();
 await preflightStarted;
 locked=true;
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect(unlock).toBeVisible();
 await expect(page.getByRole('dialog')).toHaveCount(0);
 const preflightAnswered=page.waitForResponse(response=>response.url().endsWith('/calendar/status'));
 calendarPreflight.resolve();
 await preflightAnswered;
 locked=false;
 await unlock.click();
 const pendingCalendar=page.getByRole('dialog',{name:'待确认日程'});
 const retryCalendar=pendingCalendar.getByRole('button',{name:'重试原请求'});
 await expect(retryCalendar).toBeEnabled();
 assert.equal(calendarWrites.length,0);
 denyCalendarReadback=true;
 const readbackLost=page.waitForResponse(response=>response.status()===503&&response.url().includes('/calendar/'));
 await retryCalendar.click();
 await readbackLost;
 await expect(retryCalendar).toBeEnabled();
 await expect(pendingCalendar.getByRole('textbox',{name:'名称'})).toBeDisabled();
 denyCalendarReadback=false;
 model=null;
 const previewsBeforeCalendarRecovery=previewBodies.length;
 await pendingCalendar.getByRole('button',{name:'重试原请求'}).click();
 await expect(pendingCalendar).toHaveCount(0);
 assert.equal(calendarReads.length,2);
 assert.equal(calendarReceipts.size,1);
 assert.deepEqual(calendarReferences,[]);
 assert.deepEqual(calendarWrites[0],calendarWrites[1]);
 assert.equal(previewBodies.length,previewsBeforeCalendarRecovery);
 await expect(floating).toBeFocused();
 model='approved-live';
 await floating.click();
 await expect(proposals.getByRole('heading')).toHaveText(['待办','随手记']);
 await proposals.getByRole('button',{name:'核对随手记'}).click();
 const memo=page.getByRole('dialog',{name:'新增思考'});
 await expect(memo.getByRole('textbox',{name:'标题',exact:true})).toHaveValue('合成想法已编辑');
 await expect(memo.getByLabel('记录日期',{exact:true})).toHaveValue('');
 await expect(page).toHaveURL(url);
 await expect(memo.getByLabel('正文',{exact:true})).toHaveValue('随手记内容');
 const holdDevice=Promise.withResolvers<void>();
 pendingDevice=holdDevice.promise;
 try{
  const requestedDevice=page.waitForRequest(request=>request.url().endsWith('/api/platform/auth/get-session'));
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await requestedDevice;
  await expect(page.getByRole('heading',{name:'正在核对登录状态…'})).toBeVisible();
  await expect(memo).toHaveCount(0);
 }finally{pendingDevice=null;holdDevice.resolve();}
 await expect(memo.getByLabel('正文',{exact:true})).toHaveValue('随手记内容');
 locked=true;
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect(unlock).toBeVisible();
 await expect(memo).toHaveCount(0);
 await visibility('hidden');
 const deniedSession=page.waitForResponse(response=>response.url().endsWith('/api/platform/auth/get-session')&&response.status()===401);
 await visibility('visible');
 await deniedSession;
 await expect(unlock).toBeVisible();
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 assert.ok(memoReads.some(read=>read.path.endsWith('/topic/snapshot')&&!read.locked));
 assert.ok(memoReads.some(read=>read.path.endsWith('/personal/status')&&!read.locked));
 assert.deepEqual(memoReads.filter(read=>read.locked),[]);
 locked=false;
 await unlock.click();
 await expect(memo.getByLabel('标题',{exact:true})).toHaveValue('合成想法已编辑');
 await memo.getByRole('button',{name:'保存',exact:true}).click();
 await expect(memo).toHaveCount(0);
 await expect(floating).toBeFocused();
 assert.equal(writes.length,2);
 assert.equal(reads.length,2);
 assert.equal(JSON.parse(writes[1].body).fields.title,'合成想法已编辑');
 assert.deepEqual(JSON.parse(writes[1].body).fields.personal.links.topics,[{id:topicId,sourceId:topicSource,revision:1}]);
 await floating.click();
 await expect(proposals.getByRole('heading')).toHaveText(['待办']);
 await proposals.getByRole('button',{name:'核对待办'}).click();
 await expect(editor.getByRole('textbox',{name:'标题',exact:true})).toHaveValue('合成跟进已编辑');
 assert.equal(writes.length,2);
 await page.keyboard.press('Escape');
 await floating.click();
 await input.fill('只允许原空间的个人草稿');
 locked=true;
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect(assistant).toHaveCount(0);
 await expect(unlock).toBeVisible();
 locked=false;
 await unlock.click();
 await expect(input).toHaveValue('只允许原空间的个人草稿');
 await visibility('hidden');
 await expect(assistant).toHaveCount(0);
 assistantSpace='synthetic-new-space';
 await visibility('visible');
 await expect(input).toHaveValue('');
 await input.fill('仅新空间草稿');
 await visibility('hidden');
 statusOwner='different-owner';
 await visibility('visible');
 await expect(assistant.getByText('暂时无法核对当前空间。关闭后可重试。')).toBeVisible();
 await expect(input).toHaveCount(0);
 await expect(assistant).not.toContainText('仅新空间草稿');

 // Closing the overlay retains raw input and a current preview. A newly
 // observed policy disables the old result without disabling manual review.
 const closeAssistant=()=>assistant.getByRole('button',{name:'关闭',exact:true}).click();
 await closeAssistant();
 statusOwner=ownerId;
 assistantSpace=spaceId;
 multi=false;
 await expect(page.getByRole('grid')).toBeVisible();
 await floating.click();
 const manualText='合成手写待办\n正文保留，不使用旧模型建议';
 await input.fill(manualText);
 await assistant.getByRole('button',{name:'发送并生成草稿'}).click();
 const legacyPreview=assistant.getByRole('region',{name:'待办草稿',exact:true});
 await expect(legacyPreview).toContainText('合成模型草稿');
 configurationRevision='fixture-revision-legacy-rotated';
 await assistant.getByRole('button',{name:'核对待办'}).click();
 await expect(assistant.getByRole('alert')).toContainText('模型配置已变化。原文已保留');
 await expect(legacyPreview).toHaveCount(0);
 await expect(editor).toHaveCount(0);
 await expect(input).toHaveValue(manualText);
 await expect(assistant.getByRole('button',{name:'发送并生成草稿'})).toHaveCount(0);
 await closeAssistant();
 configurationRevision='fixture-revision-A';
 model=null;
 const previewsBeforeRecheck=previewBodies.length;
 await floating.click();
 await expect(assistant).toHaveAccessibleDescription('AI 尚未连接。可以先记下文字。');
 await expect(input).toHaveValue(manualText);
 await expect(legacyPreview).toHaveCount(0);
 assert.equal(previewBodies.length,previewsBeforeRecheck);
 await assistant.getByRole('button',{name:'核对待办'}).click();
 await expect(editor.getByRole('textbox',{name:'标题',exact:true})).toHaveValue('合成手写待办');
 await expect(editor.getByRole('textbox',{name:'正文'})).toHaveValue(manualText);
 await page.keyboard.press('Escape');
 await expect(editor).toHaveCount(0);
 model='approved-live';
 await floating.click();
 await expect(input).toHaveValue(manualText);
 await expect(legacyPreview).toHaveCount(0);
 await closeAssistant();

 multi=true;
 await floating.click();
 const multiText='合成手写内容包含三类不同记录';
 await input.fill(multiText);
 await assistant.getByRole('button',{name:'发送并生成建议'}).click();
 const todoTitle=proposals.getByRole('group',{name:'待办',exact:true}).getByRole('textbox',{name:'标题'});
 const todoDate=proposals.getByRole('group',{name:'待办',exact:true}).getByLabel('到期日',{exact:true});
 const memoBody=proposals.getByRole('group',{name:'随手记',exact:true}).getByRole('textbox',{name:'正文'});
 await todoTitle.fill('仅本人更正的标题');
 await todoDate.fill('');
 await memoBody.fill('仅本人更正的随手记正文');
 await closeAssistant();
 await floating.click();
 await expect(todoTitle).toHaveValue('仅本人更正的标题');
 await expect(memoBody).toHaveValue('仅本人更正的随手记正文');
 configurationRevision='fixture-revision-B';
 const beforeRotation=previewBodies.length;
 await proposals.getByRole('button',{name:'核对随手记'}).click();
 await expect(assistant.getByRole('alert')).toContainText('模型配置已变化。原文已保留');
 await expect(memo).toHaveCount(0);
 await expect(assistant.getByRole('button',{name:'发送并生成建议'})).toHaveCount(0);
 await expect(input).toHaveValue(multiText);
 await expect(proposals).toHaveCount(0);
 await expect(assistant.getByRole('region',{name:'已保留的人工编辑'})).toHaveCount(1);
 assert.equal(previewBodies.length,beforeRotation);
 assert.equal(previewBodies[0].expectedConfigurationRevision,'fixture-revision-A');
 assert.equal(previewBodies.at(-1)?.expectedConfigurationRevision,'fixture-revision-A');
 await closeAssistant();
 allowedKinds=['life'];
 proposalKinds=['calendar','memo'];
 const multiPreviewsBeforeRecheck=previewBodies.length;
 await floating.click();
 await expect(input).toHaveValue(multiText);
 await expect(proposals).toHaveCount(0);
 const retained=assistant.getByRole('region',{name:'已保留的人工编辑'});
 await retained.getByText('查看保留的人工编辑',{exact:true}).click();
 await expect(retained.getByRole('textbox',{name:'标题',exact:true})).toHaveValue('仅本人更正的标题');
 await expect(retained.getByRole('textbox',{name:'正文',exact:true})).toHaveValue('仅本人更正的随手记正文');
 await expect(retained.getByRole('textbox',{name:'日期',exact:true})).toHaveValue('已清空');
 await expect(retained.getByRole('textbox',{name:'正文',exact:true})).not.toBeEditable();
 await expect(assistant).not.toContainText('合成会面');
 await expect(assistant).not.toContainText('待办说明');
 assert.equal(previewBodies.length,multiPreviewsBeforeRecheck);
 await closeAssistant();
 allowedKinds=['todo'];
 proposalKinds=['todo','calendar','memo'];
 await floating.click();
 await expect(input).toHaveValue(multiText);
 await expect(proposals).toHaveCount(0);
 await expect(retained).toHaveCount(1);
 await closeAssistant();
 await floating.click();
 previewRevisionOverride='fixture-revision-B-raced';
 const beforeRacedPreview=previewBodies.length;
 await assistant.getByRole('button',{name:'发送并生成建议'}).click();
 await expect(assistant.getByRole('alert')).toContainText('模型配置已变化。原文已保留');
 await expect(input).toHaveValue(multiText);
 await expect(proposals).toHaveCount(0);
 await expect(assistant.getByRole('button',{name:'发送并生成建议'})).toHaveCount(0);
 assert.equal(previewBodies.length,beforeRacedPreview+1);
 await closeAssistant();
 previewRevisionOverride=undefined;
 await floating.click();
 await assistant.getByRole('button',{name:'发送并生成建议'}).click();
 await expect(proposals).toHaveCount(1);
 const lateReview=Promise.withResolvers<void>();
 holdAssistantStatus=lateReview.promise;
 const reviewStarted=page.waitForRequest(request=>request.url().endsWith('/assistant/status'));
 await proposals.getByRole('button',{name:'核对随手记'}).click();
 await reviewStarted;
 try {
  await closeAssistant();
  configurationRevision='fixture-revision-C';
  await floating.click();
  await expect(input).toHaveValue(multiText);
  await expect(proposals).toHaveCount(0);
 }finally{lateReview.resolve();}
 await expect(memo).toHaveCount(0);
 await expect(assistant.getByRole('button',{name:'发送并生成建议'})).toBeEnabled();
 await closeAssistant();
 configurationRevision=undefined;
 await floating.click();
 await assistant.getByRole('button',{name:'发送并生成建议'}).click();
 await expect(proposals).toHaveCount(1);
 await proposals.getByRole('group',{name:'待办',exact:true}).getByRole('textbox',{name:'标题'}).fill('无版本时仍保留我的手改');
 await closeAssistant();
 const beforeUnversionedRestore=previewBodies.length;
 await floating.click();
 await expect(input).toHaveValue(multiText);
 await expect(proposals).toHaveCount(0);
 await retained.getByText('查看保留的人工编辑',{exact:true}).click();
 await expect(retained.getByRole('textbox',{name:'标题',exact:true}).last()).toHaveValue('无版本时仍保留我的手改');
 assert.equal(previewBodies.length,beforeUnversionedRestore);
 await visibility('hidden');
 assistantSpace='synthetic-new-space';
 await visibility('visible');
 await expect(input).toHaveValue('');
 await expect(retained).toHaveCount(0);
 assert.equal(writes.length,2);
 assert.equal(calendarWrites.length,2);

 // The launcher lives on the genuine dedicated routes. Continue only the
 // selected suggestion across client-side navigation, with no mutation yet.
 assistantSpace=spaceId;
 configurationRevision='fixture-continuation-revision';
 await page.goto(origin+'/personal/schedule',{waitUntil:'domcontentloaded',timeout:60_000});
 await page.getByRole('button',{name:'新建日程',exact:true}).click();
 const sourceEditor=page.getByRole('dialog',{name:'新建日程'});
 const sourceDraft='仍需保留的合成日程草稿';
 await sourceEditor.getByLabel('名称').fill(sourceDraft);
 // The source modal normally hides the launcher. Trigger the existing button
 // programmatically to exercise the independent navigation guard as well.
 await floating.evaluate(button=>(button as HTMLButtonElement).click());
 await input.fill('合成来源编辑守卫测试');
 await assistant.getByRole('button',{name:'发送并生成建议'}).click();
 const continueFromCalendar=assistant.getByRole('button',{name:'前往事项核对'});
 const discard=page.waitForEvent('dialog');
 const continueClick=continueFromCalendar.click();
 const confirmation=await discard;
 assert.equal(confirmation.message(),'放弃尚未保存的日程修改？');
 await confirmation.dismiss();
 await continueClick;
 await expect(page).toHaveURL(origin+'/personal/schedule');
 await expect(assistant.getByRole('alert')).toContainText('待办建议已保留');
 await closeAssistant();
 await expect(sourceEditor.getByLabel('名称')).toHaveValue(sourceDraft);
 denyCalendarReadback=true;
 await sourceEditor.getByRole('button',{name:'保存日程'}).click();
 const sourcePending=page.getByRole('dialog',{name:'待确认日程'});
 await expect(sourcePending.getByRole('button',{name:'重试原请求'})).toBeEnabled();
 await floating.evaluate(button=>(button as HTMLButtonElement).click());
 await continueFromCalendar.click();
 await expect(page).toHaveURL(origin+'/personal/schedule');
 await expect(assistant.getByRole('alert')).toContainText('待办建议已保留');
 await closeAssistant();
 assert.equal(writes.length,2);
 denyCalendarReadback=false;
 await sourcePending.getByRole('button',{name:'重试原请求'}).click();
 await expect(sourcePending).toHaveCount(0);
 for(const pathname of ['/personal/schedule','/personal/journal']){
  await page.goto(origin+pathname,{waitUntil:'domcontentloaded',timeout:60_000});
  await floating.click();
  const raw='仅进入预览的合成原话 '+pathname;
  const title='本人确认的续办标题 '+pathname;
  const previousWrites:number=writes.length;
  const previousReads:number=reads.length;
  const previousPreviews:number=previewBodies.length;
  await input.fill(raw);
  await assistant.getByRole('button',{name:'发送并生成建议'}).click();
  await expect(proposals.getByRole('heading')).toHaveText(['日程','待办','随手记']);
  const selected=proposals.getByRole('group',{name:'待办',exact:true});
  await selected.getByRole('textbox',{name:'标题'}).fill(title);
  await selected.getByRole('button',{name:'前往事项核对'}).click();
  await expect(page).toHaveURL(url);
  await expect(input).toHaveValue(raw);
  await expect(proposals.getByRole('heading')).toHaveText(['待办']);
  await expect(selected.getByRole('textbox',{name:'标题'})).toHaveValue(title);
  await expect(editor).toHaveCount(0);
  await expect(page.getByRole('grid',{includeHidden:true})).toBeAttached();
  assert.ok(await page.evaluate(value=>![...Object.values(localStorage),...Object.values(sessionStorage)]
   .some(stored=>stored.includes(value)),raw));
  assert.equal(writes.length,previousWrites);
  assert.equal(previewBodies.length,previousPreviews+1);
  await selected.getByRole('button',{name:'核对待办'}).click();
  await expect(assistant).toHaveCount(0);
  await expect(editor.getByRole('textbox',{name:'标题',exact:true})).toHaveValue(title);
  assert.equal(writes.length,previousWrites);
  if(pathname==='/personal/schedule'){
   await page.keyboard.press('Escape');
   await expect(editor).toHaveCount(0);
   assert.equal(writes.length,previousWrites);
   assert.equal(reads.length,previousReads);
   await floating.click();
   await expect(input).toHaveValue(raw);
   await expect(selected.getByRole('textbox',{name:'标题'})).toHaveValue(title);
   await closeAssistant();
  }else{
   await editor.getByRole('button',{name:'保存待办',exact:true}).click();
   await expect(editor).toHaveCount(0);
   assert.equal(writes.length,previousWrites+1);
   assert.equal(reads.length,previousReads+1);
   assert.equal(JSON.parse(writes.at(-1)!.body).fields.title,title);
  }
 }
 for(const denial of ['space-changed','todo-revoked']){
  assistantSpace=spaceId;
  allowedKinds=['todo'];
  proposalKinds=['todo','calendar','memo'];
  await page.goto(origin+'/personal/journal',{waitUntil:'domcontentloaded',timeout:60_000});
  await floating.click();
  const protectedText='只在已授权原空间的续办建议 '+denial;
  await input.fill(protectedText);
  await assistant.getByRole('button',{name:'发送并生成建议'}).click();
  const writesBeforeDenial:number=writes.length;
  await expect(assistant.getByRole('button',{name:'前往事项核对'})).toBeVisible();
  if(denial==='space-changed')assistantSpace='another-space';
  else{
   allowedKinds=['life'];
   proposalKinds=['calendar','memo'];
  }
  await assistant.getByRole('button',{name:'前往事项核对'}).click();
  await expect(page).toHaveURL(url);
  await expect(input).toHaveValue(denial==='space-changed'?'':protectedText);
  await expect(proposals).toHaveCount(0);
  const reviewTodo=assistant.getByRole('button',{name:'核对待办',exact:true});
  if(denial==='space-changed')await expect(reviewTodo).toBeDisabled();
  else await expect(reviewTodo).toHaveCount(0);
  await expect(editor).toHaveCount(0);
  assert.equal(writes.length,writesBeforeDenial);
 }
 const historyPage=page;
 async function continueFromHistory(raw:string){
  assistantSpace=spaceId;
  allowedKinds=['todo'];
  proposalKinds=['todo','calendar','memo'];
  await historyPage.goto(origin+'/personal',{waitUntil:'domcontentloaded',timeout:60_000});
  await historyPage.getByRole('link',{name:'合成站内日记入口'}).click();
  await expect(historyPage).toHaveURL(origin+'/personal/journal');
  await floating.click();
  await input.fill(raw);
  await assistant.getByRole('button',{name:'发送并生成建议'}).click();
  await assistant.getByRole('button',{name:'前往事项核对'}).click();
  await expect(historyPage).toHaveURL(url);
  await expect(proposals.getByRole('heading')).toHaveText(['待办']);
 }

 await t.test('two Back traversals and a later visit do not reopen the completed handoff',async()=>{
  const raw='返回时保留、但不自动打开的原文';
  await continueFromHistory(raw);
  const previousWrites:number=writes.length;
  await historyPage.goBack();
  await expect(historyPage).toHaveURL(origin+'/personal/journal');
  await expect(assistant).toHaveCount(0);
  await historyPage.goBack();
  await expect(historyPage).toHaveURL(origin+'/personal');
  await expect(assistant).toHaveCount(0);
  await historyPage.getByRole('link',{name:'合成站内事项入口'}).click();
  await expect(historyPage).toHaveURL(url);
  await expect(assistant).toHaveCount(0);
  await floating.click();
  await expect(input).toHaveValue(raw);
  await expect(proposals.getByRole('heading')).toHaveText(['日程','待办','随手记']);
  assert.equal(writes.length,previousWrites);
 });

 await t.test('a late review response cannot enter the native editor after Back to the settings query',async()=>{
  await continueFromHistory('在设置页不应收到的迟到建议');
  const previousWrites:number=writes.length;
  await historyPage.evaluate(()=> {
   const current=location.href;
   history.replaceState(history.state,'','/personal?page=settings');
   history.pushState(history.state,'',current);
  });
  const fresh=Promise.withResolvers<void>();
  holdAssistantStatus=fresh.promise;
  const started=historyPage.waitForRequest(request=>request.url().endsWith('/assistant/status'));
  await assistant.getByRole('button',{name:'核对待办',exact:true}).click();
  await started;
  try{
   await historyPage.goBack();
   await expect(historyPage).toHaveURL(origin+'/personal?page=settings');
  }finally{
   fresh.resolve();
  }
  await expect(assistant).toHaveCount(0);
  await expect(editor).toHaveCount(0);
  await historyPage.goForward();
  await expect(historyPage).toHaveURL(url);
  await expect(assistant).toHaveCount(0);
  await expect(editor).toHaveCount(0);
  assert.equal(writes.length,previousWrites);
 });
 assert.deepEqual(network,[]);
 assert.deepEqual(errors,[]);
});
