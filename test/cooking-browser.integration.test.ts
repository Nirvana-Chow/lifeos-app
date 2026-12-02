import assert from 'node:assert/strict';
import {isRecipeSelectionEntry} from '../src/cooking/recipe-selection-domain.ts';
import {spawn} from 'node:child_process';
import {cp,mkdir,mkdtemp,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {chromium,expect,type Browser,type BrowserServer,type Route} from '@playwright/test';
import {cleanupAuthThemeFixture,trackAuthThemeProcess,type FixtureProcess} from './helpers/auth-theme-fixture-lifecycle.ts';
import {MemoryPort} from './helpers/platform.ts';
import {createPersonalPlatformHandler} from '../src/personal-candidate/runtime-http.ts';
import {getRecipe} from '../src/cooking/catalog.ts';

test('OPT-IN mobile owner can pick a dish and follow the original recipe', {
 skip:process.env.RUN_COOKING_BROWSER_TESTS!=='1'&&'Requires native Chrome and an isolated synthetic Next fixture',
 timeout:120_000,
},async t=>{
 const source=resolve(import.meta.dirname,'..');
 const root=await mkdtemp(join(tmpdir(),'lifeos-auth-theme-cooking-'));
 let browser:Browser|undefined,browserServer:BrowserServer|undefined,browserProcess:FixtureProcess|undefined,server:FixtureProcess|undefined;
 t.after(()=>cleanupAuthThemeFixture({root,browser,browserServer,browserProcess,server}));
 await mkdir(join(root,'app','personal'),{recursive:true});
 await mkdir(join(root,'app','login'));
 await Promise.all([
  cp(join(source,'src'),join(root,'src'),{recursive:true}),
  cp(join(source,'app','personal','cooking'),join(root,'app','personal','cooking'),{recursive:true}),
  ...['layout.tsx','globals.css','theme.css'].map(name=>cp(join(source,'app',name),join(root,'app',name))),
  cp(join(source,'postcss.config.mjs'),join(root,'postcss.config.mjs')),
  symlink(join(source,'node_modules'),join(root,'node_modules')),
  symlink(join(source,'components'),join(root,'components')),
 ]);
 await writeFile(join(root,'src/platform/runtime.ts'),"export const readPlatformPagePrincipal=async(h:Headers)=>h.get('x-synthetic-fixture')==='cooking'?{ownerId:'synthetic-cooking'}:null; export const readPlatformRecipeSelectionCapability=async()=>((await import('next/headers')).headers()).then(h=>h.get('x-synthetic-recipe-selection')==='enabled');");
 await writeFile(join(root,'app/personal/layout.tsx'),"import {headers} from 'next/headers';import {DeviceSessionGuard} from '../../src/session-duration/guard';export default async function Layout({children}:{children:React.ReactNode}){return (await headers()).get('x-synthetic-device-guard')==='enabled'?<DeviceSessionGuard capability={{mode:'personal',enabled:true,sessionDuration:true,ownerAlias:'owner'}} mountedOwnerId=\"synthetic-cooking\">{children}</DeviceSessionGuard>:children;}");

 await writeFile(join(root,'app/login/page.tsx'),"export default function Login(){return <h1>Fixture login</h1>;}");
 const child=spawn(process.execPath,[join(source,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','0'],{
  cwd:root,detached:true,env:{PATH:process.env.PATH,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe'],
 });
 server=trackAuthThemeProcess(child,true);
 const origin=await new Promise<string>((accept,reject)=>{
  let output='';
  const timer=setTimeout(()=>reject(Error('Fixture startup timeout: '+output.slice(-1600))),30_000);
  const collect=(chunk:Buffer)=>{output=(output+String(chunk)).slice(-3000);const url=output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];if(url){clearTimeout(timer);accept(url);}};
  child.stdout.on('data',collect);child.stderr.on('data',collect);
  child.once('exit',()=>{clearTimeout(timer);reject(Error('Fixture exited: '+output));});
 });
 browserServer=await chromium.launchServer({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH});
 browserProcess=trackAuthThemeProcess(browserServer.process());browser=await chromium.connect(browserServer.wsEndpoint());
 const anonymous=await browser.newPage();
 await anonymous.goto(origin+'/personal/cooking',{timeout:65_000});
 await expect(anonymous).toHaveURL(origin+'/login');
 await anonymous.goto(origin+'/personal/cooking/recipes');
 await expect(anonymous).toHaveURL(origin+'/login');
 await anonymous.close();
 const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,colorScheme:'light',extraHTTPHeaders:{'x-synthetic-fixture':'cooking'}});
 await page.route(origin+'/api/platform/status',route=>route.fulfill({status:200,contentType:'application/json',body:'{}'}));
 await page.route(origin+'/api/platform/personal/status',route=>route.fulfill({json:{scope:'personal-manual-candidate',storageVerified:true,ownerId:'synthetic-cooking',spaceId:'synthetic-space'}}));
 const errors:string[]=[],writes:string[]=[],remote:string[]=[];
 const collectError=(message:string)=>{errors.push(message);};
 const collectRemote=(url:string)=>{if(!url.startsWith(origin+'/'))remote.push(url);};
 page.on('pageerror',error=>collectError(error.message));
 page.on('request',req=>{if(!['GET','HEAD'].includes(req.method()))writes.push(req.method()+' '+new URL(req.url()).pathname);collectRemote(req.url());});
 await page.goto(origin+'/personal/cooking',{timeout:65_000});
 if(process.env.LIFEOS_COOKING_EVIDENCE_DIR){
  const folder=resolve(process.env.LIFEOS_COOKING_EVIDENCE_DIR);
  await mkdir(folder,{recursive:true});
  await page.screenshot({path:join(folder,'cooking-mobile.png'),fullPage:true});
  const desktop=await browser.newPage({viewport:{width:1365,height:900},extraHTTPHeaders:{'x-synthetic-fixture':'cooking'}});
  await desktop.goto(origin+'/personal/cooking',{timeout:65_000});
  await expect(desktop.getByRole('group',{name:'菜谱分类'}).getByRole('button')).toHaveCount(11);
  assert.equal(await desktop.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  await desktop.screenshot({path:join(folder,'cooking-desktop.png'),fullPage:true});
  await desktop.close();
 }
 await page.getByRole('button',{name:'打开导航'}).click();
 const menu=page.getByRole('dialog',{name:'LifeOS'}).getByRole('navigation',{name:'主导航'});
 await expect(menu.getByRole('link',{name:'做饭',exact:true})).toHaveAttribute('href','/personal/cooking');
 await expect(menu.getByRole('link',{name:'做饭',exact:true})).toHaveAttribute('aria-current','page');
 await page.getByRole('button',{name:'关闭导航'}).click();
 await expect(page.getByRole('link',{name:'我的收藏',exact:true})).toHaveCount(0);
 const picks=page.getByRole('region',{name:'今天做什么'});
 await expect(picks.getByRole('link')).toHaveCount(3);
 const first=await picks.getByRole('link').allTextContents();
 await picks.getByRole('button',{name:'换一批'}).click();
 const next=await picks.getByRole('link').allTextContents();
 assert.ok(next.every(label=>!first.includes(label)));
 const food=page.getByRole('searchbox',{name:'手头食材'});
 await food.fill('西红柿');
 const categories=page.getByRole('group',{name:'菜谱分类'});
 await categories.getByRole('button',{name:/^素菜/}).click();
 await expect(categories.getByRole('button',{name:/^素菜/})).toHaveAttribute('aria-pressed','true');
 await page.getByRole('searchbox',{name:'搜索菜名'}).fill('西红柿炒鸡蛋');
 await page.getByRole('button',{name:'随机选一道',exact:true}).click();
 const random=page.getByRole('status',{name:'随机选菜结果'});
 await expect(random.getByRole('link')).toHaveText(/西红柿炒鸡蛋/);
 await page.getByRole('searchbox',{name:'搜索菜名'}).fill('不存在的菜名');
 await expect(random).toHaveCount(0);
 await expect(page.getByRole('button',{name:'随机选一道',exact:true})).toBeDisabled();
 await page.getByRole('searchbox',{name:'搜索菜名'}).fill('西红柿炒鸡蛋');
 const target=page.getByRole('link',{name:/西红柿炒鸡蛋/}).first();
 await expect(target).toBeVisible();
 assert.ok(await food.evaluate(node=>node.getBoundingClientRect().height>=44));
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
 const path=await target.getAttribute('href');
 assert.ok(path?.startsWith('/personal/cooking/'));
 const warm = await page.request.get(origin+path,{timeout:30000,maxRedirects:0});
 assert.equal(warm.status(),200,'the isolated recipe route is ready before timing its browser transition');
 await warm.dispose();
 await target.click();
 await expect(page).toHaveURL(origin+path);
 await expect(page.getByRole('heading',{name:'西红柿炒鸡蛋',exact:true})).toBeVisible();
 await expect(page.getByRole('heading',{name:'食材和工具'})).toBeVisible();
 await expect(page.getByRole('heading',{name:'烹饪步骤'})).toBeVisible();
 await expect(page.getByRole('link',{name:'查看原菜谱'})).toHaveAttribute('href',/^https:\/\/github\.com\/Anduin2017\/HowToCook\/blob\//);
 await page.getByRole('button',{name:'切换到深色模式'}).click();
 await expect(page.locator('html')).toHaveAttribute('data-lifeos-theme','dark');
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
 // World recipes reuse the same ingredient/category/random/detail flow.
 await page.goto(origin+'/personal/cooking');
 await page.getByRole('searchbox',{name:'手头食材'}).fill('番茄');
 await page.getByRole('group',{name:'菜谱分类'}).getByRole('button',{name:/^汤品/}).click();
 await page.getByRole('searchbox',{name:'搜索菜名'}).fill('Gazpacho');
 await page.getByRole('button',{name:'随机选一道',exact:true}).click();
 await expect(page.getByRole('status',{name:'随机选菜结果'}).getByRole('link')).toHaveText(/西班牙番茄冷汤/);
 const worldLink=page.getByRole('region',{name:'菜谱库'}).getByRole('link',{name:/西班牙番茄冷汤/});
 await expect(worldLink).toBeVisible();
 const worldPath=await worldLink.getAttribute('href');
 assert.ok(worldPath);
 await worldLink.click();
 await expect(page.getByRole('heading',{name:'西班牙番茄冷汤',exact:true})).toBeVisible();
 await expect(page.getByText('Gazpacho · 西班牙',{exact:true})).toBeVisible();
 await expect(page.getByRole('link',{name:'CC BY-SA 4.0',exact:true})).toHaveAttribute('href','https://creativecommons.org/licenses/by-sa/4.0/');
 await expect(page.getByRole('link',{name:'原作者与修订记录'})).toHaveAttribute('href',/action=history$/);
 await expect(page.getByText('份量：原文未标注',{exact:true})).toBeVisible();
 await expect(page.getByText(/AI 辅助中文翻译/)).toBeVisible();
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
 const worldId=worldPath.split('/').at(-1)!;
 assert.equal((await page.request.get(origin+'/personal/cooking/history?recipe='+worldId)).status(),200);
 await page.goto(origin+'/personal/cooking');
 await page.getByRole('searchbox',{name:'搜索菜名'}).fill('墨西哥');
 await expect(page.getByRole('region',{name:'菜谱库'}).getByRole('list').getByRole('link')).toHaveCount(2);
 const invalid=await page.goto(origin+'/personal/cooking/0000000000000000');
 assert.equal(invalid?.status(),404);
 assert.deepEqual(errors,[]);
 assert.deepEqual(writes,[]);
 assert.deepEqual(remote,[]);

 if(process.env.RUN_COOKING_LOG_BROWSER_TESTS==='1')await t.test('cooking record survives an unknown response and a browser refresh',async()=>{
  const ownerId='synthetic-cooking',ownerEmail='cooking-fixture@example.invalid',spaceId='synthetic-space';
  const repository=new MemoryPort();
  repository.readRecipeSelectionSnapshot=async owner=>structuredClone([...repository.rows.values()].filter(row=>row.ownerId===owner&&isRecipeSelectionEntry(row)));
  const transact=repository.transaction.bind(repository);
  repository.transaction=(owner,key,run)=>transact(owner,key,tx=>run({...tx,lockRecordIdentity:async()=>{}}));
  let sessionValid=true,otherAccount=false,cookingEnabled=true;
  repository.readCurrentSnapshot=async owner=>{
   repository.reads++;
   return structuredClone([...repository.rows.values()].filter(row=>row.ownerId===owner));
  };
  const createHandler=(enabled:boolean)=>createPersonalPlatformHandler({
   config:{ownerId,ownerEmail,spaceId,databaseName:'synthetic',allowedTypes:['todo','journal'],approval:'personal-manual-v1',baseURL:origin,
    ...(enabled ? {cookingEnabled:true,recipeSelectionEnabled:true} : {})},
   repository,storageVerified:true,assertWritable:async()=>{},
   sessions:{read:async headers=>sessionValid&&headers.get('x-synthetic-fixture')==='cooking'
    ? (otherAccount ? {userId:'synthetic-other',email:'other@example.invalid'} : {userId:ownerId,email:ownerEmail}) : null},
  });
  const handle=createHandler(true),closedHandle=createHandler(false);
  await page.unroute(origin+'/api/platform/personal/status');
  const posts:{key:string;body:string}[]=[];
  let loseNextResponse=true,loseSelectionRead=false,denySelectionRetry=false;
  let heldCookingResponse:Promise<void>|undefined;
  const selectionKeys:string[]=[];
  const nativeRequest=async (route:Route)=>{
   const req=route.request(),headers=await req.allHeaders(),body=req.postData();
   const requestPath=new URL(req.url()).pathname;
   if(req.method()==='PUT'&&requestPath.includes('/cooking/recipes/')){
    selectionKeys.push(headers['idempotency-key']??'');
    if(denySelectionRetry){denySelectionRetry=false;await route.fulfill({status:404,json:{error:'synthetic-unavailable-during-replay'}});return;}
   }
   const response=await (cookingEnabled ? handle : closedHandle)(new Request(req.url(),{method:req.method(),headers:{...headers,host:new URL(origin).host},...(body?{body}:{})}));
   if(loseSelectionRead&&selectionKeys.length===1&&req.method()==='GET'&&requestPath.includes('/cooking/recipes/')&&response.status===200){
    loseSelectionRead=false;await route.fulfill({status:404,json:{error:'synthetic-lost-readback'}});return;
   }
   if(req.method()==='POST'&&new URL(req.url()).pathname==='/api/platform/personal/cooking'){
    posts.push({key:headers['idempotency-key']??'',body:body??''});
    await heldCookingResponse;
    if(loseNextResponse&&response.status===201){loseNextResponse=false;await route.abort();return;}
   }
   await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
  };
  await page.route(origin+'/api/platform/personal/**',nativeRequest);
  await page.goto(origin+path);
  await page.getByRole('link',{name:'记录这次',exact:true}).click();
  await expect(page.getByRole('heading',{name:'做饭历史',exact:true})).toBeVisible();
  await expect(page.getByLabel('菜名',{exact:true})).toHaveValue('西红柿炒鸡蛋');
  const draftNote=page.getByLabel('做饭笔记（选填）');
  const backToCatalog=page.getByRole('link',{name:'返回菜谱库',exact:true});
  const recordingUrl=page.url();
  await draftNote.fill('合成未保存草稿');
  let leavePrompts=0;
  const cancelLeave=async(dialog:import('@playwright/test').Dialog)=>{
   assert.equal(dialog.message(),'放弃尚未保存的做饭记录修改？');
   leavePrompts++;
   await dialog.dismiss();
  };
  page.on('dialog',cancelLeave);
  try{
   await backToCatalog.click();
   await expect(page).toHaveURL(recordingUrl);
   await expect(draftNote).toHaveValue('合成未保存草稿');
   assert.equal(leavePrompts,1);
   assert.equal(posts.length,0);
  }finally{page.off('dialog',cancelLeave);}
  await expect(page.getByRole('main').getByRole('link',{name:'返回工作台',exact:true})).toHaveCount(0);
  page.once('dialog',dialog=>void dialog.accept());
  await backToCatalog.click();
  await expect(page).toHaveURL(origin+'/personal/cooking');
  await expect(page.getByRole('heading',{name:'菜谱库',exact:true})).toBeVisible();
  await expect(page.getByRole('main').getByRole('link',{name:'返回工作台',exact:true})).toHaveCount(1);
  assert.equal(posts.length,0);
  await page.goto(origin+path);
  await expect(page.getByRole('main').getByRole('link',{name:'返回工作台',exact:true})).toHaveCount(0);
  await expect(page.getByRole('link',{name:'返回菜谱',exact:true})).toHaveAttribute('href','/personal/cooking');
  await page.getByRole('link',{name:'记录这次',exact:true}).click();
  const date=page.getByLabel('做饭日期',{exact:true});
  await expect(date).toHaveValue('');
  await date.fill('2031-05-07');
  await page.getByLabel('做饭笔记（选填）').fill('合成试做：下次少放盐。');
  const hold=Promise.withResolvers<void>();
  heldCookingResponse=hold.promise;
  try{
   await page.getByRole('button',{name:'确认保存',exact:true}).click();
   await expect.poll(()=>posts.length).toBe(1);
   await expect(page.getByText('正在保存并重新读取这次记录…',{exact:true})).toBeVisible();
   await backToCatalog.click();
   await expect(page).toHaveURL(recordingUrl);
  }finally{
   hold.resolve();
   heldCookingResponse=undefined;
  }
  const recover=page.getByRole('button',{name:'继续确认上次保存',exact:true});
  await expect(recover).toBeVisible();
  const readPending=()=>page.evaluate(key=>window.localStorage.getItem(key),`lifeos.personal.pending.v1:${ownerId}:${spaceId}`);
  const frozen=await readPending();
  assert.ok(frozen);
  await backToCatalog.click();
  await expect(page).toHaveURL(recordingUrl);
  await expect(recover).toBeVisible();
  assert.equal(await readPending(),frozen);
  assert.equal(posts.length,1);
  assert.equal(repository.rows.size,1);
  page.once('dialog',dialog=>void dialog.accept());
  await page.reload();
  await expect(recover).toBeVisible();
  await recover.click();
  await expect(page.getByText('已保存这次做饭记录。',{exact:true})).toBeVisible();
  assert.equal(repository.rows.size,1);
  assert.equal(repository.receipts.size,1);
  assert.equal(posts.length,2);
  assert.ok(posts[0]!.key);
  assert.deepEqual(posts[0],posts[1]);
  const legacy=await handle(new Request(origin+'/api/platform/personal/cooking',{
   method:'POST',headers:{host:new URL(origin).host,origin,'content-type':'application/json','idempotency-key':'synthetic-unlinked-cooking','x-synthetic-fixture':'cooking'},
   body:JSON.stringify({spaceId,confirmed:true,fields:{title:'合成旧记录',text:'没有来源的合成笔记',occurredOn:'2031-05-06',personal:{type:'cooking',schemaVersion:1,recipe:null}}}),
  }));
  assert.equal(legacy.status,201);
  await page.reload();
  const history=page.getByRole('region',{name:'做过的菜'});
  const historyAlert=page.getByRole('main').getByRole('alert');
  const saved=history.getByRole('button',{name:/西红柿炒鸡蛋.*2031-05-07/});
  await expect(saved).toBeVisible();
  assert.ok(path);
  const pin=getRecipe(path.split('/').at(-1) ?? '');
  assert.ok(pin);
  assert.deepEqual(JSON.parse(posts[0]!.body).fields.personal.recipe,{id:pin.id,sourceUrl:pin.sourceUrl});
  const originalRecipe=history.getByRole('link',{name:'查看原菜谱：西红柿炒鸡蛋',exact:true});
  await expect(originalRecipe).toHaveAttribute('href',pin.sourceUrl);
  await saved.focus();
  await page.keyboard.press('Tab');
  await expect(originalRecipe).toBeFocused();
  const legacyRow=history.getByRole('listitem').filter({hasText:'合成旧记录'});
  await expect(legacyRow.getByText('这条记录没有关联菜谱来源。',{exact:true})).toBeVisible();
  await expect(legacyRow.getByRole('link')).toHaveCount(0);
  await legacyRow.getByRole('button').click();
  const editor=page.getByRole('region',{name:'这次做饭'});
  await expect(editor.getByText('这条记录没有关联菜谱来源。',{exact:true})).toBeVisible();
  await expect(editor.getByLabel('做饭笔记（选填）')).toHaveValue('没有来源的合成笔记');
  await saved.click();
  const linkedSource=editor.getByRole('link',{name:'查看关联原菜谱',exact:true});
  await expect(linkedSource).toHaveAttribute('href',pin.sourceUrl);
  await expect(editor.getByLabel('做饭笔记（选填）')).toHaveValue('合成试做：下次少放盐。');
  const historyURL=page.url();
  let sourceRequest:{url:string;referer:string|undefined}|undefined;
  const context=page.context();
  await context.route(pin.sourceUrl,async route=>{
   sourceRequest={url:route.request().url(),referer:route.request().headers().referer};
   await route.fulfill({contentType:'text/plain',body:'Synthetic recipe source'});
  });
  try{
   await linkedSource.focus();
   const [sourcePage]=await Promise.all([page.waitForEvent('popup'),page.keyboard.press('Enter')]);
   try{
    await expect(sourcePage).toHaveURL(pin.sourceUrl);
    await expect(sourcePage.locator('body')).toHaveText('Synthetic recipe source');
    assert.deepEqual(sourceRequest,{url:pin.sourceUrl,referer:undefined});
   }finally{await sourcePage.close();}
  }finally{await context.unroute(pin.sourceUrl);}
  await page.bringToFront();
  await expect(page).toHaveURL(historyURL);
  await expect(editor.getByLabel('菜名',{exact:true})).toHaveValue('西红柿炒鸡蛋');
  await expect(editor.getByLabel('做饭日期',{exact:true})).toHaveValue('2031-05-07');
  await expect(editor.getByLabel('做饭笔记（选填）')).toHaveValue('合成试做：下次少放盐。');
  assert.equal(posts.length,2,'following the saved source must not write a cooking record');
  assert.equal(repository.historyRows.length,2);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  await expect(page.getByText('照片待接入。',{exact:true})).toBeVisible();
  await expect(page.locator('input[type=file]')).toHaveCount(0);
  if(process.env.LIFEOS_COOKING_EVIDENCE_DIR)await page.screenshot({path:join(resolve(process.env.LIFEOS_COOKING_EVIDENCE_DIR),'history-mobile-dark.png'),fullPage:true});
  const desktop=await browser!.newPage({viewport:{width:1365,height:900},colorScheme:'light',extraHTTPHeaders:{'x-synthetic-fixture':'cooking'}});
  try{
   desktop.on('pageerror',error=>collectError(error.message));
   desktop.on('request',req=>collectRemote(req.url()));
   await desktop.route(origin+'/api/platform/status',route=>route.fulfill({json:{}}));
   await desktop.route(origin+'/api/platform/personal/**',nativeRequest);
   await desktop.goto(origin+'/personal/cooking/history',{timeout:65_000});
   await desktop.getByRole('region',{name:'做过的菜'}).getByRole('button',{name:/西红柿炒鸡蛋.*2031-05-07/}).click();
   await expect(desktop.getByLabel('做饭笔记（选填）')).toHaveValue('合成试做：下次少放盐。');
   await expect(desktop.getByText('照片待接入。',{exact:true})).toBeVisible();
   assert.equal(await desktop.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
   if(process.env.LIFEOS_COOKING_EVIDENCE_DIR)await desktop.screenshot({path:join(resolve(process.env.LIFEOS_COOKING_EVIDENCE_DIR),'history-desktop-light.png'),fullPage:true});
  }finally{await desktop.close();}
  for(const [status,match] of [
   [401,/请重新登录/],[403,/没有读取做饭记录的权限/],[404,/做饭记录尚未开放/],
  ] as const){
   const reads=repository.reads;
   sessionValid=status!==401;
   otherAccount=status===403;
   cookingEnabled=status!==404;
   const [denied]=await Promise.all([
    page.waitForResponse(response=>response.url().startsWith(origin+'/api/platform/personal/cooking/')&&response.status()===status),
    legacyRow.getByRole('button').click(),
   ]);
   assert.equal(Object.hasOwn(await denied.json(),'entry'),false);
   await expect(historyAlert).toHaveText(match);
   await expect(history).toHaveCount(0);
   await expect(editor).toHaveCount(0);
   assert.equal(repository.reads,reads,'denial must stop before the cooking repository is read');
   sessionValid=true;
   otherAccount=false;
   cookingEnabled=true;
   await page.getByRole('button',{name:'重新读取',exact:true}).click();
   await expect(saved).toBeVisible();
   await expect(editor).toHaveCount(0);
   await saved.click();
   await expect(editor.getByLabel('做饭笔记（选填）')).toHaveValue('合成试做：下次少放盐。');
  }
  await page.getByLabel('做饭笔记（选填）').fill('这个修改没有得到授权。');
  sessionValid=false;
  await page.getByRole('button',{name:'确认保存',exact:true}).click();
  await expect(history).toHaveCount(0);
  await expect(page.getByLabel('菜名',{exact:true})).toHaveCount(0);
  assert.equal(repository.historyRows.length,2);
  await expect(historyAlert).toHaveText(/请重新登录/);
  assert.deepEqual(errors,[]);
  assert.deepEqual(remote,[]);

  sessionValid=true;
  const logoutPage=await browser!.newPage({viewport:{width:390,height:844},extraHTTPHeaders:{'x-synthetic-fixture':'cooking'}});
  try{
   await logoutPage.route(origin+'/api/platform/status',route=>route.fulfill({json:{}}));
   await logoutPage.route(origin+'/api/platform/personal/**',nativeRequest);
   const historyURL=origin+'/personal/cooking/history';
   await logoutPage.goto(historyURL);
   const logoutHistory=logoutPage.getByRole('region',{name:'做过的菜'});
   await logoutHistory.getByRole('button',{name:/西红柿炒鸡蛋.*2031-05-07/}).click();
   const notes=logoutPage.getByLabel('做饭笔记（选填）');
   const account=logoutPage.getByRole('dialog',{name:'账号操作'});
   const logout=account.getByRole('button',{name:'退出登录',exact:true});
   await notes.fill('合成的退出前未保存草稿');
   let acceptDeparture=false,signOutRequests=0;
   const prompts:string[]=[];
   logoutPage.on('dialog',async dialog=>{
    prompts.push(dialog.type());
    if(dialog.type()==='confirm'&&acceptDeparture)await dialog.accept();
    else await dialog.dismiss();
   });
   await logoutPage.route(origin+'/api/platform/auth/sign-out',async route=>{
    assert.equal(route.request().method(),'POST');
    signOutRequests++;
    if(signOutRequests===1)return route.fulfill({status:503,json:{}});
    sessionValid=false;
    await route.fulfill({json:{success:true}});
   });
   await logoutPage.getByRole('button',{name:'账号与更多操作',exact:true}).click();
   await logout.click();
   assert.equal(signOutRequests,0);
   await expect(notes).toHaveValue('合成的退出前未保存草稿');
   acceptDeparture=true;
   await logout.click();
   await expect(account.getByRole('alert')).toHaveText('退出未获服务端确认，请重试。');
   await expect(notes).toHaveValue('合成的退出前未保存草稿');
   await expect(logoutPage).toHaveURL(historyURL);
   await logout.click();
   await expect(logoutPage).toHaveURL(origin+'/login',{timeout:10_000});
   await expect(logoutHistory).toHaveCount(0);
   await expect(notes).toHaveCount(0);
   assert.equal(signOutRequests,2);
   assert.deepEqual(prompts,['confirm','confirm','confirm'],'confirmed sign-out must not trigger the editor unload prompt');
  }finally{await logoutPage.close();}

  sessionValid=true;
  const worldPage=await browser!.newPage({viewport:{width:390,height:844},extraHTTPHeaders:{'x-synthetic-fixture':'cooking','x-synthetic-recipe-selection':'enabled'}});
  try{
   worldPage.on('pageerror',error=>collectError(error.message));
   worldPage.on('request',request=>collectRemote(request.url()));
   await worldPage.route(origin+'/api/platform/status',route=>route.fulfill({json:{}}));
   await worldPage.route(origin+'/api/platform/personal/**',nativeRequest);
   const recipe=getRecipe(worldId)!;
   await worldPage.goto(origin+worldPath);
   const collection=worldPage.getByRole('region',{name:'个人菜谱'});
   // Real browser storage silently discards this origin's first staged command.
   await worldPage.evaluate(()=>{
    const set=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){if(key.startsWith('lifeos.recipe-selection.'))return;set.call(this,key,value);};
   });
   await collection.getByRole('button',{name:'收藏菜谱',exact:true}).click();
   await expect(collection.getByText('本次收藏请求未发出。请恢复浏览器会话存储后重试。')).toBeVisible();
   assert.equal(selectionKeys.length,0);
   await worldPage.reload();
   const beforeCollectionLogs=posts.length;
   loseSelectionRead=true;
   await collection.getByRole('button',{name:'收藏菜谱',exact:true}).click();
   await expect(collection.getByRole('button',{name:'重试原收藏请求'})).toBeVisible();
   await expect(collection.getByText('保存结果未确认，请重试原请求。')).toBeVisible();
   await worldPage.reload();
   denySelectionRetry=true;
   await collection.getByRole('button',{name:'重试原收藏请求'}).click();
   await expect(collection.getByText('保存结果未确认，请重试原请求。')).toBeVisible();
   await worldPage.reload();
   await collection.getByRole('button',{name:'重试原收藏请求'}).click();
   await expect(collection.getByText('已收藏菜谱。')).toBeVisible();
   assert.equal(selectionKeys.length,3);
   assert.equal(new Set(selectionKeys).size,1);
   await collection.getByRole('link',{name:'我的收藏'}).click();
   await expect(worldPage).toHaveURL(origin+'/personal/cooking/recipes');
   await expect(worldPage.getByRole('main').getByRole('link',{name:'返回工作台',exact:true})).toHaveCount(0);
   await expect(collection.getByRole('link',{name:'浏览菜谱',exact:true})).toHaveAttribute('href','/personal/cooking');
   await worldPage.reload();
   await expect(collection.getByRole('link',{name:'收藏时的原菜谱'})).toHaveAttribute('href',recipe.sourceUrl);
   await collection.getByRole('button',{name:'移出收藏'}).click();
   await expect(collection.getByText('还没有收藏菜谱。')).toBeVisible();
   await collection.getByText('已移出的菜谱').click();
   await collection.getByRole('button',{name:'收藏菜谱',exact:true}).click();
   await collection.getByRole('button',{name:'查看收藏历史'}).click();
   await expect(collection.getByRole('list',{name:'收藏历史'}).getByRole('listitem')).toHaveText(['已收藏 · 版本 3','移出收藏 · 版本 2','已收藏 · 版本 1']);
   assert.equal(posts.length,beforeCollectionLogs,'collection must not create a cooking log');
   otherAccount=true;
   await worldPage.reload();
   await expect(collection.getByRole('link',{name:recipe.name,exact:true})).toHaveCount(0);
   otherAccount=false;
   await worldPage.goto(origin+worldPath);
   await worldPage.getByRole('link',{name:'记录这次',exact:true}).click();
   await expect(worldPage.getByLabel('菜名',{exact:true})).toHaveValue(recipe.name);
   await worldPage.getByLabel('做饭日期',{exact:true}).fill('2031-05-08');
   await worldPage.getByLabel('做饭笔记（选填）').fill('合成世界菜谱试做');
   const beforeWorldPosts=posts.length;
   await worldPage.getByRole('button',{name:'确认保存',exact:true}).click();
   await expect(worldPage.getByText('已保存这次做饭记录。',{exact:true})).toBeVisible();
   assert.equal(posts.length,beforeWorldPosts+1);
   assert.deepEqual(JSON.parse(posts.at(-1)!.body).fields.personal.recipe,{id:recipe.id,sourceUrl:recipe.sourceUrl});
   await worldPage.reload();
   const history=worldPage.getByRole('region',{name:'做过的菜'});
   await history.getByRole('button',{name:/西班牙番茄冷汤.*2031-05-08/}).click();
   const editor=worldPage.getByRole('region',{name:'这次做饭'});
   await expect(editor.getByLabel('做饭笔记（选填）')).toHaveValue('合成世界菜谱试做');
   await expect(editor.getByRole('link',{name:'查看关联原菜谱'})).toHaveAttribute('href',recipe.sourceUrl);
   assert.equal(posts.length,beforeWorldPosts+1,'refresh and detail readback must not write again');
   assert.deepEqual(errors,[]);
   assert.deepEqual(remote,[]);
  }finally{await worldPage.close();}

  // Lock the outer device while a successful old inner status response is held.
  const gatedPage=await browser!.newPage({extraHTTPHeaders:{'x-synthetic-fixture':'cooking','x-synthetic-recipe-selection':'enabled','x-synthetic-device-guard':'enabled'}});
  try{
   let expired=false,hold=false,holdRecovery=false;
   const held=Promise.withResolvers<void>(),unblock=Promise.withResolvers<void>(),resumed=Promise.withResolvers<void>(),unblockResume=Promise.withResolvers<void>();
   const positiveSession=()=>({session:{mfaVerified:true,sessionDurationMode:'fixed',sessionDurationSeconds:1800,expiresAt:new Date(Date.now()+300000).toISOString()}});
   await gatedPage.route(origin+'/api/platform/auth/get-session',route=>route.fulfill({json:expired?null:positiveSession()}));
   await gatedPage.route(origin+'/api/platform/status',route=>route.fulfill({json:{scope:'personal-manual-candidate',ownerId:'synthetic-cooking',spaceId:'synthetic-space'}}));
   await gatedPage.route(origin+'/api/platform/personal/**',nativeRequest);
   await gatedPage.route(origin+'/api/platform/personal/status',async route=>{
    const wasHeld=hold;
    if(wasHeld){hold=false;held.resolve();await unblock.promise;}
    if(holdRecovery){resumed.resolve();await unblockResume.promise;}
    await nativeRequest(route).catch(error=>{if(!wasHeld)throw error;});
   });
   try{
    await gatedPage.goto(origin+'/personal/cooking/recipes');
    const controls=gatedPage.getByRole('region',{name:'个人菜谱'});
    const remove=controls.getByRole('button',{name:'移出收藏'});
    await expect(remove).toBeVisible();
    const prior=selectionKeys.length;
    hold=true;
    await remove.click();
    await held.promise;
    expired=true;
    await gatedPage.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await expect(gatedPage.getByRole('heading',{name:'登录已到期或需要重新验证'})).toBeVisible();
    unblock.resolve();
    await expect(remove).toHaveCount(0);
    assert.equal(selectionKeys.length,prior);
    expired=false;holdRecovery=true;
    await gatedPage.getByRole('button',{name:'已完成登录，继续编辑'}).click();
    await resumed.promise;
    await expect(remove).toHaveCount(0);
    unblockResume.resolve();
    await expect(remove).toBeVisible();
    assert.equal(selectionKeys.length,prior);
   }finally{unblock.resolve();unblockResume.resolve();}
  }finally{await gatedPage.close();}


 });
});
