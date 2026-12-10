import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {on} from 'node:events';
import {cp,mkdir,mkdtemp,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {chromium,expect,type Browser,type BrowserServer} from '@playwright/test';
import {cleanupAuthThemeFixture,trackAuthThemeProcess,type FixtureProcess} from './helpers/auth-theme-fixture-lifecycle.ts';

test('OPT-IN cold editor, schedule and finance retain safe login destinations', {
 skip:process.env.RUN_PERSONAL_ENTRY_LOGIN_BROWSER_TESTS!=='1'&&'Requires local Chromium and a synthetic Next.js fixture',
 timeout:90_000,
},async t=>{
 const source=resolve(import.meta.dirname,'..');
 const root=await mkdtemp(join(tmpdir(),'lifeos-auth-theme-cold-entry-'));
 let server:FixtureProcess|undefined,browser:Browser|undefined,browserServer:BrowserServer|undefined,browserProcess:FixtureProcess|undefined;
 t.after(()=>cleanupAuthThemeFixture({root,browser,browserServer,browserProcess,server}));
 const files=['app/layout.tsx','app/globals.css','app/theme.css','app/login/page.tsx','app/personal/layout.tsx',
  'app/personal/edit/page.tsx','app/personal/schedule/page.tsx','app/personal/[...section]/page.tsx','postcss.config.mjs'];
 for(const file of files){
  await mkdir(join(root,file,'..'),{recursive:true});
  await cp(join(source,file),join(root,file));
 }
 await cp(join(source,'src'),join(root,'src'),{recursive:true});
 await symlink(join(source,'node_modules'),join(root,'node_modules'));
 await symlink(join(source,'components'),join(root,'components'));
 await writeFile(join(root,'src/platform/runtime.ts'),`
  export const readPlatformLoginCapability=async()=>({mode:'personal',enabled:true,sessionDuration:false,ownerAlias:'owner'});
  export const readPlatformPasswordCapability=async()=>false;
  export const getPlatformBusinessOAuthContext=async()=>null;
  export async function readPlatformPagePrincipal(headers:Headers,{distinguishUnavailable=false}={}){
   const cookies=headers.get('cookie')?.split('; ').filter(Boolean)??[];
   if(cookies.includes('cold-entry=unavailable')){
    if(distinguishUnavailable)throw Error('SYNTHETIC_AUTH_UNAVAILABLE');
    return null;
   }
   return cookies.includes('cold-entry=owner')?{userId:'synthetic-cold-entry-owner'}:null;
  }
 `);
 await writeFile(join(root,'next.config.mjs'),'export default {devIndicators:false};\n');
 const child=spawn(process.execPath,[join(source,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','0'],{
  cwd:root,detached:true,env:{PATH:process.env.PATH,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe'],
 });
 server=trackAuthThemeProcess(child,true);
 child.stderr.resume();
 let origin='',output='';
 for await(const [chunk] of on(child.stdout,'data',{signal:AbortSignal.timeout(30_000)})){
  output=(output+String(chunk)).slice(-4000);
  const match=output.match(/Local:\s+(http:\/\/127\.0\.0\.1:\d+)/)?.[1];
  if(match&&/Ready in\b/.test(output)){origin=match;break;}
 }
 assert.ok(origin);
 child.stdout.resume();
 browserServer=await chromium.launchServer({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH});
 browserProcess=trackAuthThemeProcess(browserServer.process());
 browser=await chromium.connect(browserServer.wsEndpoint());
 const context=await browser.newContext();
 const routes=[
  ['/personal/edit?type=project&id=11111111-1111-4111-8111-111111111111&filter=one&filter=two','项目'],
  ['/personal/schedule?day=2030-11-02&view=day&filter=one&filter=two','日程'],
  ['/personal/finance?kind=expense&return_to=https%3A%2F%2Foutside.invalid%2F&filter=one&filter=two','财务'],
 ] as const;
 const get=(path:string,cookie?:'owner'|'unavailable')=>context.request.get(origin+path,{
  maxRedirects:0,headers:cookie?{cookie:'cold-entry='+cookie}:{},
 });
 try{
  await t.test('anonymous first response targets the exact finite personal route',async()=>{
   const actual=[];
   for(const [path] of routes){
    const response=await get(path);
    const location=new URL(response.headers().location??'/',origin);
    actual.push([response.status(),location.origin,location.pathname,location.searchParams.get('return_to')]);
   }
   assert.deepEqual(actual,routes.map(([path])=>[307,origin,'/login',path]));
  });
  await t.test('identity unavailable renders retry instead of sending the visitor to login',async()=>{
   const actual=[];
   for(const [path] of routes){
    const response=await get(path,'unavailable');
    actual.push([response.status(),response.headers().location??null,(await response.text()).includes('私人页面暂时无法打开')]);
   }
   assert.deepEqual(actual,routes.map(()=>[200,null,true]));
   await context.addCookies([{name:'cold-entry',value:'unavailable',url:origin,httpOnly:true}]);
   const page=await context.newPage();
   try{
    await page.route('**/*',route=>{
     const url=new URL(route.request().url());
     if(url.origin!==origin)return route.abort();
     if(url.pathname==='/api/platform/status')return route.fulfill({status:503,json:{error:{code:'AUTH_UNAVAILABLE'}}});
     return route.continue();
    });
    for(const [path] of routes){
     await page.goto(origin+path,{waitUntil:'domcontentloaded'});
     await expect(page).toHaveURL(origin+path);
     await expect(page.getByRole('heading',{name:'暂时无法核对登录状态',exact:true})).toBeVisible();
     await expect(page.getByRole('button',{name:'重新核对',exact:true})).toBeVisible();
    }
   }finally{await page.close();await context.clearCookies();}
  });
  await t.test('the login page distinguishes credential rejection from identity service unavailability',async()=>{
   const page=await context.newPage(),signIn='/api/platform/auth/sign-in/email',attempts:string[]=[];
   const cases=[
    {status:401,json:{code:'INVALID_EMAIL_OR_PASSWORD'},message:'登录未通过，请核对账号和密码。'},
    {status:503,json:{error:{code:'AUTH_UNAVAILABLE'}},message:'登录服务暂不可用，请稍后重试。'},
   ];
   try{
    await page.route('**/*',route=>{
     const url=new URL(route.request().url());
     if(url.origin!==origin)return route.abort();
     if(!url.pathname.startsWith('/api/platform/auth/'))return route.continue();
     const reply=cases[attempts.length];
     attempts.push(url.pathname);
     if(url.pathname!==signIn||!reply)return route.abort();
     return route.fulfill({status:reply.status,json:reply.json});
    });
    await page.goto(origin+'/login',{waitUntil:'domcontentloaded'});
    const login=page.getByRole('button',{name:'登录',exact:true});
    for(const [index,{message}] of cases.entries()){
     await page.getByLabel('密码',{exact:true}).fill('synthetic-only-password');
     await page.getByLabel('验证器动态码',{exact:true}).fill('123456');
     await login.click();
     await expect(page.getByRole('status')).toHaveText(message);
     await expect(login).toBeEnabled();
     await expect(page).toHaveURL(origin+'/login');
     assert.deepEqual(attempts,cases.slice(0,index+1).map(()=>signIn));
    }
   }finally{await page.close();}
  });
  await t.test('a held sign-in returns to the existing manual recovery without replay',async()=>{
   const page=await context.newPage(),signIn='/api/platform/auth/sign-in/email',attempts:string[]=[];
   let releaseRequest!:()=>void;
   const hold=new Promise<void>(resolve=>{releaseRequest=resolve;});
   try{
    await page.route('**/*',async route=>{
     const url=new URL(route.request().url());
     if(url.origin!==origin)return route.abort();
     if(!url.pathname.startsWith('/api/platform/auth/'))return route.continue();
     attempts.push(url.pathname);
     await hold;
     return route.abort().catch(()=>{});
    });
    await page.clock.install();
    await page.goto(origin+'/login',{waitUntil:'domcontentloaded'});
    await page.getByLabel('密码',{exact:true}).fill('synthetic-only-password');
    await page.getByLabel('验证器动态码',{exact:true}).fill('123456');
    const posted=page.waitForRequest(request=>request.url()===origin+signIn&&request.method()==='POST');
    await page.getByRole('button',{name:'登录',exact:true}).click();
    await posted;
    await expect(page.getByRole('button',{name:'正在登录…',exact:true})).toBeDisabled();
    await page.clock.fastForward(15_000);
    await expect(page.getByRole('status')).toContainText('登录结果未确认');
    await expect(page.getByRole('link',{name:'重新开始登录',exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'登录',exact:true})).toBeDisabled();
    await expect(page.getByLabel('密码',{exact:true})).toHaveValue('');
    await expect(page).toHaveURL(origin+'/login');
    assert.deepEqual(attempts,[signIn]);
   }finally{
    releaseRequest();
    await page.close();
   }
  });
  await t.test('real password and MFA return to each private page without changing other segments',async()=>{
   assert.equal((await get('/personal/search?q=fixture')).headers().location,'/login');
   assert.equal((await get('/personal/schedule/extra')).headers().location,'/login');
   assert.equal((await get('/personal/schedule/extra','owner')).status(),404);
   assert.equal((await get('/personal/schedule%2Fextra','owner')).status(),404);
   const page=await context.newPage();
   const signIn='/api/platform/auth/sign-in/email',verifyTotp='/api/platform/auth/two-factor/verify-totp';
   const password='cold-entry-synthetic-password',code='123456',authSteps:string[]=[];
   const binding={ownerId:'synthetic-cold-entry-owner',spaceId:'synthetic-cold-entry-space'};
   await page.route('**/*',route=>{
    const request=route.request(),path=new URL(request.url());
    if(path.origin!==origin)return route.abort();
    if(path.pathname===signIn){
     assert.equal(request.method(),'POST');
     assert.deepEqual(request.postDataJSON(),{email:'owner',password,rememberMe:false});
     authSteps.push(signIn);
     return route.fulfill({json:{twoFactorRedirect:true}});
    }
    if(path.pathname===verifyTotp){
     assert.equal(request.method(),'POST');
     assert.deepEqual(authSteps,[signIn]);
     assert.deepEqual(request.postDataJSON(),{code,trustDevice:false});
     authSteps.push(verifyTotp);
     return route.fulfill({headers:{'set-cookie':'cold-entry=owner; Path=/; HttpOnly; SameSite=Strict'},json:{verified:true}});
    }
    if(path.pathname==='/api/platform/status'||path.pathname==='/api/platform/personal/status'){
     return route.fulfill({json:{...binding,scope:'personal-manual-candidate',storageVerified:true,writable:false,allowedTypes:['project']}});
    }
    if(path.pathname==='/api/platform/personal/availability')return route.fulfill({json:{configured:true,loginAllowed:true,transport:'ssh-loopback',origin}});
    if(path.pathname.startsWith('/api/platform/'))return route.fulfill({status:503,json:{error:{code:'SYNTHETIC_CLOSED'}}});
    return route.continue();
   });
   for(const [path,heading] of routes){
    await context.clearCookies();
    authSteps.length=0;
    const login=await page.goto(origin+path,{waitUntil:'domcontentloaded'});
    const first=login?.request().redirectedFrom();
    assert.equal(first?.url(),origin+path);
    assert.equal((await first?.response())?.status(),307);
    const loginUrl=new URL(page.url());
    assert.equal(loginUrl.origin,origin);
    assert.equal(loginUrl.pathname,'/login');
    assert.equal(loginUrl.searchParams.get('return_to'),path);

    await page.getByLabel('密码',{exact:true}).fill(password);
    await page.getByRole('button',{name:'登录',exact:true}).click();
    await expect(page.getByRole('status')).toContainText('请输入验证器动态码');
    await expect(page).toHaveURL(loginUrl.href);
    assert.deepEqual(authSteps,[signIn]);
    assert.equal((await get(path)).status(),307,'password challenge alone must not open the private page');

    await page.getByLabel('验证器动态码',{exact:true}).fill(code);
    const returned=page.waitForURL(origin+path,{waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:'登录',exact:true}).click();
    await returned;
    await expect(page.getByRole('heading',{name:heading,exact:true}).first()).toBeVisible();
    assert.deepEqual(new URL(page.url()).searchParams.getAll('filter'),['one','two']);
    assert.deepEqual(authSteps,[signIn,verifyTotp]);
   }
  });
 }finally{await context.close();}
});
