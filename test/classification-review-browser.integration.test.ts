import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {once} from 'node:events';
import test from 'node:test';
import {chromium, expect} from '@playwright/test';
const source=resolve(import.meta.dirname,'..');
async function fixture(root:string,managed=false){
 await mkdir(join(root,'app/personal'),{recursive:true});
 await Promise.all([
  ...['layout.tsx','globals.css','theme.css',...(managed?['personal/layout.tsx']:[])].map(file=>cp(join(source,'app',file),join(root,'app',file))),
  cp(join(source,'app/personal/page.tsx'),join(root,'app/personal/page.tsx')),
  cp(join(source,'postcss.config.mjs'),join(root,'postcss.config.mjs')),
  cp(join(source,'src'),join(root,'src'),{recursive:true}),
  symlink(join(source,'node_modules'),join(root,'node_modules')),
  symlink(join(source,'components'),join(root,'components')),
 ]);
 await writeFile(join(root,'src/platform/runtime.ts'),`
  export const readPlatformPagePrincipal=async()=>({userId:'synthetic-owner'});
  export const readPlatformPasswordCapability=async()=>true;
  export const readPlatformLoginCapability=async()=>({mode:'personal',enabled:true,sessionDuration:true,ownerAlias:'owner'});
 `);
 if(managed)await writeFile(join(root,'next.config.mjs'),'export default {devIndicators:false};\n');
 const server=spawn(process.execPath,[join(source,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','0'],
  {cwd:root,env:{PATH:process.env.PATH,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe']});
 return server;
}

test('classification dialog preserves context and recovers explicit commands', {skip:process.env.RUN_CLASSIFICATION_BROWSER_TESTS!=='1',timeout:180_000},async t=>{
 const root=await mkdtemp(join(tmpdir(),'lifeos-classification-')),server=await fixture(root),stopped=once(server,'exit');
 t.after(async()=>{server.kill('SIGTERM');await stopped;await rm(root,{recursive:true,force:true});});
 const origin=await new Promise<string>((accept,reject)=>{let text='';const timer=setTimeout(()=>reject(Error('fixture start timeout')),30000);server.stdout.on('data',chunk=>{text+=String(chunk);const match=text.match(/http:\/\/127\.0\.0\.1:\d+/);if(match){clearTimeout(timer);accept(match[0]);}});server.once('exit',()=>reject(Error('fixture exited')));});
 const captureRoot=join(source,'.superpowers/sdd/2026-11-05-atomic-classification');await mkdir(captureRoot,{recursive:true});const captureDir=await mkdtemp(join(captureRoot,'task-4-fix1-captures-'));console.log('CAPTURE_DIR',captureDir);
 t.after(async()=>{const names=(await readdir(captureDir)).filter(name=>name.endsWith('.png')).sort();const captures=await Promise.all(names.map(async name=>({name,sha256:createHash('sha256').update(await readFile(join(captureDir,name))).digest('hex')})));const manifest=join(captureDir,'manifest.json');await writeFile(manifest,JSON.stringify({fixture:'internal synthetic only',browser:'Google Chrome',viewportHeight:900,captures},null,2)+'\n');console.log('CAPTURE_MANIFEST',manifest);});
 const browser=await chromium.launch({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH});t.after(()=>browser.close());
 const newPlanId='44444444-4444-4444-8444-444444444444',secondId='55555555-5555-4555-8555-555555555555';
 const planId='11111111-1111-4111-8111-111111111111',todoId='22222222-2222-4222-8222-222222222222',projectId='33333333-3333-4333-8333-333333333333';
 const after={project:{id:projectId,sourceId:projectId,revision:1},domain:null,topics:[]},digest='a'.repeat(64);
 const preview={planId,digest,expiresAt:'2035-01-01T00:00:00Z',changes:[{todo:{id:todoId,sourceId:todoId,expectedRevision:1},before:null,after}],unchangedIds:[]};
 let approval=false,receipt=false,auth=false,commitUnknown=false,approvalFail=false,commitConflict=false,two=false;const posts:{url:string;body:string;key:string|null}[]=[];
 for(const [width,theme] of [[360,'light'],[360,'dark'],[1365,'light'],[1365,'dark']] as const){
  const page=await browser.newPage({viewport:{width,height:900},colorScheme:theme});
  await page.route('**/*',async route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
   if(url.pathname.includes('/todo-classifications/')){
    if(req.method()==='POST'){posts.push({url:url.pathname,body:req.postData()??'',key:req.headers()['idempotency-key']??null});if(url.pathname.endsWith('/preview'))return route.fulfill({json:{...preview,planId:newPlanId}});if(url.pathname.endsWith('/approve')){if(approvalFail)return route.fulfill({status:503,json:{}});approval=true;return route.fulfill({json:{}});}if(commitUnknown)return route.fulfill({status:503,json:{}});if(commitConflict)return route.fulfill({status:409,json:{}});receipt=true;return route.fulfill({json:{}});}
    if(auth)return route.fulfill({status:401,json:{}});
    const currentPreview=url.pathname.endsWith(newPlanId)?{...preview,planId:newPlanId}:two?{...preview,changes:[...preview.changes,{todo:{id:secondId,sourceId:secondId,expectedRevision:1},before:null,after}]}:preview;return route.fulfill({json:{preview:currentPreview,approval:approval?{planId}:null,committed:receipt,stale:receipt,receipt:receipt?{planId,digest,duplicate:false,entries:[{id:todoId,sourceId:todoId,revision:2,personal:after}],unchangedIds:[]}:null,labels:{todos:[{id:todoId,sourceId:todoId,revision:1,title:'合成待办'},{id:secondId,sourceId:secondId,revision:1,title:'合成待办乙'}],organization:[{id:projectId,sourceId:projectId,revision:1,type:'project',title:'合成项目'}]}}});
   }
   if(url.pathname.endsWith('/personal/todo/'+todoId))return route.fulfill({json:{entry:projectedTodo(todoId,2,after)}});
   if(url.pathname.endsWith('/personal/status'))return route.fulfill({json:{scope:'personal-manual-candidate',ownerId:'synthetic-owner',spaceId:'synthetic-space',storageVerified:true,writable:true,allowedTypes:['todo']}});
   if(url.pathname.endsWith('/personal/availability'))return route.fulfill({json:{configured:true,loginAllowed:true,transport:'ssh-loopback',origin}});
   if(url.pathname.endsWith('/personal/todo/workspace-snapshot'))return route.fulfill({json:{scope:'task-workspace-current-snapshot',access:{scope:'personal-manual-candidate',ownerId:'synthetic-owner',spaceId:'synthetic-space',storageVerified:true,writable:true,allowedTypes:['todo','journal','domain','project','topic']},total:0,truncated:false,items:[],today:url.searchParams.get('today'),observedAt:'2030-01-01T00:00:00Z'}});
   return route.continue();});
  const address=origin+'/personal?page=tasks&modal=classification&planId='+planId;
  await page.goto(address);const dialog=page.getByRole('dialog',{name:'审核待办分类'});await expect(dialog).toBeVisible();await expect(dialog.getByText('合成待办')).toBeVisible();await expect(dialog.getByText('合成项目')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-lifeos-theme',theme);await page.evaluate(()=>{const footer=document.createElement('footer');footer.className='lifeos-filing-footer';footer.style.height='60px';footer.style.boxSizing='border-box';footer.textContent='内部合成页脚';document.body.append(footer);window.dispatchEvent(new Event('resize'));});await expect.poll(()=>page.locator('.lifeos-filing-footer').evaluate(e=>e.getBoundingClientRect().height)).toBe(60);await page.screenshot({path:join(captureDir,`synthetic-${width}-${theme}.png`),animations:'disabled'});assert.ok((await dialog.boundingBox())!.width<=width);await dialog.getByRole('button',{name:'展开全屏'}).click();await expect(dialog.getByRole('button',{name:'恢复窗口'})).toBeVisible();await expect.poll(async()=>{const fullBox=(await dialog.boundingBox())!,footerBox=(await page.locator('.lifeos-filing-footer').boundingBox())!;return fullBox.y>=-1&&fullBox.y+fullBox.height<=footerBox.y+1;}).toBe(true);await page.screenshot({path:join(captureDir,`synthetic-full-footer-${width}-${theme}.png`),animations:'disabled'});await dialog.getByRole('button',{name:'恢复窗口'}).click();
  await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(page.getByRole('heading',{name:'待办',exact:true})).toBeFocused();assert.equal(posts.length,0);
  if(width===1365&&theme==='dark'){
   await page.goto(address);await expect(dialog).toBeVisible();commitUnknown=true;await dialog.getByRole('button',{name:'确认并提交'}).click();await expect(dialog.getByText(/提交结果未确认/)).toBeVisible();await expect(dialog.getByLabel('合成待办')).toBeDisabled();await page.screenshot({path:join(captureDir,'synthetic-1365-dark-unknown.png'),animations:'disabled'});assert.equal(posts.length,2);assert.match(posts[0].url,/\/approve$/);assert.match(posts[1].url,/\/commit$/);assert.equal(posts[0].body,JSON.stringify({digest,confirmed:true}));assert.equal(posts[1].body,posts[0].body);assert.match(posts[1].key!,/^cls-[a-f0-9]{64}$/);
   await page.keyboard.press('Escape');await expect(dialog).toBeVisible();auth=true;await dialog.getByRole('button',{name:'读取结果'}).click();await expect(dialog.getByText('合成待办')).toHaveCount(0);const login=dialog.getByRole('link',{name:'在新标签登录'});await expect(login).toHaveAttribute('href','/login');await expect(login).toHaveAttribute('target','_blank');const popupPromise=page.waitForEvent('popup');await login.click();const popup=await popupPromise;await expect(page).toHaveURL(address);await popup.close();auth=false;await dialog.getByRole('button',{name:'重新读取'}).click();await expect(dialog.getByText(/原请求可能仍在处理/)).toBeVisible();assert.equal(posts.length,2);
   commitUnknown=false;await dialog.getByRole('button',{name:'重试同一请求'}).click();await expect(dialog.getByText('已核对')).toBeVisible();assert.equal(posts.length,3);assert.equal(posts[2].key,posts[1].key);assert.equal(posts[2].body,posts[1].body);
   await page.reload();await expect(dialog.getByText('已核对')).toBeVisible();assert.equal(posts.length,3);approval=false;receipt=false;approvalFail=true;await page.reload();await dialog.getByRole('button',{name:'确认并提交'}).click();await expect(dialog.getByText(/批准结果未确认/)).toBeVisible();await expect(dialog.getByLabel('合成待办')).toBeDisabled();assert.equal(posts.length,4);assert.match(posts[3].url,/\/approve$/);await dialog.getByRole('button',{name:'读取结果'}).click();await expect(dialog.getByRole('button',{name:'确认并提交'})).toBeVisible();assert.equal(posts.length,4);approvalFail=false;commitConflict=true;await dialog.getByRole('button',{name:'确认并提交'}).click();await expect(dialog.getByText(/提交冲突/)).toBeVisible();assert.equal(posts.length,6);await dialog.getByRole('button',{name:'读取结果'}).click();assert.equal(posts.length,6);approval=false;receipt=false;two=true;await page.reload();await dialog.getByLabel('合成待办乙').uncheck();await dialog.getByRole('button',{name:'为所选待办生成新预览'}).click();await expect(page).toHaveURL(origin+'/personal?page=tasks&modal=classification&planId='+newPlanId);assert.equal(posts.length,7);assert.deepEqual(JSON.parse(posts[6].body),{selectedTodoIds:[todoId]});await expect(dialog.getByText('合成待办乙')).toHaveCount(0);
  }
  await page.close();
 }
});

test('classification guards and readback preserve the workspace under uncertain outcomes', {skip:process.env.RUN_CLASSIFICATION_BROWSER_TESTS!=='1',timeout:180_000},async t=>{
 const root=await mkdtemp(join(tmpdir(),'lifeos-classification-guards-')),server=await fixture(root),stopped=once(server,'exit');
 t.after(async()=>{server.kill('SIGTERM');await stopped;await rm(root,{recursive:true,force:true});});
 const origin=await new Promise<string>((accept,reject)=>{let text='';const timer=setTimeout(()=>reject(Error('fixture start timeout')),30000);server.stdout.on('data',chunk=>{text+=String(chunk);const match=text.match(/http:\/\/127\.0\.0\.1:\d+/);if(match){clearTimeout(timer);accept(match[0]);}});server.once('exit',()=>reject(Error('fixture exited')));});
 const browser=await chromium.launch({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1365,height:900}});await page.addInitScript(()=>Object.defineProperty(window,'navigation',{configurable:true,value:undefined}));
 const plan='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',ids=['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','cccccccc-cccc-4ccc-8ccc-cccccccccccc','dddddddd-dddd-4ddd-8ddd-dddddddddddd'],digest='b'.repeat(64),relations={project:null,domain:null,topics:[]};
 const changes=ids.map(id=>({todo:{id,sourceId:id,expectedRevision:1},before:null,after:relations}));
 const preview={planId:plan,digest,expiresAt:'2035-01-01T00:00:00Z',changes,unchangedIds:[]};
 const labels={todos:ids.map((id,index)=>({id,sourceId:id,revision:1,title:'合成审核'+index})),organization:[]};
 const items=Array.from({length:60},(_,i)=>{const id=(i+100).toString(16).padStart(8,'0')+'-1111-4111-8111-111111111111';return {id,kind:'todo',revision:2,draft:{title:'合成背景'+i,notes:'',status:'open',dueOn:null,personal:relations},source:{id,system:'website',externalId:id,version:1,asOf:'2030-11-02T00:00:00Z',original:{marker:'personal-manual-v1',spaceId:'synthetic-space',type:'todo',input:{}}},syncState:'draft',externalStatus:null,createdAt:'2030-11-02T00:00:00Z',updatedAt:'2030-11-02T00:00:00Z'};});
 let mode='normal',posts=0,businessWrites=0,readTodos:string[]=[];let release:(()=>void)|undefined;
 await page.route('**/*',async route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
  if(url.pathname.includes('/todo-classifications/')){
   if(req.method()==='POST'){posts++;if(url.pathname.endsWith('/preview')){if(mode==='subset-pending'){await new Promise<void>(resolve=>{release=resolve;});try{return await route.fulfill({json:{}});}catch{return;}}if(mode==='subset-auth')return route.fulfill({status:401,json:{}});if(mode==='subset-get-auth')return route.fulfill({json:{...preview,planId:'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'}});if(mode==='subset-fail')return route.fulfill({status:409,json:{}});if(mode==='subset-unknown')return route.abort('failed');}if(url.pathname.endsWith('/approve')){if(mode==='pending'){await new Promise<void>(resolve=>{release=resolve;});try{return await route.fulfill({json:{}});}catch{return;}}return route.fulfill({json:{}});}return route.fulfill({status:503,json:{}});}
   if(mode==='subset-get-auth'&&url.pathname.endsWith('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'))return route.fulfill({status:403,json:{}});
   const receipt=mode==='receipt'?{planId:plan,digest,duplicate:false,entries:ids.map(id=>({id,sourceId:id,revision:2,personal:relations})),unchangedIds:[]}:null;
   return route.fulfill({json:{preview,approval:null,committed:!!receipt,stale:!!receipt,receipt,labels}});
  }
  if(!['GET','HEAD'].includes(req.method())&&url.pathname.includes('/personal/')){businessWrites++;return route.fulfill({status:503,json:{}});}
  if(/^\/api\/platform\/personal\/todo\/[a-f\d-]{36}$/.test(url.pathname)){const id=url.pathname.split('/').pop()!;readTodos.push(id);if(id===ids[2])return route.fulfill({status:404,json:{}});return route.fulfill({json:{entry:projectedTodo(id,id===ids[1]?3:2,relations)}});}
  if(url.pathname.endsWith('/personal/status'))return route.fulfill({json:{scope:'personal-manual-candidate',ownerId:'synthetic-owner',spaceId:'synthetic-space',storageVerified:true,writable:true,allowedTypes:['todo']}});
  if(url.pathname.endsWith('/personal/availability'))return route.fulfill({json:{configured:true,loginAllowed:true,transport:'ssh-loopback',origin}});
  if(url.pathname.endsWith('/personal/todo/workspace-snapshot'))return route.fulfill({json:{scope:'task-workspace-current-snapshot',access:{scope:'personal-manual-candidate',ownerId:'synthetic-owner',spaceId:'synthetic-space',storageVerified:true,writable:true,allowedTypes:['todo','journal','domain','project','topic']},total:items.length,truncated:false,items,today:url.searchParams.get('today'),observedAt:'2030-11-02T00:00:00Z'}});
  return route.continue();});
 const base=origin+'/personal?page=tasks',address=base+'&modal=classification&planId='+plan;const dialog=page.getByRole('dialog',{name:'审核待办分类'});
 await page.goto(base);await expect(page.getByRole('button',{name:'查看待办详情：合成背景0',exact:true})).toBeVisible();
 // Create a real history entry and use native back/forward to open the overlay.
 await page.evaluate(url=>history.pushState(history.state,'',url),address);await page.goBack();await expect(page).toHaveURL(base);
 const viewport=page.locator('[data-task-grid="reui"] [data-slot="data-grid-table-viewport"]');await viewport.evaluate(e=>e.scrollTop=400);assert.ok(await viewport.evaluate(e=>e.scrollTop)>0);
 const viewportBox=(await viewport.boundingBox())!;let visibleCell:import('@playwright/test').Locator|undefined;for(const cell of await viewport.getByRole('gridcell').filter({hasText:'合成背景'}).all()){const box=await cell.boundingBox();if(box&&box.y>=viewportBox.y+50&&box.y+box.height<viewportBox.y+viewportBox.height){visibleCell=cell;break;}}assert.ok(visibleCell);await visibleCell.getByRole('button',{name:/^查看待办详情：/}).press('F2');const draft=page.getByRole('textbox',{name:'编辑待办',exact:true});await draft.fill('合成未保存草稿');const scroll=await viewport.evaluate(e=>e.scrollTop);assert.ok(scroll>0);
 await page.goForward();await expect(dialog).toBeVisible();await page.goBack();await expect(dialog).toHaveCount(0);await expect(draft).toHaveValue('合成未保存草稿');await expect(draft).toBeFocused();assert.equal(await viewport.evaluate(e=>e.scrollTop),scroll);assert.equal(posts,0);assert.equal(businessWrites,0);console.log('COVERAGE draft scroll and native back/forward preserved');
 await page.goForward();await expect(dialog.getByText('合成审核0')).toBeVisible();await page.mouse.click(5,5);await expect(dialog).toHaveCount(0);assert.equal(posts,0);console.log('COVERAGE idle outside click closes with zero posts');
 // Re-enter and test unsuccessful selection preview preserves exact URL and original list.
 await page.goto(address);await expect(dialog).toBeVisible();await dialog.getByLabel('合成审核2').uncheck();
 for(const value of ['subset-fail','subset-unknown']){mode=value;await dialog.getByRole('button',{name:'为所选待办生成新预览'}).click();await expect(dialog.getByText(/当前审核内容保持不变/)).toBeVisible();await expect(page).toHaveURL(address);await expect(dialog.getByText('合成审核2')).toBeVisible();}
 console.log('COVERAGE subset failure and unknown preserve original URL');
 mode='subset-pending';await dialog.getByRole('button',{name:'为所选待办生成新预览'}).click();await expect(dialog.getByRole('button',{name:'停止等待'})).toBeVisible({timeout:5000});await dialog.getByRole('button',{name:'停止等待'}).click();await expect(dialog.getByText(/当前审核内容保持不变/)).toBeVisible();await expect(page).toHaveURL(address);release?.();console.log('COVERAGE pending subset may stop without URL change');
 mode='subset-auth';await dialog.getByRole('button',{name:'为所选待办生成新预览'}).click();await expect(dialog.getByText('合成审核0')).toHaveCount(0);await expect(dialog.getByRole('link',{name:'在新标签登录'})).toBeVisible();await expect(page).toHaveURL(address);mode='normal';await dialog.getByRole('button',{name:'重新读取'}).click();await expect(dialog.getByText('合成审核0')).toBeVisible();await dialog.getByLabel('合成审核2').uncheck();mode='subset-get-auth';await dialog.getByRole('button',{name:'为所选待办生成新预览'}).click();await expect(dialog.getByText('合成审核0')).toHaveCount(0);await expect(page).toHaveURL(address);mode='normal';await dialog.getByRole('button',{name:'重新读取'}).click();await expect(dialog.getByText('合成审核0')).toBeVisible();console.log('COVERAGE subset POST 401 and new-plan GET 403 hide diff; explicit GET restores');
await page.goto(base);await expect.poll(()=>page.evaluate(()=>{const marker=history.state?.__lifeosWorkspace;return typeof marker?.scope==='string'&&marker.scope.length>0&&Number.isSafeInteger(marker.index);}),{message:'workspace history marker initialized'}).toBe(true);console.log('COVERAGE real workspace history marker initialized before navigation');await page.evaluate(url=>{const marker=history.state.__lifeosWorkspace;history.pushState({...history.state,__lifeosWorkspace:{...marker,index:marker.index+1}},'',url);},address);await page.goBack();await page.goForward();await expect(dialog).toBeVisible();await page.evaluate(url=>{const marker=history.state.__lifeosWorkspace;history.pushState({...history.state,__lifeosWorkspace:{...marker,index:marker.index+1}},'',url);},base);await page.goBack();await expect(dialog).toBeVisible();mode='pending';await dialog.getByRole('button',{name:'确认并提交'}).click();await expect(dialog.getByRole('button',{name:'停止等待'})).toBeVisible();
 await page.keyboard.press('Escape');await expect(dialog).toBeVisible();await page.mouse.click(5,5);await expect(dialog).toBeVisible();await page.goForward();await expect(page).toHaveURL(address);await expect(dialog).toBeVisible();await page.goBack();await expect(page).toHaveURL(address);await expect(dialog).toBeVisible();const checkNavigation=async()=>{const prevented=await page.evaluate(()=>{const a=document.createElement('a');a.href='#personal-main';document.querySelector('.lo-shell')!.append(a);const event=new MouseEvent('click',{bubbles:true,cancelable:true});a.dispatchEvent(event);a.remove();return event.defaultPrevented;});assert.equal(prevented,true);await page.evaluate(()=>{const button=Array.from(document.querySelectorAll('button')).find(x=>x.textContent?.trim()==='设置');if(!button)throw Error('settings button missing');button.click();const overview=Array.from(document.querySelectorAll('button')).find(x=>x.textContent?.trim()==='总览');if(!overview)throw Error('overview button missing');overview.click();});await expect(page).toHaveURL(address);await expect(dialog).toBeVisible();};await checkNavigation();console.log('COVERAGE busy back/forward, anchor, page navigation and settings guarded');
 await dialog.getByRole('button',{name:'停止等待'}).click();await expect(dialog.getByText(/结果未确认/)).toBeVisible();release?.();
 await page.keyboard.press('Escape');await expect(dialog).toBeVisible();await page.mouse.click(5,5);await expect(dialog).toBeVisible();await page.goForward();await expect(page).toHaveURL(address);await page.goBack();await expect(page).toHaveURL(address);await checkNavigation();console.log('COVERAGE pending stop and unknown Escape/outside/back/forward/anchor/page/settings guard');
 mode='normal';await dialog.getByRole('button',{name:'读取结果'}).click();await expect(dialog.getByRole('button',{name:'确认并提交'})).toBeVisible();mode='pending';await dialog.getByRole('button',{name:'确认并提交'}).click();await expect(dialog.getByRole('button',{name:'停止等待'})).toBeVisible();await expect(dialog.getByText(/结果未确认/)).toBeVisible({timeout:35000});release?.();console.log('COVERAGE pending request automatically times out after 30 seconds');
 mode='receipt';await dialog.getByRole('button',{name:'读取结果'}).click();await expect(dialog.getByText('已核对',{exact:true})).toBeVisible();await expect(dialog.getByText('提交后有变化')).toBeVisible();await expect(dialog.getByText('无法读取')).toBeVisible();assert.deepEqual([...readTodos].sort(),[...ids].sort());assert.equal(businessWrites,0);console.log('COVERAGE receipt priority with 3 independent readback outcomes');
});

async function raceFixture(t:import('node:test').TestContext,managed=false){
 const root=await mkdtemp(join(tmpdir(),'lifeos-classification-race-')),server=await fixture(root,managed),stopped=once(server,'exit');
 t.after(async()=>{server.kill('SIGTERM');await stopped;await rm(root,{recursive:true,force:true});});
 const origin=await new Promise<string>((accept,reject)=>{let output='';const timer=setTimeout(()=>reject(Error('fixture timeout')),30000);server.stdout.on('data',chunk=>{output+=String(chunk);const match=output.match(/http:\/\/127\.0\.0\.1:\d+/);if(match){clearTimeout(timer);accept(match[0]);}});server.once('exit',()=>reject(Error('fixture exited')));});
 const browser=await chromium.launch({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH});t.after(()=>browser.close());return {origin,browser};
}

test('managed classification plan releases its dialog while locked and keeps selection and uncertain submission', {
 skip:process.env.RUN_CLASSIFICATION_BROWSER_TESTS!=='1',timeout:120_000,
},async t=>{
 const {origin,browser}=await raceFixture(t,true);
 const page=await browser.newPage({viewport:{width:390,height:844}});
 const planId='11111111-1111-4111-8111-111111111111',todoId='22222222-2222-4222-8222-222222222222',otherId='33333333-3333-4333-8333-333333333333';
 const digest='a'.repeat(64),relations={project:null,domain:null,topics:[]};
 const preview={planId,digest,expiresAt:'2035-01-01T00:00:00Z',unchangedIds:[],changes:[todoId,otherId].map(id=>({
  todo:{id,sourceId:id,expectedRevision:1},before:null,after:relations,
 }))};
 const labels={todos:[todoId,otherId].map((id,index)=>({id,sourceId:id,revision:1,title:index===0?'合成分类甲':'合成分类乙'})),organization:[]};
 const own={scope:'personal-manual-candidate',ownerId:'synthetic-owner',spaceId:'synthetic-space',storageVerified:true,writable:true,allowedTypes:['todo']};
 const address=origin+'/personal?page=tasks&modal=classification&planId='+planId,planPath='/api/platform/personal/todo-classifications/'+planId;
 const documents:string[]=[],authPosts:string[]=[],commands:{path:string;key:string|null;body:unknown}[]=[];
 let ownerAllowed=true,wrongSpace=false,approved=false,commitAccepted=false,committed=false;
 let pendingApproval:Promise<void>|undefined;
 let failPlanRead=false;
 page.on('request',request=>{if(request.resourceType()==='document')documents.push(request.url());});
 await page.route(origin+'/api/platform/**',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname;
  if(path==='/api/platform/auth/get-session')return route.fulfill({json:{session:{mfaVerified:true,sessionDurationMode:'fixed',sessionDurationSeconds:1800,expiresAt:new Date(Date.now()+180_000).toISOString()}}});
  if(path==='/api/platform/auth/sign-in/email'){
   authPosts.push(path);
   return route.fulfill({json:{twoFactorRedirect:true}});
  }
  if(path==='/api/platform/auth/two-factor/verify-totp'){
   authPosts.push(path);
   assert.equal(request.postDataJSON().code,'123456');
   ownerAllowed=true;
   return route.fulfill({json:{user:{id:own.ownerId}}});
  }
  if(path==='/api/platform/status')return route.fulfill(ownerAllowed?{json:wrongSpace?{...own,spaceId:'different-space'}:own}:{status:401,json:{}});
  if(path.endsWith('/personal/availability'))return route.fulfill({json:{configured:true,loginAllowed:true,transport:'ssh-loopback',origin}});
  if(path.endsWith('/personal/status'))return route.fulfill({json:own});
  if(path.endsWith('/todo/workspace-snapshot'))return route.fulfill({json:{
   scope:'task-workspace-current-snapshot',access:own,total:0,truncated:false,items:[],today:url.searchParams.get('today'),observedAt:'2030-11-02T00:00:00Z',
  }});
  if(path===planPath+'/approve'||path===planPath+'/commit'){
   commands.push({path,key:request.headers()['idempotency-key']??null,body:request.postDataJSON()});
   const delayed=path.endsWith('/approve')&&pendingApproval;
   if(path.endsWith('/approve')){
    approved=true;
    if(delayed){
     await delayed;
     return route.fulfill({json:{}}).catch(()=>{});
    }
   }
   else if(!commitAccepted)return route.fulfill({status:503,json:{}});
   else committed=true;
   return route.fulfill({json:{}});
  }
  if(path===planPath){
   if(failPlanRead)return route.fulfill({status:503,json:{}});
   return route.fulfill({json:{
    preview,labels,approval:approved?{planId}:null,committed,stale:committed,
    receipt:committed?{planId,digest,duplicate:false,entries:[{id:todoId,sourceId:todoId,revision:2,personal:relations}],unchangedIds:[]}:null,
   }});
  }
  if(path.endsWith('/personal/todo/'+todoId))return route.fulfill({json:{entry:projectedTodo(todoId,2,relations)}});
  return route.fulfill({status:404,json:{}});
 });
 await page.goto(address,{waitUntil:'domcontentloaded'});
 const dialog=page.getByRole('dialog',{name:'审核待办分类'}),relogin=page.getByRole('button',{name:'重新登录',exact:true});
 const second=dialog.getByRole('checkbox',{name:'合成分类乙'});
 await second.uncheck();
 const lock=async()=>{
  ownerAllowed=false;
  const denied=page.waitForResponse(response=>response.url()===origin+'/api/platform/status'&&response.status()===401);
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await denied;
  await expect(relogin).toBeVisible();
 };
 await lock();
 await expect(page.locator('[data-slot="dialog-content"]').filter({hasText:'审核待办分类'})).toHaveCount(0);
 await page.keyboard.press('Tab');
 try{await expect(relogin).toBeFocused();}catch(error){
  console.log('CLASSIFICATION_LOCK_FOCUS',await page.evaluate(()=>({
   active:document.activeElement?.outerHTML.slice(0,150),
   events:getComputedStyle(document.body).pointerEvents,
   guards:document.querySelectorAll('[data-radix-focus-guard]').length,
  })));
  throw error;
 }
 await relogin.click();
 await expect(dialog).toHaveCount(0);
 await page.getByLabel('密码',{exact:true}).fill('Synthetic-classification-password');
 await page.getByLabel('验证器动态码',{exact:true}).fill('123456');
 await page.getByRole('button',{name:'登录',exact:true}).click();
 await expect(second).toBeVisible();
 await expect(second).not.toBeChecked();
 await expect(page).toHaveURL(address);
 assert.equal(commands.length,0);

 await second.check();
 const approval=Promise.withResolvers<void>();
 const resume=page.getByRole('button',{name:'已完成登录，继续编辑',exact:true});
 const recoverPlan=async(expectedCommands:number)=>{
  failPlanRead=true;
  const failed=page.waitForResponse(response=>response.url()===origin+planPath&&response.status()===503);
  await resume.click();
  await failed;
  await expect(dialog.getByText('读取失败，请重新读取。',{exact:true})).toBeVisible();
  await expect(dialog.getByRole('button',{name:'重试同一请求'})).toHaveCount(0);
  await expect(dialog.getByRole('button',{name:'关闭并稍后返回'})).toBeEnabled();
  assert.equal(commands.length,expectedCommands);
  failPlanRead=false;
  await dialog.getByRole('button',{name:'读取结果'}).click();
 };
 try{
  pendingApproval=approval.promise;
  await dialog.getByRole('button',{name:'确认并提交'}).click();
  await expect.poll(()=>commands.length).toBe(1);
  await lock();
  await expect(dialog).toHaveCount(0);
 }finally{approval.resolve();pendingApproval=undefined;}
 ownerAllowed=true;
 await recoverPlan(1);
 await expect(dialog.getByRole('button',{name:'提交已批准的分类'})).toBeVisible();
 assert.equal(commands.length,1);
 await dialog.getByRole('button',{name:'提交已批准的分类'}).click();
 await expect(dialog.getByText(/提交结果未确认/)).toBeVisible();
 assert.equal(commands.length,2);
 await lock();
 ownerAllowed=true;wrongSpace=true;
 const rejectedBinding=page.waitForResponse(response=>response.url()===origin+'/api/platform/status'&&response.ok());
 await resume.click();
 assert.equal((await (await rejectedBinding).json()).spaceId,'different-space');
 await expect(relogin).toBeVisible();
 await expect(dialog).toHaveCount(0);
 wrongSpace=false;
 await recoverPlan(2);
 await expect(dialog.getByRole('button',{name:'重试同一请求'})).toBeVisible();
 await expect(dialog.getByRole('checkbox',{name:'合成分类甲'})).toBeDisabled();
 assert.equal(commands.length,2);
 commitAccepted=true;
 await dialog.getByRole('button',{name:'重试同一请求'}).click();
 await expect(dialog.getByText('已核对',{exact:true})).toBeVisible();
 assert.equal(commands.length,3);
 assert.deepEqual(commands[2],commands[1]);
 assert.match(commands[2].key!,/^cls-[a-f0-9]{64}$/);
 assert.deepEqual(commands[0],{path:planPath+'/approve',key:null,body:{digest,confirmed:true}});
 assert.deepEqual(documents,[address]);
 assert.deepEqual(authPosts,['/api/platform/auth/sign-in/email','/api/platform/auth/two-factor/verify-totp']);
 await expect(page).toHaveURL(address);
});
test('classification serializes reads and fences stale responses from commands and auth', {skip:process.env.RUN_CLASSIFICATION_BROWSER_TESTS!=='1',timeout:120_000},async t=>{
 const {origin,browser}=await raceFixture(t),page=await browser.newPage();
 // Install before navigation: React and Radix timers must share one clock across reload.
 await page.clock.install();
 const planId='11111111-1111-4111-8111-111111111111',todoId='22222222-2222-4222-8222-222222222222',digest='a'.repeat(64),empty={project:null,domain:null,topics:[]};
 const value={preview:{planId,digest,expiresAt:'2035-01-01T00:00:00Z',changes:[{todo:{id:todoId,sourceId:todoId,expectedRevision:1},before:null,after:empty}],unchangedIds:[]},approval:null,committed:false,stale:false,receipt:null,labels:{todos:[{id:todoId,sourceId:todoId,revision:1,title:'合成待办'}],organization:[]}};
 let held=false,reads=0,commits=0,auth=false,pendingCommit=false,releaseRead:(()=>void)|undefined,releaseCommit:(()=>void)|undefined;
 await page.route('**/*',async route=>{const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();
  if(u.pathname.includes('/todo-classifications/')){if(r.method()==='POST'){if(u.pathname.endsWith('/approve'))return route.fulfill({json:{}});commits++;if(auth)return route.fulfill({status:403,json:{}});if(pendingCommit){await new Promise<void>(resolve=>{releaseCommit=resolve;});try{return await route.fulfill({status:503,json:{}});}catch{return;}}return route.fulfill({status:503,json:{}});}
   reads++;if(held){await new Promise<void>(resolve=>{releaseRead=resolve;});try{return await route.fulfill({json:value});}catch{return;}}return route.fulfill({json:value});}
  if(u.pathname.endsWith('/personal/status'))return route.fulfill({json:{scope:'personal-manual-candidate',ownerId:'synthetic-owner',spaceId:'synthetic-space',storageVerified:true,writable:true,allowedTypes:['todo']}});
  if(u.pathname.endsWith('/personal/availability'))return route.fulfill({json:{configured:true,loginAllowed:true,transport:'ssh-loopback',origin}});
  if(u.pathname.endsWith('/personal/todo/workspace-snapshot'))return route.fulfill({json:{scope:'task-workspace-current-snapshot',access:{scope:'personal-manual-candidate',ownerId:'synthetic-owner',spaceId:'synthetic-space',storageVerified:true,writable:true,allowedTypes:['todo','journal','domain','project','topic']},total:0,truncated:false,items:[],today:u.searchParams.get('today'),observedAt:'2030-01-01T00:00:00Z'}});return route.continue();});
 await page.goto(origin+'/personal?page=tasks&modal=classification&planId='+planId);const dialog=page.getByRole('dialog',{name:'审核待办分类'});await expect(dialog.getByText('合成待办')).toBeVisible();await dialog.getByRole('button',{name:'确认并提交'}).click();await expect(dialog.getByText(/提交结果未确认/)).toBeVisible();
 const baselineReads=reads;held=true;await dialog.getByRole('button',{name:'读取结果'}).click();await expect.poll(()=>reads).toBe(baselineReads+1);await dialog.getByRole('button',{name:'读取结果'}).evaluate((button:HTMLElement)=>button.click());await page.waitForTimeout(100);assert.equal(reads,baselineReads+1,'overlapping explicit reads must be serialized');
 pendingCommit=true;await dialog.getByRole('button',{name:'重试同一请求'}).click();await expect(dialog.getByRole('button',{name:'停止等待'})).toBeVisible();releaseRead?.();await page.waitForTimeout(150);await expect(dialog.getByRole('button',{name:'停止等待'})).toBeVisible();await expect(dialog.getByLabel('合成待办')).toBeDisabled();await page.keyboard.press('Escape');await expect(dialog).toBeVisible();await dialog.getByRole('button',{name:'停止等待'}).click();await expect(dialog.getByText(/结果未确认/)).toBeVisible();releaseCommit?.();
 held=true;await dialog.getByRole('button',{name:'读取结果'}).click();await expect.poll(()=>reads).toBe(baselineReads+2);pendingCommit=false;auth=true;await dialog.getByRole('button',{name:'重试同一请求'}).click();await expect(dialog.getByRole('link',{name:'在新标签登录'})).toBeVisible();releaseRead?.();await page.waitForTimeout(150);await expect(dialog.getByText('合成待办')).toHaveCount(0);assert.equal(commits,3);console.log('COVERAGE delayed recovery read fenced from busy command and 403');const reread=dialog.getByRole('button',{name:'重新读取'});await reread.click();await expect(reread).toBeDisabled();await page.clock.fastForward(30001);await expect(reread).toBeEnabled({timeout:5000});releaseRead?.();await expect(dialog.getByText('合成待办')).toHaveCount(0);console.log('COVERAGE hung auth read times out and can be retried');await page.reload();await expect(dialog).toBeVisible();await page.waitForTimeout(100);await page.mouse.click(5,5);
 try{await expect(dialog).toHaveCount(0);}catch(error){
  // Shape only: retain the original failure and oracle without private DOM text.
  const shape=await page.evaluate(()=>{
   const describe=(node:Element|null)=>{if(!node)return null;const style=getComputedStyle(node),rect=node.getBoundingClientRect();return{tag:node.tagName,state:node.getAttribute('data-state'),slot:node.getAttribute('data-slot'),pointer:style.pointerEvents,animation:style.animationName,rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height}};};
   return{ready:document.readyState,bodyPointer:getComputedStyle(document.body).pointerEvents,hit:describe(document.elementFromPoint(5,5)),content:describe(document.querySelector('[data-slot="dialog-content"]')),overlay:describe(document.querySelector('[data-slot="dialog-overlay"]'))};
  }).catch(()=>null);
  console.log('CLASSIFICATION_OUTSIDE_FAILURE_SHAPE '+JSON.stringify(shape));throw error;
 }
releaseRead?.();await page.waitForTimeout(150);await expect(dialog).toHaveCount(0);assert.equal(commits,3);console.log('COVERAGE outside closes idle pending read; late response does not reopen or write');
});

test('classification details distinguish same-named and historical reference versions', {skip:process.env.RUN_CLASSIFICATION_BROWSER_TESTS!=='1',timeout:120_000},async t=>{
 const {origin,browser}=await raceFixture(t),page=await browser.newPage();
 const planId='11111111-1111-4111-8111-111111111111',todoId='22222222-2222-4222-8222-222222222222',sourceId='66666666-6666-4666-8666-666666666666',a='33333333-3333-4333-8333-333333333333',b='44444444-4444-4444-8444-444444444444',as='77777777-7777-4777-8777-777777777777',bs='88888888-8888-4888-8888-888888888888',ref=(id:string,sourceId:string,revision:number)=>({id,sourceId,revision}),relation=(project:ReturnType<typeof ref>)=>({project,domain:null,topics:[]});
 const domain='99999999-9999-4999-8999-999999999999',domainSource='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',topic='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',topicSource='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
 const change1={todo:{id:todoId,sourceId,expectedRevision:1},before:{...relation(ref(a,as,1)),domain:ref(domain,domainSource,3),topics:[ref(topic,topicSource,4)]},after:{...relation(ref(b,bs,2)),domain:ref(domain,domainSource,4),topics:[ref(topic,topicSource,5)]}},change2={todo:{id:'55555555-5555-4555-8555-555555555555',sourceId,expectedRevision:1},before:relation(ref(a,as,1)),after:relation(ref(a,as,2))};
 await page.route('**/*',async route=>{const r=route.request(),u=new URL(r.url());if(u.origin!==origin)return route.abort();if(u.pathname.endsWith('/todo-classifications/'+planId))return route.fulfill({json:{preview:{planId,digest:'a'.repeat(64),expiresAt:'2035-01-01T00:00:00Z',changes:[change1,change2],unchangedIds:[]},approval:null,committed:false,stale:false,receipt:null,labels:{todos:[{id:todoId,sourceId,revision:1,title:'合成待办甲'},{id:change2.todo.id,sourceId,revision:1,title:'合成待办乙'}],organization:[{type:'project',id:a,sourceId:as,revision:2,title:'同名项目'},{type:'project',id:b,sourceId:bs,revision:2,title:'同名项目'},{type:'domain',id:domain,sourceId:domainSource,revision:4,title:'合成领域'},{type:'topic',id:topic,sourceId:topicSource,revision:5,title:'合成主题'}]}}});if(u.pathname.endsWith('/personal/status'))return route.fulfill({json:{scope:'personal-manual-candidate',ownerId:'synthetic-owner',spaceId:'synthetic-space',storageVerified:true,writable:true,allowedTypes:['todo']}});if(u.pathname.endsWith('/personal/availability'))return route.fulfill({json:{configured:true,loginAllowed:true,transport:'ssh-loopback',origin}});if(u.pathname.endsWith('/personal/todo/workspace-snapshot'))return route.fulfill({json:{scope:'task-workspace-current-snapshot',access:{scope:'personal-manual-candidate',ownerId:'synthetic-owner',spaceId:'synthetic-space',storageVerified:true,writable:true,allowedTypes:['todo','journal','domain','project','topic']},total:0,truncated:false,items:[],today:u.searchParams.get('today'),observedAt:'2030-01-01T00:00:00Z'}});return route.continue();});
 await page.goto(origin+'/personal?modal=classification&planId='+planId);const dialog=page.getByRole('dialog',{name:'审核待办分类'});const first=dialog.locator('section').filter({hasText:'合成待办甲'}),second=dialog.locator('section').filter({hasText:'合成待办乙'});await expect(first.getByText(/项目：同名项目/)).toHaveCount(2);await expect(first.getByText(sourceId,{exact:false})).toBeHidden();await first.getByText('查看记录信息').click();await expect(first.getByText(sourceId,{exact:false})).toBeVisible();for(const x of [a,b,as,bs])await expect(first.getByText(x,{exact:false})).toBeVisible();for(const x of [domain,domainSource,topic,topicSource])await expect(first.getByText(x,{exact:false}).first()).toBeVisible();for(const x of ['领域 版本：3','领域 版本：4','主题 版本：4','主题 版本：5'])await expect(first.getByText(x,{exact:true})).toBeVisible();await second.getByText('查看记录信息').click();await expect(second.getByText('项目 版本：1',{exact:true})).toBeVisible();await expect(second.getByText('项目 版本：2',{exact:true})).toBeVisible();console.log('COVERAGE same-name identities and historical versions in collapsed details');
});

function projectedTodo(id:string, revision:number, personal?:unknown){
 const draft={title:'合成待办',notes:'',dueOn:null,status:'open',...(personal===undefined?{}:{personal})};
 return {id,kind:'todo',revision,draft,source:{id,system:'website',externalId:id,version:1,asOf:'2030-01-01T00:00:00Z',original:{marker:'personal-manual-v1',spaceId:'synthetic-space',type:'todo',input:{spaceId:'synthetic-space',confirmed:true,fields:draft}}},syncState:'draft',externalStatus:null,createdAt:'2030-01-01T00:00:00Z',updatedAt:'2030-01-01T00:00:00Z'};
}
test('classification receipt verifies missing personal no-op without trusting malformed reads', {skip:process.env.RUN_CLASSIFICATION_BROWSER_TESTS!=='1',timeout:120_000},async t=>{
 const {origin,browser}=await raceFixture(t),page=await browser.newPage();
 const planId='11111111-1111-4111-8111-111111111111',ids=['22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444','55555555-5555-4555-8555-555555555555','66666666-6666-4666-8666-666666666666'],empty={project:null,domain:null,topics:[]},digest='a'.repeat(64);
 const preview={planId,digest,expiresAt:'2035-01-01T00:00:00Z',changes:ids.map(id=>({todo:{id,sourceId:id,expectedRevision:1},before:null,after:empty})),unchangedIds:ids};
 let writes=0;
 await page.route('**/*',async route=>{const req=route.request(),u=new URL(req.url());if(u.origin!==origin)return route.abort();if(req.method()==='POST'){writes++;return route.fulfill({status:405});}
  if(u.pathname.endsWith('/todo-classifications/'+planId))return route.fulfill({json:{preview,approval:null,committed:true,stale:true,receipt:{planId,digest,duplicate:false,entries:ids.map(id=>({id,sourceId:id,revision:1,personal:null})),unchangedIds:ids},labels:{todos:ids.map((id,i)=>({id,sourceId:id,revision:1,title:'合成核对'+i})),organization:[]}}});
  if(u.pathname.includes('/personal/todo/')){const id=u.pathname.split('/').pop()!;if(id===ids[2])return route.fulfill({json:{}});if(id===ids[3])return route.fulfill({json:{entry:{...projectedTodo(id,1),draft:{}}}});if(id===ids[4])return route.fulfill({json:{entry:{...projectedTodo(id,1),source:{id}}}});return route.fulfill({json:{entry:projectedTodo(id,id===ids[1]?2:1)}});}
  if(u.pathname.endsWith('/personal/status'))return route.fulfill({json:{scope:'personal-manual-candidate',ownerId:'synthetic-owner',spaceId:'synthetic-space',storageVerified:true,writable:true,allowedTypes:['todo']}});if(u.pathname.endsWith('/personal/availability'))return route.fulfill({json:{configured:true,loginAllowed:true,transport:'ssh-loopback',origin}});if(u.pathname.endsWith('/personal/todo/workspace-snapshot'))return route.fulfill({json:{scope:'task-workspace-current-snapshot',access:{scope:'personal-manual-candidate',ownerId:'synthetic-owner',spaceId:'synthetic-space',storageVerified:true,writable:true,allowedTypes:['todo','journal','domain','project','topic']},total:0,truncated:false,items:[],today:u.searchParams.get('today'),observedAt:'2030-01-01T00:00:00Z'}});return route.continue();});
 await page.goto(origin+'/personal?modal=classification&planId='+planId);const dialog=page.getByRole('dialog',{name:'审核待办分类'});const row=(i:number)=>dialog.locator('section').filter({hasText:'合成核对'+i});
 await expect(row(0).getByText('已核对',{exact:true})).toBeVisible();await expect(row(1).getByText('提交后有变化')).toBeVisible();await expect(row(2).getByText('无法读取')).toBeVisible();await expect(row(3).getByText('无法读取')).toBeVisible();await expect(row(4).getByText('无法读取')).toBeVisible();assert.equal(writes,0);console.log('COVERAGE absent personal no-op, later edit, missing, malformed draft and malformed source readback');
});

test('classification receipt conceals diff on item authentication failure and recovers explicitly', {skip:process.env.RUN_CLASSIFICATION_BROWSER_TESTS!=='1',timeout:120_000},async t=>{
 const {origin,browser}=await raceFixture(t),planId='11111111-1111-4111-8111-111111111111',ids=['22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333'],empty={project:null,domain:null,topics:[]},digest='a'.repeat(64);
 const preview={planId,digest,expiresAt:'2035-01-01T00:00:00Z',changes:ids.map(id=>({todo:{id,sourceId:id,expectedRevision:1},before:null,after:empty})),unchangedIds:ids};
 for(const denied of [401,403]){
  const page=await browser.newPage();let rejectRead=true,writes=0,reads=0,release:(()=>void)|undefined,ready:(()=>void)|undefined;const siblingReady=new Promise<void>(resolve=>{ready=resolve;});
  await page.route('**/*',async route=>{const req=route.request(),u=new URL(req.url());if(u.origin!==origin)return route.abort();if(req.method()==='POST'){writes++;return route.fulfill({status:405});}
   if(u.pathname.endsWith('/todo-classifications/'+planId)){reads++;return route.fulfill({json:{preview,approval:null,committed:true,stale:true,receipt:{planId,digest,duplicate:false,entries:ids.map(id=>({id,sourceId:id,revision:1,personal:null})),unchangedIds:ids},labels:{todos:ids.map((id,i)=>({id,sourceId:id,revision:1,title:'合成认证'+i})),organization:[]}}});}
   if(u.pathname.includes('/personal/todo/')){const id=u.pathname.split('/').pop()!;if(rejectRead&&id===ids[0]){ready?.();await new Promise<void>(resolve=>{release=resolve;});try{return await route.fulfill({json:{entry:projectedTodo(id,1)}});}catch{return;}}if(rejectRead&&id===ids[1]){await siblingReady;return route.fulfill({status:denied,json:{}});}return route.fulfill({json:{entry:projectedTodo(id,1)}});}
   if(u.pathname.endsWith('/personal/status'))return route.fulfill({json:{scope:'personal-manual-candidate',ownerId:'synthetic-owner',spaceId:'synthetic-space',storageVerified:true,writable:true,allowedTypes:['todo']}});if(u.pathname.endsWith('/personal/availability'))return route.fulfill({json:{configured:true,loginAllowed:true,transport:'ssh-loopback',origin}});if(u.pathname.endsWith('/personal/todo/workspace-snapshot'))return route.fulfill({json:{scope:'task-workspace-current-snapshot',access:{scope:'personal-manual-candidate',ownerId:'synthetic-owner',spaceId:'synthetic-space',storageVerified:true,writable:true,allowedTypes:['todo','journal','domain','project','topic']},total:0,truncated:false,items:[],today:u.searchParams.get('today'),observedAt:'2030-01-01T00:00:00Z'}});return route.continue();});
  const address=origin+'/personal?page=tasks&modal=classification&planId='+planId;await page.goto(address);const dialog=page.getByRole('dialog',{name:'审核待办分类'});await expect(dialog.getByRole('link',{name:'在新标签登录'})).toBeVisible();await expect(dialog.getByText('合成认证0')).toHaveCount(0);await expect(page).toHaveURL(address);release?.();await page.waitForTimeout(150);await expect(dialog.getByText('合成认证0')).toHaveCount(0);const before=reads;rejectRead=false;await dialog.getByRole('button',{name:'重新读取'}).click();await expect(dialog.getByText('已核对')).toHaveCount(2);assert.ok(reads>before);assert.equal(writes,0);await expect(page).toHaveURL(address);console.log('COVERAGE item '+denied+' hides diff despite delayed sibling; explicit GET restores');await page.close();
 }
});
