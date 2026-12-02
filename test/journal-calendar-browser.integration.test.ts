import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp,mkdir,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {chromium,expect} from '@playwright/test';
import {journalFixture,journalStatus,journalWithTopic,topicFixture} from './helpers/journal-history.ts';

test('OPT-IN canonical journal calendar filters verified periods, preserves drafts and clears stale private reads',{
 skip:process.env.RUN_JOURNAL_CALENDAR_BROWSER!=='1'&&'Requires the allocated isolated synthetic Next/Chromium slot',timeout:240_000,
},async t=>{
 const source=resolve(import.meta.dirname,'..'),root=await mkdtemp(join(tmpdir(),'lifeos-journal-calendar-browser-'));
 await mkdir(join(root,'app/personal/journal'),{recursive:true});
 await Promise.all([
  ...['layout.tsx','globals.css','theme.css'].map(name=>cp(join(source,'app',name),join(root,'app',name))),
  cp(join(source,'src'),join(root,'src'),{recursive:true}),cp(join(source,'postcss.config.mjs'),join(root,'postcss.config.mjs')),
  symlink(join(source,'node_modules'),join(root,'node_modules')),symlink(join(source,'components'),join(root,'components')),
 ]);
 await writeFile(join(root,'app/personal/journal/page.tsx'),`import {JournalRecordPage} from '../../../src/personal-journal/page';export default function Page(){return <JournalRecordPage/>;}`);
 const port=Number(process.env.LIFEOS_JOURNAL_BROWSER_PORT??3007),origin='http://127.0.0.1:'+port;
 const server=spawn(process.execPath,[join(source,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port',String(port)],{cwd:root,env:{PATH:process.env.PATH,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe']});
 const stopped=once(server,'exit');let log='';server.stderr.on('data',chunk=>{log+=String(chunk);});
 t.after(async()=>{server.kill('SIGTERM');await stopped;await rm(root,{recursive:true,force:true});});
 await new Promise<void>((accept,reject)=>{const timer=setTimeout(()=>reject(Error(log||'Fixture failed to start')),30000);server.once('exit',()=>{clearTimeout(timer);reject(Error(log||'Fixture exited'));});server.stdout.on('data',chunk=>{log+=String(chunk);if(log.includes(origin)){clearTimeout(timer);accept();}});});
 const browser=await chromium.launch({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH});t.after(()=>browser.close());
 for(const [width,theme] of [[1365,'light'],[390,'dark']] as const){
  const page=await browser.newPage({viewport:{width,height:900},colorScheme:theme,timezoneId:'America/Los_Angeles'});
  const activityTopic=topicFixture(102,'合成徒步');
  const original=journalFixture(1,'2025-11-13'),current=journalWithTopic({...original,revision:2,draft:{...original.draft,text:'Synthetic current revision'}},activityTopic);
  const today=journalWithTopic(journalFixture(2,'2026-11-13'),activityTopic),undated=journalFixture(3,null);
  const topic=topicFixture(101,'随手记');
  const memo=journalWithTopic(journalFixture(70,'2025-11-13','Exact existing memo text'),topic);
  let items=[current,today,undated,memo,journalFixture(4,'2025-12-29'),journalFixture(5,'2026-01-01'),journalFixture(71,'2026-11-14','Future record not counted'),...Array.from({length:21},(_,i)=>journalFixture(10+i,'2026-11-13'))];
  let authorized=true,topicsAllowed=true,wrongScope=false,detail=current,delayed=false;
  let release:(()=>void)|undefined;const held:Promise<void>[]=[];
  let holdTopicCheck=false,releaseTopicCheck:(()=>void)|undefined;
  const external:string[]=[],writes:string[]=[],errors:string[]=[],originalReads:string[]=[],apiReads:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());if(url.origin!==origin){external.push(url.origin);return route.abort();}
   if(!url.pathname.startsWith('/api/'))return route.continue();if(request.method()==='GET')apiReads.push(url.pathname);else writes.push(request.method());
   if(!authorized)return route.fulfill({status:401,json:{error:{message:'Synthetic session ended'}}});
   const snapshot={scope:'full-current-snapshot',items,total:items.length,truncated:false,observedAt:'2026-11-12T16:00:00.000Z'};
   const access={...journalStatus,writable:true,allowedTypes:topicsAllowed?['journal','topic']:['journal'],...wrongScope?{spaceId:'another-synthetic-space'}:{}};
   if(url.pathname==='/api/platform/personal/status'&&holdTopicCheck){
    holdTopicCheck=false;
    await new Promise<void>(accept=>{
     const timer=setTimeout(accept,5000);
     releaseTopicCheck=()=>{clearTimeout(timer);accept();};
    });
    return route.fulfill({status:200,json:access});
   }
   if(url.pathname==='/api/platform/personal/journal/snapshot'&&delayed){
    const gate=new Promise<void>(accept=>{release=accept;});held.push(gate);await gate;
    return route.fulfill({status:200,json:snapshot});
   }
   if(url.pathname==='/api/platform/personal/journal/'+current.id)originalReads.push(url.pathname);
   const values:Record<string,unknown>={
    '/api/platform/personal/status':access,
    '/api/platform/personal/journal/snapshot':snapshot,
    '/api/platform/personal/topic/snapshot':{scope:'full-current-snapshot',items:[topic,activityTopic],total:2,truncated:false},
    ['/api/platform/personal/topic/'+activityTopic.id]:{entry:activityTopic},
    '/api/platform/personal/overview':{items:[]},
    ['/api/platform/personal/journal/'+current.id]:{entry:detail},
    ['/api/platform/personal/journal/'+memo.id]:{entry:memo},
    ['/api/platform/personal/journal/'+memo.id+'/history']:{items:[memo],scope:'bounded-record-history',truncated:false},
    ['/api/platform/personal/journal/'+current.id+'/history']:{items:[detail,original],scope:'bounded-record-history',truncated:false},
   };
   return route.fulfill({status:200,json:values[url.pathname]??{}});
  });
  await page.goto(origin+'/personal/journal',{waitUntil:'domcontentloaded',timeout:90000});
  const calendar=page.getByRole('region',{name:'日记日历与周期资料',exact:true,includeHidden:true});
  const memos=page.getByRole('region',{name:'Memos',exact:true});
  const journal=page.getByRole('region',{name:'日记',exact:true});
  const periods=page.getByRole('region',{name:'周期回顾',exact:true});
  await expect(memos.getByRole('link',{name:'Synthetic diary 70',exact:true})).toBeVisible({timeout:30000});
  await expect(memos.getByRole('textbox')).toHaveCount(0);
  await expect(journal.getByText('北京时间 2026-11-13',{exact:true})).toBeVisible({timeout:30000});
  const tagToggle=memos.getByRole('button',{name:'按标签查找',exact:true});
  const tagBrowser=memos.getByRole('region',{name:'已核验的记录标签'});
  const tagReads=apiReads.length;
  await tagToggle.click();
  const recordTag=tagBrowser.getByLabel('标签',{exact:true});
  await expect(recordTag).toBeVisible();
  await recordTag.selectOption(activityTopic.id);
  await expect(tagBrowser.getByRole('link')).toHaveText(['Synthetic diary 2','Synthetic diary 1']);
  await recordTag.selectOption(topic.id);
  await expect(tagBrowser.getByRole('link')).toHaveText(['Synthetic diary 70']);
  assert.deepEqual(apiReads.slice(tagReads),[
   '/api/platform/personal/status','/api/platform/personal/topic/snapshot','/api/platform/personal/status',
  ]);
  await recordTag.selectOption(activityTopic.id);
  const taggedOriginal=tagBrowser.getByRole('link',{name:'Synthetic diary 1',exact:true});
  await taggedOriginal.click();
  await expect(journal.getByRole('article',{name:'日记原文'})).toContainText('Synthetic current revision');
  await journal.getByRole('button',{name:'关闭原文',exact:true}).click();
  await expect(taggedOriginal).toBeFocused();
  await expect(recordTag).toHaveValue(activityTopic.id);
  await tagToggle.click();
  topicsAllowed=false;
  await tagToggle.click();
  await expect(tagBrowser.getByRole('status')).toHaveText('当前无法核对记录标签。');
  await expect(tagBrowser.getByRole('link')).toHaveCount(0);
  await tagToggle.click();
  topicsAllowed=true;
  await journal.getByRole('button',{name:'重新读取历史',exact:true}).click();
  await expect(memos.getByRole('link',{name:'Synthetic diary 70',exact:true})).toBeVisible();
  const positions=await page.getByRole('heading',{name:/^(Memos|日记|周期回顾)$/}).evaluateAll(headings=>headings.map(heading=>heading.getBoundingClientRect().top));
  assert.equal(positions.length,3);assert.ok(positions[0]<positions[1]&&positions[1]<positions[2]&&positions[2]<900,JSON.stringify({width,positions}));
  await expect(journal.getByRole('link')).toHaveCount(3);
  await expect(journal.getByText('其余 19 条当天日记',{exact:true})).toBeVisible();
  await journal.getByText('其余 19 条当天日记',{exact:true}).click();
  await expect(journal.getByRole('link')).toHaveCount(22);
  await journal.getByText('其余 19 条当天日记',{exact:true}).click();
  await expect(calendar).toHaveCount(0);
  await expect(journal.getByRole('button',{name:'新增日记',exact:true})).toBeHidden();
  await periods.getByRole('button',{name:'周',exact:true}).click();
  await expect(calendar.getByLabel('资料周期')).toHaveValue('week');
  await expect(periods.getByRole('group',{name:'时间维度'}).getByRole('button')).toHaveText(['日','周','月','季度','年']);
  await calendar.getByLabel('参考日期').fill('2027-01-01');
  await calendar.getByLabel('资料周期').selectOption('year');
  await expect(periods.getByRole('button',{name:'周',exact:true})).toHaveAttribute('aria-pressed','false');
  await expect(periods.getByRole('button',{name:'年',exact:true})).toHaveAttribute('aria-pressed','true');
  await periods.getByRole('button',{name:'周',exact:true}).click();
  await periods.getByRole('button',{name:'年',exact:true}).click();
  await expect(calendar.getByLabel('资料周期')).toHaveValue('year');
  await expect(calendar.getByLabel('参考日期')).toHaveValue('2027-01-01');
  await periods.getByRole('button',{name:'月',exact:true}).click();
  await calendar.getByLabel('参考日期').fill('2026-11-13');
  await expect(calendar.getByRole('heading',{name:'日记日历',exact:true})).toBeVisible();
  await expect(calendar.getByText('北京时间 2026-11-13',{exact:true})).toBeVisible();
  await expect(calendar.getByText('显示 20 / 22 条日记',{exact:true})).toBeVisible();
  const reviewToggle=calendar.getByText('核对本期复盘资料',{exact:true});
  const review=calendar.getByRole('region',{name:'本期复盘资料核对',exact:true});
  const readsBeforeReview=apiReads.length;
  await expect(review).toBeHidden();
  await reviewToggle.click();
  await expect(review.locator('time')).toHaveAttribute('datetime','2026-11-12T16:00:00.000Z');
  await expect(review.locator('time')).toHaveText('2026-11-13 00:00');
  await expect(review.getByText('日记 22 条，已核对随手记 0 条。',{exact:true})).toBeVisible();
  await expect(review.getByText('日期未知的记录未计入本期。',{exact:true})).toBeVisible();
  assert.equal(apiReads.length,readsBeforeReview,'opening the review must reuse the verified snapshot');
  await reviewToggle.click();
  await expect(review).toBeHidden();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
  await expect(calendar.getByRole('button',{name:'2026-11-14，未到日期',exact:true})).toHaveText('14');
  const day=calendar.getByRole('button',{name:'2026-11-13，22 条记录',exact:true});
  await day.focus();await page.keyboard.press('Enter');await expect(calendar.getByLabel('资料周期')).toHaveValue('day');
  await expect(calendar.getByText(/已保存 22 条，分布在 1 个记录日期/)).toBeVisible();
  const similar=calendar.getByRole('region',{name:'相似的一天',exact:true});
  const similarToggle=calendar.getByText('相似的一天',{exact:true});
  topicsAllowed=false;
  await similarToggle.click();
  await expect(similar.getByRole('status')).toHaveText('当前无法读取关联主题。',{timeout:5000});
  await expect(similar.getByRole('link')).toHaveCount(0);
  await expect(calendar.getByText(/已保存 22 条，分布在 1 个记录日期/)).toBeVisible();
  topicsAllowed=true;
  await journal.getByRole('button',{name:'重新读取历史',exact:true}).click();
  await expect(calendar.getByLabel('参考日期')).toHaveValue('2026-11-13');
  const readsBeforeSimilar=apiReads.length;
  await similarToggle.focus();await page.keyboard.press('Enter');
  await expect(similar.getByText('共同主题 合成徒步',{exact:true})).toBeVisible();
  await expect(similar.locator('time')).toHaveText('2025-11-13');
  const similarOriginal=similar.getByRole('link',{name:'Synthetic diary 1 · 日记 · 版本 2',exact:true});
  await expect(similarOriginal).toHaveAttribute('href','/personal/activity/source?'+new URLSearchParams({
   record:current.id,source:current.source.id,revision:String(current.revision),date:'2025-11-13',
  }));
  assert.deepEqual(apiReads.slice(readsBeforeSimilar),['/api/platform/personal/status'],'similar-day disclosure must check live scope once');
  await similarOriginal.focus();await page.keyboard.press('Enter');
  await expect(journal.getByRole('article',{name:'日记原文'})).toContainText('Synthetic current revision');
  await journal.getByRole('button',{name:'关闭原文',exact:true}).click();
  await expect(similarOriginal).toBeFocused();
  await expect(calendar.getByLabel('参考日期')).toHaveValue('2026-11-13');
  const dateField=calendar.getByLabel('参考日期');
  holdTopicCheck=true;
  await dateField.fill('2025-11-13');
  await expect.poll(()=>!!releaseTopicCheck).toBe(true);
  await expect(similar.getByRole('status')).toHaveText('正在核对关联主题…');
  await expect(similar.locator('time')).toHaveCount(0);
  topicsAllowed=false;
  await dateField.fill('2026-11-12');
  await expect(similar.getByRole('status')).toHaveText('当前无法读取关联主题。');
  releaseTopicCheck?.();
  await expect(similar.getByRole('status')).toHaveText('当前无法读取关联主题。');
  await expect(similar.locator('time')).toHaveCount(0);
  await expect(dateField).toHaveValue('2026-11-12');
  await dateField.fill('2025-11-13');
  await expect(dateField).toHaveValue('2025-11-13');
  await calendar.getByLabel('资料周期').selectOption('month');
  await expect(calendar.getByText(/已保存 1 条，分布在 1 个记录日期/)).toBeVisible();
  topicsAllowed=true;
  await journal.getByRole('button',{name:'重新读取历史',exact:true}).click();
  await expect(dateField).toHaveValue('2026-11-13');
  await calendar.getByLabel('资料周期').selectOption('day');
  await similarToggle.click();
  await expect(similarOriginal).toBeVisible();
  await similarToggle.click();
  const readsAfterSimilarSource=apiReads.length;
  await calendar.getByRole('button',{name:'显示更多日记',exact:true}).click();
  await expect(calendar.getByText('显示 22 / 22 条日记',{exact:true})).toBeVisible();
  await calendar.getByRole('button',{name:'下个月',exact:true}).click();
  await expect(calendar.getByLabel('参考日期')).toHaveValue('2026-12-13');
  await calendar.getByLabel('参考日期').fill('2026-01-01');await calendar.getByLabel('资料周期').selectOption('week');
  await expect(calendar.getByText('2025-12-29 至 2026-01-04（含首尾日）',{exact:true})).toBeVisible();
  await expect(calendar.getByText(/已保存 2 条，分布在 2 个记录日期/)).toBeVisible();
  await calendar.getByLabel('资料周期').selectOption('quarter');
  await expect(calendar.getByText('2026-01-01 至 2026-03-31（含首尾日）',{exact:true})).toBeVisible();
  await calendar.getByLabel('资料周期').selectOption('year');
  await expect(calendar.getByText('2026-01-01 至 2026-12-31（含首尾日）',{exact:true})).toBeVisible();
  await expect(calendar.getByRole('region',{name:'日期未知的日记'}).getByRole('link',{name:'Synthetic diary 3',exact:true})).toBeVisible();
  await calendar.getByLabel('参考日期').fill('2025-11-13');await calendar.getByLabel('资料周期').selectOption('day');
  const dayPeriod=periods.getByRole('button',{name:'日',exact:true});
  await dayPeriod.focus();await page.keyboard.press('Enter');
  await expect(calendar).toHaveCount(0);
  await expect(dayPeriod).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(calendar.getByLabel('参考日期')).toHaveValue('2025-11-13');
  await expect(calendar.getByText('2025-11-13 至 2025-11-13（含首尾日）',{exact:true})).toBeVisible();
  await reviewToggle.click();
  await expect(review.getByText('日记 1 条，已核对随手记 1 条。',{exact:true})).toBeVisible();
  assert.equal(apiReads.length,readsAfterSimilarSource,'period changes and checks must stay local');
  assert.deepEqual(writes,[]);
  const coverageLink=calendar.getByRole('link',{name:'Synthetic diary 1',exact:true});
  await expect(coverageLink).toHaveAttribute('href','/personal/journal?record='+current.id);
  const coverageRow=calendar.getByRole('listitem').filter({has:page.getByRole('link',{name:'Synthetic diary 1',exact:true})});
  await coverageRow.getByText('来源引用',{exact:true}).click();
  await expect(coverageRow.getByText(/读取版本：2/)).toContainText(current.source.id);
  await coverageLink.click();
  await expect(page.getByRole('article',{name:'日记原文'}).getByText('Synthetic current revision',{exact:true})).toBeVisible();
  console.log('JOURNAL_PERIOD_MATERIALS_PASS '+JSON.stringify({width,theme,timezone:'America/Los_Angeles',reviewRequests:0,writes:0,stableSource:true,independentReadback:true}));
  // A current editor draft stays mounted when local read filters change. The modal deliberately
  // blocks normal pointer access to the background, so dispatch only this filter's native event.
  await journal.getByText('历史上的今天',{exact:true}).click();
  await expect(journal.getByRole('region',{name:'历史上的今天'}).getByRole('link',{name:'Synthetic diary 70',exact:true})).toBeVisible();
  await memos.getByRole('link',{name:'Synthetic diary 70',exact:true}).click();
  await expect(memos.getByRole('article',{name:'随手记原文'})).toContainText('Exact existing memo text');
  await expect(journal.getByRole('article',{name:'日记原文'})).toHaveCount(0);
  await journal.getByText('管理日记',{exact:true}).click();
  await page.getByRole('button',{name:'新增日记',exact:true}).click();
  await page.getByRole('textbox',{name:'标题',exact:true}).fill('Synthetic unsaved title');
  await page.getByRole('textbox',{name:'正文',exact:true}).fill('Synthetic unsaved journal text');
  await calendar.getByRole('button',{name:'回到今天',exact:true,includeHidden:true}).evaluate(element=>(element as HTMLButtonElement).click());
  await expect(page.getByRole('textbox',{name:'正文',exact:true})).toHaveValue('Synthetic unsaved journal text');
  const history=page.getByRole('region',{name:'历史上的今天',exact:true,includeHidden:true});
  const originalLink=history.getByRole('link',{name:'Synthetic diary 1',exact:true,includeHidden:true});
  const before=originalReads.length;
  await page.getByRole('button',{name:'关闭编辑',exact:true}).click();
  await journal.getByText('草稿',{exact:true}).click();
  await journal.getByRole('button',{name:'Synthetic unsaved title',exact:true}).click();
  await expect(page.getByRole('textbox',{name:'正文',exact:true})).toHaveValue('Synthetic unsaved journal text');
  assert.equal(originalReads.length,before);
  assert.deepEqual(writes,[]);
  await page.getByRole('button',{name:'关闭编辑',exact:true}).click();
  await originalLink.click();
  await expect(page.getByRole('article',{name:'日记原文'}).getByText('Synthetic current revision',{exact:true})).toBeVisible();
  await page.getByText('最初保存的原文',{exact:true}).click();
  await expect(page.getByRole('article',{name:'日记原文'}).getByText('Synthetic original diary',{exact:true})).toBeVisible();
  // An independently read newer source cannot validate the older snapshot reference.
  detail={...current,revision:3,draft:{...current.draft,text:'Synthetic superseding revision'}};
  await originalLink.click();await expect(journal.getByRole('alert')).toHaveText(/版本已变化/);
  await expect(calendar).toHaveCount(0);await expect(page.getByRole('article',{name:'日记原文'})).toHaveCount(0);
  items=items.map(row=>row.id===detail.id?detail:row);
  await journal.getByRole('button',{name:'重新读取历史',exact:true}).click();
  await expect(calendar.getByRole('heading',{name:'日记日历',exact:true})).toBeVisible();
  await expect(calendar.getByLabel('参考日期')).toHaveValue('2026-11-13');
  await history.getByRole('link',{name:'Synthetic diary 1',exact:true}).click();
  await expect(page.getByRole('article',{name:'日记原文'}).getByText('Synthetic superseding revision',{exact:true})).toBeVisible();
  await expect(history.getByText('Synthetic current revision',{exact:true})).toHaveCount(0);
  wrongScope=true;await journal.getByRole('button',{name:'重新读取历史',exact:true}).click();
  await expect(calendar).toHaveCount(0);await expect(journal.getByRole('alert')).toBeVisible();
  wrongScope=false;await journal.getByRole('button',{name:'重新读取历史',exact:true}).click();await expect(calendar).toBeVisible();
  delayed=true;await journal.getByRole('button',{name:'重新读取历史',exact:true}).click();
  await expect.poll(()=>held.length).toBe(1);
  await page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});document.dispatchEvent(new Event('visibilitychange'));});
  release?.();await Promise.all(held);await expect(calendar).toHaveCount(0);
  await expect(page.getByRole('article',{name:'日记原文'})).toHaveCount(0);
  delayed=false;await page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});document.dispatchEvent(new Event('visibilitychange'));});
  await expect(calendar).toBeVisible();
  await similarToggle.click();
  const staleSimilarLink=similar.getByRole('link',{name:'Synthetic diary 1 · 日记 · 版本 3',exact:true});
  await expect(staleSimilarLink).toBeVisible();
  topicsAllowed=false;
  await staleSimilarLink.click();
  await expect(journal.getByRole('alert')).toHaveText(/主题读取权限已变化/);
  await expect(calendar.getByLabel('参考日期')).toHaveValue('2026-11-13');
  await expect(similar.getByRole('status')).toHaveText('当前无法读取关联主题。');
  await expect(similar.getByRole('link')).toHaveCount(0);
  await expect(page.getByRole('article',{name:'日记原文'})).toHaveCount(0);
  await journal.getByRole('button',{name:'重新读取历史',exact:true}).click();
  await expect(calendar.getByLabel('参考日期')).toHaveValue('2026-11-13');
  await similarToggle.click();
  await expect(similar.getByRole('status')).toHaveText('当前无法读取关联主题。');
  await expect(similar.getByRole('link')).toHaveCount(0);
  topicsAllowed=true;
  await journal.getByRole('button',{name:'重新读取历史',exact:true}).click();
  await similarToggle.click();
  await expect(staleSimilarLink).toBeVisible();
  topicsAllowed=false;
  await originalLink.click();
  await expect(journal.getByRole('article',{name:'日记原文'})).toContainText('Synthetic superseding revision');
  await expect(similar.getByRole('status')).toHaveText('当前无法读取关联主题。');
  await expect(similar.getByRole('link')).toHaveCount(0);
  topicsAllowed=true;
  await journal.getByRole('button',{name:'重新读取历史',exact:true}).click();
  await expect(calendar).toBeVisible();
  wrongScope=true;await similarToggle.click();
  await expect(calendar).toHaveCount(0);await expect(journal.getByRole('alert')).toHaveText(/本人空间已变化/);
  wrongScope=false;
  authorized=false;await journal.getByRole('button',{name:'重新读取历史',exact:true}).click();
  await expect(calendar).toHaveCount(0);await expect(journal.getByRole('alert')).toHaveText(/请登录/);
  authorized=true;items=[];await journal.getByRole('button',{name:'重新读取历史',exact:true}).click();
  await expect(calendar.getByText('当前库内没有这个周期的有日期日记。',{exact:true})).toBeVisible();
  await expect(calendar.getByText(/当前已接入 0 条日记/)).toBeVisible();
  await expect(calendar.getByRole('region',{name:'日期未知的日记'}).getByRole('link')).toHaveCount(0);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
  assert.deepEqual(external,[]);assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);await page.close();
 }
 assert.ok(!/Failed to compile|Module not found/.test(log),log);
});
