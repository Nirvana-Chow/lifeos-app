import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {cp,mkdir,mkdtemp,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {chromium,expect,type Browser,type BrowserServer,type Page,type Route} from '@playwright/test';
import {readPersonalCalendarEntry} from '../src/calendar-candidate/personal-record.ts';
import {getRecordableRecipe,listRecipes} from '../src/cooking/catalog.ts';
import {cookingPlansPath,createCookingPlanHandler} from '../src/cooking/plan-http.ts';
import {CookingPlanService} from '../src/cooking/plan-service.ts';
import {createPersonalPlatformHandler} from '../src/personal-candidate/runtime-http.ts';
import {PlatformError} from '../src/platform/domain.ts';
import {cleanupAuthThemeFixture,trackAuthThemeProcess,type FixtureProcess} from './helpers/auth-theme-fixture-lifecycle.ts';
import {MemoryPort} from './helpers/platform.ts';

test('owner plans a fixed recipe from its real page, recovers and opens its source in the real calendar',{
  skip:process.env.RUN_COOKING_PLAN_BROWSER_TESTS!=='1'&&'Requires isolated Next and Chromium',
  timeout:150_000,
},async t=>{
  const source=resolve(import.meta.dirname,'..'),root=await mkdtemp(join(tmpdir(),'lifeos-auth-theme-cooking-plan-'));
  let browser:Browser|undefined,browserServer:BrowserServer|undefined,browserProcess:FixtureProcess|undefined,server:FixtureProcess|undefined;
  t.after(()=>cleanupAuthThemeFixture({root,browser,browserServer,browserProcess,server}));
  await mkdir(join(root,'app','personal'),{recursive:true});
  await mkdir(join(root,'app','login'));
  await Promise.all([
    cp(join(source,'src'),join(root,'src'),{recursive:true}),
    ...['cooking','schedule'].map(route=>cp(join(source,'app','personal',route),join(root,'app','personal',route),{recursive:true})),
    cp(join(source,'app','personal','layout.tsx'),join(root,'app','personal','layout.tsx')),
    ...['layout.tsx','globals.css','theme.css'].map(file=>cp(join(source,'app',file),join(root,'app',file))),
    cp(join(source,'postcss.config.mjs'),join(root,'postcss.config.mjs')),
    symlink(join(source,'node_modules'),join(root,'node_modules')),
    symlink(join(source,'components'),join(root,'components')),
  ]);
  await writeFile(join(root,'src/platform/runtime.ts'),`export const readPlatformPagePrincipal=async(h:Headers)=>h.get('x-plan-fixture')==='owner'?{userId:'plan-browser-owner',email:'plan@example.invalid'}:null;
export const readPlatformRecipeSelectionCapability=async()=>false;
export const readPlatformLoginCapability=async()=>({mode:'personal',enabled:true,ownerAlias:'owner',sessionDuration:true});`);
  await writeFile(join(root,'app/login/page.tsx'),"export default function Login(){return <h1>Fixture login</h1>;}");
  const child=spawn(process.execPath,[join(source,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','0'],{
    cwd:root,detached:true,env:{PATH:process.env.PATH,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1',
      LIFEOS_PERSONAL_CALENDAR:'personal-calendar-v1',LIFEOS_PERSONAL_COOKING_PLANS:'cooking-plans-v1'},stdio:['ignore','pipe','pipe'],
  });
  server=trackAuthThemeProcess(child,true);
  const origin=await new Promise<string>((accept,reject)=>{
    let output='';
    const timer=setTimeout(()=>reject(Error('Fixture startup timeout: '+output)),30_000);
    const collect=(chunk:Buffer)=>{output=(output+String(chunk)).slice(-3000);const url=output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];if(url){clearTimeout(timer);accept(url);}};
    child.stdout.on('data',collect);child.stderr.on('data',collect);
    child.once('exit',()=>{clearTimeout(timer);reject(Error('Fixture exited: '+output));});
  });
  browserServer=await chromium.launchServer({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH});
  browserProcess=trackAuthThemeProcess(browserServer.process());
  browser=await chromium.connect(browserServer.wsEndpoint());
  const ownerId='plan-browser-owner',spaceId='plan-browser-space';
  const config={ownerId,spaceId,baseURL:origin,calendarEnabled:true as const,ownerEmail:'plan@example.invalid',
    allowedTypes:['todo','journal'] as const,approval:'personal-manual-v1' as const,databaseName:'synthetic'};
  const repo=new MemoryPort(),original=repo.transaction.bind(repo);
  repo.transaction=(owner,key,run)=>original(owner,key,tx=>run({...tx,lockRecordIdentity:async()=>{}}));
  repo.readCurrentSnapshot=async owner=>[...repo.rows.values()].filter(row=>row.ownerId===owner);
  const initial=getRecordableRecipe('535b8bd183a1277c')!;
  assert.ok(initial);
  const anonymous=await browser.newPage();
  await anonymous.goto(origin+'/personal/cooking/'+initial.id);
  await expect(anonymous).toHaveURL(origin+'/login');
  await anonymous.goto(origin+'/personal/schedule?recipe='+initial.id);
  await expect(anonymous).toHaveURL(/\/login\?/);
  await anonymous.close();

  for(const width of [1365,390]){
    const page:Page=await browser.newPage({viewport:{width,height:900},extraHTTPHeaders:{'x-plan-fixture':'owner'}});
    const writes:{key:string;body:string}[]=[];
    let permitPlan=true,lose=width===1365,unknown404=false;
    let catalog:'original'|'replacement'|'retired'='original';
    const replacement=initial.sourceUrl.replace('4518408','4518409');
    const isOwner=()=>({userId:ownerId,email:config.ownerEmail});
    const native=createPersonalPlatformHandler({config,repository:repo,storageVerified:true,sessions:{read:async()=>isOwner()},assertWritable:async()=>{}});
    const service=new CookingPlanService(repo,config,async(owner,id)=>{
      const current=await repo.get(owner,'inbox',id);
      const creation=repo.historyRows.find(row=>row.ownerId===owner&&row.id===id&&row.revision===1);
      const event=(repo.events as {id:string;create:boolean;raw:unknown}[]).find(row=>row.id===id&&row.create);
      return current&&creation&&event?{current,creation,raw:event.raw}:null;
    },undefined,id=>{
      const recipe=getRecordableRecipe(id);
      if(id!==initial.id||catalog==='original')return recipe;
      return catalog==='replacement'?{...initial,sourceUrl:replacement}:undefined;
    });
    const plans=createCookingPlanHandler({baseURL:origin,service,resolveOwner:async()=>isOwner().userId,
      assertOwner:async()=>{if(!permitPlan)throw new PlatformError(403,'OWNER_ONLY','Fixture denied');},assertWritable:async()=>{}});
    try{
      await page.route(origin+'/api/platform/**',async (route:Route)=>{
        const req=route.request(),headers=await req.allHeaders();
        const path=new URL(req.url()).pathname;
        if(path==='/api/platform/auth/get-session')return route.fulfill({json:{session:{mfaVerified:true,
          sessionDurationMode:'fixed',sessionDurationSeconds:3600,expiresAt:new Date(Date.now()+3600_000).toISOString()}}});
        const body=req.postData();
        const mutating=req.method()==='POST'&&path===cookingPlansPath;
        if(mutating)writes.push({key:headers['idempotency-key']!,body:body!});
        if(mutating&&unknown404){
          unknown404=false;
          return route.fulfill({status:404,json:{error:{code:'COOKING_PLAN_SOURCE_RETIRED',message:'Unproven fixture 404'}}});
        }
        const request=new Request(req.url(),{method:req.method(),headers:{...headers,host:new URL(origin).host},...(body?{body}:{})});
        const res=await plans(request)??await native(request);
        if(mutating&&res.status===201&&lose){lose=false;catalog='replacement';return route.abort();}
        return route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:await res.text()});
      });
      if(width===1365){
        await page.goto(origin+'/personal/schedule?recipe='+initial.id+'&recipe='+initial.id);
        await expect(page.getByRole('button',{name:'新建日程',exact:true})).toBeEnabled();
        await expect(page.getByRole('dialog',{name:'安排菜谱'})).toHaveCount(0);
      }
      await page.goto(origin+'/personal/cooking/'+initial.id);
      const plan=page.getByRole('link',{name:'安排日程',exact:true});
      await expect(plan).toBeVisible({timeout:7000});
      const absoluteHref=new URL((await plan.getAttribute('href'))!,origin);
      assert.equal(absoluteHref.searchParams.get('source'),initial.sourceUrl);
      await plan.click();
      const dialog=page.getByRole('dialog',{name:'安排菜谱'});
      await expect(dialog).toBeVisible();
      await expect(dialog.getByLabel('时间类型')).toHaveValue('unscheduled');
      if(width===1365){
        await dialog.getByLabel('时间类型').selectOption('all-day');
        await dialog.getByLabel('开始日期').fill('2030-02-03');
        page.once('dialog',prompt=>prompt.dismiss());
        await dialog.getByRole('button',{name:'关闭',exact:true}).click();
        await expect(dialog.getByLabel('开始日期')).toHaveValue('2030-02-03');
        page.once('dialog',prompt=>prompt.accept());
      }
      await dialog.getByRole('button',{name:'关闭',exact:true}).click();
      await expect(dialog).toHaveCount(0);
      assert.equal(writes.length,0);
      await page.goto(origin+'/personal/cooking/'+initial.id);
      await plan.click();
      await expect(dialog).toBeVisible();
      if(width===1365){
        await dialog.getByLabel('时间类型').selectOption('all-day');
        await dialog.getByLabel('开始日期').fill('2030-02-03');
        await dialog.getByLabel('结束日期（不含）').fill('2030-02-04');
      }
      await dialog.getByRole('button',{name:'保存安排',exact:true}).click();
      if(width===1365){
        const recovery=page.getByRole('dialog',{name:'待确认菜谱安排'});
        await expect(recovery.getByRole('status').getByText('保存结果尚未确认，原请求已保留。')).toBeVisible();
        // Preserve the same session storage while re-entering the ordinary calendar URL.
        await page.evaluate(()=>history.replaceState(history.state,'','/personal/schedule'));
        await page.reload();
        await expect(recovery.getByRole('button',{name:'重试原请求'})).toBeVisible();
        await recovery.getByRole('button',{name:'重试原请求'}).click();
        await expect.poll(()=>writes.length).toBe(2);
        assert.deepEqual(writes[0],writes[1]);
      }
      await expect(page).toHaveURL(/\/personal\/schedule\?record=/);
      const current=page.getByRole('dialog',{name:'编辑日程'});
      if(width===1365){
        await expect(current.getByRole('link',{name:'查看固定菜谱'})).toHaveAttribute('href',initial.sourceUrl);
        catalog='original';
        await page.reload();
      }
      const id:string=new URL(page.url()).searchParams.get('record')!;
      const recipeHref='/personal/cooking/'+initial.id+'?fromSchedule='+id;
      const calendarHref='/personal/schedule?record='+id;
      await expect(current.getByRole('link',{name:'查看固定菜谱'})).toHaveAttribute('href',recipeHref,{timeout:6000});
      const personal=readPersonalCalendarEntry(repo.rows.get(id),spaceId).fields.personal;
      assert.ok(personal.calendarKind==='event');
      assert.deepEqual(personal.schedule,width===1365?{kind:'all-day',startDate:'2030-02-03',endDate:'2030-02-04'}:null);
      permitPlan=false;
      await page.reload();
      await expect(current).toBeVisible();
      await expect(current.getByRole('link',{name:'查看固定菜谱'})).toHaveCount(0);
      permitPlan=true;
      await page.reload();
      await current.getByRole('link',{name:'查看固定菜谱'}).click();
      await expect(page).toHaveURL(origin+recipeHref);
      const back=page.getByRole('link',{name:'返回这条日程'});
      await expect(back).toHaveAttribute('href',calendarHref);
      if(width===1365){
        const unrelated=listRecipes().find(recipe=>recipe.id!==initial.id&&getRecordableRecipe(recipe.id));
        assert.ok(unrelated);
        const checked=page.waitForResponse(response=>new URL(response.url()).pathname===cookingPlansPath+'/'+id);
        await page.goto(origin+'/personal/cooking/'+unrelated.id+'?fromSchedule='+id);
        assert.equal((await checked).status(),200);
        await expect(back).toHaveCount(0);
        await page.goto(origin+recipeHref);
        await expect(back).toHaveAttribute('href',calendarHref);
      }
      permitPlan=false;
      if(width===1365){
        await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
        await expect(back).toHaveCount(0);
        const rechecked=page.waitForResponse(response=>new URL(response.url()).pathname===cookingPlansPath+'/'+id);
        await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
        assert.equal((await rechecked).status(),403);
        await expect(back).toHaveCount(0);
      }
      const denied=page.waitForResponse(response=>new URL(response.url()).pathname===cookingPlansPath+'/'+id);
      await page.reload();
      assert.equal((await denied).status(),403);
      await expect(back).toHaveCount(0);
      permitPlan=true;
      await page.reload();
      await back.focus();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(origin+calendarHref);
      await expect(current).toBeVisible();
      assert.equal(writes.length,width===1365?2:1);
      if(width===1365){
        assert.equal(JSON.parse(writes[0]!.body).expectedSourceUrl,initial.sourceUrl);
        const before=repo.rows.size;
        await page.goto(origin+'/personal/cooking/'+initial.id);
        await expect(back).toHaveCount(0);
        await plan.click();
        await expect(dialog.getByRole('link',{name:'查看确认的菜谱版本'})).toHaveAttribute('href',initial.sourceUrl);
        catalog='replacement';
        await dialog.getByRole('button',{name:'保存安排',exact:true}).click();
        await expect(dialog.getByText(/菜谱版本已变化，本次安排未保存/)).toBeVisible();
        await expect(dialog.getByRole('button',{name:'关闭',exact:true})).toBeEnabled();
        assert.equal(JSON.parse(writes[2]!.body).expectedSourceUrl,initial.sourceUrl);
        assert.equal(repo.rows.size,before);
        await dialog.getByRole('button',{name:'关闭',exact:true}).click();
        await expect(dialog).toHaveCount(0);
        catalog='original';
        await page.goto(origin+'/personal/cooking/'+initial.id);
        await plan.click();
        await expect(dialog).toBeVisible();
        unknown404=true;
        await dialog.getByRole('button',{name:'保存安排',exact:true}).click();
        const pending=page.getByRole('dialog',{name:'待确认菜谱安排'});
        await expect(pending.getByRole('button',{name:'关闭',exact:true})).toBeDisabled();
        await page.evaluate(()=>history.replaceState(history.state,'','/personal/schedule'));
        await page.reload();
        catalog='retired';
        await pending.getByRole('button',{name:'重试原请求'}).click();
        await expect(page.getByText(/此菜谱已无法新建安排，本次安排未保存/)).toBeVisible();
        await expect(pending).toHaveCount(0);
        await expect(page.getByRole('link',{name:'返回菜谱库'})).toHaveAttribute('href','/personal/cooking');
        await page.getByRole('button',{name:'新建日程',exact:true}).click();
        const ordinary=page.getByRole('dialog',{name:'新建日程'});
        await expect(ordinary).toBeVisible();
        await ordinary.getByRole('button',{name:'关闭',exact:true}).click();
        assert.deepEqual(writes[3],writes[4]);
        assert.equal(repo.rows.size,before);
      }
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    }finally{await page.close();}
  }
  assert.equal(repo.rows.size,2);
  assert.equal(repo.receipts.size,2);
});
