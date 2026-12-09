import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {cp,mkdir,mkdtemp,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test,{type TestContext} from 'node:test';
import {chromium,expect,type Browser,type BrowserServer} from '@playwright/test';
import {requirements,type Requirement} from '../src/platform/requirements.ts';
import {dateInCalendarZone,shiftCalendarDate} from '../src/calendar-candidate/personal-projection.ts';
import {createPersonalPlatformHandler} from '../src/personal-candidate/runtime-http.ts';
import {readJournalHistory} from '../src/personal-journal/history.ts';
import {MemoryPort} from './helpers/platform.ts';
import {cleanupAuthThemeFixture,trackAuthThemeProcess,type FixtureProcess} from './helpers/auth-theme-fixture-lifecycle.ts';

test('owner overview shows daily snippets without loading requirements, and Settings opens the authorized requirements pool',{
 skip:process.env.RUN_REQUIREMENT_PROGRESS_CARD_BROWSER_TESTS!=='1'&&'Requires isolated Next and Chromium',timeout:180000,
},t=>verifyOverview(t,'daily'));
test('overview calendar titles open exact authorized originals and return focus',{
 skip:process.env.RUN_REQUIREMENT_PROGRESS_CARD_BROWSER_TESTS!=='1'&&'Requires isolated Next and Chromium',timeout:180000,
},t=>verifyOverview(t,'calendar'));

test('overview coalesces in-flight foreground reads and recovers a real source limit',{
 skip:process.env.RUN_REQUIREMENT_PROGRESS_CARD_BROWSER_TESTS!=='1'&&'Requires isolated Next and Chromium',timeout:180000,
},t=>verifyOverview(t,'resume'));

async function verifyOverview(t:TestContext,scenario:'daily'|'calendar'|'resume'){
 const source=resolve(import.meta.dirname,'..'),root=await mkdtemp(join(tmpdir(),'lifeos-auth-theme-overview-schedule-'));
 let server:FixtureProcess|undefined,browserProcess:FixtureProcess|undefined,browser:Browser|undefined,browserServer:BrowserServer|undefined;
 t.diagnostic('Synthetic fixture '+root);
 t.after(()=>cleanupAuthThemeFixture({root,server,browserProcess,browser,browserServer},{browserMs:8000,termMs:8000,killMs:4000}));
 await Promise.all(['journal','schedule'].map(route=>mkdir(join(root,'app','personal',route),{recursive:true})));
 await Promise.all([cp(join(source,'src'),join(root,'src'),{recursive:true}),
  ...['layout.tsx','globals.css','theme.css','personal/schedule/page.tsx'].map(name=>cp(join(source,'app',name),join(root,'app',name))),
  cp(join(source,'postcss.config.mjs'),join(root,'postcss.config.mjs')),
  symlink(join(source,'node_modules'),join(root,'node_modules')),symlink(join(source,'components'),join(root,'components'))]);
 await writeFile(join(root,'src','platform','runtime.ts'),`export const readPlatformPagePrincipal=async()=>({userId:'overview-owner'});`);
 await writeFile(join(root,'app','personal','journal','page.tsx'),`import {JournalRecordPage} from '../../../src/personal-journal/page';
 export const dynamic='force-dynamic';
 export default function Page(){return <JournalRecordPage/>;}`);
 await writeFile(join(root,'app','personal','page.tsx'),`import {LifeOSWorkspace} from '../../src/ui-review/workspace';
 import {readWorkspaceLocation} from '../../src/workbench/private-navigation';
 export default async function Page({searchParams}:{searchParams:Promise<{guest?:string;empty?:string;page?:string}>}){
  const params=await searchParams;const owner=!params.guest,location=readWorkspaceLocation(params),awaitedEmpty=new URLSearchParams(params).has('empty');
  return <LifeOSWorkspace desktopNavigation syncUrl initialPage={location.page} initialSettingsPanel={location.panel} state={{status:'ready',data:{tasks:['open','done','cancelled'].map(status=>({id:status,revision:1,title:'待办示例 '+status,status,notes:null,dueOn:null,area:null,project:null,inInbox:false,sourceLabel:null} as const)).filter((_,index)=>!(awaitedEmpty&&index===0)),projects:[],areas:[],today:'2026-11-25',asOf:'2026-11-25T00:00:00Z',coverage:'complete'}}}
  access={{authenticated:owner,writable:false,loginAllowed:true}} viewPreferenceScope={owner?JSON.stringify(['overview-owner','overview-space']):null}/>;
 }`);
 const child=spawn(process.execPath,[join(source,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','0'],{
  cwd:root,detached:true,env:{PATH:process.env.PATH,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe'],
 });
 server=trackAuthThemeProcess(child,true);
 t.diagnostic('Synthetic Next PID '+child.pid);
 let output='';const collect=(chunk:Buffer)=>{output=(output+String(chunk)).slice(-4000);};
 child.stdout.on('data',collect);child.stderr.on('data',collect);
 const origin=await new Promise<string>((accept,reject)=>{
  const timer=setTimeout(()=>reject(Error('Fixture startup timeout '+output)),30000);
  child.once('exit',()=>{clearTimeout(timer);reject(Error('Fixture exited '+output));});
  child.stdout.on('data',()=>{
   const match=output.match(/http:\/\/127\.0\.0\.1:\d+/);
   if(match){clearTimeout(timer);accept(match[0]);}
  });
 });
 t.diagnostic('Synthetic Next origin '+origin);
 browserServer=await chromium.launchServer({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH,host:'127.0.0.1',
  args:['--disable-background-networking','--no-proxy-server']});
 browserProcess=trackAuthThemeProcess(browserServer.process());
 t.diagnostic('Synthetic Chromium PID '+browserServer.process().pid);
 browser=await chromium.connect(browserServer.wsEndpoint());
 const page=await browser.newPage({viewport:{width:1440,height:900}});
 const baseline=requirements(), sha='a'.repeat(40), commit='https://github.com/Nirvana-Chow/lifeos-app/commit/'+sha;
 const merged={scope:'delivery-merged',ref:commit,at:'2026-11-22T00:00:00Z'};
 const production={scope:'delivery-production-verified',ref:commit,at:'2026-11-23T00:00:00Z',
  resultHref:'https://lifeos.nirvanachow.com/personal?page=projects',
  verificationHref:`https://github.com/Nirvana-Chow/lifeos-app/blob/${sha}/docs/verification/fixture.md`};
 const specs=[
  ['planned',[]],['in_progress',[]],['planned',[merged]],['done',[merged,production]],['blocked',[]],['done',[]],['awaiting_review',[merged,production]],
 ] as const;
 const items=specs.map(([state,evidence],index)=>{
  const id=`11111111-1111-4111-8111-${String(index+1).padStart(12,'0')}`;
  const title='Synthetic private requirement '+index;
  const accepted=index===5||index===6;
  const requirement:Requirement={...baseline.requirements[0],id,title,status:accepted?'accepted':'not_started',
   acceptance:accepted?{by:'user',baselineVersion:baseline.baselineVersion,ref:'synthetic-user-acceptance'}:undefined,
   roadmap:undefined,evidence:[...evidence]};
  return {id,revision:1,sourceId:id,baselineBinding:null,baselineConflict:false,requirement,
   fields:{title,body:'',phaseId:baseline.roadmap!.phases[0].id,priority:'P2',plannedStartOn:null,plannedEndOn:null,
    workflow:{state,purpose:'',nextStep:''}}};
 });
 const config={ownerId:'overview-owner',ownerEmail:'fixture@example.test',spaceId:'overview-space',baseURL:origin,
  databaseName:'fixture',approval:'personal-manual-v1',allowedTypes:['todo','journal','topic'],calendarEnabled:true,requirementsEnabled:true} as const;
 const repo=Object.assign(new MemoryPort(),{readRecentMemos:async()=>{
  const fetcher=async(input:RequestInfo|URL,init?:RequestInit)=>handler(new Request(origin+String(input),{...init,headers:{host:new URL(origin).host}}));
  const {sources,recordedAtById}=await readJournalHistory(fetcher,{includeRecordedTimes:true});
  return {rows:sources.memos.rows.map(({id,title,text,occurredOn})=>({id,title,text,occurredOn,recordedAt:recordedAtById!.get(id)!}))
   .sort((a,b)=>Date.parse(b.recordedAt)-Date.parse(a.recordedAt)||b.id.localeCompare(a.id)).slice(0,5),
   classificationPending:sources.unclassified.length>0};
 }});
 repo.readCurrentSnapshot=async owner=>structuredClone([...repo.rows.values()].filter(row=>row.ownerId===owner));
 const transaction=repo.transaction.bind(repo);
 repo.transaction=(owner,key,run)=>transaction(owner,key,tx=>run({...tx,lockRecordIdentity:async()=>{}}));
 let writable=true, mode:'ok'|'truncated'|'wrong-space'|'disabled'|'denied'|'empty'='ok', reads=0;
 let holdSnapshot=false;
 const snapshotGate=Promise.withResolvers<void>();
 const handler=createPersonalPlatformHandler({config,repository:repo,storageVerified:true,
  sessions:{read:async()=>({userId:config.ownerId,email:config.ownerEmail})},assertWritable:async()=>{if(!writable)throw Error('read only');}});
 async function seed(path:string,fields:unknown,key:string){
  const response=await handler(new Request(origin+'/api/platform/personal/'+path,{method:'POST',
   headers:{origin,host:new URL(origin).host,'content-type':'application/json','idempotency-key':key},
   body:JSON.stringify({spaceId:config.spaceId,confirmed:true,fields})}));
  const body=await response.json();
  assert.equal(response.status,201,JSON.stringify(body));
  return body.entry.id as string;
 }
 const day=dateInCalendarZone(new Date().toISOString(),'Asia/Shanghai'),tomorrow=shiftCalendarDate(day,1);
 const topicId=await seed('topic',{title:'思考',text:'',occurredOn:null,personal:{type:'topic'}},'overview-topic');
 const topic=[...repo.rows.values()].find(row=>row.id===topicId)!;
 const journalId=await seed('journal',{title:'合成思考近期',text:'合成日记正文第一行\n第二行保持原文。',occurredOn:day,personal:{type:'journal',
  links:{project:null,domain:null,people:[],topics:[{id:topic.id,sourceId:topic.source.id,revision:topic.revision}]}}},'overview-journal');
 const backdatedId=await seed('journal',{title:'合成新录入旧事',text:'合成补录正文',occurredOn:shiftCalendarDate(day,-10),personal:{type:'journal',
  links:{project:null,domain:null,people:[],topics:[{id:topic.id,sourceId:topic.source.id,revision:topic.revision}]}}},'overview-backdated');
 const notDatedId=await seed('journal',{title:'合成未记发生日期',text:'合成未记日期正文',occurredOn:null,personal:{type:'journal',
  links:{project:null,domain:null,people:[],topics:[{id:topic.id,sourceId:topic.source.id,revision:topic.revision}]}}},'overview-undated');
 const stamp=(offset:number)=>new Date(Date.now()+offset*60_000).toISOString();
 const older=[...repo.rows.values()].find(row=>row.id===journalId)!;
 older.createdAt=stamp(-30);older.updatedAt=stamp(0);
 const backdated=[...repo.rows.values()].find(row=>row.id===backdatedId)!;
 backdated.createdAt=stamp(-1);backdated.updatedAt=backdated.createdAt;
 const undated=[...repo.rows.values()].find(row=>row.id===notDatedId)!;
 undated.createdAt=stamp(-3);undated.updatedAt=undated.createdAt;
 await seed('journal',{title:'合成正式日记',text:'未标记的正式日记',occurredOn:day},'overview-formal-diary');
 const duplicateId=await seed('journal',{title:'合成标题与原文相同',text:'合成标题与原文相同',occurredOn:day,personal:{type:'journal',links:{project:null,domain:null,people:[],topics:[{id:topic.id,sourceId:topic.source.id,revision:topic.revision}]}}},'overview-memo-duplicate');
 const duplicate=[...repo.rows.values()].find(row=>row.id===duplicateId)!;
 duplicate.createdAt=stamp(-60);duplicate.updatedAt=duplicate.createdAt;
 const upcomingFirst=await seed('calendar',{title:'合成明日日程',text:'日期相同的第一份原件',occurredOn:null,personal:{type:'calendar',schemaVersion:1,calendarKind:'event',
  links:{project:null,domain:null,people:[]},schedule:{kind:'all-day',startDate:tomorrow,endDate:shiftCalendarDate(tomorrow,1)}}},'overview-calendar');
 const upcomingSecond=await seed('calendar',{title:'合成同日日程二',text:'日期相同的第二份原件',occurredOn:null,personal:{type:'calendar',schemaVersion:1,calendarKind:'event',
  links:{project:null,domain:null,people:[]},schedule:{kind:'all-day',startDate:tomorrow,endDate:shiftCalendarDate(tomorrow,1)}}},'overview-calendar-same-day');
 await seed('calendar',{title:'合成已过期日程',text:'',occurredOn:null,personal:{type:'calendar',schemaVersion:1,calendarKind:'event',
  links:{project:null,domain:null,people:[]},schedule:{kind:'all-day',startDate:shiftCalendarDate(day,-1),endDate:day}}},'overview-past');
 writable=false;
 const beforeRows=structuredClone(repo.rows);
 let readsDisabled=false, emptySources=false, exerciseCreate=false, exerciseThought=false;
 let thoughtWrites=0,topicReads=0,loseThoughtReply=false,denyThoughtTopic=false;
 let recentMemosGate:Promise<void>|undefined;
 const thoughtCommands:{key:string;body:string|null}[]=[];
 const journalReads:string[]=[];
 let ownerStatusReads=0,denyOwnerStatus=false;
 let memoReadGate:{started:()=>void;release:Promise<void>;requests:number}|undefined;
 let memoFailure:401|429|undefined;
 let moduleStatusGate:Promise<void>|undefined;
 const calendarDetails:string[]=[];
 let detailDenial:401|403|404|undefined, swappedCalendarDetail=false;
 let detailGate:Promise<void>|undefined,readOnlyAfterDetail=false,forceReadOnly=false;
 let switchCalendarSpace=false,wrongSpaceAfterDetail=false;
 await page.route('**/api/platform/**',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname;
  if(path.includes('/journal/')||path.endsWith('/topic/snapshot'))journalReads.push(path);
  if(path==='/api/platform/personal/status'){
   ownerStatusReads++;
   if(denyOwnerStatus)return route.fulfill({status:403,json:{}});
  }
  if(moduleStatusGate&&path.endsWith('/personal/status')){
   const gate=moduleStatusGate;
   moduleStatusGate=undefined;
   await gate;
   return route.abort().catch(()=>{});
  }
  if(path.endsWith('/journal/recent-memos')){
   if(memoFailure!==undefined){
    const status=memoFailure;
    memoFailure=undefined;
    return route.fulfill({status,json:{}});
   }
   const hold=memoReadGate;
   if(hold){
    if(++hold.requests>1)return route.fulfill({status:429,json:{}});
    hold.started();
    await hold.release;
   }
  }
  const isThoughtWrite=exerciseThought&&request.method()==='POST'&&path.endsWith('/personal/journal');
  assert.ok(request.method()==='GET'||isThoughtWrite||(exerciseCreate&&request.method()==='POST'&&path.endsWith('/personal/requirements')));
  if(isThoughtWrite){
   thoughtWrites++;
   thoughtCommands.push({key:request.headers()['idempotency-key'],body:request.postData()});
  }
  if(path.endsWith('/topic/snapshot')){
   topicReads++;
   if(denyThoughtTopic)return route.fulfill({status:403,json:{}});
  }
  const detailId=/\/personal\/calendar\/([0-9a-f-]{36})$/.exec(path)?.[1];
  if(detailId){
   calendarDetails.push(detailId);
   if(detailGate){
    const gate=detailGate;
    detailGate=undefined;
    await gate;
    return route.abort().catch(()=>{});
   }
   if(detailDenial)return route.fulfill({status:detailDenial,json:{error:{message:'这条日程目前无法读取。'}}});
   if(swappedCalendarDetail)url.pathname='/api/platform/personal/calendar/'+upcomingSecond;
  }
  const apiRequest=()=>new Request(url,{method:request.method(),headers:{...request.headers(),host:url.host},body:request.postData()??undefined});
  if(path.endsWith('/requirements/snapshot')){
   assert.equal(url.search,'?include=updatedAt');
   reads++;
   if(holdSnapshot)await snapshotGate.promise;
   if(mode==='denied')return route.fulfill({status:403,json:{}});
   let current=mode==='empty'?[]:[...items];
   if(exerciseCreate){
    const real=await handler(apiRequest());
    assert.equal(real.status,200);
    const snapshot=await real.json();
    current=[...current,...snapshot.items.filter((item:{id:string})=>!item.id.startsWith('LO-'))];
   }
   return route.fulfill({json:{scope:'full-current-requirements-snapshot',items:current,total:current.length,
    truncated:mode==='truncated',observedAt:'2026-11-25T00:00:00Z',baseline}});
  }
  const fixtureItem=items.find(item=>path.endsWith('/requirements/'+item.id));
  if(fixtureItem){
   assert.equal(url.search,'?include=updatedAt');
   return route.fulfill({json:{entry:{...fixtureItem,...(fixtureItem.id===items[6].id?{updatedAt:'2026-11-24T16:22:00.000Z'}:{})}}});
  }
  if(mode==='denied'&&path.endsWith('/journal/recent-memos'))return route.fulfill({status:403,json:{}});
  if(readsDisabled&&(path.includes('/calendar')||path.endsWith('/journal/recent-memos')))return route.fulfill({status:503,json:{}});
  if(recentMemosGate&&path.endsWith('/journal/recent-memos'))await recentMemosGate;
  const response=await handler(apiRequest());
  const result=await response.json();
  if(isThoughtWrite&&loseThoughtReply){
   assert.equal(response.status,201);
   loseThoughtReply=false;
   return route.abort();
  }
  if(mode==='wrong-space'&&(path.endsWith('/personal/status')||path.endsWith('/journal/recent-memos')))result.spaceId='another-space';
  if(mode==='disabled'&&path.endsWith('/personal/status'))result.requirementsEnabled=false;
  if(readOnlyAfterDetail&&detailId){
   readOnlyAfterDetail=false;
   forceReadOnly=true;
  }else if(forceReadOnly&&path.endsWith('/calendar/status')){
   forceReadOnly=false;
   result.writable=false;
  }
  if(switchCalendarSpace&&detailId){
   switchCalendarSpace=false;
   wrongSpaceAfterDetail=true;
  }else if(wrongSpaceAfterDetail&&path.endsWith('/calendar/status')){
   wrongSpaceAfterDetail=false;
   result.spaceId='another-space';
  }

  if(emptySources&&path.endsWith('/journal/recent-memos')){result.rows=[];result.classificationPending=false;}
  if(emptySources&&path.endsWith('/personal/calendar')){result.entries=[];result.total=0;}
  return route.fulfill({status:response.status,json:result});
 });
 await page.goto(origin+'/personal',{waitUntil:'domcontentloaded',timeout:70000});
 await expect(page.locator('main section.lo-panel')).toHaveCount(3);
 await expect(page.getByRole('region',{name:/^需求(进度|交付与验收|池)$/})).toHaveCount(0);
 const tasks=page.getByRole('region',{name:'未完待办',exact:true});
 const schedule=page.getByRole('region',{name:'近期日程',exact:true});
 const thoughts=page.getByRole('region',{name:'最近思考',exact:true});
 await expect(tasks.getByText('待办示例 open',{exact:true})).toHaveCount(1);
 await expect(tasks.getByText(/待办示例 (done|cancelled)/)).toHaveCount(0);
 await expect(schedule.getByText('合成明日日程')).toBeVisible();
 await expect(schedule.getByText('合成已过期日程')).toHaveCount(0);
 await expect(schedule.getByText('Apple 日历尚未连接',{exact:true})).toHaveCount(0);
 await expect(schedule.getByRole('link',{name:'查看日程'})).toHaveAttribute('href','/personal/schedule');
 await expect(thoughts.getByRole('link',{name:'合成思考近期'})).toHaveAttribute('href','/personal/journal?record='+journalId);
 assert.ok(journalReads.length>0&&journalReads.every(path=>path.endsWith('/journal/recent-memos')));
 await expect(thoughts.getByRole('link',{name:'查看记录'})).toHaveAttribute('href','/personal/journal');
 await expect(thoughts.getByRole('button',{name:'新增思考',exact:true})).toHaveCount(0);
 const thoughtRows=thoughts.getByRole('listitem');
 await expect(thoughtRows.first().getByRole('link')).toHaveText('合成新录入旧事');
 await expect(thoughtRows.first().locator('time').first()).toHaveAttribute('datetime',backdated.createdAt);
 await expect(thoughtRows.first().locator('time').last()).toHaveAttribute('datetime',shiftCalendarDate(day,-10));
 await expect(thoughtRows.filter({hasText:'合成未记发生日期'}).getByText('发生日期未记录')).toBeVisible();

 await expect(thoughts.getByText(/Memos.*接入/)).toHaveCount(0);
 const excerpt=thoughts.getByText('合成日记正文第一行 第二行保持原文。',{exact:true});
 await expect(excerpt).toBeVisible();
 assert.equal(await excerpt.textContent(),'合成日记正文第一行\n第二行保持原文。');
 await expect(excerpt).toHaveCSS('font-size','14px');
 await expect(thoughts.getByText('合成标题与原文相同',{exact:true})).toHaveCount(1);
 const location=page.getByRole('navigation',{name:'浏览位置'});
 const title=page.getByRole('heading',{name:'总览',exact:true,level:1});
 await expect(location.locator('h1')).toHaveText('总览');
 await expect(title).toHaveCount(1);
 await expect(title).toHaveCSS('font-size','14px');
 await expect(page.locator('main .lo-page-heading')).toHaveCount(0);
 await expect(page.locator('main').getByRole('button',{name:/^(新建待办|刷新数据)$/})).toHaveCount(0);
 await expect(page.locator('header').getByRole('button',{name:'搜索本人记录',exact:true})).toHaveAttribute('aria-haspopup','dialog');
 await expect(thoughts.getByText('合成正式日记')).toHaveCount(0);
 await expect(page.getByRole('region',{name:'生活维度',exact:true})).toHaveCount(0);
 await expect(page.getByRole('region',{name:'任务指标',exact:true})).toHaveCount(0);
 for(const width of [1365,390,430]){
  await page.setViewportSize({width,height:900});
  const [todo,calendar,notes,trail,head]=await Promise.all([
   tasks,schedule,thoughts,location,page.locator('header.lo-header'),
  ].map(control=>control.boundingBox()));
  assert.ok(todo&&calendar&&notes&&trail&&head);
  assert.ok(width<800 ? calendar.y>todo.y : calendar.y===todo.y&&calendar.x>todo.x);
  assert.ok(notes.y>=Math.max(todo.y+todo.height,calendar.y+calendar.height));
  assert.ok(Math.abs(notes.x-todo.x)<1&&Math.abs(notes.width-(width<800?todo.width:calendar.x+calendar.width-todo.x))<1);
  assert.ok(Math.abs(trail.x-todo.x)<1&&trail.y-head.y-head.height<=4);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 }
 await page.setViewportSize({width:1440,height:900});
 for(const invalid of ['wrong-space','denied'] as const){
  mode=invalid;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(thoughts.getByText('随手记暂不可用')).toBeVisible();
  await expect(excerpt).toHaveCount(0);
  mode='ok';
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(excerpt).toBeVisible();
 }
 assert.equal(reads,0,'the overview and foreground refresh never read requirements');


 if(scenario==='resume'){
  const requests=()=>journalReads.filter(path=>path.endsWith('/journal/recent-memos')).length;
  const openTasks=()=>tasks.getByRole('button',{name:'查看全部未完待办',exact:true}).click();
  const returnOverview=async()=>{
   await expect(page.getByRole('heading',{name:'待办',exact:true,level:1})).toBeVisible();
   await page.getByRole('button',{name:'返回总览',exact:true}).click();
   await expect(excerpt).toBeVisible();
  };
  const foreground=()=>page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  const add=thoughts.getByRole('button',{name:'新增思考',exact:true});
  writable=true;
  const beforeThoughtStatus=ownerStatusReads;
  await foreground();
  await expect(add).toBeVisible();
  assert.equal(ownerStatusReads-beforeThoughtStatus,1,'a verified homepage refresh shares its status with the thought entry');
  denyOwnerStatus=true;
  await foreground();
  await expect(thoughts.getByText('随手记暂不可用',{exact:true})).toBeVisible();
  await expect(add).toHaveCount(0);
  denyOwnerStatus=false;
  writable=false;
  const beforeReadOnly=ownerStatusReads;
  await foreground();
  await expect(excerpt).toBeVisible();
  await expect(add).toHaveCount(0);
  assert.equal(ownerStatusReads-beforeReadOnly,1);
  for(const width of [1365,390]){
   await page.setViewportSize({width,height:900});
   await openTasks();
   await returnOverview();
   const first=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
   const hold={started:first.resolve,release:release.promise,requests:0};
   memoReadGate=hold;
   try{
    await foreground();
    await first.promise;
    await page.evaluate(()=>{
     document.dispatchEvent(new Event('visibilitychange'));
     window.dispatchEvent(new Event('focus'));
     document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(thoughts.getByText('正在读取随手记…',{exact:true})).toBeVisible();
   }finally{release.resolve();}
   await expect(excerpt).toBeVisible();
   assert.equal(hold.requests,1);
   memoReadGate=undefined;
   const before=requests();
   await foreground();
   await expect.poll(requests).toBe(before+1);
   await expect(excerpt).toBeVisible();
  }

  const first=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const hold={started:first.resolve,release:release.promise,requests:0};
  memoReadGate=hold;
  try{
   await foreground();
   await first.promise;
   const aborted=page.waitForEvent('requestfailed',request=>request.url().endsWith('/journal/recent-memos'));
   await openTasks();
   await aborted;
   await expect(thoughts).toHaveCount(0);
  }finally{memoReadGate=undefined;release.resolve();}
  await returnOverview();
  assert.equal(hold.requests,1);

  const denied=Promise.withResolvers<void>(),deniedRelease=Promise.withResolvers<void>();
  memoReadGate={started:denied.resolve,release:deniedRelease.promise,requests:0};
  try{
   await foreground();
   await denied.promise;
   const aborted=page.waitForEvent('requestfailed',request=>request.url().endsWith('/journal/recent-memos'));
   mode='wrong-space';
   await foreground();
   await expect(thoughts.getByText('随手记暂不可用',{exact:true})).toBeVisible();
   await aborted;
   await expect(excerpt).toHaveCount(0);
  }finally{
   memoReadGate=undefined;deniedRelease.resolve();mode='ok';
  }
  await foreground();
  await expect(excerpt).toBeVisible();

  memoFailure=401;
  await foreground();
  await expect(thoughts.getByText('随手记暂不可用',{exact:true})).toBeVisible();
  await expect(excerpt).toHaveCount(0);
  await foreground();
  await expect(excerpt).toBeVisible();

  memoFailure=429;
  await foreground();
  await expect(thoughts.getByText('访问过频，请稍后重试。',{exact:true})).toBeVisible();
  await expect(excerpt).toHaveCount(0);
  await thoughts.getByRole('button',{name:'重试读取最近思考',exact:true}).click();
  await expect(excerpt).toBeVisible();

  for(const target of ['/personal/status','/journal/recent-memos'] as const){
   const stuck=Promise.withResolvers<void>();
   if(target==='/personal/status')moduleStatusGate=stuck.promise;
   else memoReadGate={started:()=>{},release:stuck.promise,requests:0};
   const aborted=page.waitForEvent('requestfailed',request=>request.url().endsWith(target));
   try{
    await foreground();
    await expect(thoughts.getByText('随手记暂不可用',{exact:true})).toBeVisible({timeout:12000});
    await aborted;
    await expect(excerpt).toHaveCount(0);
   }finally{
    moduleStatusGate=undefined;memoReadGate=undefined;stuck.resolve();
   }
   await foreground();
   await expect(excerpt).toBeVisible();
  }
  assert.deepEqual(repo.rows,beforeRows);
  assert.equal(reads,0);
  return;
 }

 if(scenario==='calendar'){
  const rowsBeforeOrigination=structuredClone(repo.rows);
  const calendarSurface=page.getByRole('region',{name:'个人日程',exact:true});
  const scheduleEditor=page.getByRole('dialog',{name:'编辑日程',exact:true});
  const landing=(id:string)=>origin+'/personal/schedule?record='+id+'&from=overview';
  for(const [width,id,title,body] of [
   [1365,upcomingFirst,'合成明日日程','日期相同的第一份原件'],
   [390,upcomingSecond,'合成同日日程二','日期相同的第二份原件'],
  ] as const){
   await page.setViewportSize({width,height:900});
   const event=schedule.getByRole('link',{name:title,exact:true});
   await expect(event).toBeVisible();
   const beforeDetails=calendarDetails.length;
   await event.press('Enter');
   await expect(page).toHaveURL(landing(id));
   await expect(scheduleEditor.getByRole('textbox',{name:'名称',exact:true})).toHaveValue(title);
   await expect(scheduleEditor.getByRole('textbox',{name:'正文',exact:true})).toHaveValue(body);
   assert.deepEqual(calendarDetails.slice(beforeDetails),[id]);
   await scheduleEditor.getByRole('link',{name:'返回总览',exact:true}).click();
   await expect(page).toHaveURL(origin+'/personal#overview-calendar-'+id);
   await expect(event).toBeFocused();
  }
  writable=true;
  await page.goto(landing(upcomingFirst));
  const originalTitle=scheduleEditor.getByRole('textbox',{name:'名称',exact:true});
  await originalTitle.fill('不应丢失的合成草稿');
  let discardPrompts=0;
  page.once('dialog',dialog=>{discardPrompts++;return dialog.dismiss();});
  await scheduleEditor.getByRole('link',{name:'返回总览',exact:true}).click();
  await expect(originalTitle).toHaveValue('不应丢失的合成草稿');
  assert.equal(discardPrompts,1);
  await originalTitle.fill('合成明日日程');
  await scheduleEditor.getByRole('link',{name:'返回总览',exact:true}).click();
  await expect(schedule.getByRole('link',{name:'合成明日日程',exact:true})).toBeFocused();
  readOnlyAfterDetail=true;
  await page.goto(landing(upcomingFirst));
  await expect(originalTitle).toHaveValue('合成明日日程');
  await expect(originalTitle).toBeDisabled();
  await expect(scheduleEditor.getByRole('button',{name:'保存日程',exact:true})).toBeDisabled();
  assert.ok(!(await page.evaluate(()=>Object.keys(sessionStorage))).some(key=>key.startsWith('lifeos.personal.calendar.pending.v1:')));
  await scheduleEditor.getByRole('link',{name:'返回总览',exact:true}).click();
  await expect(schedule.getByRole('link',{name:'合成明日日程',exact:true})).toBeFocused();

  writable=false;
  for(const status of [401,403,404] as const){
   detailDenial=status;
   await page.goto(landing(upcomingFirst));
   await expect(calendarSurface.getByRole('alert')).toContainText('这条日程目前无法读取。');
   await expect(scheduleEditor).toHaveCount(0);
   if(status!==404){
    await expect(calendarSurface.getByRole('heading',{name:status===401?'请登录后查看日程':'当前账号无法查看日程',exact:true})).toBeVisible();
    await expect(calendarSurface.getByRole('group',{name:'日程视图'})).toHaveCount(0);
   }else await expect(calendarSurface.getByRole('group',{name:'日程视图'})).toBeVisible();
   await page.getByRole('link',{name:'返回总览',exact:true}).last().click();
   await expect(schedule.getByRole('link',{name:'合成明日日程',exact:true})).toBeFocused();
  }
  detailDenial=undefined;

  const delayed=Promise.withResolvers<void>();
  detailGate=delayed.promise;
  const aborted=page.waitForEvent('requestfailed',request=>request.url().endsWith('/calendar/'+upcomingFirst));
  try{
   await page.goto(landing(upcomingFirst),{waitUntil:'domcontentloaded'});
   await expect(calendarSurface.getByRole('alert')).toContainText('读取日程原件超时，可以重新读取。',{timeout:12000});
   await aborted;
   await expect(scheduleEditor).toHaveCount(0);
  }finally{delayed.resolve();}
  await calendarSurface.getByRole('button',{name:'重新读取',exact:true}).click();
  await expect(originalTitle).toHaveValue('合成明日日程');
  await scheduleEditor.getByRole('link',{name:'返回总览',exact:true}).click();
  await expect(schedule.getByRole('link',{name:'合成明日日程',exact:true})).toBeFocused();
  swappedCalendarDetail=true;
  await page.goto(landing(upcomingFirst));
  await expect(calendarSurface.getByRole('alert')).toContainText('日程原件与链接不一致');
  await expect(scheduleEditor).toHaveCount(0);
  swappedCalendarDetail=false;
  const removedCalendar=repo.rows.get(upcomingFirst)!;
  assert.ok(repo.rows.delete(upcomingFirst));
  try{
   await page.goto(landing(upcomingFirst));
   await expect(calendarSurface.getByRole('alert')).toBeVisible();
   await expect(scheduleEditor).toHaveCount(0);
   await calendarSurface.getByRole('link',{name:'返回总览',exact:true}).click();
   await expect(schedule.getByRole('link',{name:'查看日程',exact:true})).toBeFocused();
  }finally{repo.rows.set(upcomingFirst,removedCalendar);}
  switchCalendarSpace=true;
  await page.goto(landing(upcomingFirst));
  await expect(calendarSurface.getByRole('alert')).toContainText('本人空间已变化，无法打开日程原件');
  await expect(scheduleEditor).toHaveCount(0);
  await page.goto(origin+'/personal/schedule?record='+upcomingSecond+'&from=https%3A%2F%2Fexample.invalid');
  await expect(scheduleEditor.getByRole('textbox',{name:'名称',exact:true})).toHaveValue('合成同日日程二');
  await expect(calendarSurface.getByRole('link',{name:'返回总览',exact:true})).toHaveCount(0);
  await page.goto(origin+'/personal',{waitUntil:'domcontentloaded'});
  await page.setViewportSize({width:1440,height:900});
  assert.deepEqual(repo.rows,rowsBeforeOrigination,'opening and returning from overview calendar originals never writes');
  return;
 }

 const pool=page.getByRole('region',{name:'需求池',exact:true});
 const counts=pool.getByRole('group',{name:'需求统计'});
 const openRequirementsFromSettings=async()=>{
  await page.getByRole('button',{name:'设置',exact:true}).click();
  const product=page.getByRole('navigation',{name:'设置分类'}).getByRole('group',{name:'产品',exact:true});
  await product.getByRole('button',{name:'需求池',exact:true}).click();
  await expect(page).toHaveURL(/\/personal\?page=requirements$/);
  await expect(pool).toBeVisible();
 };
 await openRequirementsFromSettings();
 await expect(counts.getByRole('button',{name:'总需求 7',exact:true})).toBeVisible();
 await expect(counts.getByRole('button',{name:'未完成 5',exact:true})).toBeVisible();
 holdSnapshot=true;
 const refreshing=page.waitForRequest(request=>new URL(request.url()).pathname.endsWith('/requirements/snapshot'));
 try{
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await refreshing;
  await expect(counts.getByRole('button',{name:'总需求 7',exact:true})).toBeVisible();
  await expect(pool.getByText('正在读取需求…',{exact:true})).toHaveCount(0);
 }finally{holdSnapshot=false;snapshotGate.resolve();}
 const unavailable={
  truncated:'需求读取暂不可用，当前内容尚未刷新。',
  'wrong-space':'当前本人身份或空间已变化，请重新打开需求池。',
  disabled:'当前仅可查看公开需求。',
  denied:'当前账号不能读取本人需求，请恢复本人登录。',
 } as const;
 for(const invalid of ['truncated','wrong-space','disabled','denied'] as const){
  mode='ok';
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(counts.getByRole('button',{name:'已完成 2',exact:true})).toBeVisible();
  const before: number = reads;
  mode=invalid;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(pool.getByText(unavailable[invalid],{exact:true})).toBeVisible();
  await expect(counts).toHaveCount(0);
  await expect(pool.getByText(/Synthetic private requirement/)).toHaveCount(0);
  if(invalid==='wrong-space'||invalid==='disabled')assert.equal(reads,before);
  if(invalid==='disabled')await expect(pool.getByRole('button',{name:'新增需求',exact:true})).toBeDisabled();
 }
 mode='empty';
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect(pool.getByText('暂无需求。',{exact:true})).toBeVisible();
 for(const label of ['总需求','已完成','未完成'])await expect(counts.getByRole('button',{name:label+' 0',exact:true})).toBeVisible();
 mode='ok';
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect(pool.getByRole('button',{name:'总需求 7',exact:true})).toBeVisible();
 await expect(pool.getByRole('button',{name:'未完成 5',exact:true})).toBeVisible();
 await pool.getByRole('button',{name:'已完成 2',exact:true}).click();
 const summaryRows=pool.getByRole('list',{name:'需求清单'}).getByRole('listitem');
 await expect(summaryRows).toHaveCount(2);
 const completedRow=summaryRows.filter({has:page.getByRole('button',{name:'Synthetic private requirement 3',exact:true})});
 await expect(completedRow.getByRole('button',{name:'Synthetic private requirement 3',exact:true})).toBeVisible();
 await expect(completedRow.getByText('已完成',{exact:true})).toBeVisible();
 await expect(completedRow.getByRole('link',{name:'打开正式站结果',exact:true})).toHaveAttribute('href',production.resultHref);
 await expect(completedRow.locator('time')).toHaveAttribute('datetime',production.at);
 await pool.getByRole('button',{name:'管理视图',exact:true}).click();
 const range=pool.getByLabel('显示范围',{exact:true});
 const row=(index:number)=>pool.getByRole('button',{name:new RegExp('查看需求 .* Synthetic private requirement '+index+'$')});
 await expect(range).toHaveValue('pending');
 await expect(pool.getByText('5 / 7 项',{exact:true})).toBeVisible();
 for(const index of [0,1,2,4,6])await expect(row(index)).toBeVisible();
 await expect(row(3)).toHaveCount(0);
 await expect(row(5)).toHaveCount(0);
 const workflowFilter=pool.getByRole('combobox',{name:'推进状态',exact:true});
 await range.selectOption('all');
 for(const [state,indices] of [
  ['planned',[0,2]],['in_progress',[1]],['awaiting_review',[6]],['blocked',[4]],['done',[3,5]],
 ] as const){
  await workflowFilter.selectOption(state);
  await expect(pool.getByText(indices.length+' / 7 项',{exact:true})).toBeVisible();
  for(const index of indices)await expect(row(index)).toBeVisible();
 }
 const deliveryFilter=pool.getByRole('combobox',{name:'交付状态',exact:true});
 await workflowFilter.selectOption('awaiting_review');
 await deliveryFilter.selectOption('in_progress');
 await expect(pool.getByText('0 / 7 项',{exact:true})).toBeVisible();
 await deliveryFilter.selectOption('live');
 await expect(row(6)).toBeVisible();
 await workflowFilter.selectOption('all');
 await deliveryFilter.selectOption('all');
 await range.selectOption('completed');
 await expect(pool.getByText('2 / 7 项',{exact:true})).toBeVisible();
 await expect(row(3)).toBeVisible();
 await expect(row(5)).toBeVisible();
 await expect(row(6)).toHaveCount(0);
 await range.selectOption('all');
 await row(6).click();
 const detail=page.getByRole('dialog');
 await expect(detail.getByRole('link',{name:'打开正式站结果'})).toHaveAttribute('href',production.resultHref);
 await expect(detail.getByRole('link',{name:'查看正式站验证记录'})).toHaveAttribute('href',production.verificationHref);
 const savedTime=detail.locator('time[datetime="2026-11-24T16:22:00.000Z"]');
 await expect(savedTime).toBeVisible();
 await expect(savedTime.locator('..')).toContainText('更新时间');
 await detail.getByRole('button',{name:'关闭',exact:true}).click();
 await page.goto(origin+'/personal?page=requirements&requirement='+items[6].id,{waitUntil:'domcontentloaded'});
 await expect(detail.getByRole('heading',{name:items[6].requirement.title,exact:true})).toBeVisible();
 await expect(detail.getByRole('link',{name:'打开正式站结果'})).toHaveAttribute('href',production.resultHref);
 await page.goto(origin+'/personal?empty=1',{waitUntil:'domcontentloaded',timeout:70000});
 emptySources=true;
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect(tasks.getByText('暂无未完待办')).toBeVisible();
 await expect(schedule.getByText('未来 7 天暂无已读取的日程')).toBeVisible();
 await expect(thoughts.getByText('暂无已核对的随手记或思考')).toBeVisible();
 readsDisabled=true;
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect(schedule.getByText('近期日程暂不可用')).toBeVisible();
 await expect(thoughts.getByText('随手记暂不可用')).toBeVisible();
 assert.deepEqual(repo.rows,beforeRows);
 readsDisabled=false;
 const beforeTasks=journalReads.length;
 await page.goto(origin+'/personal?page=tasks',{waitUntil:'domcontentloaded'});
 await expect(page.getByRole('heading',{name:'待办',level:1,exact:true})).toBeVisible();
 await page.evaluate(()=>{
  Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});
  document.dispatchEvent(new Event('visibilitychange'));
  Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('focus'));
 });
 await expect(page.locator('header.lo-header').getByRole('button',{name:'搜索本人记录',exact:true})).toHaveAttribute('aria-haspopup','dialog');
 assert.equal(journalReads.length,beforeTasks,'task-only entry and foreground events must not perform journal reads');
 console.log('RECENT_MEMOS_BROWSER task direct entry and foreground issued zero journal and topic requests');
 await page.goto(origin+'/personal?page=projects',{waitUntil:'domcontentloaded'});
 await expect(page.getByRole('heading',{name:'个人项目',level:1,exact:true})).toBeVisible();
 await expect(page.getByRole('navigation',{name:'切换模块'}).getByRole('button',{name:'兴趣学习',exact:true})).toBeVisible();
 await openRequirementsFromSettings();

 exerciseCreate=true;
 writable=true;
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect(pool.getByRole('group',{name:'需求统计'})).toBeVisible();
 await pool.getByRole('button',{name:'管理视图',exact:true}).click();
 await workflowFilter.selectOption('blocked');
 await pool.getByRole('button',{name:'新增需求',exact:true}).click();
 await detail.getByLabel('需求标题',{exact:true}).fill('Synthetic newly saved requirement');
 await detail.getByLabel('需求描述',{exact:true}).fill('Check the saved record in the same owner requirements pool.');
 await detail.getByRole('button',{name:'保存需求',exact:true}).click();
 await expect(detail.getByRole('heading',{name:'Synthetic newly saved requirement',exact:true})).toBeVisible();
 await detail.getByRole('button',{name:'关闭',exact:true}).click();
 await pool.getByRole('button',{name:'返回需求清单',exact:true}).click();
 await expect(pool.getByRole('button',{name:'总需求 8',exact:true})).toBeVisible();
 await expect(pool.getByRole('list',{name:'需求清单'}).getByRole('button',{name:'Synthetic newly saved requirement',exact:true})).toBeVisible();
 await pool.getByRole('button',{name:'管理视图',exact:true}).click();
 await expect(workflowFilter).toHaveValue('all');
 await expect(pool.getByText('6 / 8 项',{exact:true})).toBeVisible();
 await expect(pool.getByRole('button',{name:/查看需求 .* Synthetic newly saved requirement$/})).toBeVisible();
 await page.reload({waitUntil:'domcontentloaded'});
 await expect(counts.getByRole('button',{name:'总需求 8',exact:true})).toBeVisible();
 const before=reads;
 await page.goto(origin+'/personal',{waitUntil:'domcontentloaded'});
 await expect(thoughts.getByText('暂无已核对的随手记或思考')).toBeVisible();
 await expect(thoughts.getByRole('button',{name:'新增思考',exact:true})).toHaveAttribute('aria-haspopup','dialog');
 await expect(pool).toHaveCount(0);
 await page.goto(origin+'/personal?page=requirements&guest=1',{waitUntil:'domcontentloaded',timeout:70000});
 await expect(pool).toHaveCount(0);
 await expect(page.getByText(/Synthetic (private|newly saved) requirement/)).toHaveCount(0);
 assert.equal(reads,before,'returning to the overview or opening requirements anonymously never reads private requirements');

 repo.rows.delete(topicId);
 exerciseThought=true;
 emptySources=false;
 const addThought=thoughts.getByRole('button',{name:'新增思考',exact:true});
 const thoughtEditor=page.getByRole('dialog',{name:'新增思考',exact:true});
 const titleInput=thoughtEditor.getByLabel('标题',{exact:true});
 const bodyInput=thoughtEditor.getByLabel('正文',{exact:true});
 const tagInput=thoughtEditor.getByRole('combobox',{name:'思考标签',exact:true});
 const saveThought=thoughtEditor.getByRole('button',{name:'保存',exact:true});
 const composerKey='lifeos.personal.composer-drafts.v1:'+JSON.stringify([config.ownerId,config.spaceId]);
 const browserDrafts=()=>page.evaluate(key=>JSON.parse(sessionStorage.getItem(key)??'[]') as {
  id:string;revision:number;fields:{title:string;text:string};
 }[],composerKey);
 for(const width of [1365,390]){
  await page.setViewportSize({width,height:900});
  await page.goto(origin+'/personal',{waitUntil:'domcontentloaded'});
  const journalReadsBeforeOpen=journalReads.length;
  await addThought.focus();
  await page.keyboard.press('Enter');
  await expect(thoughtEditor).toBeVisible({timeout:30000});
  await expect(page).toHaveURL(origin+'/personal');
  await expect(titleInput).toBeFocused();
  const overlay = page.locator('[data-slot="dialog-overlay"]');
  await expect(overlay).toBeVisible();
  await expect.poll(()=>overlay.evaluate(element=>{
   const header=document.querySelector('header.lo-header')!.getBoundingClientRect();
   return document.elementsFromPoint(header.x+header.width/2,header.y+header.height/2).includes(element);
  })).toBe(true);
  assert.ok(journalReads.slice(journalReadsBeforeOpen).every(path=>!path.endsWith('/journal/snapshot')),
   'the homepage editor must not fetch the complete journal');
  await titleInput.fill('Synthetic thought '+width);
  await bodyInput.fill('Synthetic draft from the overview');
  await expect(saveThought).toBeDisabled();
  const tagLink=thoughtEditor.getByRole('link',{name:'打开标签录入'});
  await expect(tagLink).toHaveAttribute('href','/personal/edit?type=topic');
  await expect(tagLink).toHaveAttribute('target','_blank');
  assert.equal(thoughtWrites,0);
  const deniedDiscard:{kind:string;text:string}[]=[];
  page.once('dialog',dialog=>{
   deniedDiscard.push({kind:dialog.type(),text:dialog.message()});
   return dialog.dismiss();
  });
  await bodyInput.press('Escape');
  assert.deepEqual(deniedDiscard,[{kind:'confirm',text:'放弃尚未保存的修改？'}]);
  await expect(thoughtEditor).toBeVisible();
  await expect(titleInput).toHaveValue('Synthetic thought '+width);
  await expect(bodyInput).toHaveValue('Synthetic draft from the overview');
  assert.ok((await browserDrafts()).some(draft=>draft.fields.title==='Synthetic thought '+width&&draft.fields.text==='Synthetic draft from the overview'));
  assert.equal(thoughtWrites,0);
  if(width===1365){
   mode='wrong-space';
   const beforeTopic=topicReads;
   await thoughtEditor.getByRole('button',{name:'重新核对标签'}).click();
   await expect(thoughtEditor).toHaveCount(0);
   await expect(page.getByText('本人空间已变化，请重新核对。',{exact:true})).toBeVisible();
   assert.equal(topicReads,beforeTopic);
   assert.equal(thoughtWrites,0);
   mode='ok';
  }
 }
 const addedTagId=await seed('topic',{title:'思考',text:'',occurredOn:null,personal:{type:'topic'}},'overview-added-thought-tag');
 await thoughtEditor.getByRole('button',{name:'重新核对标签'}).click();
 await expect(tagInput.getByRole('option',{name:'思考 · 版本 1',exact:true})).toHaveCount(1);
 await expect(bodyInput).toHaveValue('Synthetic draft from the overview');
 await tagInput.selectOption({label:'思考 · 版本 1'});
 await saveThought.click();
 await expect(thoughtEditor).toHaveCount(0);
 const saved=[...repo.rows.values()].find(row=>'title'in row.draft&&row.draft.title==='Synthetic thought 390');
 assert.ok(saved);
 assert.equal(thoughtWrites,1);
 assert.ok(repo.rows.has(addedTagId));
 await expect(page).toHaveURL(origin+'/personal');
 await expect(addThought).toBeFocused();
 await expect(thoughts.getByRole('link',{name:'Synthetic thought 390',exact:true})).toHaveAttribute('href','/personal/journal?record='+saved.id);

 await addThought.click();
 await titleInput.fill('Synthetic thought with retained command');
 await bodyInput.fill('Retain this draft through write-access recheck.');
 denyThoughtTopic=true;
 await thoughtEditor.getByRole('button',{name:'重新核对标签'}).click();
 await expect(thoughtEditor).toHaveCount(0);
 assert.equal(await page.locator('textarea').evaluateAll(fields=>
  fields.some(field=>field instanceof HTMLTextAreaElement&&field.value==='Retain this draft through write-access recheck.')),false);
 assert.equal(thoughtWrites,1);
 denyThoughtTopic=false;
 await thoughts.getByRole('button',{name:'重新核对思考编辑权限',exact:true}).click();
 await expect(bodyInput).toHaveValue('Retain this draft through write-access recheck.');
 await thoughtEditor.getByRole('button',{name:'重新核对标签'}).click();
 await tagInput.selectOption({label:'思考 · 版本 1'});

 loseThoughtReply=true;
 await saveThought.click();
 const retry=thoughtEditor.getByRole('button',{name:'继续上次保存（日记）',exact:true});
 await expect(retry).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(retry).toBeVisible();
 await retry.click();
 await expect(thoughtEditor).toHaveCount(0);
 assert.equal(thoughtWrites,3);
 assert.deepEqual(thoughtCommands[2],thoughtCommands[1]);
 assert.equal([...repo.rows.values()].filter(row=>'title'in row.draft&&row.draft.title==='Synthetic thought with retained command').length,1);
 await expect(page).toHaveURL(origin+'/personal');
 await expect(thoughts.getByRole('link',{name:'Synthetic thought with retained command',exact:true})).toBeVisible();

 await addThought.click();
 await expect(thoughtEditor).toBeVisible();
 await bodyInput.fill('只在明确确认后才丢弃的合成草稿');
 const beforeDiscard=await browserDrafts();
 const discarded=beforeDiscard.find(draft=>draft.fields.text==='只在明确确认后才丢弃的合成草稿');
 assert.ok(discarded);
 const acceptedDiscard:{kind:string;text:string}[]=[];
 page.once('dialog',dialog=>{
  acceptedDiscard.push({kind:dialog.type(),text:dialog.message()});
  return dialog.accept();
 });
 await bodyInput.press('Escape');
 assert.deepEqual(acceptedDiscard,[{kind:'confirm',text:'放弃尚未保存的修改？'}]);
 await expect(thoughtEditor).toHaveCount(0);
 await expect(addThought).toBeFocused();
 assert.deepEqual(await browserDrafts(),beforeDiscard.filter(draft=>draft.id!==discarded.id));
 assert.equal(thoughtWrites,3);
 await addThought.click();
 await expect(bodyInput).toHaveValue('');

 await bodyInput.fill('将被较新版本取代的草稿');
 const updated=await page.evaluate(key=>{
  const drafts=JSON.parse(sessionStorage.getItem(key)!) as {id:string;revision:number;fields:{text:string}}[];
  const original=drafts.find(draft=>draft.fields.text==='将被较新版本取代的草稿')!;
  original.revision++;
  original.fields.text='另一方保留的较新草稿';
  sessionStorage.setItem(key,JSON.stringify(drafts));
  return original;
 },composerKey);
 page.once('dialog',dialog=>dialog.accept());
 await bodyInput.press('Escape');
 await expect(thoughtEditor).toHaveCount(0);
 assert.deepEqual((await browserDrafts()).find(draft=>draft.id===updated.id),updated);
 assert.equal(thoughtWrites,3);
 await addThought.click();
 await expect(bodyInput).toHaveValue('');
 const recentMemosRecheck=Promise.withResolvers<void>();
 recentMemosGate=recentMemosRecheck.promise;
 try{
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('正在读取随手记…',{exact:true})).toBeAttached();
  await page.keyboard.press('Escape');
  await expect(thoughtEditor).toHaveCount(0);
 }finally{
  recentMemosGate=undefined;
  recentMemosRecheck.resolve();
 }
 await expect(addThought).toBeFocused();
 assert.equal(thoughtWrites,3);
 writable=false;
 await page.reload({waitUntil:'domcontentloaded'});
 await expect(thoughts.getByRole('link',{name:'Synthetic thought 390',exact:true})).toBeVisible();
 await expect(addThought).toHaveCount(0);
}
