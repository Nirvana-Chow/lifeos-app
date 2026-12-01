import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp,mkdir,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {chromium,expect} from '@playwright/test';
import {journalFixture,journalStatus,journalWithTopic,topicFixture} from './helpers/journal-history.ts';

test('OPT-IN journal history route preserves original links, closed semantics, privacy and mobile keyboard access',{
 skip:process.env.RUN_JOURNAL_HISTORY_BROWSER!=='1'&&'Requires isolated synthetic Next fixture and Chromium',timeout:240_000,
},async t=>{
 const source=resolve(import.meta.dirname,'..'),root=await mkdtemp(join(tmpdir(),'lifeos-journal-history-browser-'));
 await mkdir(join(root,'app/personal/journal'),{recursive:true});
 await mkdir(join(root,'app/personal/activity'),{recursive:true});
 await Promise.all([
  ...['layout.tsx','globals.css','theme.css'].map(name=>cp(join(source,'app',name),join(root,'app',name))),
  cp(join(source,'app/personal/activity/page.tsx'),join(root,'app/personal/activity/page.tsx')),
  cp(join(source,'src'),join(root,'src'),{recursive:true}),cp(join(source,'postcss.config.mjs'),join(root,'postcss.config.mjs')),
  symlink(join(source,'node_modules'),join(root,'node_modules')),symlink(join(source,'components'),join(root,'components')),
 ]);
 // Isolated route harness uses the shipped client composition; owner API reads below contain synthetic records only.
 await writeFile(join(root,'app/personal/journal/page.tsx'),`import {JournalRecordPage} from '../../../src/personal-journal/page';export default function Page(){return <JournalRecordPage/>;}`);
 await writeFile(join(root,'src/platform/runtime.ts'),`export async function readPlatformPagePrincipal(){return {userId:'synthetic'};}`);
 const server=spawn(process.execPath,[join(source,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','3007'],{cwd:root,env:{PATH:process.env.PATH,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe']});
 const stopped=once(server,'exit');let log='';server.stderr.on('data',chunk=>{log+=String(chunk);});
 t.after(async()=>{server.kill('SIGTERM');await stopped;await rm(root,{recursive:true,force:true});});
 await new Promise<void>((accept,reject)=>{const timer=setTimeout(()=>reject(Error(log||'Fixture failed to start')),30000);server.once('exit',()=>{clearTimeout(timer);reject(Error(log||'Fixture exited'));});server.stdout.on('data',chunk=>{log+=String(chunk);if(log.includes('http://127.0.0.1:3007')){clearTimeout(timer);accept();}});});
 const origin='http://127.0.0.1:3007',browser=await chromium.launch({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH});t.after(()=>browser.close());
 for(const [width,theme] of [[1365,'light'],[390,'dark']] as const){
  const page=await browser.newPage({viewport:{width,height:900},colorScheme:theme,timezoneId:'America/Los_Angeles'});
  const original=journalFixture(1,'2025-11-13'),current={...original,revision:2,draft:{...original.draft,text:'Synthetic corrected diary'}};
  const other=journalFixture(2,'2026-11-13','Synthetic other diary'),topic=topicFixture(4,'思考');
  const memo=journalWithTopic(journalFixture(3,'2026-11-13','Synthetic thought body'),topic);
  let authorized=true,empty=false;const external:string[]=[],writes:string[]=[],errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());if(url.origin!==origin){external.push(url.origin);return route.abort();}
   if(!url.pathname.startsWith('/api/'))return route.continue();if(request.method()!=='GET')writes.push(request.method());
   if(!authorized)return route.fulfill({status:401,json:{error:{message:'Synthetic session ended'}}});
   const items=empty?[]:[current,other,memo];
   const values:Record<string,unknown>={
    '/api/platform/personal/status':{...journalStatus,allowedTypes:['journal','topic'],writable:false},
    '/api/platform/personal/journal/snapshot':{scope:'full-current-snapshot',items,total:items.length,truncated:false,observedAt:'2026-11-12T16:00:00.000Z'},
    '/api/platform/personal/topic/snapshot':{scope:'full-current-snapshot',items:[topic],total:1,truncated:false},
    '/api/platform/personal/overview':{items:[]},
    ['/api/platform/personal/journal/'+current.id]:{entry:current},
    ['/api/platform/personal/journal/'+current.id+'/history']:{items:[current,original],scope:'bounded-record-history',truncated:false},
    ['/api/platform/personal/journal/'+other.id]:{entry:other},
    ['/api/platform/personal/journal/'+other.id+'/history']:{items:[other],scope:'bounded-record-history',truncated:false},
    ['/api/platform/personal/journal/'+memo.id]:{entry:memo},
    ['/api/platform/personal/journal/'+memo.id+'/history']:{items:[memo],scope:'bounded-record-history',truncated:false},
   };
   return route.fulfill({status:200,json:values[url.pathname]??{}});
  });
  await page.goto(origin+'/personal/journal',{waitUntil:'domcontentloaded',timeout:90000});
  const day=page.getByRole('region',{name:'日记',exact:true});
  const past=day.getByText('历史上的今天',{exact:true});
  await expect(day.getByText('北京时间 2026-11-13',{exact:true})).toBeVisible({timeout:30000});
  await past.click();
  const link=page.getByRole('region',{name:'历史上的今天'}).getByRole('link',{name:'Synthetic diary 1',exact:true});await expect(link).toHaveAttribute('href','/personal/journal?record='+current.id);
  await expect(page.getByRole('region',{name:'历史上的今天'}).getByRole('link',{name:'Synthetic diary 2',exact:true})).toHaveCount(0);
  await link.focus();await page.keyboard.press('Enter');await expect(page.getByRole('heading',{name:'日记原文',exact:true})).toBeVisible();
  const article=page.getByRole('article',{name:'日记原文'});await expect(article.getByText('Synthetic original diary',{exact:true})).toBeHidden();await expect(article.getByText('Synthetic corrected diary',{exact:true})).toBeVisible();await article.getByText('最初保存的原文',{exact:true}).click();await expect(article.getByText('Synthetic original diary',{exact:true})).toBeVisible();
  const originalLocation=origin+'/personal/journal';
  const historyLength=await page.evaluate(()=>history.length);
  await article.getByRole('button',{name:'关闭原文',exact:true}).press('Enter');
  await expect(article).toHaveCount(0);
  await expect(link).toBeFocused();
  await expect(link).toBeInViewport();
  await expect(page).toHaveURL(originalLocation);
  assert.equal(await page.evaluate(()=>history.length),historyLength);

  const period=page.getByRole('region',{name:'周期回顾',exact:true});
  await period.getByRole('button',{name:'年',exact:true}).click();
  const calendar=period.getByRole('region',{name:'日记日历与周期资料'});
  const date=calendar.getByLabel('参考日期');
  await date.fill('2025-11-13');
  const filtered=calendar.getByRole('link',{name:'Synthetic diary 1',exact:true});
  await filtered.click();
  await expect(article.getByRole('heading',{name:'日记原文',exact:true})).toBeFocused();
  await article.getByRole('button',{name:'关闭原文',exact:true}).click();
  await expect(filtered).toBeFocused();
  await expect(filtered).toBeInViewport();
  await expect(date).toHaveValue('2025-11-13');
  await expect(calendar.getByLabel('资料周期')).toHaveValue('year');

  await link.click();
  await expect(article.getByText('Synthetic corrected diary',{exact:true})).toBeVisible();
  const next=day.getByRole('region',{name:'今天的日记'}).getByRole('link',{name:'Synthetic diary 2',exact:true});
  await next.click();
  await expect(article.getByText('Synthetic other diary',{exact:true})).toBeVisible();
  await expect(article.getByText('Synthetic corrected diary',{exact:true})).toHaveCount(0);
  await article.getByRole('button',{name:'关闭原文',exact:true}).click();
  await expect(next).toBeFocused();
  const memoLink=page.getByRole('region',{name:'Memos',exact:true}).getByRole('link',{name:'Synthetic diary 3',exact:true});
  await memoLink.click();
  const memoArticle=page.getByRole('article',{name:'随手记原文'});
  await expect(memoArticle.getByText('Synthetic thought body',{exact:true})).toBeVisible();
  await memoArticle.getByRole('button',{name:'关闭原文',exact:true}).click();
  await expect(memoArticle).toHaveCount(0);
  await expect(memoLink).toBeFocused();

  await page.goto(origin+'/personal/journal?record='+current.id);await expect(page.getByRole('heading',{name:'日记原文',exact:true})).toBeVisible();
  const activity=article.getByRole('link',{name:'查看当天活动',exact:true});
  await expect(activity).toHaveAttribute('href','/personal/activity?date=2025-11-13');
  if(width===1365){
   await activity.click();
   await expect(page.getByRole('button',{name:'日',exact:true})).toHaveAttribute('aria-pressed','true',{timeout:30000});
   await expect(page.getByLabel('跳到日期')).toHaveValue('2025-11-13');
   await expect(page.getByRole('link',{name:'打开日记原记录'})).toHaveAttribute('href','/personal/journal?record='+current.id);
   await page.goBack();
   await expect(article.getByText('Synthetic corrected diary',{exact:true})).toBeVisible();
  }
  const directHistoryLength=await page.evaluate(()=>history.length);
  await article.getByRole('button',{name:'关闭原文',exact:true}).click();
  await expect(day.getByRole('heading',{name:'日记',exact:true})).toBeFocused();
  await expect(article).toHaveCount(0);
  await expect(page).toHaveURL(originalLocation);
  assert.equal(await page.evaluate(()=>history.length),directHistoryLength);
  await page.goto(originalLocation+'?record='+current.id);
  await expect(article.getByText('Synthetic corrected diary',{exact:true})).toBeVisible();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
  await page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});document.dispatchEvent(new Event('visibilitychange'));});
  await expect(page.getByRole('heading',{name:'日记原文',exact:true})).toHaveCount(0);
  await page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});document.dispatchEvent(new Event('visibilitychange'));});
  await expect(page.getByRole('heading',{name:'日记原文',exact:true})).toBeVisible();
  empty=true;await page.getByRole('button',{name:'重新读取历史',exact:true}).click();await expect(day.getByRole('alert')).toHaveText('日记已不在当前快照中，可从下方选择其他记录。');
  await expect(day.getByText('当前库内没有当天日记。',{exact:true})).toBeVisible();
  await expect(page.getByRole('article',{name:'日记原文'})).toHaveCount(0);
  await page.goto(origin+'/personal/journal');await expect(day.getByText('当前库内没有当天日记。',{exact:true})).toBeVisible();await past.click();await expect(page.getByText('当前记录库没有过去年份同月同日的日记。',{exact:true})).toBeVisible();
  authorized=false;await page.getByRole('button',{name:'重新读取历史',exact:true}).click();await expect(day.getByText('Synthetic corrected diary',{exact:true})).toHaveCount(0);
  assert.deepEqual(external,[]);assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);await page.close();
 }
 assert.ok(!/Failed to compile|Module not found/.test(log),log);
});
