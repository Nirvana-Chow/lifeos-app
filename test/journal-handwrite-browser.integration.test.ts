import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp,mkdir,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium,expect} from '@playwright/test';
import {createPersonalPlatformHandler} from '../src/personal-candidate/runtime-http.ts';
import {MemoryPort} from './helpers/platform.ts';
import {journalRoutineTemplate} from '../src/personal-journal/routine.ts';

test('OPT-IN actual records entry keeps journal drafts and verifies manual saves and edits',{
 skip:process.env.RUN_JOURNAL_HANDWRITE_BROWSER!=='1'&&'Requires isolated Next and Chromium',timeout:240000,
},async t=>{
 const source=resolve(import.meta.dirname,'..'),root=await mkdtemp(join(tmpdir(),'lifeos-journal-handwrite-'));
 await mkdir(join(root,'app/personal/journal'),{recursive:true});
 await mkdir(join(root,'app/personal/[...section]'),{recursive:true});
 await mkdir(join(root,'app/login'),{recursive:true});
 await Promise.all([
  ...['layout.tsx','globals.css','theme.css','personal/layout.tsx','personal/journal/page.tsx','personal/[...section]/page.tsx'].map(name=>cp(join(source,'app',name),join(root,'app',name))),
  cp(join(source,'src'),join(root,'src'),{recursive:true}),cp(join(source,'postcss.config.mjs'),join(root,'postcss.config.mjs')),
  symlink(join(source,'node_modules'),join(root,'node_modules')),symlink(join(source,'components'),join(root,'components')),
 ]);
 await writeFile(join(root,'app/login/page.tsx'),'export default function Page(){return <h1>Synthetic sign in</h1>}');
 await writeFile(join(root,'src/platform/runtime.ts'),`
  export const readPlatformPagePrincipal=async (headers:Headers)=>headers.get('cookie')?.includes('handwrite-fixture=owner')?{userId:'journal-owner'}:null;
  export const readPlatformLoginCapability=async()=>({sessionDuration:true});
 `);
 const child=spawn(process.execPath,[join(source,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','0'],{
  cwd:root,env:{PATH:process.env.PATH,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe'],
 });
 const stopped=once(child,'exit');
 let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
 t.after(async()=>{try{await browser?.close();}finally{if(child.exitCode===null)child.kill('SIGTERM');await stopped;await rm(root,{recursive:true,force:true});}});
 let log='';child.stderr.on('data',chunk=>{log=(log+String(chunk)).slice(-4000);});
 const origin=await new Promise<string>((done,fail)=>{
  const timer=setTimeout(()=>fail(Error(log||'Fixture startup timeout')),30000);
  child.once('exit',()=>{clearTimeout(timer);fail(Error(log||'Fixture exited'));});
  child.stdout.on('data',chunk=>{const address=String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/);if(address){clearTimeout(timer);done(address[0]);}});
 });
 browser=await chromium.launch({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH});
 const context=await browser.newContext({viewport:{width:1365,height:900},timezoneId:'America/Los_Angeles'});
 const page=await context.newPage();
 const url=origin+'/personal/journal';
 const thoughtUrl=url+'?compose=thought';
 await page.goto(url,{waitUntil:'domcontentloaded',timeout:90000});
 await expect(page.getByRole('heading',{name:'Synthetic sign in'})).toBeVisible();
 await context.addCookies([{name:'handwrite-fixture',value:'owner',url:origin}]);
 const config={ownerId:'journal-owner',ownerEmail:'fixture@example.test',spaceId:'journal-space',baseURL:origin,
  databaseName:'fixture',approval:'personal-manual-v1',allowedTypes:['todo','journal','topic']} as const;
 const repo=new MemoryPort();
 repo.readCurrentSnapshot=async owner=>structuredClone([...repo.rows.values()].filter(row=>row.ownerId===owner));
 let writable=false,mfa=true,topicsAllowed=true,failSnapshot=false,failDetail=false,detailReadCount=0;
 let denyThoughtRead:{path:string;status:401|403}|null=null;
 let holdHistory:Promise<void>|undefined;
 let supersedeNextPatch=false;
 const handler=createPersonalPlatformHandler({config,repository:repo,storageVerified:true,
  sessions:{read:async()=>({userId:config.ownerId,email:config.ownerEmail})},assertWritable:async()=>{if(!writable)throw Error('Fixture is read only');}});
 const compete=(url:string,command:{fields:{text:string};expectedRevision:number},key:string)=>handler(new Request(url,{
  method:'PATCH',headers:{'content-type':'application/json','idempotency-key':key,'host':new URL(origin).host,origin},
  body:JSON.stringify(command),
 }));
 const commands:{method:string;key:string;body:string}[]=[];
 const external:string[]=[],errors:string[]=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',async route=>{
  const request=route.request(),target=new URL(request.url()),path=target.pathname;
  if(target.origin!==origin){external.push(target.origin);return route.abort();}
  if(!path.startsWith('/api/platform/'))return route.continue();
  if(path.startsWith('/api/platform/install/'))return route.fulfill({status:404,body:''});
  if(path==='/api/platform/status')return route.fulfill({json:{scope:'personal-manual-candidate',ownerId:config.ownerId,spaceId:config.spaceId}});
  if(path.endsWith('/auth/get-session'))return route.fulfill({json:{session:{mfaVerified:mfa,sessionDurationMode:'fixed',sessionDurationSeconds:3600,expiresAt:new Date(Date.now()+3600000).toISOString()}}});
  if(request.method()==='GET'&&denyThoughtRead&&path===denyThoughtRead.path)
   return route.fulfill({status:denyThoughtRead.status,contentType:'text/plain',body:'Synthetic authorization rejection'});
  if(path.endsWith('/journal/snapshot')){
   if(holdHistory)await holdHistory;
   if(failSnapshot)return route.fulfill({status:503,json:{}});
  }
  if(request.method()==='GET'&&/\/journal\/[0-9a-f-]+$/.test(path)){
   detailReadCount++;
   if(failDetail)return route.fulfill({status:503,json:{}});
  }
  const body=request.postData()??undefined;
  if(request.method()!=='GET'){
   assert.match(path,/\/personal\/journal(?:\/[0-9a-f-]+)?$/);
   commands.push({method:request.method(),key:request.headers()['idempotency-key'],body:body??''});
  }
  const response=await handler(new Request(target,{method:request.method(),headers:{...request.headers(),host:target.host},...(body?{body}:{})}));
  if(supersedeNextPatch&&request.method()==='PATCH'&&response.ok){
   supersedeNextPatch=false;
   const command=JSON.parse(body!);
   command.expectedRevision++;
   command.fields.text='Synthetic newer text before receipt readback';
   const competing=await compete(target.href,command,'synthetic-newer-readback');
   assert.equal(competing.status,200);
  }
  if(path==='/api/platform/personal/status'&&response.ok&&!topicsAllowed){
   const status=await response.json();
   return route.fulfill({status:response.status,json:{...status,allowedTypes:status.allowedTypes.filter((type:string)=>type!=='topic')}});
  }
  return route.fulfill({status:response.status,json:await response.json()});
 });
 await page.goto(url,{waitUntil:'domcontentloaded',timeout:90000});
 const journal=page.getByRole('region',{name:'日记',exact:true});
 const memos=page.getByRole('region',{name:'Memos',exact:true});
 const write=journal.getByRole('button',{name:'写日记',exact:true});
 const newMemo=memos.getByRole('button',{name:'新增随手记',exact:true});
 await expect(journal.getByText(/北京时间/)).toBeVisible({timeout:30000});
 await expect(write).toHaveCount(0);
 await expect(newMemo).toHaveCount(0);
 await expect(memos.getByRole('link',{name:'查看每日活动 · 记录与开发'})).toHaveAttribute('href','/personal/activity');
 const thoughtEditor=page.getByRole('dialog',{name:'新增思考',exact:true});
 await page.goto(thoughtUrl,{waitUntil:'domcontentloaded'});
 await expect(journal.getByText('当前没有新增思考权限。',{exact:true})).toBeVisible();
 await expect(thoughtEditor).toHaveCount(0);
 writable=true;
 await page.goto(url,{waitUntil:'domcontentloaded'});
 await expect(newMemo).toBeVisible({timeout:10000});
 const showTags=memos.getByRole('button',{name:'按标签查找',exact:true});
 await showTags.click();
 await expect(memos.getByText('当前记录还没有已核验的标签。',{exact:true})).toBeVisible();
 await expect(newMemo).toBeVisible();
 await showTags.click();
 writable=false;
 await showTags.click();
 await expect(memos.getByText('当前记录还没有已核验的标签。',{exact:true})).toBeVisible();
 await expect(newMemo).toHaveCount(0,{timeout:5000});
 assert.equal(commands.length,0);
 writable=true;
 await journal.getByRole('button',{name:'重新读取历史',exact:true}).click();
 await expect(newMemo).toBeVisible();
 topicsAllowed=false;
 await showTags.click();
 await expect(memos.getByText('当前无法核对记录标签。',{exact:true})).toBeVisible();
 await expect(newMemo).toHaveCount(0,{timeout:5000});
 assert.equal(commands.length,0);
 topicsAllowed=true;
 await journal.getByRole('button',{name:'重新读取历史',exact:true}).click();
 await newMemo.click();
 await expect(thoughtEditor).toBeVisible();
 await expect(page).toHaveURL(url);
 assert.equal(commands.length,0);
 const thoughtTitleInput=thoughtEditor.getByLabel('标题',{exact:true});
 const thoughtBodyInput=thoughtEditor.getByLabel('正文',{exact:true});
 const recheck=thoughtEditor.getByRole('button',{name:'重新核对标签',exact:true});
 const recheckEditor=journal.getByRole('button',{name:'重新读取日记编辑器',exact:true});
 const deniedDraft='Synthetic unsaved draft after lost authorization';
 await thoughtTitleInput.fill('Synthetic thought after authorization loss');
 await thoughtBodyInput.fill(deniedDraft);
 denyThoughtRead={path:'/api/platform/personal/status',status:401};
 await recheck.click();
 await expect(thoughtEditor).toHaveCount(0);
 assert.equal(await page.getByRole('textbox').evaluateAll((fields,text)=>fields.some(field=>'value'in field&&field.value===text),deniedDraft),false);
 assert.equal(commands.length,0);
 await expect(recheckEditor).toBeEnabled();
 denyThoughtRead=null;
 await recheckEditor.click();
 await expect(thoughtBodyInput).toHaveValue(deniedDraft);
 await expect(thoughtEditor.getByRole('link',{name:'打开标签录入'})).toHaveAttribute('href','/personal/edit?type=topic');
 await expect(thoughtEditor).toContainText('新建名为「思考」的标签');
 await expect(thoughtEditor.getByRole('button',{name:'保存',exact:true})).toBeDisabled();
 await thoughtEditor.getByRole('button',{name:'关闭编辑',exact:true}).click();
 assert.equal(commands.length,0);
 await page.goto(url,{waitUntil:'domcontentloaded'});
 writable=true;mfa=false;
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect(page.getByText('登录已到期或需要重新验证',{exact:true})).toBeVisible();
 await expect(write).toBeHidden();
 await expect(newMemo).toBeHidden();
 mfa=true;
 await page.goto(url,{waitUntil:'domcontentloaded',timeout:90000});
 await expect(journal.getByText(/北京时间/)).toBeVisible({timeout:30000});
 await expect(write).toBeEnabled({timeout:15000});
 let releaseHistory=()=>{};
 holdHistory=new Promise<void>(resolve=>{releaseHistory=resolve;});
 try{
  await journal.getByRole('button',{name:'重新读取历史',exact:true}).click();
  await expect(write).toBeDisabled();
  await expect(page.getByRole('dialog',{name:'新增日记',exact:true})).toHaveCount(0);
 }finally{holdHistory=undefined;releaseHistory();}
 await write.click({timeout:15000});
 const editor=page.getByRole('dialog',{name:'新增日记',exact:true});
 await expect(editor.getByRole('button',{name:'本篇正文自动保存'})).toHaveCount(0);
 const title='Synthetic hand-written journal',original='Synthetic original body\nSecond line stays intact.';
 await expect(editor.getByLabel('记录日期')).not.toHaveValue('');
 await expect(editor.getByLabel('正文',{exact:true})).toHaveValue('');
 await editor.getByLabel('标题',{exact:true}).fill(title);
 await editor.getByLabel('正文',{exact:true}).fill(original);
 await expect(editor.getByRole('button',{name:'使用「计划／发生／总结」提纲',exact:true})).toBeDisabled();
 const visibility=(state:'hidden'|'visible')=>page.evaluate(value=>{
  Object.defineProperty(document,'visibilityState',{configurable:true,value});
  document.dispatchEvent(new Event('visibilitychange'));
 },state);
 failSnapshot=true;
 await visibility('hidden');await expect(editor).toBeHidden();
 await visibility('visible');
 await expect(journal.getByRole('button',{name:'重新读取日记编辑器'})).toBeVisible();
 assert.equal(commands.length,0);
 failSnapshot=false;
 await journal.getByRole('button',{name:'重新读取日记编辑器'}).click();
 await expect(editor.getByLabel('正文',{exact:true})).toHaveValue(original);
 await expect(editor.getByLabel('标题',{exact:true})).toHaveValue(title);
 await page.setViewportSize({width:390,height:844});
 assert.ok(await editor.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
 failDetail=true;
 await editor.getByRole('button',{name:'保存',exact:true}).click();
 await expect(editor.getByRole('alert')).toContainText('保存结果尚未确认');
 assert.equal(commands.length,1);
 failDetail=false;
 await editor.getByRole('button',{name:'继续上次保存（日记）'}).click();
 await expect(editor).toBeHidden();
 await expect(journal.getByRole('link',{name:title,exact:true})).toBeVisible({timeout:15000});
 assert.equal(commands.length,2);assert.deepEqual(commands[0],commands[1]);
 assert.equal(repo.rows.size,1);assert.ok(detailReadCount>=2);
 await page.reload({waitUntil:'domcontentloaded',timeout:90000});
 await journal.getByRole('link',{name:title,exact:true}).click();
 await expect(journal.getByRole('article',{name:'日记原文'})).toContainText('Second line stays intact.');
 await journal.getByText('管理日记',{exact:true}).click();
 await journal.getByRole('button',{name:title,exact:true}).click();
 const edit=page.getByRole('dialog',{name:'编辑日记',exact:true});
 await expect(edit.getByLabel('正文',{exact:true})).toHaveValue(original);
 const legacyText='## 计划\nLegacy plan\n## 发生\nLegacy unmarked section\n## 总结\nLegacy summary';
 await edit.getByLabel('正文',{exact:true}).fill(legacyText);
 await edit.getByRole('button',{name:'保存',exact:true}).click();
 await expect(edit).toBeHidden();
 await journal.getByRole('link',{name:title,exact:true}).click();
 await expect(journal.getByRole('article',{name:'日记原文'})).toContainText('Legacy unmarked section');
 await expect(journal.getByText('查看当前原文',{exact:true})).toHaveCount(0);
 await journal.getByText('最初保存的原文',{exact:true}).click();
 await expect(journal.getByRole('article',{name:'日记原文'})).toContainText('Second line stays intact.');
 assert.equal(commands.length,3);assert.equal(commands[2].method,'PATCH');assert.equal(repo.rows.size,1);

 const routineTitle='Synthetic routine journal';
 const plan='Synthetic plan for later',happened='Synthetic recorded occurrence',summary='Synthetic hand-written summary';
 const planOnly=journalRoutineTemplate.replace('## 计划\n','## 计划\n'+plan+'\n');
 const routine=planOnly.replace('## 发生\n','## 发生\n'+happened+'\n')+summary;
 await write.click();
 await editor.getByLabel('标题',{exact:true}).fill(routineTitle);
 await editor.getByRole('button',{name:'使用「计划／发生／总结」提纲',exact:true}).click();
 await expect(editor.getByLabel('正文',{exact:true})).toBeFocused();
 await expect(editor.getByLabel('正文',{exact:true})).toHaveValue(journalRoutineTemplate);
 await editor.getByRole('button',{name:'保存',exact:true}).click();
 await expect(editor.getByRole('alert')).toHaveText('请至少填写一段日记内容。');
 assert.equal(commands.length,3);
 await editor.getByLabel('正文',{exact:true}).fill(planOnly);
 await editor.getByRole('button',{name:'保存',exact:true}).click();
 await expect(editor).toBeHidden();
 await expect(journal.getByRole('link',{name:routineTitle,exact:true})).toBeVisible({timeout:15000});
 const occurrenceToggle=journal.getByText('查看日记里写下的发生事项',{exact:true});
 const occurrence=occurrenceToggle.locator('..');
 await occurrenceToggle.click();
 await expect(occurrence).toContainText('当天日记中暂无已填写的「发生」段落。');
 await expect(occurrence).not.toContainText(plan);
 await expect(occurrence).not.toContainText('Legacy unmarked section');
 await page.setViewportSize({width:1365,height:900});
 await journal.getByRole('button',{name:routineTitle,exact:true}).click();
 await edit.getByLabel('正文',{exact:true}).fill(journalRoutineTemplate);
 await edit.getByRole('button',{name:'保存',exact:true}).click();
 await expect(edit.getByRole('alert')).toHaveText('请至少填写一段日记内容。');
 assert.equal(commands.length,4);
 await edit.getByLabel('正文',{exact:true}).fill(routine);
 await edit.getByRole('button',{name:'保存',exact:true}).click();
 await expect(edit).toBeHidden();
 await expect(occurrence.getByText(happened,{exact:true})).toBeVisible();
 await expect(occurrence).not.toContainText(plan);
 await expect(occurrence).not.toContainText(summary);
 await page.reload({waitUntil:'domcontentloaded',timeout:90000});
 await journal.getByRole('link',{name:routineTitle,exact:true}).click({timeout:30000});
 const routineOriginal=journal.getByRole('article',{name:'日记原文'});
 await expect(routineOriginal.getByText(plan,{exact:true})).toBeVisible();
 await expect(routineOriginal.getByText(summary,{exact:true})).toBeVisible();
 await routineOriginal.getByText('查看当前原文',{exact:true}).click();
 assert.equal(await routineOriginal.getByText('查看当前原文',{exact:true}).locator('..').locator('p').textContent(),routine);
 assert.equal(commands.length,5);assert.equal(repo.rows.size,2);

 await page.goto(origin+'/personal/records',{waitUntil:'networkidle',timeout:90000});
 await expect(page).toHaveURL(url);
 await expect(journal.getByRole('link',{name:title,exact:true})).toBeVisible();
 const staleRecord='11111111-1111-4111-8111-111111111111';
 const beforeStaleRead=detailReadCount;
 await page.goto(url+'?record='+staleRecord,{waitUntil:'networkidle',timeout:90000});
 await expect(journal.getByRole('alert')).toContainText('日记已不在当前快照中');
 await expect(journal.getByRole('link',{name:title,exact:true})).toBeVisible();
 await expect(journal.getByRole('article',{name:'日记原文'})).toHaveCount(0);
 assert.equal(detailReadCount,beforeStaleRead);
 await journal.getByRole('link',{name:title,exact:true}).click();
 await expect(journal.getByRole('article',{name:'日记原文'})).toContainText('Legacy unmarked section');
 await page.setViewportSize({width:390,height:844});
 await journal.getByText('管理日记',{exact:true}).click();
 const openExisting=()=>journal.getByRole('button',{name:title,exact:true}).click();
 const body=edit.getByLabel('正文',{exact:true});
 const autosave=edit.getByRole('button',{name:'本篇正文自动保存',exact:true});
 const pause=()=>delay(1450);
 await openExisting();
 await expect(autosave).toHaveAttribute('aria-pressed','false');
 const draft='Synthetic change before consent';
 await body.fill(draft);
 await pause();
 assert.equal(commands.length,5);
 await autosave.press('Space');
 await expect(autosave).toHaveAttribute('aria-pressed','true');
 await body.dispatchEvent('compositionstart');
 await body.fill('Synthetic composing');
 await pause();
 assert.equal(commands.length,5);
 await body.fill('Synthetic committed composition');
 await body.evaluate(node=>(node as HTMLTextAreaElement).setSelectionRange(4,12,'backward'));
 await body.dispatchEvent('compositionend');
 await expect(edit.getByRole('status',{name:''}).filter({hasText:'正文已自动保存'})).toBeVisible();
 await expect(body).toBeFocused();
 assert.deepEqual(await body.evaluate(node=>{
  const input=node as HTMLTextAreaElement;
  return [input.selectionStart,input.selectionEnd,input.selectionDirection];
 }),[4,12,'backward']);
 assert.equal(commands.length,6);
 const bodyWrite=commands[5];
 assert.equal(bodyWrite.method,'PATCH');
 assert.equal(JSON.parse(bodyWrite.body).expectedRevision,2);
 assert.equal(JSON.parse(bodyWrite.body).fields.text,'Synthetic committed composition');
 await pause();
 assert.equal(commands.length,6);
 await expect(edit.getByText('历史版本（3）',{exact:true})).toBeVisible();

 const editorTitle=edit.getByLabel('标题',{exact:true});
 await editorTitle.fill('Synthetic unsaved title');
 await body.fill('Synthetic disabled draft');
 await pause();
 assert.equal(commands.length,6,'unsaved metadata stays manual');
 await editorTitle.fill(title);
 await autosave.click();
 await expect(autosave).toHaveAttribute('aria-pressed','false');
 await pause();
 assert.equal(commands.length,6,'explicitly disabling cancels the queued write');
 await visibility('hidden');await expect(edit).toBeHidden();
 await visibility('visible');
 await expect(body).toHaveValue('Synthetic disabled draft');
 await expect(autosave).toHaveAttribute('aria-pressed','false');
 await pause();
 assert.equal(commands.length,6,'returning to the editor does not restore write consent');

 const savedRow=[...repo.rows.values()].find(row=>row.revision===3)!;
 assert.ok(savedRow);
 const competingCommand=JSON.parse(bodyWrite.body);
 competingCommand.fields.text='Synthetic text from a competing tab';
 competingCommand.expectedRevision=3;
 const concurrent=await compete(origin+'/api/platform/personal/journal/'+savedRow.id,competingCommand,'synthetic-competing-tab');
 assert.equal(concurrent.status,200);
 await autosave.click();
 await expect(edit.getByRole('alert')).toContainText('版本冲突');
 await expect(body).toHaveValue('Synthetic disabled draft');
 await expect(autosave).toHaveAttribute('aria-pressed','false');
 await expect(autosave).toBeDisabled();
 await pause();
 assert.equal(commands.length,7);
 assert.equal(JSON.parse(commands[6].body).expectedRevision,3);
 assert.equal(repo.rows.get(savedRow.id)?.revision,4);
 page.once('dialog',dialog=>dialog.accept());
 await edit.getByRole('button',{name:'取消',exact:true}).click();
 await openExisting();
 await expect(body).toHaveValue('Synthetic text from a competing tab');
 await expect(autosave).toBeEnabled();
 await expect(autosave).toHaveAttribute('aria-pressed','false');

 await page.setViewportSize({width:1365,height:900});
 await autosave.click();
 await body.fill('Synthetic uncertain receipt');
 failDetail=true;
 await expect(edit.getByRole('alert')).toContainText('保存结果尚未确认');
 assert.equal(commands.length,8);
 assert.equal(JSON.parse(commands[7].body).expectedRevision,4);
 await expect(autosave).toHaveAttribute('aria-pressed','false');
 await expect(body).toBeDisabled();
 failDetail=false;
 page.once('dialog',dialog=>dialog.accept());
 await page.reload({waitUntil:'domcontentloaded',timeout:90000});
 await journal.getByRole('button',{name:'继续上次保存（日记）'}).click({timeout:30000});
 await expect(journal.getByText('上次的日记已保存',{exact:true})).toBeVisible();
 assert.equal(commands.length,9);
 assert.deepEqual(commands[8],commands[7]);
 assert.equal(repo.rows.get(savedRow.id)?.revision,5);
 await journal.getByRole('link',{name:title,exact:true}).click();
 await expect(journal.getByRole('article',{name:'日记原文'})).toContainText('Synthetic uncertain receipt');
 await journal.getByText('管理日记',{exact:true}).click();
 await openExisting();
 await expect(autosave).toHaveAttribute('aria-pressed','false');
 await autosave.click();
 await body.fill('Synthetic explicit save cancels the timer');
 await edit.getByRole('button',{name:'保存',exact:true}).click();
 await expect(edit).toBeHidden();
 await pause();
 assert.equal(commands.length,10);
 assert.equal(JSON.parse(commands[9].body).expectedRevision,5);
 await openExisting();
 await expect(autosave).toHaveAttribute('aria-pressed','false');
 await autosave.click();
 supersedeNextPatch=true;
 await body.fill('Synthetic auto receipt superseded by a newer version');
 await expect(edit.getByText('本次自动保存已确认。另有较新版本，请重新打开核对。',{exact:true})).toBeVisible();
 assert.equal(commands.length,11);
 assert.equal(JSON.parse(commands[10].body).expectedRevision,6);
 assert.equal(repo.rows.get(savedRow.id)?.revision,8);
 await expect(autosave).toBeDisabled();
 await expect(autosave).toHaveAttribute('aria-pressed','false');
 await edit.getByRole('button',{name:'取消',exact:true}).click();
 await openExisting();
 await expect(autosave).toBeEnabled();
 await expect(autosave).toHaveAttribute('aria-pressed','false');
 await expect(body).toHaveValue('Synthetic newer text before receipt readback');

 // Closing an opted-in editor before debounce must neither change this record nor arm the next editor.
 await autosave.click();
 await body.fill('Synthetic unsent text discarded on close');
 page.once('dialog',dialog=>dialog.accept());
 await page.keyboard.press('Escape');
 await expect(edit).toBeHidden();
 await journal.getByRole('button',{name:routineTitle,exact:true}).click();
 await expect(body).toHaveValue(routine);
 await expect(autosave).toHaveAttribute('aria-pressed','false');
 await pause();
 assert.equal(commands.length,11);
 assert.equal(repo.rows.get(savedRow.id)?.revision,8);

 await page.goto(url,{waitUntil:'domcontentloaded'});
 await newMemo.click();
 const thoughtTitle='Synthetic overview thought';
 const thoughtBody='Synthetic thought body';
 await thoughtEditor.getByLabel('标题',{exact:true}).fill(thoughtTitle);
 await thoughtEditor.getByLabel('正文',{exact:true}).fill(thoughtBody);
 await expect(thoughtEditor.getByRole('button',{name:'保存',exact:true})).toBeDisabled();
 assert.equal(commands.length,11);

 const tagResult=await handler(new Request(origin+'/api/platform/personal/topic',{
  method:'POST',headers:{origin,host:new URL(origin).host,'content-type':'application/json','idempotency-key':'synthetic-thought-topic'},
  body:JSON.stringify({spaceId:config.spaceId,confirmed:true,fields:{title:'思考',text:'',occurredOn:null,personal:{type:'topic'}}}),
 }));
 assert.equal(tagResult.status,201);
 const {entry:tag}=await tagResult.json();
 const tagSelect=thoughtEditor.getByRole('combobox',{name:'思考标签',exact:true});
 await expect(page).toHaveURL(url);
 await recheck.click();
 await expect(tagSelect.getByRole('option',{name:'思考 · 版本 1',exact:true})).toHaveCount(1);
 await expect(thoughtEditor.getByLabel('正文',{exact:true})).toHaveValue(thoughtBody);
 await tagSelect.selectOption({label:'思考 · 版本 1'});
 denyThoughtRead={path:'/api/platform/personal/topic/snapshot',status:403};
 await recheck.click();
 await expect(thoughtEditor).toHaveCount(0);
 await expect(tagSelect).toHaveCount(0);
 assert.equal(await page.getByRole('textbox').evaluateAll((fields,text)=>fields.some(field=>'value'in field&&field.value===text),thoughtBody),false);
 await expect(recheckEditor).toBeEnabled();
 const blockedAgain=page.waitForResponse(response=>response.url().endsWith('/personal/topic/snapshot')&&response.status()===403);
 await recheckEditor.click();
 await blockedAgain;
 await expect(recheckEditor).toBeEnabled();
 await expect(thoughtEditor).toHaveCount(0);
 assert.equal(commands.length,11);
 denyThoughtRead=null;
 await recheckEditor.click();
 await expect(thoughtBodyInput).toHaveValue(thoughtBody);
 await expect(thoughtEditor.getByRole('button',{name:'保存',exact:true})).toBeDisabled();
 await recheck.click();
 await tagSelect.selectOption({label:'思考 · 版本 1'});
 const revise=await handler(new Request(origin+'/api/platform/personal/topic/'+tag.id,{
  method:'PATCH',headers:{origin,host:new URL(origin).host,'content-type':'application/json','idempotency-key':'synthetic-revise-thought-topic'},
  body:JSON.stringify({spaceId:config.spaceId,confirmed:true,expectedRevision:tag.revision,
   fields:{title:'思考',text:'Synthetic label review',occurredOn:null,personal:{type:'topic'}}}),
 }));
 assert.equal(revise.status,200);
 const {entry:revised}=await revise.json();
 assert.equal(commands.length,11);
 await thoughtEditor.getByRole('button',{name:'保存',exact:true}).click();
 await expect(thoughtEditor.getByRole('alert')).toContainText('关联版本冲突');
 await expect(thoughtEditor.getByRole('button',{name:'保存',exact:true})).toBeDisabled();
 assert.equal(commands.length,12);
 assert.ok(![...repo.rows.values()].some(row=>'title'in row.draft&&row.draft.title===thoughtTitle));
 await recheck.click();
 await expect(tagSelect.getByRole('option',{name:'思考 · 版本 2',exact:true})).toHaveCount(1);
 await expect(tagSelect).toHaveValue('');
 await expect(thoughtEditor.getByLabel('标题',{exact:true})).toHaveValue(thoughtTitle);
 await expect(thoughtEditor.getByLabel('正文',{exact:true})).toHaveValue(thoughtBody);
 await tagSelect.selectOption({label:'思考 · 版本 2'});
 const beforeThoughtRead=detailReadCount;
 await thoughtEditor.getByRole('button',{name:'保存',exact:true}).click();
 await expect(thoughtEditor).toHaveCount(0);
 await expect(memos.getByRole('link',{name:thoughtTitle,exact:true})).toBeVisible();
 assert.equal(commands.length,13);
 assert.ok(detailReadCount>beforeThoughtRead);
 assert.deepEqual(JSON.parse(commands[12].body).fields.personal.links.topics,[{
  id:tag.id,sourceId:tag.source.id,revision:revised.revision,
 }]);
 assert.equal(JSON.parse(commands[12].body).fields.title,thoughtTitle);
 const savedThoughtLink=page.getByRole('link',{name:thoughtTitle,exact:true});
 const savedThought=memos.getByRole('listitem').filter({has:savedThoughtLink});
 const shortPreview=savedThought.getByText(thoughtBody,{exact:true});
 const beforePreviewRead=detailReadCount;
 await page.reload({waitUntil:'domcontentloaded'});
 await expect(thoughtEditor).toHaveCount(0);
 await expect(newMemo).toBeVisible();
 await expect(savedThought).toBeVisible();
 await expect(shortPreview).toBeVisible();
 assert.equal(detailReadCount,beforePreviewRead);
 writable=false;
 await memos.getByRole('link',{name:thoughtTitle,exact:true}).click();
 await expect(memos.getByRole('article',{name:'随手记原文'})).toContainText('Synthetic thought body');
 await expect(newMemo).toHaveCount(0);
 await expect(shortPreview).toBeVisible();
 assert.equal(commands.length,13);
 writable=true;
 await journal.getByRole('button',{name:'重新读取历史',exact:true}).click();
 await expect(newMemo).toBeVisible();
 topicsAllowed=false;
 await memos.getByRole('link',{name:thoughtTitle,exact:true}).click();
 await expect(memos.getByRole('article',{name:'随手记原文'})).toContainText('Synthetic thought body');
 await expect(newMemo).toHaveCount(0);
 await expect(shortPreview).toHaveCount(0);
 await expect(memos.getByRole('heading',{name:'随手记原文',exact:true})).toBeFocused();
 await memos.getByRole('button',{name:'关闭原文',exact:true}).click();
 await expect(savedThoughtLink).toBeFocused();
 assert.equal(commands.length,13);
 topicsAllowed=true;
 await journal.getByRole('button',{name:'重新读取历史',exact:true}).click();
 await expect(newMemo).toBeVisible();
 await expect(shortPreview).toBeVisible();
 await memos.getByRole('link',{name:thoughtTitle,exact:true}).click();
 await expect(memos.getByRole('article',{name:'随手记原文'})).toContainText('Synthetic thought body');

 await page.setViewportSize({width:390,height:844});
 await page.goto(url,{waitUntil:'domcontentloaded'});
 await newMemo.click();
 await expect(page).toHaveURL(url);
 const retainedTitle='Synthetic unfinished thought for the draft list';
 const retainedEnding='Read this only in the complete original.';
 const retainedMarkup='<img data-memo-preview=synthetic>';
 const retainedBody='\n \n  Synthetic unfinished thought\t for the draft list  \n'+retainedMarkup+' '+'长'.repeat(200)+' '+retainedEnding;
 await thoughtBodyInput.fill(retainedBody);
 await expect(thoughtTitleInput).toHaveValue('');
 await expect(thoughtTitleInput).toHaveAttribute('placeholder',retainedTitle);
 await tagSelect.selectOption({label:'思考 · 版本 2'});
 await page.keyboard.press('Escape');
 await expect(thoughtEditor).toHaveCount(0);
 assert.equal(commands.length,13);
 await page.reload({waitUntil:'domcontentloaded'});
 await journal.getByText('草稿',{exact:true}).click();
 await journal.getByRole('button',{name:'未命名思考',exact:true}).click();
 await expect(thoughtBodyInput).toHaveValue(retainedBody);
 await expect(thoughtTitleInput).toHaveValue('');
 await expect(thoughtTitleInput).toHaveAttribute('placeholder',retainedTitle);
 await expect(tagSelect.locator('option:checked')).toHaveText('思考 · 版本 2');
 const beforeUntitledRead=detailReadCount;
 failDetail=true;
 await thoughtEditor.getByRole('button',{name:'保存',exact:true}).click();
 await expect(thoughtEditor.getByRole('alert')).toContainText('保存结果尚未确认');
 assert.equal(commands.length,14);
 failDetail=false;
 await thoughtEditor.getByRole('button',{name:'继续上次保存（日记）'}).click();
 await expect(thoughtEditor).toHaveCount(0);
 await expect(journal.getByRole('button',{name:'未命名思考',exact:true})).toHaveCount(0);
 const untitled=memos.getByRole('link',{name:retainedTitle,exact:true});
 await expect(untitled).toBeVisible();
 const retainedRow=memos.getByRole('listitem').filter({has:page.getByRole('link',{name:retainedTitle,exact:true})});
 const retainedPreview=retainedRow.getByText(retainedMarkup);
 await expect(retainedPreview).toBeVisible();
 const previewText=(await retainedPreview.textContent())??'';
 assert.ok(previewText.startsWith(retainedTitle+' '+retainedMarkup));
 assert.ok(previewText.endsWith('…')&&Array.from(previewText).length<=161);
 await expect(retainedRow).not.toContainText(retainedEnding);
 await expect(retainedRow.locator('img')).toHaveCount(0);
 await expect(retainedRow.getByRole('link')).toHaveCount(1);
 assert.equal(await retainedRow.evaluate(row=>row.scrollWidth<=row.clientWidth),true);
 assert.equal(commands.length,15);
 assert.deepEqual(commands[14],commands[13]);
 assert.ok(detailReadCount>beforeUntitledRead);
 const savedMemos=[...repo.rows.values()].filter(row=>'title'in row.draft&&row.draft.title===retainedTitle);
 assert.equal(savedMemos.length,1);
 await expect(untitled).toHaveAttribute('href','/personal/journal?record='+savedMemos[0].id);
 const untitledFields=JSON.parse(commands[13].body).fields;
 assert.equal(untitledFields.title,retainedTitle);
 assert.equal(untitledFields.text,retainedBody);
 assert.deepEqual(untitledFields.personal.links.topics,[{id:tag.id,sourceId:tag.source.id,revision:revised.revision}]);
 await untitled.click();
 await expect(memos.getByRole('article',{name:'随手记原文'})).toContainText(retainedEnding);

 await write.click();
 const retainedJournal=page.getByRole('dialog',{name:'新增日记',exact:true});
 const retainedJournalTitle='Synthetic journal with an uncertain receipt';
 await retainedJournal.getByLabel('标题',{exact:true}).fill(retainedJournalTitle);
 await retainedJournal.getByLabel('正文',{exact:true}).fill('Synthetic retained journal body');
 await retainedJournal.getByRole('button',{name:'关闭编辑',exact:true}).click();
 await journal.getByRole('button',{name:retainedJournalTitle,exact:true}).click();
 await page.evaluate(()=>{
  const descriptor=Object.getOwnPropertyDescriptor(window,'sessionStorage')!;
  Object.defineProperty(window,'sessionStorage',{configurable:true,get(){throw Error('Synthetic storage denied');}});
  window.addEventListener('restore-synthetic-draft-storage',()=>Object.defineProperty(window,'sessionStorage',descriptor),{once:true});
 });
 await retainedJournal.getByRole('button',{name:'保存',exact:true}).click();
 await expect(retainedJournal.getByRole('status')).toContainText('暂时无法更新草稿');
 assert.equal(commands.length,15);
 await page.evaluate(()=>window.dispatchEvent(new Event('restore-synthetic-draft-storage')));
 failDetail=true;
 await retainedJournal.getByRole('button',{name:'保存',exact:true}).click();
 await expect(retainedJournal.getByRole('alert')).toContainText('保存结果尚未确认');
 assert.equal(commands.length,16);
 failDetail=false;
 page.once('dialog',dialog=>dialog.accept());
 await page.reload({waitUntil:'domcontentloaded',timeout:90000});
 await journal.getByText('草稿',{exact:true}).click();
 await expect(journal.getByRole('button',{name:retainedJournalTitle,exact:true})).toBeDisabled();
 await journal.getByRole('button',{name:'继续上次保存（日记）'}).click({timeout:30000});
 await expect(journal.getByText('上次的日记已保存',{exact:true})).toBeVisible();
 assert.equal(commands.length,17);
 assert.deepEqual(commands[16],commands[15]);
 await expect(journal.getByRole('button',{name:retainedJournalTitle,exact:true})).toHaveCount(0);

 const extraMemos=[{title:'Synthetic earlier memo',occurredOn:'2000-01-01'},{title:'Synthetic undated memo',occurredOn:null}];
 for(const [i,fields] of extraMemos.entries()){
  const saved=await handler(new Request(origin+'/api/platform/personal/journal',{
   method:'POST',headers:{origin,host:new URL(origin).host,'content-type':'application/json','idempotency-key':'synthetic-more-memos-'+i},
   body:JSON.stringify({spaceId:config.spaceId,confirmed:true,fields:{...untitledFields,...fields,text:fields.title+' body'}}),
  }));
  assert.equal(saved.status,201);
 }
 const beforeDisclosureRead=detailReadCount;
 await journal.getByRole('button',{name:'重新读取历史',exact:true}).click();
 const moreMemos=memos.getByText('更多随手记',{exact:true});
 await expect(moreMemos).toBeVisible();
 await expect(memos.getByRole('listitem')).toHaveCount(3);
 const undatedPreview=memos.getByText('Synthetic undated memo body',{exact:true});
 await expect(undatedPreview).toBeHidden();
 await moreMemos.click();
 await expect(memos.getByRole('listitem')).toHaveCount(4);
 await expect(memos.getByText('日期未知',{exact:true})).toBeVisible();
 await expect(undatedPreview).toBeVisible();
 assert.equal(detailReadCount,beforeDisclosureRead);

 await showTags.click();
 const taggedMemos=memos.getByRole('region',{name:'已核验的记录标签'});
 await taggedMemos.getByRole('combobox',{name:'标签',exact:true}).selectOption({label:'思考（4 条）'});
 const taggedThought=taggedMemos.getByRole('link',{name:thoughtTitle,exact:true});
 await expect(taggedThought).toBeVisible();
 const renewedTopic=await handler(new Request(origin+'/api/platform/personal/topic/'+tag.id,{
  method:'PATCH',headers:{origin,host:new URL(origin).host,'content-type':'application/json','idempotency-key':'synthetic-revise-preview-topic'},
  body:JSON.stringify({spaceId:config.spaceId,confirmed:true,expectedRevision:revised.revision,
   fields:{title:'思考',text:'Synthetic newer topic for previews',occurredOn:null,personal:{type:'topic'}}}),
 }));
 assert.equal(renewedTopic.status,200);
 const {entry:currentTopic}=await renewedTopic.json();
 await taggedThought.press('Enter');
 await expect(journal.getByRole('alert')).toHaveText('标签已变化，请重新读取历史。');
 await expect(shortPreview).toHaveCount(0);
 await expect(undatedPreview).toHaveCount(0);
 assert.equal(detailReadCount,beforeDisclosureRead);
 await showTags.click();
 await expect(savedThoughtLink).toBeVisible();
 await savedThoughtLink.press('Enter');
 await expect(memos.getByRole('article',{name:'随手记原文'})).toContainText(thoughtBody);
 await expect(shortPreview).toHaveCount(0);

 const refreshedMemo=await handler(new Request(origin+'/api/platform/personal/journal',{
  method:'POST',headers:{origin,host:new URL(origin).host,'content-type':'application/json','idempotency-key':'synthetic-newly-verified-memo'},
  body:JSON.stringify({spaceId:config.spaceId,confirmed:true,fields:{...untitledFields,title:'Synthetic newly verified thought',text:'Synthetic newly verified preview',
   personal:{...untitledFields.personal,links:{...untitledFields.personal.links,topics:[{id:tag.id,sourceId:tag.source.id,revision:currentTopic.revision}]}}}}),
 }));
 assert.equal(refreshedMemo.status,201);
 const beforeFreshSnapshot=detailReadCount;
 await journal.getByRole('button',{name:'重新读取历史',exact:true}).click();
 await expect(memos.getByText('Synthetic newly verified preview',{exact:true})).toBeVisible();
 await expect(shortPreview).toHaveCount(0);
 assert.equal(detailReadCount,beforeFreshSnapshot);
 assert.equal(commands.length,17);
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
});
