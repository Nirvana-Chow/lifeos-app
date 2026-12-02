import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {cp,mkdir,mkdtemp,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {chromium,devices,expect,type Browser,type BrowserServer} from '@playwright/test';
import {createPersonalPlatformHandler} from '../src/personal-candidate/runtime-http.ts';
import {MemoryPort} from './helpers/platform.ts';
import {seedTodoCapture} from './helpers/todo-capture-fixture.ts';
import {PersonalService,personalEntryType} from '../src/personal-candidate/service.ts';
import type {PersonalConfig,PersonalType} from '../src/personal-candidate/config.ts';
import type {PublicEntry} from '../src/platform/contracts.ts';
import {cleanupAuthThemeFixture,trackAuthThemeProcess,type FixtureProcess} from './helpers/auth-theme-fixture-lifecycle.ts';

test('OPT-IN flat owner tasks preserve the shell, draft and relation receipts in place',{
 skip:process.env.RUN_TASK_FLAT_DETAIL_BROWSER_TESTS!=='1'&&'Requires an isolated Next fixture and native Chromium',timeout:180_000,
},async()=>{
 const source=resolve(import.meta.dirname,'..'),root=await mkdtemp(join(tmpdir(),'lifeos-auth-theme-flat-task-detail-'));
 const owner={id:'synthetic-expand-owner',email:'phone-task@example.invalid'};
 const sessionCookie='lifeos-phone-task-fixture';
 const hasSession=(headers:Headers)=>headers.get('cookie')?.split(';').some(part=>part.trim()===sessionCookie+'=owner')===true;
 let server:FixtureProcess|undefined,browserProcess:FixtureProcess|undefined,browserServer:BrowserServer|undefined,browser:Browser|undefined;
 try{
  await mkdir(join(root,'app/personal/edit'),{recursive:true});
  await mkdir(join(root,'app/login'),{recursive:true});
  await writeFile(join(root,'app/login/page.tsx'),'export default function Page(){return <h1>合成登录</h1>}');
  await Promise.all([
   cp(join(source,'src'),join(root,'src'),{recursive:true}),
   ...['layout.tsx','globals.css','theme.css','personal/page.tsx','personal/layout.tsx','personal/error.tsx','personal/edit/page.tsx'].map(file=>cp(join(source,'app',file),join(root,'app',file))),
   cp(join(source,'postcss.config.mjs'),join(root,'postcss.config.mjs')),
   symlink(join(source,'node_modules'),join(root,'node_modules')),symlink(join(source,'components'),join(root,'components')),
  ]);
  await writeFile(join(root,'next.config.mjs'),'export default {devIndicators:false};\n');
  await writeFile(join(root,'src/platform/runtime.ts'),`
export const readPlatformPagePrincipal=async(headers:Headers)=>
 headers.get('cookie')?.split(';').some(part=>part.trim()==='${sessionCookie}=owner')?{userId:'${owner.id}'}:null;
export const readPlatformPasswordCapability=async()=>false;
export const readPlatformLoginCapability=async()=>({sessionDuration:false});
`);
  const child=spawn(process.execPath,[join(source,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','0'],{
   cwd:root,env:{PATH:process.env.PATH,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe'],detached:true,
  });
  server=trackAuthThemeProcess(child,true);
  child.stderr.resume();
  const origin=await new Promise<string>((accept,reject)=>{
   const timer=setTimeout(()=>reject(Error('Synthetic Next fixture startup timeout')),30_000);
   child.once('exit',()=>{clearTimeout(timer);reject(Error('Synthetic Next fixture exited'));});
   child.once('error',error=>{clearTimeout(timer);reject(error);});
   child.stdout.on('data',chunk=>{
    const url=String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if(url){clearTimeout(timer);accept(url);}
   });
  });
  browserServer=await chromium.launchServer({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH,host:'127.0.0.1'});
  browserProcess=trackAuthThemeProcess(browserServer.process());
  browser=await chromium.connect(browserServer.wsEndpoint());
  for(const width of [1365,390]){
   const page=await browser.newPage(width===1365?{viewport:{width,height:760}}:{...devices['iPhone 13'],viewport:{width,height:680}});
   await page.context().addCookies([{name:sessionCookie,value:'owner',url:origin,httpOnly:true,sameSite:'Lax'}]);
   const spaceId='synthetic-flat-task-space',ownerId=owner.id;
   const config:PersonalConfig={ownerId,ownerEmail:owner.email,spaceId,baseURL:origin,databaseName:'lifeos_platform_test_local',
    allowedTypes:['todo','domain','project','topic'],approval:'personal-manual-v1',transport:'ssh-loopback'};
   const repository=Object.assign(new MemoryPort(),{
    async readTaskWorkspaceSnapshot(verifiedOwner:string,verifiedSpace:string,types:readonly string[]){
     return structuredClone([...repository.rows.values()].filter(row=>row.ownerId===verifiedOwner&&types.includes(personalEntryType(row,verifiedSpace)??'')));
    },
   });
   repository.readCurrentSnapshot=async verifiedOwner=>structuredClone([...repository.rows.values()].filter(row=>row.ownerId===verifiedOwner));
   let writable=true;
   let dropBatchResponse=false,batchAttempts=0;
   let dropNamedResponse=false;
   const make=(type:PersonalType,fields:object,key:string)=>new PersonalService(repository,config).mutate(ownerId,type,null,{spaceId,confirmed:true,fields},key);
   const reference=(entry:PublicEntry)=>({id:entry.id,sourceId:entry.source.id,revision:entry.revision});
   const domain=reference((await make('domain',{title:'合成旧领域',text:'',occurredOn:null,personal:{type:'domain'}},'flat-fixture-domain')).entry);
   const firstTag=reference((await make('topic',{title:'合成旧标签',text:'',occurredOn:null,personal:{type:'topic'}},'flat-fixture-topic1')).entry);
   const secondTag=reference((await make('topic',{title:'合成新标签',text:'',occurredOn:null,personal:{type:'topic'}},'flat-fixture-topic2')).entry);
   const projectFields={text:'',occurredOn:null,personal:{type:'project',stage:'active',purpose:null,nextStep:'',domain,topics:[]}};
   const oldProject=reference((await make('project',{...projectFields,title:'合成原项目'},'flat-fixture-project1')).entry);
   const nextProject=reference((await make('project',{...projectFields,title:'合成新项目'},'flat-fixture-project2')).entry);
   const notes='合成只用于长内容边界。'.repeat(650);
   const taskFields={status:'open',dueOn:null,notes:''};
   for(let index=0;index<5;index++)await make('todo',{...taskFields,title:'合成列表首行 '+index},'flat-fixture-first-'+index);
   const oldTask=(await make('todo',{...taskFields,title:'合成历史待办',notes,personal:{domain,project:oldProject,topics:[firstTag]}},'flat-fixture-old')).entry;
   const originalLine='  合成 原始输入  ';
   const capturedTask=await seedTodoCapture(repository,ownerId,spaceId,'flat-fixture-other',
    {...taskFields,title:'合成初次确认标题',notes:'最初确认的合成正文'},{originalLine,channel:'agent-api',expression:'spoken'});
   const otherTask=(await new PersonalService(repository,config).mutate(ownerId,'todo',capturedTask.id,
    {spaceId,confirmed:true,expectedRevision:capturedTask.revision,fields:{...taskFields,title:'合成第二条待办'}},
    'flat-fixture-other-edit')).entry;
   for(let index=0;index<34;index++)await make('todo',{...taskFields,title:'合成列表行 '+index},'flat-fixture-row-'+index);
   const runtime=createPersonalPlatformHandler({repository,config,storageVerified:true,assertWritable:async()=>{
    if(!writable)throw Error('Synthetic permission closes writes');
   },sessions:{read:async headers=>hasSession(headers)?{userId:ownerId,email:owner.email}:null}});
   const requests:{method:string;path:string;search:string;body:unknown;key:string|null}[]=[],errors:string[]=[];
   page.on('pageerror',error=>errors.push(error.message));
   const rootPath='/api/platform/personal/';
   await page.route('**/api/platform/**',async route=>{
    const request=route.request(),url=new URL(request.url()),method=request.method();
    assert.equal(url.origin,origin);
    const headers=new Headers(await request.allHeaders());headers.set('host',url.host);
    const body=request.postData()??undefined;
    requests.push({method,path:url.pathname,search:url.search,body:body?JSON.parse(body):null,key:headers.get('idempotency-key')});
    const reply=await runtime(new Request(url,{method,headers,body}));
    if(dropNamedResponse&&method==='POST'&&url.pathname===rootPath+'todo'){
     dropNamedResponse=false;
     assert.equal(reply.status,201);
     const {reference}= (await reply.json()).topicNamesReceipt.labels[0];
     // Simulate a later authorized rename while this tab still has an unknown result.
     const renamed=await runtime(new Request(new URL(rootPath+'topic/'+reference.id,origin),{
      method:'PATCH',headers:{host:url.host,cookie:sessionCookie+'=owner',origin,'content-type':'application/json','idempotency-key':'flat-named-rename'},
      body:JSON.stringify({spaceId,confirmed:true,expectedRevision:reference.revision,
       fields:{title:'Synthetic 已改名标签',text:'',occurredOn:null,personal:{type:'topic'}}}),
     }));
     assert.equal(renamed.status,200);
     return route.abort();
    }
    if(dropBatchResponse&&method==='PATCH'&&headers.get('idempotency-key')?.startsWith('todo-status-batch-')&&++batchAttempts===2){
     assert.equal(reply.status,200);
     await reply.text();
     return route.abort();
    }
    await route.fulfill({status:reply.status,headers:Object.fromEntries(reply.headers),body:await reply.text()});
   });
   const read=async(path:string)=>{
    const url=new URL(rootPath+path,origin);
    const res=await runtime(new Request(url,{headers:{host:url.host,cookie:sessionCookie+'=owner'}}));
    assert.equal(res.status,200);
    return res.json();
   };
   const writes=()=>requests.filter(call=>call.method==='POST'||call.method==='PATCH');
   await page.goto(origin+'/personal?page=tasks',{waitUntil:'domcontentloaded',timeout:60000});
   const grid=page.locator('[data-task-grid="reui"]');
   const detail=page.getByRole('dialog',{name:'待办详情',exact:true});
   const heading=(name:string)=>grid.getByRole('button',{name:'查看待办详情：'+name,exact:true});
   const oldButton=heading('合成历史待办');
   await expect(oldButton).toBeVisible({timeout:15000});
   await expect(grid.getByLabel('待办表格分组')).toHaveCount(0);
   await expect(grid.locator('th[data-col-id="project"],th[data-col-id="area"],[data-task-group]')).toHaveCount(0);
   await expect(grid.getByRole('list',{name:'待办标签',exact:true})).toHaveText('合成旧标签');
   const filterToggle=page.getByRole('button',{name:'筛选',exact:true});
   await filterToggle.click();
   const filters=page.locator('#lo-filters');
   await expect(filters.getByRole('combobox',{name:'到期筛选',exact:true})).toBeVisible();
   await expect(filters.getByRole('combobox',{name:/项目|领域/})).toHaveCount(0);
   await filterToggle.click();
   const otherButton=heading('合成第二条待办');
   await expect(otherButton).toBeVisible();
   await otherButton.click();
   const captureSummary=detail.getByText('录入原文与初次确认',{exact:true});
   const sourceText=detail.getByLabel('录入原文',{exact:true});
   await expect(captureSummary).toBeVisible();
   await expect(sourceText).toBeHidden();
   if(width===1365){await captureSummary.focus();await captureSummary.press('Enter');}
   else await captureSummary.tap();
   await expect(sourceText).toBeVisible();
   assert.equal(await sourceText.textContent(),originalLine);
   await expect(detail.getByText('Agent API',{exact:true})).toBeVisible();
   await expect(detail.getByText('口述',{exact:true})).toBeVisible();
   await expect(detail.getByText('合成初次确认标题',{exact:true})).toBeVisible();
   await expect(detail.getByText('最初确认的合成正文',{exact:true})).toBeVisible();
   await expect(detail.getByRole('textbox',{name:'标题',exact:true})).toHaveValue('合成第二条待办');
   await page.keyboard.press('Escape');
   await expect(detail).toHaveCount(0);
   assert.equal(writes().length,0);
   const viewport=grid.locator('[data-slot="data-grid-table-viewport"]');
   const priorShell=await page.evaluateHandle(()=>({
    header:document.querySelector('.lo-header'),aside:document.querySelector('.lo-sidebar'),main:document.querySelector('#personal-main'),
    viewport:document.querySelector('[data-slot="data-grid-table-viewport"]'),
   }));
   const position=await viewport.evaluate(element=>{element.scrollTop=48;return element.scrollTop;});
   assert.ok(position>0);
   await otherButton.press('F2');
   const inline=grid.getByRole('textbox',{name:'编辑待办',exact:true});
   await expect(inline).toBeFocused();
   await inline.fill('合成未保存表格草稿');
   const detailsTrigger=grid.locator('tr[data-row-id="'+oldTask.id+'"]').getByRole('button',{name:'打开任务：合成历史待办',exact:true});
   // Open by title on phone, and use the separate action on desktop to cover both entry points.
   const trigger=width===1365?detailsTrigger:oldButton;
   await trigger.scrollIntoViewIfNeeded();
   const before=await viewport.evaluate(element=>element.scrollTop);
   assert.ok(before>0,'detail is opened from a scrolled viewport');
   if(width===1365)await trigger.click();else await trigger.tap();
   const close=detail.getByRole('button',{name:'关闭待办详情',exact:true});
   await expect(close).toBeFocused();
   await expect(detail.getByLabel('标题',{exact:true})).toHaveValue('合成历史待办');
   assert.equal((await detail.getByRole('textbox',{name:'正文',exact:true}).inputValue()).length,notes.length);
   await expect(detail.getByRole('combobox',{name:'关联项目',exact:true})).toBeHidden();
   await expect(detail.getByRole('button',{name:/AI/})).toHaveCount(0);
   const panel=await detail.boundingBox();
   assert.ok(panel&&panel.width<=Math.min(480,width-16)&&panel.y>=48&&panel.y+panel.height<=(width===1365?760:680));
   const body=detail.locator('fieldset').first().locator('..');
   const scroll=await body.evaluate(element=>({body:element.clientHeight,content:element.scrollHeight}));
   assert.ok(scroll.content>scroll.body||width===1365);
   assert.equal(await page.evaluate(shell=>shell.header===document.querySelector('.lo-header')&&shell.aside===document.querySelector('.lo-sidebar')&&shell.main===document.querySelector('#personal-main')&&shell.viewport===document.querySelector('[data-slot="data-grid-table-viewport"]'),priorShell),true);
   await expect(page).toHaveURL(origin+'/personal?page=tasks');
   await page.keyboard.press('Escape');
   await expect(detail).toHaveCount(0);
   await expect(trigger).toBeFocused();
   await expect(inline).toHaveValue('合成未保存表格草稿');
   assert.equal(await viewport.evaluate(element=>element.scrollTop),before);
   assert.equal(writes().length,0);
   await inline.press('Escape');
   await expect(inline).toHaveCount(0);
   await oldButton.click();
   const titleField=detail.getByRole('textbox',{name:'标题',exact:true});
   await titleField.fill('合成详情草稿');
   page.once('dialog',dialog=>void dialog.dismiss());
   await page.keyboard.press('Escape');
   await expect(titleField).toHaveValue('合成详情草稿');
   assert.equal(writes().length,0);
   await titleField.fill('合成历史待办');
   await detail.getByText('关联',{exact:true}).click();
   const chooser=detail.getByRole('combobox',{name:'关联项目',exact:true});
   await expect(chooser).toHaveValue(oldProject.id);
   await chooser.selectOption(nextProject.id);
   await expect(detail.getByText('原有领域 合成旧领域',{exact:true})).toBeVisible();
   await detail.getByText('标签（可选）',{exact:false}).click();
   await detail.getByRole('textbox',{name:'输入标签名称',exact:true}).fill('　合成新标签　');
   await detail.getByRole('button',{name:'加入已有标签：合成新标签',exact:true}).click();
   await expect(detail.getByRole('checkbox',{name:'合成新标签',exact:true})).toBeChecked();
   assert.equal(writes().length,0);
   await detail.getByRole('button',{name:'保存待办',exact:true}).click();
   await expect(detail).toHaveCount(0);
   assert.equal(writes().length,1);
   const saved=await read('todo/'+oldTask.id);
   assert.equal(saved.entry.revision,2);
   assert.deepEqual(saved.entry.draft.personal,{domain,project:nextProject,topics:[firstTag,secondTag]});
   assert.equal(saved.entry.draft.notes,notes);
   assert.deepEqual((await read('todo/'+oldTask.id+'/history')).items.map((entry:PublicEntry)=>entry.revision),[2,1]);
   await expect(grid.getByRole('list',{name:'待办标签',exact:true})).toHaveText('合成旧标签合成新标签');
   const create=page.getByRole('button',{name:'新建待办',exact:true});
   await create.click();
   const form=page.getByRole('dialog',{name:'新建待办',exact:true});
   await expect(form.getByRole('combobox',{name:'关联项目',exact:true})).toHaveCount(0);
   await expect(form.getByRole('combobox',{name:'领域',exact:true})).toHaveCount(0);
   await expect(form.getByText('录入原文与初次确认',{exact:true})).toHaveCount(0);
   await form.getByLabel('标题',{exact:true}).fill('合成无分类新待办');
   await form.getByText('标签（可选）',{exact:true}).click();
   await form.getByRole('checkbox',{name:'合成新标签',exact:true}).check();
   await form.getByRole('button',{name:'保存待办',exact:true}).click();
   await expect(form).toHaveCount(0);
   const created=[...repository.rows.values()].find(row=>'title'in row.draft&&row.draft.title==='合成无分类新待办');
   assert.ok(created);
   const savedNew=await read('todo/'+created.id);
   assert.deepEqual(savedNew.entry.draft.personal,{project:null,domain:null,topics:[secondTag]});
   assert.equal(savedNew.entry.draft.dueOn,null);
   assert.ok(requests.some(call=>call.method==='GET'&&call.path===rootPath+'todo/'+created.id));
   assert.equal(writes().length,2);
   assert.equal((await read('todo/'+otherTask.id)).entry.revision,2);
   await page.reload({waitUntil:'domcontentloaded'});
   await expect(grid).toBeVisible({timeout:15000});
   const search=page.getByRole('textbox',{name:'搜索待办'});
   await search.fill('合成无分类新待办');
   const filteredTask=heading('合成无分类新待办');
   await expect(filteredTask).toBeVisible();
   if(width===1365)await filteredTask.press('Enter');else await filteredTask.tap();
   await titleField.fill('合成更名后待办');
   await detail.getByRole('button',{name:'保存待办',exact:true}).click();
   await expect(detail).toHaveCount(0);
   await expect(filteredTask).toHaveCount(0);
   await expect(search).toHaveValue('合成无分类新待办');
   await expect(search).toBeFocused();
   await expect(page).toHaveURL(origin+'/personal?page=tasks');
   const renamed=await read('todo/'+created.id);
   assert.equal(renamed.entry.draft.title,'合成更名后待办');
   assert.equal(renamed.entry.revision,2);
   assert.equal(writes().length,3);
   await search.fill('合成该关键词不存在');
   await expect(grid.getByText('没有符合条件的待办',{exact:true})).toBeVisible();
   await search.fill('');
   await page.getByRole('button',{name:'列表',exact:true}).click();
   const list=page.locator('.lo-task-list');
   await expect(list.getByText('合成旧标签',{exact:true})).toBeVisible();
   await expect(list.getByText(/项目|领域/)).toHaveCount(0);
   await page.getByRole('button',{name:'看板',exact:true}).click();
   const board=page.locator('[data-task-board="reui"]');
   const card=board.locator('[data-kanban-task="'+oldTask.id+'"]');
   await expect(card.getByLabel('移动到',{exact:true})).toBeEnabled();
   await expect(card.getByText('合成新标签',{exact:true})).toBeVisible();
   await expect(board.locator('dl[aria-label="待办分类"]')).toHaveCount(0);
   const cardTitle=card.getByRole('button',{name:'查看待办：合成历史待办',exact:true});
   await cardTitle.click();
   await expect(detail).toBeVisible();
   await page.keyboard.press('Escape');
   await expect(detail).toHaveCount(0);
   await expect(cardTitle).toBeFocused();
   assert.equal(writes().length,3);
   await page.getByRole('button',{name:'表格',exact:true}).click();
   await page.goto(origin+'/personal?page=projects',{waitUntil:'domcontentloaded'});
   await page.getByRole('button',{name:'查看待办：合成新项目',exact:true}).click();
   await expect(oldButton).toBeVisible();
   await expect(otherButton).toHaveCount(0);
   await page.getByRole('button',{name:'清除关联筛选',exact:true}).click();
   await expect(otherButton).toBeVisible();
   await page.getByRole('button',{name:'批量修改状态',exact:true}).click();
   const select=(name:string)=>grid.getByRole('checkbox',{name:'选择待办：'+name,exact:true});
   await select('合成历史待办').check();
   await select('合成第二条待办').check();
   await select('合成列表首行 0').check();
   await search.fill('待办');
   await expect(grid.getByText('已选 3 条，本次可处理 2 条')).toBeVisible();
   const targetState=width===1365?'done':'cancelled',targetLabel=width===1365?'已完成':'已取消';
   const statePicker=grid.getByRole('combobox',{name:'目标状态',exact:true});
   await expect(statePicker).toHaveValue('in_progress');
   await expect(statePicker.getByRole('option')).toHaveText(['未完成','进行中','已完成','已取消']);
   await statePicker.selectOption('open');
   await expect(grid.getByRole('button',{name:'预览修改为未完成',exact:true})).toBeDisabled();
   await statePicker.selectOption(targetState);
   await grid.getByRole('button',{name:'预览修改为'+targetLabel,exact:true}).click();
   const batchPreview=grid.getByRole('group',{name:'批量状态确认'});
   await expect(batchPreview).toContainText('将 2 条待办设为'+targetLabel+'。');
   await expect(batchPreview.getByRole('listitem')).toHaveCount(2);
   await expect(batchPreview.getByRole('listitem')).toContainText(['未完成','未完成']);
   assert.equal(writes().length,3,'preview does not change any row');
   const batchReadStart=requests.length;
   dropBatchResponse=true;
   await batchPreview.getByRole('button',{name:'确认批量修改',exact:true}).click();
   const batchResult=grid.getByRole('group',{name:'批量状态结果'});
   const showAllStatuses=async()=>{
    await expect(page.locator('[data-workspace-state="ready"]')).toHaveCount(1,{timeout:15000});
    if(await filterToggle.getAttribute('aria-expanded')!=='true')await filterToggle.click();
    await filters.getByRole('combobox',{name:'状态',exact:true}).selectOption('all');
    await filterToggle.click();
   };
   await expect(batchResult.getByRole('status')).toHaveText('1 / 2 条已核对，已停止后续修改');
   page.once('dialog',dialog=>void dialog.accept());
   await page.reload({waitUntil:'domcontentloaded'});
   await expect(batchResult.getByRole('status')).toHaveText('1 / 2 条已核对，已停止后续修改');
   await expect(batchResult).toContainText('目标状态 · '+targetLabel);
   assert.equal(writes().length,5,'reload does not retry the uncertain status request');
   const lostId=writes().at(-1)!.path.slice((rootPath+'todo/').length);
   const lostEntry=(await read('todo/'+lostId)).entry;
   const laterDue='2030-06-17';
   await new PersonalService(repository,config).mutate(ownerId,'todo',lostId,{spaceId,confirmed:true,
    expectedRevision:lostEntry.revision,fields:{...lostEntry.draft,dueOn:laterDue}},'fixture-concurrent-batch-edit');
   await batchResult.getByRole('button',{name:'继续原批次',exact:true}).click();
   await expect(batchResult.getByRole('status')).toHaveText('2 / 2 条已核对');
   await expect(grid.locator('tr[data-row-id="'+lostId+'"]')).toHaveCount(0);
   await showAllStatuses();
   await expect(grid.locator('tr[data-row-id="'+lostId+'"] td[data-col-id="due"]')).toContainText(laterDue);
   assert.equal((await read('todo/'+lostId)).entry.revision,lostEntry.revision+1);
   const batchWrites=writes().slice(3);
   assert.deepEqual(batchWrites[1],batchWrites[2],'the lost result retries only its own frozen PATCH');
   assert.deepEqual(new Set(batchWrites.map(call=>call.path)),new Set([rootPath+'todo/'+oldTask.id,rootPath+'todo/'+otherTask.id]));
   const taskCalls=requests.slice(batchReadStart).filter(call=>call.path===batchWrites[0].path||call.path===batchWrites[1].path);
   assert.deepEqual(taskCalls.map(({method,path})=>[method,path]),[
    ['PATCH',batchWrites[0].path],['GET',batchWrites[0].path],['PATCH',batchWrites[1].path],
    ['PATCH',batchWrites[1].path],['GET',batchWrites[1].path],
   ]);
   assert.equal((await read('todo/'+oldTask.id)).entry.draft.status,targetState);
   assert.equal((await read('todo/'+otherTask.id)).entry.draft.status,targetState);
   assert.ok(batchWrites.every(call=>(call.body as {fields:{status:string}}).fields.status===targetState));
   assert.deepEqual((await read('todo/'+oldTask.id)).entry.draft.personal,{domain,project:nextProject,topics:[firstTag,secondTag]});
   assert.equal((await read('todo/'+oldTask.id)).entry.draft.notes,notes);
   assert.equal(writes().length,6);
   await batchResult.getByRole('button',{name:'关闭批次结果',exact:true}).click();
   writable=false;
   await page.reload({waitUntil:'domcontentloaded'});
   await showAllStatuses();
   await oldButton.click();
   await expect(detail.getByRole('status')).toHaveText('当前为只读，可查看内容。');
   await expect(detail.getByRole('button',{name:'保存待办',exact:true})).toHaveCount(0);
   assert.equal((await detail.locator('p').filter({hasText:'合成只用于长内容边界。'}).textContent())?.length,notes.length);
   await captureSummary.click();
   await expect(detail.getByText('原始输入未记录。',{exact:true})).toBeVisible();
   await page.keyboard.press('Escape');
   await otherButton.click();
   await captureSummary.click();
   assert.equal(await sourceText.textContent(),originalLine);
   assert.equal(writes().length,6);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   writable=true;
   await page.reload({waitUntil:'domcontentloaded'});
   await showAllStatuses();
   await otherButton.click();
   await detail.getByRole('textbox',{name:'标题',exact:true}).fill('合成编辑来源待办');
   const beforeCaptureSave=requests.length;
   await detail.getByRole('button',{name:'保存待办',exact:true}).click();
   await expect(detail).toHaveCount(0);
   const editPath=rootPath+'todo/'+otherTask.id;
   assert.equal(requests.slice(beforeCaptureSave).filter(call=>call.path===editPath&&call.method==='PATCH').length,1);
   await expect(heading('合成编辑来源待办')).toBeVisible();
   const captureReadback=await read('todo/'+otherTask.id);
   assert.equal(captureReadback.entry.draft.title,'合成编辑来源待办');
   assert.equal(captureReadback.entry.source.original.input.originalLine,originalLine);
   assert.equal(captureReadback.entry.source.original.input.fields.title,'合成初次确认标题');
   await filterToggle.click();
   await filters.getByRole('combobox',{name:'状态',exact:true}).selectOption(targetState);
   await filterToggle.click();
   await search.fill('合成历史待办');
   await expect(oldButton).toBeVisible();
   await expect(heading('合成编辑来源待办')).toHaveCount(0);
   await oldButton.click();
   await detail.getByText('关联',{exact:true}).click();
   const linkedProject=detail.getByRole('link',{name:'合成新项目',exact:true});
   await expect(linkedProject).toBeVisible();
   const beforeProjectNavigation=writes().length,documents:string[]=[];
   page.on('request',request=>{if(request.resourceType()==='document')documents.push(request.url());});
   if(width===1365)await linkedProject.press('Enter');else await linkedProject.tap();
   await expect(page.getByRole('textbox',{name:'标题',exact:true})).toHaveValue('合成新项目',{timeout:15000});
   const destination=new URL(page.url());
   assert.equal(destination.pathname,'/personal/edit');assert.equal(destination.searchParams.get('id'),nextProject.id);
   const reopenTasks=page.getByRole('link',{name:'返回事项',exact:true});
   const projectTitle=page.getByRole('textbox',{name:'标题',exact:true});
   await projectTitle.fill('合成未保存项目草稿');
   page.once('dialog',dialog=>void dialog.dismiss());
   await reopenTasks.click({timeout:2500});
   await expect(page).toHaveURL(destination.href);
   await expect(projectTitle).toHaveValue('合成未保存项目草稿');
   await projectTitle.fill('合成新项目');
   await reopenTasks.click();
   await expect(page).toHaveURL(origin+'/personal?page=tasks');
   await expect(search).toHaveValue('合成历史待办');
   await expect(oldButton).toBeFocused();
   await filterToggle.click();
   await expect(filters.getByRole('combobox',{name:'状态',exact:true})).toHaveValue(targetState);
   await filterToggle.click();
   const views=page.getByRole('group',{name:'待办视图',exact:true});
   for(const [viewLabel,detailLabel] of [
    ['列表','查看待办：合成历史待办'],
    ['看板','查看待办：合成历史待办'],
    ['甘特','查看待办 合成历史待办'],
   ] as const){
    const view=views.getByRole('button',{name:viewLabel,exact:true});
    await view.click();
    const item=page.getByRole('button',{name:detailLabel,exact:true});
    await expect(item).toBeVisible();
    if(width===1365)await item.press('Enter');else await item.tap();
    await detail.getByText('关联',{exact:true}).click();
    await linkedProject.click();
    await expect(page.getByRole('textbox',{name:'标题',exact:true})).toHaveValue('合成新项目',{timeout:15000});
    await reopenTasks.click();
    await expect(page).toHaveURL(origin+'/personal?page=tasks');
    await expect(search).toHaveValue('合成历史待办');
    await expect(view).toHaveAttribute('aria-pressed','true');
    await expect(item).toBeFocused({timeout:2500});
   }
   assert.deepEqual(documents,[],'opening and returning stay in the mounted workspace without BFCache');
   assert.equal(writes().length,beforeProjectNavigation);
   if(width===1365){
    const independent=origin+'/personal/edit?type=project&id='+nextProject.id;
    await page.goto(independent+'&from=https%3A%2F%2Foutside.invalid',{waitUntil:'domcontentloaded'});
    await expect(page.getByRole('link',{name:'返回总览',exact:true})).toHaveAttribute('href','/personal');
    await page.goto(independent+'&from=tasks',{waitUntil:'domcontentloaded'});
    await expect(reopenTasks).toHaveAttribute('href','/personal?page=tasks');
    await reopenTasks.click();
    await expect(page).toHaveURL(origin+'/personal?page=tasks');
    await expect(search).toHaveValue('');
   }
   const sameTitle='合成历史同名';
   await make('topic',{title:sameTitle,text:'',occurredOn:null,personal:{type:'topic'}},'flat-named-older-first');
   const chosen=reference((await make('topic',{title:sameTitle,text:'',occurredOn:null,personal:{type:'topic'}},'flat-named-older-second')).entry);
   const beforeNamed=writes().length;
   await page.goto(origin+'/personal?page=tasks&create=todo',{waitUntil:'domcontentloaded'});
   const namedForm=page.getByRole('dialog',{name:'新建待办',exact:true});
   await namedForm.getByLabel('标题',{exact:true}).fill('合成单位新待办');
   await namedForm.getByText('标签（可选）',{exact:true}).click();
   const label=namedForm.getByRole('textbox',{name:'输入标签名称',exact:true});
   await label.fill(sameTitle);
   await expect(namedForm.getByText('有多个同名标签，请明确选择。',{exact:true})).toBeVisible();
   await namedForm.getByRole('button',{name:'选用 '+sameTitle+' · '+chosen.id,exact:true}).click();
   await label.fill(' Synthetic   新标签 ');
   await namedForm.getByRole('button',{name:'加入新标签草稿',exact:true}).click();
   await expect(namedForm.getByText('待新建：Synthetic 新标签',{exact:true})).toBeVisible();
   await label.fill('synthetic 新标签');
   await namedForm.getByRole('button',{name:'此名称已加入草稿',exact:true}).click();
   assert.equal(writes().length,beforeNamed);
   dropNamedResponse=true;
   await namedForm.getByRole('button',{name:'保存待办',exact:true}).click();
   await namedForm.getByRole('button',{name:'重试同一请求',exact:true}).click();
   await expect(namedForm).toHaveCount(0);
   const [namedSave,namedRetry]=writes().slice(beforeNamed);
   assert.ok(namedSave.key);
   assert.equal(namedRetry.key,namedSave.key);
   assert.deepEqual(namedRetry.body,namedSave.body);
   assert.deepEqual((namedSave.body as {topicNames:string[]}).topicNames,['Synthetic 新标签']);
   const namedTodo=[...repository.rows.values()].find(row=>'title'in row.draft&&row.draft.title==='合成单位新待办');
   assert.ok(namedTodo);
   const savedNamed=(await read('todo/'+namedTodo.id)).entry;
   assert.equal(savedNamed.revision,1);
   assert.deepEqual(savedNamed.draft.personal.topics[0],chosen);
   const namedTopic=savedNamed.draft.personal.topics[1];
   const currentTopic=(await read('topic/'+namedTopic.id)).entry;
   assert.equal(currentTopic.revision,2);
   assert.equal(currentTopic.draft.title,'Synthetic 已改名标签');
   assert.ok(requests.some(call=>call.method==='GET'&&call.path===rootPath+'topic/'+namedTopic.id));
   assert.ok(requests.some(call=>call.method==='GET'&&call.path===rootPath+'topic/'+namedTopic.id+'/history'&&
    call.search==='?revision=1&sourceId='+namedTopic.sourceId));
   assert.equal(writes().length,beforeNamed+2);
   assert.deepEqual(errors,[]);
   console.log('TASK_FLAT_DETAIL_PASS '+JSON.stringify({width,scroll:before,shell:true,inlineDraft:true,manualWrites:writes().length,readonly:true}));
   await page.close();
  }
 }finally{await cleanupAuthThemeFixture({root,browser,browserServer,browserProcess,server});}
});
