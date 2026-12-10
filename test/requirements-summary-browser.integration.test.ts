import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {on} from 'node:events';
import {cp,mkdir,mkdtemp,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {chromium,expect,type Browser,type BrowserServer} from '@playwright/test';
import {requirements,type Requirement} from '../src/platform/requirements.ts';
import {requirementBinding,type RequirementItem,type RequirementsSnapshot} from '../src/requirements-candidate/service.ts';
import {cleanupAuthThemeFixture,trackAuthThemeProcess,type FixtureProcess} from './helpers/auth-theme-fixture-lifecycle.ts';

const baseline=requirements();
const sha='a'.repeat(40),commit='https://github.com/Nirvana-Chow/lifeos-app/commit/'+sha;
const publishedEvidence:Requirement['evidence']=[
 {scope:'delivery-merged',ref:commit,at:'2026-11-25T02:00:00Z'},
 {scope:'delivery-production-verified',ref:commit,at:'2026-11-25T14:00:00Z',resultHref:'https://lifeos.nirvanachow.com/personal?page=projects',
  verificationHref:`https://github.com/Nirvana-Chow/lifeos-app/blob/${sha}/docs/verification/fixture.md`},
];
const states=['done','planned','done','blocked','awaiting_review',null] as const;
const titles=['开发完成待上线','待开发','已上线待验收','上线且已验收','待工程审查','未标记'];
const privateRequirementId='2be44e10-2511-4bc2-8a50-54e540dde112';
const savedUpdateAt='2026-11-25T17:00:00.000Z', afterSaveAt='2026-11-26T00:05:00.000Z';
const items:RequirementItem[]=states.map((state,index)=>{
 const requirement:Requirement={...baseline.requirements[index],...(index===4?{id:privateRequirementId}:{}),title:'合成需求 '+titles[index],
  status:[2,3,5].includes(index)?'accepted':'not_started',blockedBy:index===3?['等待合成上游']:[],
  acceptance:[2,3,5].includes(index)?{by:'user',baselineVersion:baseline.baselineVersion,
   ref:index===2?'synthetic-future-acceptance':'synthetic-owner-acceptance',
   at:index===2?'2026-11-26T01:00:01Z':index===3?'2026-11-26T00:00:00Z':undefined}:undefined,
  evidence:index===2||index===3?publishedEvidence:index===5?publishedEvidence.map(evidence=>({...evidence,at:'2026-11-26T02:00:00Z'})):[]};
 return {id:requirement.id,requirement,sourceId:state?'10000000-0000-4000-8000-'+String(index+1).padStart(12,'0'):null,revision:state?1:0,baselineConflict:false,baselineBinding:index===4?null:requirementBinding(baseline,requirement.id),
  ...(index===4?{updatedAt:savedUpdateAt}:{}),
  fields:{title:requirement.title,body:index===4?'【开发跟进 2026-11-25T16:00:00Z】\n私有跟进正文哨兵':'合成说明',phaseId:requirement.roadmap!.phaseId,priority:requirement.roadmap!.priority,plannedStartOn:null,plannedEndOn:null,
   ...(state?{workflow:{state,purpose:'合成用途',nextStep:'合成下一步'}}:{})}};
});
// Expand the existing synthetic evidence to the requested 58-row shape.
for(let index=0;index<52;index++){
 const id='20000000-0000-4000-8000-'+String(index+1).padStart(12,'0');
 const title='合成补充需求 '+(index+1);
 const done=index<3;
 items.push({...items[5],id,sourceId:id,revision:1,baselineBinding:null,
  requirement:{...items[5].requirement,id,title,status:'not_started',acceptance:undefined,evidence:[]},
  fields:{...items[5].fields,title,...(done?{workflow:{state:'done',purpose:'',nextStep:''}}:{})}});
}
const conflictBase=baseline.requirements[6], conflictBinding=requirementBinding(baseline,conflictBase.id);
items[9]={...items[9],id:conflictBase.id,baselineBinding:{...conflictBinding,itemVersion:conflictBinding.itemVersion+1},
 baselineConflict:true,requirement:{...items[9].requirement,id:conflictBase.id},
 fields:{...items[9].fields,workflow:{state:'done',purpose:'过期推进内容',nextStep:'过期待办哨兵'}}};

const snapshot:RequirementsSnapshot={scope:'full-current-requirements-snapshot',total:items.length,truncated:false,observedAt:'2026-11-26T00:00:00Z',baseline,items};

test('OPT-IN native requirements route shows complete owner counts, filters and existing detail', {
 skip:process.env.RUN_REQUIREMENTS_SUMMARY_BROWSER_TESTS!=='1'&&'Requires isolated Next and Chromium',timeout:150_000,
},async t=>{
 const source=resolve(import.meta.dirname,'..'),root=await mkdtemp(join(tmpdir(),'lifeos-auth-theme-requirements-summary-'));
 let server:FixtureProcess|undefined,browserProcess:FixtureProcess|undefined,browser:Browser|undefined,browserServer:BrowserServer|undefined;
 t.after(()=>cleanupAuthThemeFixture({root,server,browserProcess,browser,browserServer}));
 await mkdir(join(root,'app/personal'),{recursive:true});
 await Promise.all([
  ...['layout.tsx','globals.css','theme.css','personal/page.tsx'].map(file=>cp(join(source,'app',file),join(root,'app',file))),
  cp(join(source,'postcss.config.mjs'),join(root,'postcss.config.mjs')),
  cp(join(source,'src'),join(root,'src'),{recursive:true}),
  symlink(join(source,'node_modules'),join(root,'node_modules')),
  symlink(join(source,'components'),join(root,'components')),
 ]);
 await writeFile(join(root,'next.config.mjs'),'export default {devIndicators:false};\n');
 await writeFile(join(root,'src/platform/runtime.ts'),'export const readPlatformPagePrincipal=async()=>({id:"synthetic-owner"});export const readPlatformPasswordCapability=async()=>false;\n');
 const child=spawn(process.execPath,[join(source,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','0'],{
  cwd:root,detached:true,env:{PATH:process.env.PATH,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe'],
 });
 server=trackAuthThemeProcess(child,true);
 let origin='',output='';
 for await(const [chunk] of on(child.stdout,'data',{signal:AbortSignal.timeout(30000)})){
  output=(output+String(chunk)).slice(-4000);
  const match=output.match(/Local:\s+(http:\/\/127\.0\.0\.1:\d+)/)?.[1];
  if(match&&/Ready in\b/.test(output)){origin=match;break;}
 }
 assert.ok(origin);
 browserServer=await chromium.launchServer({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH});
 browserProcess=trackAuthThemeProcess(browserServer.process());
 browser=await chromium.connect(browserServer.wsEndpoint());
 for(const width of [1365,390]){
  const page=await browser.newPage({viewport:{width,height:844},colorScheme:width===390?'dark':'light'});
  const errors:string[]=[],writes:string[]=[],outside:string[]=[],details:string[]=[];
  let snapshotReads=0, writable=true, requirementsEnabled=true, ownerId='synthetic-owner', spaceId='synthetic-space';
  let switchAccountOnObservation=false, awaitingObservation=false, statusUnavailable=false;
  let fallback:'latest'|'missing'|null=null;
  let singleObservation:RequirementItem|null=null, delayedDetail:RequirementItem|null=null;
  let holdSnapshot:ReturnType<typeof Promise.withResolvers<void>>|null=null, holdDetail:ReturnType<typeof Promise.withResolvers<void>>|null=null;
  let currentItems=items, snapshotObservedAt=snapshot.observedAt;
  page.on('pageerror',error=>errors.push(error.message));
  let mode:'full'|'empty'|'error'|'partial'|'denied'='full';
  const activityReads:string[]=[];
  await page.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url()),path=url.pathname;
   if(url.origin!==origin){outside.push(url.origin);return route.abort();}
   if(!path.startsWith('/api/'))return route.continue();
   if(path.includes('/requirement-events'))activityReads.push(path);
   if(req.method()==='PATCH'){
    writes.push(path);
    const previous=currentItems.find(item=>path.endsWith('/requirements/'+item.id));
    assert.ok(previous);
    const command=req.postDataJSON();
    assert.equal(command.expectedRevision,previous.revision);
    assert.deepEqual(command.baselineBinding,previous.baselineBinding);
    assert.equal(command.spaceId,'synthetic-space');
    const project=(title:string,revision:number)=>({...previous,sourceId:previous.sourceId??'c4940508-10f1-4ee7-a5e1-6501b9be7411',revision,updatedAt:afterSaveAt,
     fields:{...command.fields,title},requirement:{...previous.requirement,title}});
    const receipt=project(command.fields.title,previous.revision+1);
    const observed=project('合成需求 独立读回',receipt.revision+1);
    singleObservation=fallback?{...observed,baselineConflict:true}:observed;
    const latest={...observed,fields:{...observed.fields,title:'合成需求 全量最新'},
     requirement:{...observed.requirement,title:'合成需求 全量最新'}};
    currentItems=fallback==='missing'?currentItems.filter(item=>item.id!==previous.id):
     currentItems.map(item=>item.id===previous.id?fallback?latest:observed:item);
    awaitingObservation=true;
    return route.fulfill({json:{entry:receipt,duplicate:false}});
   }
   if(req.method()!=='GET'){writes.push(path);return route.fulfill({status:405});}
   if(path.endsWith('/availability'))return route.fulfill({json:{configured:true,loginAllowed:true,transport:'ssh-loopback',origin}});
   if(path.endsWith('/status')&&statusUnavailable)return route.fulfill({status:503,json:{}});
   if(path.endsWith('/status'))return route.fulfill({json:{scope:'personal-manual-candidate',ownerId,spaceId,storageVerified:true,writable,requirementsEnabled,allowedTypes:['todo']}});
   if(path.endsWith('/todo/workspace-snapshot'))return route.fulfill({json:{scope:'task-workspace-current-snapshot',access:{scope:'personal-manual-candidate',ownerId,spaceId,storageVerified:true,writable,allowedTypes:['todo']},truncated:false,total:0,items:[],observedAt:snapshot.observedAt,today:url.searchParams.get('today')}});
   if(path.endsWith('/requirements/snapshot')){
    snapshotReads++;
    const snapshotItems=currentItems;
    if(holdSnapshot)await holdSnapshot.promise;
    if(mode==='error')return route.fulfill({status:503,json:{}});
    if(mode==='denied')return route.fulfill({status:403,json:{error:{code:'OWNER_ONLY'}}});
    return route.fulfill({json:mode==='empty'?{...snapshot,total:0,items:[]}:mode==='partial'?{...snapshot,truncated:true}:{...snapshot,observedAt:snapshotObservedAt,total:snapshotItems.length,items:snapshotItems}});
   }
   if(awaitingObservation&&singleObservation&&path.endsWith('/requirements/'+singleObservation.id)){
    awaitingObservation=false;
    if(switchAccountOnObservation)ownerId='foreign-owner';
    details.push(singleObservation.id);
    return route.fulfill({json:{entry:singleObservation}});
   }
   const entry=currentItems.find(item=>path.endsWith('/requirements/'+item.id));
   if(entry){
    details.push(entry.id);
    const responseEntry=delayedDetail?.id===entry.id?delayedDetail:entry;
    if(responseEntry===delayedDetail&&holdDetail)await holdDetail.promise;
    return route.fulfill({json:{entry:responseEntry}});
   }
   return route.fulfill({status:404,json:{}});
  });
  await page.goto(origin+'/personal?page=requirements',{waitUntil:'networkidle',timeout:60000});
  const pool=page.getByRole('region',{name:'需求池',exact:true});
  const counts=pool.getByRole('group',{name:'需求统计'});
  const all=counts.getByRole('button',{name:'总需求 58',exact:true});
  await expect(all).toBeVisible({timeout:15000});
  await expect(all).toHaveAttribute('aria-pressed','true');
  const list=pool.getByRole('list',{name:'需求清单'});
  await expect(list.getByRole('listitem')).toHaveCount(58);
  const releaseRow=list.getByRole('listitem').filter({hasText:'合成需求 已上线待验收'});
  const releaseLink=releaseRow.getByRole('link',{name:'打开正式站结果'});
  await expect(releaseLink).toBeVisible();
  await page.getByRole('button',{name:'返回总览',exact:true}).click();
  await expect(pool).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  const template=items.at(-1)!;
  const reopenedItems=items.map((item,index)=>index===2?{...item,requirement:{...item.requirement,
   evidence:publishedEvidence.map(evidence=>({...evidence,at:'2026-11-26T02:00:00Z'})),
  }}:item);
  currentItems=[...reopenedItems,...Array.from({length:442},(_,index)=>{
   const id='30000000-0000-4000-8000-'+String(index+1).padStart(12,'0');
   const title='合成大列表需求 '+(index+1);
   return {...template,id,sourceId:id,fields:{...template.fields,title},
    requirement:{...template.requirement,id,title}};
  })];
  const readsBeforeReturn=snapshotReads;
  const returnSnapshot=Promise.withResolvers<void>();
  holdSnapshot=returnSnapshot;
  try{
   await page.getByRole('button',{name:'后退',exact:true}).click();
   await expect.poll(()=>snapshotReads).toBe(readsBeforeReturn+1);
   await expect(counts).toHaveCount(0);
   await expect(list).toHaveCount(0);
   // A return can bring both a route mount and window focus while the first read is pending.
   await page.evaluate(async()=>{
    for(let event=0;event<2;event++){
     window.dispatchEvent(new Event('focus'));
     await new Promise(resolve=>setTimeout(resolve,100));
    }
   });
  }finally{
   holdSnapshot=null;
   returnSnapshot.resolve();
  }
  await expect(counts.getByRole('button',{name:'总需求 500',exact:true})).toBeVisible();
  await expect(list.getByRole('listitem')).toHaveCount(500);
  await expect(releaseRow).toBeVisible();
  await expect(releaseLink).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  console.log('REQUIREMENTS_POOL_RETURN width='+width+' rows=500 snapshots='+(snapshotReads-readsBeforeReturn));
  assert.equal(snapshotReads-readsBeforeReturn,1,'navigation and overlapping focus share one requirements snapshot');
  currentItems=items;
  const readsBeforeManual=snapshotReads;
  await pool.getByRole('button',{name:'管理视图',exact:true}).click();
  await pool.getByRole('button',{name:'刷新需求',exact:true}).click();
  await expect(pool.getByText('53 / 58 项',{exact:true})).toBeVisible();
  assert.equal(snapshotReads,readsBeforeManual+1,'manual refresh issues a fresh snapshot');
  await pool.getByRole('button',{name:'返回需求清单',exact:true}).click();
  await expect(all).toBeVisible();
  const row=(title:string)=>list.getByRole('listitem').filter({has:page.getByRole('button',{name:'合成需求 '+title,exact:true})});
  await expect(row('开发完成待上线').getByText(items[0].id,{exact:true})).toBeVisible();
  await expect(row('待工程审查').getByText(privateRequirementId,{exact:true})).toBeVisible();
  await expect(row('开发完成待上线').getByRole('button')).toHaveAccessibleDescription(items[0].id);
  await expect(row('待工程审查').getByRole('button')).toHaveAccessibleDescription(privateRequirementId);
  await expect(row('开发完成待上线')).toContainText('已完成');
  await expect(row('开发完成待上线')).not.toContainText('下一步：');
  await expect(row('待开发')).toContainText('暂无可核实的跟进');
  await expect(row('待开发')).toContainText('下一步：合成下一步');
  await expect(row('上线且已验收')).toContainText('阻塞：等待合成上游');
  await expect(row('上线且已验收')).not.toContainText('下一步：');
  await expect(row('已上线待验收')).toContainText('已完成');
  await expect(row('已上线待验收').locator('time')).toHaveAttribute('datetime','2026-11-25T14:00:00Z');
  await expect(row('已上线待验收').getByRole('link',{name:'打开正式站结果'})).toHaveAttribute('href','https://lifeos.nirvanachow.com/personal?page=projects');
  await expect(row('待工程审查')).toContainText('已记录跟进');
  await expect(row('待工程审查').locator('time[datetime="2026-11-25T16:00:00Z"]')).toBeVisible();
  const savedTime=row('待工程审查').locator(`time[datetime="${savedUpdateAt}"]`);
  await expect(savedTime).toBeVisible();
  await expect(savedTime.locator('..')).toContainText('更新时间');
  await expect(savedTime).toContainText('01:00');
  await expect(row('待开发')).not.toContainText('更新时间');
  await expect(row('未标记')).not.toContainText('更新时间');
  await expect(row('未标记')).toContainText('推进未记录');
  await expect(row('未标记').getByRole('link',{name:'打开正式站结果'})).toHaveCount(0);
  await expect(row('未标记').getByRole('link',{name:'查看合并结果'})).toHaveCount(0);
  await expect(list).not.toContainText('私有跟进正文哨兵');
  assert.equal(details.length,0,'rows already have their evidence in the pool snapshot');
  currentItems=items.map((item,index)=>index===0||index===4?{...item,fields:{...item.fields,
   workflow:{...item.fields.workflow!,state:index===0?'in_progress':'blocked',nextStep:'刷新后已保存下一步'}}}:item);
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(row('开发完成待上线')).toContainText('登记为开发中');
  await expect(row('开发完成待上线')).toContainText('下一步：刷新后已保存下一步');
  await expect(row('待工程审查')).toContainText('有阻塞');
  currentItems=items;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(row('开发完成待上线')).toContainText('已完成');

  await expect(pool.getByRole('group',{name:'需求视图'})).toHaveCount(0);
  await expect(pool.getByLabel('阶段',{exact:true})).toHaveCount(0);
  await expect(pool.getByRole('button',{name:'刷新需求',exact:true})).toHaveCount(0);
  await expect(pool.getByRole('button',{name:'新增需求',exact:true})).toHaveCount(0);
  await expect(pool.getByRole('button',{name:'管理视图',exact:true})).toHaveCount(1);
  await counts.getByRole('button',{name:'已完成 5',exact:true}).click();
  await expect(list.getByRole('listitem')).toHaveCount(5);
  await expect(row('上线且已验收')).toHaveCount(0);
  const completedAction=list.getByRole('button',{name:'合成需求 已上线待验收',exact:true});
  await completedAction.press('Enter');
  const detail=page.getByRole('dialog');
  await expect(detail.getByText(items[2].id,{exact:true})).toBeVisible();
  await expect(detail.getByRole('textbox',{name:'需求标题',exact:true})).toHaveValue('合成需求 已上线待验收');
  await expect(detail.getByRole('button',{name:'保存需求',exact:true})).toBeEnabled();
  assert.ok(details.includes(items[2].id));
  await page.keyboard.press('Escape');
  await expect(detail).toHaveCount(0);
  await expect(completedAction).toBeFocused();
  await counts.getByRole('button',{name:'未完成 53',exact:true}).click();
  await expect(list.getByRole('listitem')).toHaveCount(53);
  await expect(row('上线且已验收')).toContainText('有阻塞');
  await expect(row('未标记')).toContainText('推进未记录');
  const conflicted=pool.getByRole('button',{name:'合成补充需求 4',exact:true});
  await expect(conflicted.locator('..')).toContainText('推进未记录');
  await expect(conflicted.locator('..')).not.toContainText('过期待办哨兵');
  await expect(row('开发完成待上线')).toHaveCount(0);
  await pool.getByRole('button',{name:'管理视图',exact:true}).click();
  await pool.getByLabel('显示范围',{exact:true}).selectOption('completed');
  await expect(pool.getByText('5 / 58 项',{exact:true})).toBeVisible();
  await expect(pool.getByRole('button',{name:/查看需求 .* 合成需求 开发完成待上线/})).toHaveCount(1);
  await expect(pool.getByRole('button',{name:/查看需求 .* 合成补充需求 4$/})).toHaveCount(0);
  await pool.getByLabel('推进状态',{exact:true}).selectOption('done');
  await expect(pool.getByText('5 / 58 项',{exact:true})).toBeVisible();
  const range=pool.getByLabel('显示范围',{exact:true});
  await range.selectOption('all');
  requirementsEnabled=false;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(pool.getByText('当前仅可查看公开需求。',{exact:true})).toBeVisible();
  await expect(pool.getByLabel('推进状态',{exact:true})).toHaveCount(0);
  await expect(counts).toHaveCount(0);
  await expect(pool.getByText(baseline.requirements.length+' / '+baseline.requirements.length+' 项',{exact:true})).toBeVisible();
  await expect(pool.getByRole('button',{name:/查看需求 .* 合成补充需求/})).toHaveCount(0);
  requirementsEnabled=true;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(pool.getByLabel('推进状态',{exact:true})).toHaveValue('done');
  await pool.getByLabel('推进状态',{exact:true}).selectOption('all');
  await pool.getByRole('button',{name:'返回需求清单',exact:true}).click();
  await row('未标记').getByRole('button',{name:'合成需求 未标记',exact:true}).click();
  await expect(detail.getByRole('textbox',{name:'需求标题'})).toHaveValue('合成需求 未标记');
  await expect(detail.getByRole('link',{name:'打开正式站结果'})).toHaveCount(0);
  await expect(detail.getByRole('link',{name:'查看正式站验证记录'})).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(detail).toHaveCount(0);
  const readsBeforePatch=snapshotReads;
  await list.getByRole('button',{name:'合成需求 待开发',exact:true}).click();
  await expect(detail.getByRole('textbox',{name:'需求标题',exact:true})).toHaveValue('合成需求 待开发');
  await detail.getByLabel('推进状态',{exact:true}).selectOption('done');
  await detail.getByLabel('需求标题',{exact:true}).fill('合成需求 PATCH 回执');
  await detail.getByRole('button',{name:'保存需求',exact:true}).click();
  await expect(detail.getByRole('heading',{name:'合成需求 独立读回',exact:true})).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(detail).toHaveCount(0);
  await expect(counts.getByRole('button',{name:'未完成 52',exact:true})).toBeVisible();
  await expect(counts.getByRole('button',{name:'已完成 6',exact:true})).toBeVisible();
  await expect(list.getByRole('button',{name:'合成需求 独立读回',exact:true})).toHaveCount(0);
  await counts.getByRole('button',{name:'已完成 6',exact:true}).click();
  await expect(list.getByRole('button',{name:'合成需求 独立读回',exact:true})).toBeVisible();
  await expect(row('独立读回').locator(`time[datetime="${afterSaveAt}"]`)).toBeVisible();
  await all.click();
  await expect(list.getByRole('button',{name:'合成需求 PATCH 回执',exact:true})).toHaveCount(0);
  assert.equal(snapshotReads,readsBeforePatch,'verified PATCH should use the observed row without another snapshot read');
  const title=detail.getByRole('textbox',{name:'需求标题',exact:true});
  const saveButton=detail.getByRole('button',{name:'保存需求',exact:true});
  await list.getByRole('button',{name:'合成需求 独立读回',exact:true}).click();
  await expect(title).toHaveValue('合成需求 独立读回');
  const newFollowUp='2026-11-26T00:30:00Z';
  snapshotObservedAt='2026-11-26T01:00:00Z';
  await detail.getByLabel('需求描述',{exact:true}).fill(`【开发跟进 ${newFollowUp}】\n新保存的合成跟进`);
  await saveButton.click();
  await expect.poll(()=>snapshotReads).toBe(readsBeforePatch+1);
  await expect(saveButton).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(detail).toHaveCount(0);
  await expect(row('独立读回').locator(`time[datetime="${newFollowUp}"]`)).toBeVisible();
  assert.equal(snapshotReads,readsBeforePatch+1,'new follow-up needs the newer server snapshot watermark');
  await expect(pool.getByText('执行活动未核实',{exact:true})).toHaveCount(1);
  await expect(list.getByText('执行活动未核实',{exact:true})).toHaveCount(0);

  const readsBeforeFallback=snapshotReads;
  await list.getByRole('button',{name:'合成需求 独立读回',exact:true}).click();
  await expect(title).toHaveValue('合成需求 独立读回');
  const olderRow=currentItems.find(item=>item.id===items[1].id)!;
  fallback='latest';
  await title.fill('合成需求 回退保存');
  await saveButton.click();
  await expect(page.locator('[data-requirements-page] button').filter({hasText:'合成需求 全量最新'})).toBeAttached();
  await expect(detail.getByRole('heading',{name:'合成需求 全量最新',exact:true})).toBeVisible();
  await expect(title).toHaveValue('合成需求 全量最新');
  assert.equal(snapshotReads,readsBeforeFallback+1);
  await page.keyboard.press('Escape');
  await expect(detail).toHaveCount(0);

  delayedDetail=olderRow;
  holdDetail=Promise.withResolvers<void>();
  try{
   await list.getByRole('button',{name:'合成需求 全量最新',exact:true}).click();
   await expect(detail.getByText('正在读取当前需求…',{exact:true})).toBeVisible();
  }finally{
   holdDetail.resolve();
   holdDetail=null;
   delayedDetail=null;
  }
  await expect(title).toHaveValue('合成需求 全量最新');

  // A delayed refresh for the saved item must not replace a different detail.
  holdSnapshot=Promise.withResolvers<void>();
  try{
   await title.fill('合成需求 延迟回退');
   await saveButton.click();
   await expect.poll(()=>snapshotReads).toBe(readsBeforeFallback+2);
   const dismiss=async(dialog:import('@playwright/test').Dialog)=>{await dialog.accept();};
   page.on('dialog',dismiss);
   await page.keyboard.press('Escape');
   await expect(detail).toHaveCount(0);
   page.off('dialog',dismiss);
   await list.getByRole('button',{name:'合成需求 已上线待验收',exact:true}).click();
   await expect(title).toHaveValue('合成需求 已上线待验收');
  }finally{
   holdSnapshot.resolve();
   holdSnapshot=null;
  }
  await expect(saveButton).toBeEnabled();
  await expect(title).toHaveValue('合成需求 已上线待验收');

  fallback='missing';
  await title.fill('合成需求 已失效');
  await saveButton.click();
  await expect(detail).toHaveCount(0);
  await expect(counts.getByRole('button',{name:'总需求 57',exact:true})).toBeVisible();
  currentItems=[...currentItems,items[2]];
  fallback=null;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(all).toBeVisible();

  await all.click();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.equal(await list.evaluate(element=>element.scrollWidth<=element.clientWidth),true);
  if(process.env.LIFEOS_REQUIREMENTS_EVIDENCE)await page.screenshot({path:join(process.env.LIFEOS_REQUIREMENTS_EVIDENCE,'requirements-'+width+'.png'),animations:'disabled'});
  await row('已上线待验收').getByRole('button').click();
  await expect(title).toHaveValue('合成需求 已上线待验收');
  await detail.getByText('验收与工程依据',{exact:true}).click();
  const assertFutureAcceptanceHidden=async()=>{
   await expect(detail.getByText('待本人验收',{exact:true})).toBeVisible();
   await expect(detail.getByText('已验收',{exact:true})).toHaveCount(0);
   await expect(detail.getByText('synthetic-future-acceptance',{exact:true})).toHaveCount(0);
  };
  await assertFutureAcceptanceHidden();
  for(const next of ['partial','error'] as const){
   mode=next;
   await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
   await expect(page.locator('[data-requirements-page]').getByText('需求读取暂不可用，当前内容尚未刷新。',{exact:true})).toBeVisible();
   await expect(page.locator('[aria-label="需求统计"], [aria-label="需求清单"]')).toHaveCount(0);
   await expect(title).toHaveValue('合成需求 已上线待验收');
   await assertFutureAcceptanceHidden();
   await expect(detail.getByRole('link',{name:'打开正式站结果'})).toBeVisible();
   mode='full';
   const readsBeforeRestore=snapshotReads;
   await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
   await expect.poll(()=>snapshotReads).toBe(readsBeforeRestore+1);
   await expect(page.locator('[aria-label="需求统计"]')).toBeAttached();
   await assertFutureAcceptanceHidden();
  }
  snapshotObservedAt='2026-11-26T01:00:01Z';
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(detail.getByText('已验收',{exact:true})).toBeVisible();
  await expect(detail.getByText('synthetic-future-acceptance',{exact:true})).toBeVisible();

  // Without a fresh identity check, even previously visible evidence is withheld.
  statusUnavailable=true;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(page.locator('[data-requirements-page]').getByText('需求读取暂不可用，当前内容尚未刷新。',{exact:true})).toBeVisible();
  await assertFutureAcceptanceHidden();
  await expect(detail.getByRole('link',{name:'打开正式站结果'})).toHaveCount(0);
  statusUnavailable=false;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(detail.getByText('synthetic-future-acceptance',{exact:true})).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(detail).toHaveCount(0);
  await expect(counts.getByRole('button',{name:'已完成 6',exact:true})).toBeVisible();
  writable=false;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(pool.getByText('当前仅可查看需求。',{exact:true})).toBeVisible();
  await list.getByRole('button',{name:'合成需求 全量最新',exact:true}).click();
  await expect(detail.getByRole('button',{name:'保存需求',exact:true})).toBeDisabled();
  await page.keyboard.press('Escape');
  await pool.getByRole('button',{name:'管理视图',exact:true}).click();
  await expect(pool.getByRole('button',{name:'新增需求',exact:true})).toBeDisabled();
  await pool.getByRole('button',{name:'返回需求清单',exact:true}).click();
  await row('已上线待验收').getByRole('button').click();
  await expect(detail.getByText('已验收',{exact:true})).toBeVisible();
  mode='denied';
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(pool.getByText('当前账号不能读取本人需求，请恢复本人登录。',{exact:true})).toBeVisible();
  await expect(detail).toHaveCount(0);
  await expect(counts).toHaveCount(0);
  await expect(list).toHaveCount(0);
  mode='empty';
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  for(const label of ['总需求','已完成','未完成'])await expect(counts.getByRole('button',{name:label+' 0',exact:true})).toBeVisible();
  await expect(pool.getByText('暂无需求。',{exact:true})).toBeVisible();
  assert.deepEqual(errors,[]);
  mode='full';
  writable=true;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(all).toBeVisible();
  await list.getByRole('button',{name:'合成需求 开发完成待上线',exact:true}).click();
  await expect(detail.getByRole('textbox',{name:'需求标题',exact:true})).toHaveValue('合成需求 开发完成待上线');
  const readsBeforeAccountSwitch=snapshotReads;
  switchAccountOnObservation=true;
  await detail.getByLabel('需求标题',{exact:true}).fill('合成需求 切换前保存');
  await detail.getByRole('button',{name:'保存需求',exact:true}).click();
  await expect(counts).toHaveCount(0);
  await expect(list).toHaveCount(0);
  await expect(detail).toHaveCount(0);
  assert.equal(snapshotReads,readsBeforeAccountSwitch,'account change clears the existing snapshot before requesting any new rows');
  ownerId='synthetic-owner';
  await page.reload({waitUntil:'networkidle'});
  await expect(all).toBeVisible();
  await row('全量最新').getByRole('button').click();
  await expect(title).toHaveValue('合成需求 全量最新');
  const readsBeforeSpaceSwitch=snapshotReads;
  spaceId='another-synthetic-space';
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(counts).toHaveCount(0);
  await expect(list).toHaveCount(0);
  await expect(detail).toHaveCount(0);
  assert.equal(snapshotReads,readsBeforeSpaceSwitch,'same-owner space change clears all rows before reading a new snapshot');
  assert.deepEqual(writes,[items[1].id,items[1].id,items[1].id,items[1].id,items[2].id,items[0].id].map(id=>'/api/platform/personal/requirements/'+id));
  assert.deepEqual(outside,[]);
  assert.deepEqual(activityReads,[]);
  console.log('REQUIREMENTS_ROW_PROGRESS_BROWSER_PASS width='+width+' counts=58/5/53 details=on-demand partial=bounded failed=bounded identity-unverified=withheld equality=accepted no-worker-reads=true');
  await page.close();
 }
});
