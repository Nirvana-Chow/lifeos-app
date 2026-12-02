import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {cp,mkdir,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {chromium,expect} from '@playwright/test';

// Isolated synthetic rendering evidence; no account, API, persistence or owner acceptance claim.
test('OPT-IN media fields and board render on desktop/mobile and preserve owner state during moves',{
 skip:process.env.RUN_PERSONAL_MEDIA_BROWSER_TESTS!=='1'&&'Requires isolated fixture and native Chrome',timeout:180_000,
},async t=>{
 const source=resolve(import.meta.dirname,'..'),root=await mkdtemp(join(tmpdir(),'lifeos-personal-media-browser-'));
 await mkdir(join(root,'app'),{recursive:true});
 await Promise.all([cp(join(source,'src'),join(root,'src'),{recursive:true}),...['layout.tsx','globals.css','theme.css'].map(file=>cp(join(source,'app',file),join(root,'app',file))),cp(join(source,'postcss.config.mjs'),join(root,'postcss.config.mjs')),symlink(join(source,'node_modules'),join(root,'node_modules')),symlink(join(source,'components'),join(root,'components'))]);
 await writeFile(join(root,'app/page.tsx'),`'use client';
import {useState} from 'react';import {MediaFields} from '../src/personal-media/fields';import {MediaBoard} from '../src/personal-media/board';import {emptyMediaPersonal,normalizeMediaPersonalFields,type MediaPersonalFields} from '../src/personal-media/domain';import type {MediaEntry} from '../src/personal-media/projection';
export default function Page(){const [fields,setFields]=useState<MediaPersonalFields>({title:'内部合成书籍',text:'',occurredOn:null,personal:emptyMediaPersonal()}),[records,setRecords]=useState<MediaEntry[]>([]),[opened,setOpened]=useState(''),[error,setError]=useState(''),[disabled,setDisabled]=useState(false);return <main className="internal-media" style={{maxWidth:1280,margin:'auto',padding:16}}><h1>内部阅读与观影验证</h1><label><input type="checkbox" checked={disabled} onChange={event=>setDisabled(event.target.checked)}/>只读验证</label><form style={{maxWidth:700,display:'grid',gap:16}} onSubmit={event=>{event.preventDefault();try{const saved=normalizeMediaPersonalFields(fields);setRecords(rows=>[...rows,{id:'internal-'+rows.length,revision:1,fields:saved}]);setError('');}catch(error){setError((error as Error).message);}}}><label>作品名称<input style={{minHeight:44,width:'100%'}} value={fields.title} onChange={event=>setFields({...fields,title:event.target.value})}/></label><MediaFields value={fields.personal} onChange={personal=>setFields({...fields,personal})} options={{}} disabled={disabled}/><button disabled={disabled}>内部添加</button></form>{error&&<p role="alert">{error}</p>}<MediaBoard records={records} onOpenRecord={setOpened} onMoveRecord={(id,state)=>setRecords(rows=>rows.map(row=>row.id===id?{...row,fields:{...row.fields,personal:{...row.fields.personal,state}}}:row))} disabled={disabled}/><output aria-label="内部打开记录">{opened}</output><output aria-label="内部已保存字段" style={{display:'block',overflowWrap:'anywhere',fontSize:12}}>{JSON.stringify(records)}</output></main>;}
`);
 const server=spawn(process.execPath,[join(source,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','0'],{cwd:root,env:{PATH:process.env.PATH,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe']});const stopped=once(server,'exit');let log='';server.stdout.on('data',chunk=>log+=chunk);server.stderr.on('data',chunk=>log+=chunk);
 t.after(async()=>{server.kill('SIGTERM');await stopped;await rm(root,{recursive:true,force:true});});
 const origin=await new Promise<string>((accept,reject)=>{const timer=setInterval(()=>{const match=log.match(/http:\/\/127\.0\.0\.1:\d+/);if(match){clearInterval(timer);clearTimeout(timeout);accept(match[0]);}},30),timeout=setTimeout(()=>{clearInterval(timer);reject(Error('Media fixture startup timeout: '+log.slice(-1500)));},30_000);server.once('exit',()=>{clearInterval(timer);clearTimeout(timeout);reject(Error('Media fixture exited: '+log.slice(-1500)));});});
 const browser=await chromium.launch({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH});t.after(()=>browser.close());const page=await browser.newPage({viewport:{width:1366,height:1000}});page.setDefaultTimeout(10_000);const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
 await page.goto(origin,{waitUntil:'networkidle',timeout:60_000});await expect(page.getByText(/暂无阅读与观影记录/)).toBeVisible();
 await page.getByRole('combobox',{name:'阅读 / 观看状态',exact:true}).selectOption('in_progress');await page.getByLabel('作者（每行一位）',{exact:true}).fill('内部合成作者');await page.getByText('进度与个人评分',{exact:true}).click();await page.getByRole('combobox',{name:'进度单位',exact:true}).selectOption('page');await page.getByLabel('当前进度',{exact:true}).fill('0');await page.getByLabel('总量',{exact:true}).fill('200');await page.getByLabel('个人评分（0–10，可留空）',{exact:true}).fill('0');await page.getByRole('button',{name:'内部添加',exact:true}).click();
 const card=page.locator('[data-media-state="in_progress"]');await expect(card.getByRole('progressbar')).toHaveAttribute('value','0');await expect(card.getByText('个人评分 0 / 10',{exact:true})).toBeVisible();await page.getByRole('button',{name:'打开作品：内部合成书籍',exact:true}).click();await expect(page.getByLabel('内部打开记录',{exact:true})).toHaveText('internal-0');
 await page.getByRole('combobox',{name:'内部合成书籍的状态',exact:true}).selectOption('completed');await expect(page.locator('[data-media-state="completed"]')).toBeVisible();const saved=JSON.parse(await page.getByLabel('内部已保存字段',{exact:true}).innerText());assert.equal(saved[0].fields.personal.finishedOn,null);assert.deepEqual(saved[0].fields.personal.progress,{current:0,total:200,unit:'page'});
 await page.getByLabel('作品名称',{exact:true}).fill('内部合成电影');await page.getByRole('combobox',{name:'作品类型',exact:true}).selectOption('film');await page.getByRole('combobox',{name:'阅读 / 观看状态',exact:true}).selectOption('wish');await page.getByRole('button',{name:'内部添加',exact:true}).click();await page.getByRole('combobox',{name:'筛选作品',exact:true}).selectOption('book');await expect(page.getByRole('button',{name:'打开作品：内部合成电影',exact:true})).toHaveCount(0);await page.getByRole('combobox',{name:'筛选作品',exact:true}).selectOption('all');await page.getByLabel('搜索作品',{exact:true}).fill('电影');await expect(page.getByRole('button',{name:'打开作品：内部合成书籍',exact:true})).toHaveCount(0);await page.getByLabel('搜索作品',{exact:true}).fill('');
 await mkdir(join(source,'.review-results'),{recursive:true});await page.screenshot({path:join(source,'.review-results/personal-media-desktop-light.png'),fullPage:true});
 await page.setViewportSize({width:390,height:844});await page.evaluate(()=>{document.documentElement.dataset.lifeosTheme='dark';});const facts=await page.getByRole('combobox',{name:'阅读 / 观看状态',exact:true}).evaluate(node=>({font:parseFloat(getComputedStyle(node).fontSize),height:node.getBoundingClientRect().height}));assert.ok(facts.font>=16&&facts.height>=44,JSON.stringify(facts));assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await page.screenshot({path:join(source,'.review-results/personal-media-mobile-dark.png'),fullPage:true});
 const kindSelector=page.getByRole('combobox',{name:'作品类型',exact:true});
 await page.getByText('作品来源与关联',{exact:true}).click();
 for(const [kind,title] of [['music','内部合成音乐'],['photography','内部合成摄影']] as const){
  await kindSelector.selectOption(kind);
  await page.getByLabel('作品名称',{exact:true}).fill(title);
  const state=page.getByRole('combobox',{name:'记录状态',exact:true});
  await expect(state.getByRole('option',{name:'未开始',exact:true})).toHaveCount(1);
  await state.selectOption('wish');
  const provider=page.getByRole('combobox',{name:'资料来源',exact:true});
  await expect(provider.getByRole('option')).toHaveCount(1);
  await expect(provider).toHaveValue('manual');
  await page.getByLabel('作品来源网址',{exact:true}).fill('https://example.invalid/reference');
  await page.getByRole('button',{name:'内部添加',exact:true}).click();
  await page.getByRole('combobox',{name:'筛选作品',exact:true}).selectOption(kind);
  const action=page.getByRole('button',{name:'打开作品：'+title,exact:true});
  await expect(action).toBeVisible();
  await action.click();
  const results=JSON.parse(await page.getByLabel('内部已保存字段',{exact:true}).innerText());
  const current=results.find((record:{fields:{title:string}})=>record.fields.title===title);
  assert.equal(current.fields.personal.mediaKind,kind);
  assert.equal(current.fields.personal.external.url,'https://example.invalid/reference');
 }
 await kindSelector.selectOption('film');
 await page.getByRole('combobox',{name:'筛选作品',exact:true}).selectOption('all');
 await page.getByLabel('只读验证',{exact:true}).check();await expect(page.getByRole('combobox',{name:'阅读 / 观看状态',exact:true})).toBeDisabled();await expect(page.getByRole('combobox',{name:'内部合成书籍的状态',exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'打开作品：内部合成书籍',exact:true})).toBeEnabled();assert.deepEqual(errors,[]);
});
