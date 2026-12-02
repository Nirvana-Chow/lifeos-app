import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp,mkdir,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {chromium,expect} from '@playwright/test';
import {createPlatformHandler} from '../src/platform/http.ts';
import type {StoredEntry} from '../src/platform/contracts.ts';
import type {RecordWindowResponse} from '../src/platform/window-contracts.ts';
import {MemoryPort} from './helpers/platform.ts';

const checkout=resolve(import.meta.dirname,'..');
const owner={id:'synthetic-timeline-owner',email:'timeline@example.invalid'};
const createdAt='1991-09-13T08:00:00.000Z';
const early='1991-09-14T16:30:00.000Z',late='1991-09-14T17:30:00.000Z';
const id=(n:number)=>`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
function entry(n:number,title:string,revision:number,updatedAt:string,dueOn:string|null,options:{status?:'open'|'cancelled';recordedAt?:string}={}):StoredEntry {
  const recordedAt=options.recordedAt??createdAt;
  const draft={title,notes:`Synthetic text for ${title}`,status:options.status??'open',dueOn};
  return {id:id(n),ownerId:owner.id,kind:'todo',draft,revision,createdAt:recordedAt,updatedAt,syncState:'draft',externalStatus:null,
    source:{id:id(n+1000),system:'website',externalId:id(n),version:1,asOf:recordedAt,
      original:{...draft,status:'open',title:'Synthetic first input',notes:'Synthetic initial text'}}};
}

test('actual synthetic review route labels cancellations and timeline dates, keeps source and paging', {
  skip:process.env.RUN_RECORD_WINDOW_BROWSER_TESTS!=='1'&&'Requires isolated Next and Chromium',timeout:180000,
},async t=>{
  const root=await mkdtemp(join(tmpdir(),'lifeos-timeline-offset-'));
  t.diagnostic(`Synthetic timeline workspace: ${root}`);
  let child:ReturnType<typeof spawn>|undefined;
  let stopped:Promise<unknown>|undefined;
  let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
  t.after(async()=>{
    try { await browser?.close(); }
    finally {
      try { if(child&&stopped){child.kill('SIGTERM');await stopped;} }
      finally { await rm(root,{recursive:true,force:true}); }
    }
  });
  await mkdir(join(root,'app/review/admin/[...section]'),{recursive:true});
  const appFiles=['layout.tsx','theme.css','globals.css','review/admin/layout.tsx','review/admin/[...section]/page.tsx'];
  await Promise.all([
    ...appFiles.map(path=>cp(join(checkout,'app',path),join(root,'app',path))),
    cp(join(checkout,'src'),join(root,'src'),{recursive:true}),
    cp(join(checkout,'postcss.config.mjs'),join(root,'postcss.config.mjs')),
    symlink(join(checkout,'node_modules'),join(root,'node_modules')),
    symlink(join(checkout,'components'),join(root,'components')),
  ]);
  await writeFile(join(root,'src/platform/runtime.ts'),`export const readPlatformPagePrincipal=async(headers:Headers)=>headers.get('cookie')?.includes('timeline-fixture=owner')?{userId:'${owner.id}'}:null;`);
  const server=child=spawn(process.execPath,[join(checkout,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','0'],{
    cwd:root,env:{PATH:process.env.PATH,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe'],
  });
  stopped=once(server,'exit');
  t.diagnostic(`Synthetic Next PID: ${server.pid}`);
  let output='';server.stderr.on('data',chunk=>{output=(output+String(chunk)).slice(-9000);});
  const origin=await new Promise<string>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error(`Fixture startup timeout ${output}`)),30000);
    server.once('exit',()=>{clearTimeout(timer);reject(Error(output));});
    server.stdout.on('data',chunk=>{const url=String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];if(url){clearTimeout(timer);resolve(url);}});
  });
  t.diagnostic(`Synthetic Next origin: ${origin}`);
  const db=new MemoryPort();
  const current=entry(1,'Synthetic latest content',4,'1991-09-16T02:00:00.000Z','1991-09-15',{status:'cancelled'});
  db.rows.set(current.id,current);
  db.historyRows.push(entry(1,'Synthetic earlier correction',2,early,'1991-09-15'),entry(1,'Synthetic later correction',3,late,'1991-09-15',{status:'cancelled'}));
  for(let i=2;i<=50;i++){
    const pad=entry(i,`Synthetic filler ${i}`,2,'1991-09-14T17:00:00.000Z',null);
    db.rows.set(pad.id,pad);db.historyRows.push(pad);
  }
  const before='2026-12-31T15:59:59.000Z',midnight='2026-12-31T16:00:00.000Z';
  const priorYear=entry(51,'Synthetic before Beijing midnight',1,before,'2026-12-31',{recordedAt:before});
  const legacy=entry(52,'Synthetic legacy without deadline',1,midnight,null,{recordedAt:midnight});
  Reflect.deleteProperty(legacy.draft,'dueOn');
  Reflect.deleteProperty(legacy.source.original as object,'dueOn');
  const foreign={...entry(53,'Synthetic foreign source',1,midnight,null,{recordedAt:midnight}),ownerId:'synthetic-foreign-owner'};
  for(const row of [priorYear,legacy,foreign])db.rows.set(row.id,row);
  const snapshot=structuredClone([...db.rows.values()]);
  const handler=createPlatformHandler({repository:db,owner,sessions:{read:async headers=>{
    const session=headers.get('x-synthetic-timeline-session');
    return session==='signed-out'?null:{userId:session==='foreign'?foreign.ownerId:owner.id,email:owner.email};
  }},baseURL:origin,storageVerified:true});
  const sourcePath=(record:StoredEntry)=>'/api/platform/search/source/todo/'+record.id;
  async function readSource(path:string,session='owner',includeSynthetic=true){
    return handler(new Request(origin+path+'?includeSynthetic='+includeSynthetic,{headers:{host:new URL(origin).host,'x-synthetic-timeline-session':session}}));
  }
  for(const [session,status] of [['signed-out',401],['foreign',403]] as const){
    const denied=await readSource(sourcePath(current),session);
    assert.equal(denied.status,status);
    assert.doesNotMatch(await denied.text(),new RegExp(`${current.id}|${current.source.id}|Synthetic initial text`));
  }
  const denied=await readSource(sourcePath(foreign)),missing=await readSource('/api/platform/search/source/todo/'+id(99));
  assert.equal(denied.status,404);assert.equal(missing.status,404);
  assert.equal(await denied.text(),await missing.text());
  assert.equal((await readSource(sourcePath(current),'owner',false)).status,404);
  const appRoute=origin+'/review/admin/records?mode=synthetic-review';
  const anonymous=await fetch(appRoute,{redirect:'manual'});
  assert.equal(anonymous.status,307);assert.equal(anonymous.headers.get('location'),'/login');
  browser=await chromium.launch({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH});
  const context=await browser.newContext({viewport:{width:390,height:844},timezoneId:'Asia/Shanghai'});
  await context.addCookies([{name:'timeline-fixture',value:'owner',url:origin}]);
  const page=await context.newPage();
  const reads:string[]=[],writes:string[]=[],outside:string[]=[],errors:string[]=[],pages:RecordWindowResponse[]=[];
  let denyBrowserSource=false;
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin){outside.push(url.origin);return route.abort();}
    if(!url.pathname.startsWith('/api/platform/'))return route.continue();
    if(request.method()!=='GET'){writes.push(request.method());return route.abort();}
    reads.push(url.pathname);
    if(url.pathname==='/api/platform/auth/get-session')return route.fulfill({json:{user:{id:owner.id},session:{userId:owner.id}}});
    const headers=new Headers(request.headers());headers.set('host',url.host);
    if(denyBrowserSource&&url.pathname===sourcePath(current))headers.set('x-synthetic-timeline-session','foreign');
    const response=await handler(new Request(url,{headers}));
    const body=await response.text();
    if(url.pathname==='/api/platform/timeline/page'&&response.ok)pages.push(JSON.parse(body));
    return route.fulfill({status:response.status,body,headers:Object.fromEntries(response.headers)});
  });
  await page.goto(appRoute,{waitUntil:'domcontentloaded'});
  await expect(page.getByRole('heading',{name:'记录时间线',exact:true})).toBeVisible();
  const fields=page.getByRole('region',{name:'窗口查询条件'}),results=page.getByRole('region',{name:'当前窗口结果'});
  await fields.getByLabel('窗口时间依据').selectOption('changed');
  await expect(fields.getByRole('button',{name:'开始查询'})).toBeDisabled();
  await fields.getByLabel('窗口开始日期').fill('1991-09-15');
  await fields.getByLabel('窗口结束日期').fill('1991-09-15');
  await fields.getByLabel('窗口合成评审确认').check();
  await fields.getByRole('button',{name:'开始查询'}).click();
  const later=results.getByRole('button',{name:/Synthetic later correction/});
  try {
    await expect(later).toContainText('1991-09-15 01:30:00（Asia/Shanghai · UTC+08:00）');
  } catch(error) {
    t.diagnostic(JSON.stringify({requests:reads,windowPages:pages.length,errors}));
    throw error;
  }
  await expect(later).toContainText('所选修订 3');
  await expect(later).toContainText('已取消');
  assert.equal(pages[0].items[0].revision,3);assert.ok(pages[0].page.nextCursor);
  assert.equal('at' in pages[0].items[0]&&pages[0].items[0].at,late);
  await results.getByRole('button',{name:'读取下一页'}).click();
  const earlier=results.getByRole('button',{name:/Synthetic earlier correction/});
  await expect(earlier).toContainText('1991-09-15 01:30:00（Asia/Shanghai · UTC+09:00）');
  await expect(earlier).toContainText('所选修订 2');
  await expect(earlier).not.toContainText('已取消');
  assert.equal(pages[1].items[0].revision,2);assert.equal(pages[1].page.cursorUsed,pages[0].page.nextCursor);
  assert.equal('at' in pages[1].items[0]&&pages[1].items[0].at,early);
  await earlier.focus();await earlier.press('Enter');
  const detail=page.getByRole('region',{name:'窗口来源详情'});
  await expect(detail.getByRole('heading',{name:'所选修订内容 · 修订 2'})).toBeVisible();
  await expect(detail.getByRole('heading',{name:'当前内容 · 修订 4'})).toBeVisible();
  await detail.getByText('首次输入与历史修订',{exact:true}).click();
  await expect(detail.getByRole('heading',{name:'首次原始输入 · 修订 1'})).toBeVisible();
  await expect(detail.getByText('Synthetic initial text',{exact:true})).toBeVisible();
  assert.ok(reads.includes(sourcePath(current)));
  await detail.getByRole('button',{name:'返回同一查询和当前页'}).press('Enter');
  await expect(earlier).toBeVisible();assert.equal(pages.length,2);
  await fields.getByLabel('窗口时间依据').selectOption('occurred');
  await fields.getByLabel('窗口开始日期').fill('');await fields.getByLabel('窗口结束日期').fill('');
  await fields.getByRole('button',{name:'开始查询'}).click();
  await expect(results.getByRole('button',{name:/Synthetic before Beijing midnight/})).toContainText('期限：2026-12-31（仅日期）');
  await expect(results.getByRole('button',{name:/Synthetic legacy without deadline/})).toContainText('期限：日期未知');
  await expect(results.getByRole('button',{name:/Synthetic filler 50/})).toContainText('日期未知');

  await fields.getByLabel('窗口时间依据').selectOption('recorded');
  await fields.getByLabel('窗口开始日期').fill('2027-01-01');
  await fields.getByLabel('窗口结束日期').fill('2027-01-01');
  await fields.getByRole('button',{name:'开始查询'}).click();
  await expect(results.getByRole('button',{name:/Synthetic legacy without deadline/})).toContainText('录入时间：2027-01-01 00:00:00（Asia/Shanghai）');
  await expect(results.getByRole('button',{name:/Synthetic before Beijing midnight|Synthetic foreign source/})).toHaveCount(0);

  await fields.getByLabel('窗口时间依据').selectOption('changed');
  await fields.getByLabel('窗口开始日期').fill('1991-09-15');
  await fields.getByLabel('窗口结束日期').fill('1991-09-15');
  await fields.getByRole('button',{name:'开始查询'}).click();
  denyBrowserSource=true;
  await later.click();
  await expect(page.getByRole('alert').filter({hasText:'当前账号不能查看此范围'})).toBeVisible();
  await expect(detail).toHaveCount(0);
  await expect(results).toHaveCount(0);
  await expect(page.getByText('Synthetic initial text',{exact:true})).toHaveCount(0);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);

  await page.goto(origin+'/review/admin/search?mode=synthetic-review',{waitUntil:'domcontentloaded'});
  await expect(page.getByRole('heading',{name:'统一搜索',exact:true})).toBeVisible();
  await fields.getByLabel('窗口关键词').fill('Synthetic latest content');
  await fields.getByRole('checkbox',{name:'窗口合成评审确认'}).check();
  await fields.getByRole('button',{name:'开始查询'}).click();
  await expect(results.getByText('本页扫描范围内没有匹配项，仍可读取下一页。')).toBeVisible();
  await results.getByRole('button',{name:'读取下一页'}).click();
  await expect(results.getByRole('button',{name:/Synthetic latest content/})).toBeVisible();
  assert.ok(reads.includes('/api/platform/search/page'));
  assert.deepEqual(writes,[]);assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);assert.deepEqual([...db.rows.values()],snapshot);
  t.diagnostic('390px review route verified revised cancellation, historical offsets, source and keyboard return to the same page, China New Year midnight, unknown legacy date and a denied source response.');
});
