import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {on} from 'node:events';
import {cp,mkdir,mkdtemp,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {chromium,expect,type Browser,type BrowserServer,type Page} from '@playwright/test';
import {normalizePersonalFields} from '../src/personal-candidate/business.ts';
import type {PublicEntry} from '../src/platform/contracts.ts';
import {cleanupAuthThemeFixture,trackAuthThemeProcess,type FixtureProcess} from './helpers/auth-theme-fixture-lifecycle.ts';

test('the private site launches one scoped assistant on mobile and desktop and saves only through its existing todo editor',{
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
 await Promise.all(['personal','login'].map(dir=>mkdir(join(root,'app',dir),{recursive:true})));
 await Promise.all([
  ...['layout.tsx','globals.css','theme.css','personal/layout.tsx','personal/page.tsx'].map(file=>cp(join(source,'app',file),join(root,'app',file))),
  cp(join(source,'postcss.config.mjs'),join(root,'postcss.config.mjs')),cp(join(source,'src'),join(root,'src'),{recursive:true}),
  symlink(join(source,'node_modules'),join(root,'node_modules')),symlink(join(source,'components'),join(root,'components')),
 ]);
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
 let model=false, locked=false, statusOwner=ownerId, assistantSpace=spaceId;
 const previewBodies:unknown[]=[];
 await page.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname;
  if(url.origin!==origin){network.push('external');return route.abort();}
  if(!path.startsWith('/api/platform/'))return route.continue();
  if (/\/(agent|mcp|capture|chat|ai)(\/|$)/.test(path)) network.push(path);
  if (path.endsWith('/assistant/status')) return route.fulfill({json:{binding:{ownerId:statusOwner,spaceId:assistantSpace},model:{configured:model,mode:model?'approved-live':null},allowedKinds:['todo']}});
  if (path.endsWith('/assistant/preview')) {
   previewBodies.push(request.postDataJSON());
   return route.fulfill({json:{binding:{ownerId:statusOwner,spaceId:assistantSpace},preview:{fields:{title:'合成模型草稿',body:'核对原文',date:null}}}});
  }
  const access={scope:'personal-manual-candidate',ownerId,spaceId,storageVerified:true,writable:true,allowedTypes:['todo']};
  if(path.endsWith('/auth/get-session'))return locked ? route.fulfill({status:401,json:{}}) : route.fulfill({json:{user:{id:ownerId},session:{mfaVerified:true,sessionDurationMode:'fixed',sessionDurationSeconds:1800,expiresAt:new Date(Date.now()+600000).toISOString()}}});
  if(path.endsWith('/availability'))return route.fulfill({json:{configured:true,loginAllowed:true,transport:'ssh-loopback',origin}});
  if(path.endsWith('/status')&&request.method()==='GET')return route.fulfill({json:access});
  if(path.endsWith('/todo/workspace-snapshot')){
   const items=[...receipts.values()].filter(entry=>(entry.source.original as {spaceId:string}).spaceId===spaceId);
   return route.fulfill({json:{scope:'task-workspace-current-snapshot',...(url.searchParams.get('include')==='access'?{access}:{}),truncated:false,total:items.length,items,today:url.searchParams.get('today'),observedAt}});
  }
  if(path==='/api/platform/personal/todo'&&request.method()==='POST'){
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
    entry={id,kind:'todo',revision:1,draft:normalizePersonalFields('todo',input.fields) as PublicEntry['draft'],
     source:{id:crypto.randomUUID(),system:'website',externalId:id,version:1,asOf:observedAt,original:{marker:'personal-manual-v1',spaceId,type:'todo',input}},
     createdAt:observedAt,updatedAt:observedAt,syncState:'draft',externalStatus:null};
    receipts.set(key,entry);
   }
   return route.fulfill({status:duplicate?200:201,json:{entry,duplicate}});
  }
  const entry=[...receipts.values()].find(record=>path==='/api/platform/personal/todo/'+record.id);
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
 assert.deepEqual(previewBodies,[]);
 assert.deepEqual(writes,[]);

 model=true;
 await floating.click();
 await expect(input).toHaveValue(transcript);
 await assistant.getByRole('button',{name:'发送并生成草稿'}).click();
 await expect(assistant.getByRole('region',{name:'待办草稿'})).toContainText('合成模型草稿');
 assert.deepEqual(previewBodies,[{text:transcript,kind:'todo',timeZone:await page.evaluate(()=>Intl.DateTimeFormat().resolvedOptions().timeZone),confirmSend:true}]);
 await page.keyboard.press('Escape');
 await expect(assistant).toHaveCount(0);
 await floating.click();
 await expect(assistant.getByRole('region',{name:'待办草稿'})).toContainText('合成模型草稿');
 assert.equal(previewBodies.length,1);
 assert.deepEqual(writes,[]);
 await assistant.getByRole('button',{name:'核对待办'}).click();
 await expect(assistant).toHaveCount(0);
 await expect(editor.getByRole('textbox',{name:'标题',exact:true})).toHaveValue('合成模型草稿');
 await expect(editor.getByRole('textbox',{name:'正文'})).toHaveValue('核对原文');
 assert.deepEqual(writes,[]);
 await editor.getByRole('button',{name:'保存待办',exact:true}).click();
 await expect(editor).toHaveCount(0);
 await expect(floating).toBeFocused();
 assert.equal(writes.length,1);
 assert.equal(reads.length,1);

 await floating.click();
 await expect(input).toHaveValue('');
 await input.fill('只允许原空间的个人草稿');
 locked=true;
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect(assistant).toHaveCount(0);
 const unlock=page.getByRole('button',{name:'已完成登录，继续编辑'});
 await expect(unlock).toBeVisible();
 locked=false;
 await unlock.click();
 await expect(input).toHaveValue('只允许原空间的个人草稿');
 const visibility=async (value:'hidden'|'visible')=>page!.evaluate(state=>{
  Object.defineProperty(document,'visibilityState',{configurable:true,value:state});
  document.dispatchEvent(new Event('visibilitychange'));
 },value);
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
 assert.equal(writes.length,1);
 assert.deepEqual(network,[]);
 assert.deepEqual(errors,[]);
});
