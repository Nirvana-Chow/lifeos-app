import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {cp,mkdir,mkdtemp,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {chromium,expect,type Browser,type BrowserServer} from '@playwright/test';
import {journalFixture,journalStatus,journalWithTopic,topicFixture} from './helpers/journal-history.ts';
import {cleanupAuthThemeFixture,trackAuthThemeProcess,type FixtureProcess} from './helpers/auth-theme-fixture-lifecycle.ts';

test('OPT-IN journal history route preserves original links, closed semantics, privacy and mobile keyboard access',{
 skip:process.env.RUN_JOURNAL_HISTORY_BROWSER!=='1'&&'Requires isolated synthetic Next fixture and Chromium',timeout:240_000,
},async t=>{
 const source=resolve(import.meta.dirname,'..'),root=await mkdtemp(join(tmpdir(),'lifeos-auth-theme-journal-timeline-'));
 let server:FixtureProcess|undefined,browserProcess:FixtureProcess|undefined,browser:Browser|undefined,browserServer:BrowserServer|undefined;
 t.after(()=>cleanupAuthThemeFixture({root,server,browserProcess,browser,browserServer}));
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
 const child=spawn(process.execPath,[join(source,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','0'],{cwd:root,detached:true,env:{PATH:process.env.PATH,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe']});
 server=trackAuthThemeProcess(child,true);
 let log='';
 const origin=await new Promise<string>((accept,reject)=>{
  const timer=setTimeout(()=>reject(Error(log||'Fixture failed to start')),30000);
  child.once('exit',()=>{clearTimeout(timer);reject(Error(log||'Fixture exited'));});
  const collect=(chunk:Buffer)=>{
   log=(log+String(chunk)).slice(-14000);
   const address=log.match(/Local:\s+(http:\/\/127\.0\.0\.1:\d+)/)?.[1];
   if(address&&/Ready in\b/.test(log)){clearTimeout(timer);accept(address);}
  };
  child.stdout.on('data',collect);child.stderr.on('data',collect);
 });
 browserServer=await chromium.launchServer({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH});
 browserProcess=trackAuthThemeProcess(browserServer.process());
 const connectedBrowser=await chromium.connect(browserServer.wsEndpoint());
 browser=connectedBrowser;
 for(const [width,theme] of [[1365,'light'],[390,'dark']] as const)await t.test(`viewport ${width}`,async viewportTest=>{
  const page=await connectedBrowser.newPage({viewport:{width,height:900},hasTouch:width===390,colorScheme:theme,timezoneId:'America/Los_Angeles'});
  viewportTest.after(()=>page.close());
  const original=journalFixture(1,'2025-11-13'),current={...original,revision:2,updatedAt:'2026-11-13T00:02:00.000Z',draft:{...original.draft,text:'Synthetic corrected diary'}};
  const other=journalFixture(2,'2026-11-13','Synthetic other diary'),topic=topicFixture(4,'思考');
  const memo=journalWithTopic(journalFixture(3,'2026-11-13','Synthetic thought body'),topic);
  const undated=journalWithTopic(journalFixture(5,null,'Synthetic unknown-date memo'),topic);
  const unclassified=journalWithTopic(journalFixture(6,'2026-11-12','Synthetic unresolved classification'),topicFixture(7,'随手记'));
  const future=journalFixture(8,'2026-11-14','Synthetic future diary');
  const earlier=Array.from({length:20},(_,index)=>journalFixture(100+index,'2024-01-'+String(index+1).padStart(2,'0')));
  const undatedDiary=journalFixture(26,null,'Synthetic undated diary');
  const sameDay=journalFixture(27,'2025-11-13','Synthetic different diary on same day');
  const moreDiaries=Array.from({length:6},(_,index)=>journalFixture(200+index,'2024-01-'+String(index+1).padStart(2,'0')));
  let authorized=true,topicsAllowed=true,empty=false,galleryFixtures=false,removedMonth=false;const external:string[]=[],writes:string[]=[],errors:string[]=[],reads:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());if(url.origin!==origin){external.push(url.origin);return route.abort();}
   if(!url.pathname.startsWith('/api/'))return route.continue();if(request.method()!=='GET')writes.push(request.method());
   reads.push(url.pathname);
   if(!authorized)return route.fulfill({status:401,json:{error:{message:'Synthetic session ended'}}});
   const items=empty?[]:[...(removedMonth?[]:[current]),undated,other,unclassified,memo,future,...earlier,
    ...(galleryFixtures?[undatedDiary,...(removedMonth?[]:[sameDay]),...moreDiaries]:[])];
   const values:Record<string,unknown>={
    '/api/platform/personal/status':{...journalStatus,allowedTypes:topicsAllowed?['journal','topic']:['journal'],writable:false},
    '/api/platform/personal/journal/snapshot':{scope:'full-current-snapshot',items,total:items.length,truncated:false,observedAt:'2026-11-12T16:00:00.000Z'},
    '/api/platform/personal/topic/snapshot':{scope:'full-current-snapshot',items:[topic],total:1,truncated:false},
    '/api/platform/personal/overview':{items:[]},
    ['/api/platform/personal/journal/'+current.id]:{entry:current},
    ['/api/platform/personal/journal/'+current.id+'/history']:{items:[current,original],scope:'bounded-record-history',truncated:false},
    ['/api/platform/personal/journal/'+sameDay.id]:{entry:sameDay},
    ['/api/platform/personal/journal/'+sameDay.id+'/history']:{items:[sameDay],scope:'bounded-record-history',truncated:false},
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

  const browse=period.getByRole('group',{name:'记录浏览方式'});
  const timelineButton=browse.getByRole('button',{name:'时间线',exact:true});
  const calendarButton=browse.getByRole('button',{name:'日历',exact:true});
  const timeline=period.getByRole('region',{name:'记录时间线',exact:true});
  await expect(calendarButton).toHaveAttribute('aria-pressed','true');
  const beforeTimeline=reads.length;
  if(width===390)await timelineButton.tap();else await timelineButton.press('Enter');
  await expect(timelineButton).toHaveAttribute('aria-pressed','true');
  await expect(calendar).toHaveCount(0);
  const chronological=timeline.getByRole('list',{name:'按日期倒序的记录'});
  const chronologicalLinks=chronological.getByRole('link');
  await expect(chronologicalLinks).toHaveCount(20);
  for(const [index,title,recordDate] of [[0,'Synthetic diary 3','2026-11-13'],[1,'Synthetic diary 2','2026-11-13'],[2,'Synthetic diary 1','2025-11-13']] as const){
   await expect(chronologicalLinks.nth(index)).toHaveText(title);
   await expect(chronological.locator('time').nth(index)).toHaveText(recordDate);
  }
  await timeline.getByRole('button',{name:'显示更多记录',exact:true}).click();
  await expect(chronologicalLinks).toHaveCount(23);
  await expect(chronologicalLinks.last()).toHaveText('Synthetic diary 100');
  await expect(chronological.getByRole('listitem').first()).toContainText('随手记');
  await expect(chronological.getByRole('listitem').nth(1)).toContainText('日记');
  await expect(timeline.getByRole('link',{name:'Synthetic diary 6',exact:true})).toHaveCount(0);
  await expect(timeline.getByText('部分记录的分类待核对，未列入时间线。',{exact:true})).toBeVisible();
  const unknown=timeline.getByRole('region',{name:'日期未知的记录'});
  await expect(unknown.getByRole('link',{name:'Synthetic diary 5',exact:true})).toBeVisible();
  await expect(unknown.locator('time')).toHaveCount(0);
  await calendarButton.click();
  await expect(date).toHaveValue('2025-11-13');
  await expect(calendar.getByLabel('资料周期')).toHaveValue('year');
  await timelineButton.click();
  await expect(chronologicalLinks).toHaveCount(20);
  assert.equal(reads.length,beforeTimeline,'switching the browse view must stay local');

  const timelineMemo=chronological.getByRole('link',{name:'Synthetic diary 3',exact:true});
  await expect(timelineMemo).toHaveAttribute('href','/personal/journal?record='+memo.id);
  await timelineMemo.press('Enter');
  const timelineOriginal=page.getByRole('article',{name:'随手记原文'});
  await expect(timelineOriginal.getByRole('heading',{name:'随手记原文',exact:true})).toBeFocused();
  await expect(timelineOriginal).toContainText('Synthetic thought body');
  await timelineOriginal.getByRole('button',{name:'关闭原文',exact:true}).press('Enter');
  await expect(timelineMemo).toBeFocused();
  await expect(timelineMemo).toBeInViewport();
  topicsAllowed=false;
  await timelineMemo.click();
  await expect(day.getByRole('alert')).toHaveText('关联主题读取权限已变化，请重新读取历史。');
  await expect(timelineMemo).toHaveCount(0);
  await expect(timelineOriginal).toHaveCount(0);
  await expect(chronological.getByRole('link',{name:'Synthetic diary 1',exact:true})).toBeVisible();
  topicsAllowed=true;
  await day.getByRole('button',{name:'重新读取历史',exact:true}).click();
  await expect(timelineMemo).toBeVisible();
  await calendarButton.click();
  await expect(timeline).toHaveCount(0);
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
  empty=false;await day.getByRole('button',{name:'重新读取历史',exact:true}).click();
  await timelineButton.click();
  await expect(chronological.getByRole('link',{name:'Synthetic diary 1',exact:true})).toBeVisible();
  await calendarButton.click();
  await expect(calendar.getByLabel('资料周期')).toHaveValue('month');
  galleryFixtures=true;
  await day.getByRole('button',{name:'重新读取历史',exact:true}).click();
  await expect(day.getByRole('button',{name:'重新读取历史',exact:true})).toBeEnabled();
  await period.getByRole('button',{name:'年',exact:true}).click();
  await date.fill('2025-11-13');
  const galleryButton=browse.getByRole('button',{name:'画廊',exact:true});
  const gallery=period.getByRole('region',{name:'日记画廊',exact:true});
  const grid=gallery.getByRole('list',{name:'日记卡片',exact:true});
  const month=gallery.getByLabel('记录月份',{exact:true});
  const galleryReads=reads.length;
  if(width===390)await galleryButton.tap({timeout:2500});else await galleryButton.press('Enter',{timeout:2500});
  await expect(galleryButton).toHaveAttribute('aria-pressed','true');
  await expect(grid.getByRole('link')).toHaveCount(24);
  await expect(gallery.getByRole('link',{name:/Synthetic diary (3|5|6|8)$/})).toHaveCount(0);
  await expect(gallery.locator('img')).toHaveCount(0);
  await expect(gallery.getByText('Synthetic different diary on same day',{exact:true})).toHaveCount(0);
  assert.equal(await gallery.evaluate(element=>element.scrollWidth>element.clientWidth+1),false);
  await gallery.getByRole('button',{name:'显示更多日记',exact:true}).click();
  await expect(grid.getByRole('link')).toHaveCount(30);
  await month.selectOption('undated');
  await expect(grid.getByRole('link')).toHaveCount(1);
  await expect(grid.getByRole('link',{name:/Synthetic diary 26/})).toBeVisible();
  await expect(grid.locator('time')).toHaveCount(0);
  await month.selectOption('2025-11');
  await expect(grid.getByRole('link')).toHaveCount(2);
  await calendarButton.click();
  await expect(date).toHaveValue('2025-11-13');
  await expect(calendar.getByLabel('资料周期')).toHaveValue('year');
  await timelineButton.click();
  await expect(timeline).toBeVisible();
  await galleryButton.click();
  await expect(month).toHaveValue('2025-11');
  assert.equal(reads.length,galleryReads,'gallery, filters, local expansion and view switching make no API calls');
  const firstCard=grid.getByRole('link',{name:/Synthetic diary 1/});
  const otherCard=grid.getByRole('link',{name:/Synthetic diary 27/});
  await expect(firstCard).toHaveAttribute('href','/personal/journal?record='+current.id);
  await expect(otherCard).toHaveAttribute('href','/personal/journal?record='+sameDay.id);
  await firstCard.press('Enter');
  await expect(article.getByText('Synthetic corrected diary',{exact:true})).toBeVisible();
  await article.getByRole('button',{name:'关闭原文',exact:true}).press('Enter');
  await expect(firstCard).toBeFocused();
  await otherCard.press('Enter');
  await expect(article.getByText('Synthetic different diary on same day',{exact:true})).toBeVisible();
  await expect(article.getByText('Synthetic corrected diary',{exact:true})).toHaveCount(0);
  await article.getByRole('button',{name:'关闭原文',exact:true}).press('Enter');
  await expect(otherCard).toBeFocused();
  await expect(month).toHaveValue('2025-11');
  await expect(page).toHaveURL(originalLocation);

  removedMonth=true;
  await day.getByRole('button',{name:'重新读取历史',exact:true}).click();
  await expect(gallery.getByRole('status')).toHaveText('当前筛选暂无日记。');
  await expect(month).toHaveValue('2025-11');
  empty=true;
  await day.getByRole('button',{name:'重新读取历史',exact:true}).click();
  await expect(gallery.getByRole('status')).toHaveText('当前没有已核对的日记。');
  empty=false;removedMonth=false;
  await day.getByRole('button',{name:'重新读取历史',exact:true}).click();
  await expect(firstCard).toBeVisible();
  authorized=false;await day.getByRole('button',{name:'重新读取历史',exact:true}).click();
  await expect(day.getByRole('alert')).toHaveText('请登录后重新读取日记。');
  await expect(gallery).toHaveCount(0);
  await expect(firstCard).toHaveCount(0);
  await expect(otherCard).toHaveCount(0);
  authorized=true;
  await day.getByRole('button',{name:'重新读取历史',exact:true}).click();
  await expect(firstCard).toBeVisible();
  await timelineButton.click();
  authorized=false;await day.getByRole('button',{name:'重新读取历史',exact:true}).click();
  await expect(day.getByRole('alert')).toHaveText('请登录后重新读取日记。');
  await expect(timeline).toHaveCount(0);
  await expect(day.getByText('Synthetic corrected diary',{exact:true})).toHaveCount(0);
  assert.deepEqual(external,[]);assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
 });
 assert.ok(!/Failed to compile|Module not found/.test(log),log);
});
