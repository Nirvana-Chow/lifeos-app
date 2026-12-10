import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {cp,mkdir,mkdtemp,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {webkit,devices,expect,type Browser,type BrowserServer,type Locator} from '@playwright/test';
import {cleanupAuthThemeFixture,trackAuthThemeProcess,type FixtureProcess} from './helpers/auth-theme-fixture-lifecycle.ts';

test('OPT-IN mobile WebKit can open personal task details across the title button',{
 skip:process.env.RUN_PERSONAL_TASK_EXPAND_WEBKIT_TESTS!=='1'&&'Requires Playwright WebKit and an isolated Next fixture',
 timeout:120_000,
},async()=>{
 const source=resolve(import.meta.dirname,'..'),root=await mkdtemp(join(tmpdir(),'lifeos-auth-theme-task-expand-'));
 let server:FixtureProcess|undefined,browserProcess:FixtureProcess|undefined,browserServer:BrowserServer|undefined,browser:Browser|undefined;

 try{
  await mkdir(join(root,'app/personal'),{recursive:true});
  await mkdir(join(root,'app/login'),{recursive:true});
  await writeFile(join(root,'app/login/page.tsx'),'export default function Page(){return <h1>Synthetic login</h1>}');
  await Promise.all([
   cp(join(source,'src'),join(root,'src'),{recursive:true}),
   ...['layout.tsx','globals.css','theme.css','personal/page.tsx','personal/layout.tsx','personal/error.tsx'].map(file=>cp(join(source,'app',file),join(root,'app',file))),
   cp(join(source,'postcss.config.mjs'),join(root,'postcss.config.mjs')),
   symlink(join(source,'node_modules'),join(root,'node_modules')),symlink(join(source,'components'),join(root,'components')),
  ]);
  await writeFile(join(root,'next.config.mjs'),'export default {devIndicators:false,reactStrictMode:false};\n');
  await writeFile(join(root,'src/platform/runtime.ts'),`
export const readPlatformPagePrincipal=async()=>({id:'synthetic-expand-owner'});
export const readPlatformPasswordCapability=async()=>false;
export const readPlatformLoginCapability=async()=>({sessionDuration:false});
`);
  const child=spawn(process.execPath,[join(source,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','0'],{
   cwd:root,env:{PATH:process.env.PATH,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe'],detached:true,
  });
  server=trackAuthThemeProcess(child,true);
  child.stderr.resume();
  const origin=await new Promise<string>((accept,reject)=>{
   const timer=setTimeout(()=>reject(Error('Synthetic Next fixture startup timeout')),30_000);
   child.once('exit',()=>{clearTimeout(timer);reject(Error('Synthetic Next fixture exited'));});
   child.once('error',error=>{clearTimeout(timer);reject(error);});
   child.stdout.on('data',chunk=>{
    const url=String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if(url){clearTimeout(timer);accept(url);}
   });
  });
  browserServer=await webkit.launchServer({host:'127.0.0.1',timeout:12_000});
  browserProcess=trackAuthThemeProcess(browserServer.process());
  browser=await webkit.connect(browserServer.wsEndpoint());
  const page=await browser.newPage({...devices['iPhone 13'],viewport:{width:390,height:844}});
  const errors:string[]=[],writes:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(8_000);
  const id='11111111-1111-4111-8111-111111111111',title='合成手机展开待办',spaceId='synthetic-expand-space',ownerId='synthetic-expand-owner';
  const fields={title,notes:'Synthetic editor only',dueOn:null,status:'open'};
  const at='2030-11-01T00:00:00Z';
  const task={
   id,kind:'todo',revision:1,draft:fields,createdAt:at,updatedAt:at,syncState:'draft',externalStatus:null,
   source:{id,system:'website',externalId:id,version:1,asOf:at,original:{marker:'personal-manual-v1',spaceId,type:'todo',input:{spaceId,confirmed:true,fields}}},
  };
  const rows=Array.from({length:35},(_,i)=>{
   const rowId='22222222-2222-4222-8222-'+String(i+1).padStart(12,'0');
   const rowFields={...fields,title:'合成滚动待办 '+String(i+1).padStart(2,'0')};
   return {...task,id:rowId,draft:rowFields,source:{...task.source,id:rowId,externalId:rowId,original:{
    ...task.source.original,input:{spaceId,confirmed:true,fields:rowFields},
   }}};
  });
  let workspaceReads=0;
  await page.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url()),path=url.pathname;
   if(url.origin!==origin)return route.abort();
   if(!path.startsWith('/api/'))return route.continue();
   if(request.method()!=='GET'){writes.push(request.method());return route.fulfill({status:405});}
   if(path==='/api/platform/status')return route.fulfill({json:{}});
   if(path.endsWith('/personal/availability'))return route.fulfill({json:{configured:true,loginAllowed:true,transport:'ssh-loopback',origin}});
   if(path.endsWith('/personal/status')){
    return route.fulfill({json:{scope:'personal-manual-candidate',ownerId,spaceId,storageVerified:true,allowedTypes:['todo'],writable:true}});
   }
   if(path.endsWith('/personal/overview'))return route.fulfill({status:500});
   if(path.endsWith('/personal/todo/workspace-snapshot')){
    workspaceReads++;
    assert.equal(url.searchParams.get('include'),'access');
    const items=[task,...rows];
    return route.fulfill({json:{scope:'task-workspace-current-snapshot',access:{scope:'personal-manual-candidate',ownerId,spaceId,storageVerified:true,writable:true,allowedTypes:['todo']},truncated:false,total:items.length,items,today:url.searchParams.get('today'),observedAt:at}});
   }
   return route.fulfill({status:404,json:{error:{code:'NOT_FOUND'}}});
  });
  const taskUrl=origin+'/personal?page=tasks';
  await page.goto(taskUrl,{waitUntil:'domcontentloaded',timeout:60_000});
  await expect(page.locator('[data-workspace-state]')).toHaveAttribute('data-workspace-state','ready',{timeout:25_000});
  const grid=page.locator('[data-task-grid="reui"]');
  const viewport=grid.locator('[data-slot="data-grid-table-viewport"]');
  const details=page.getByRole('dialog',{name:'待办详情',exact:true});
  const close=details.getByRole('button',{name:'关闭待办详情',exact:true});
  const trigger=(name:string)=>grid.getByRole('button',{name:'查看待办详情：'+name,exact:true});
  const missed:string[]=[];
  const initialReads=workspaceReads;

  async function checkTitle(name:string,button:Locator){
   await expect(button).toBeInViewport({ratio:1});
   const box=await button.boundingBox();
   assert.ok(box);
   const inset=2;
   for(const [label,x,y] of [
    ['center',box.x+box.width/2,box.y+box.height/2],
    ['lower left',box.x+inset,box.y+box.height-inset],
    ['lower center',box.x+box.width/2,box.y+box.height-inset],
    ['lower right',box.x+box.width-inset,box.y+box.height-inset],
   ] as const){
    const target=await button.evaluate((element,[x,y])=>{
     const hit=document.elementFromPoint(x,y);
     return {button:element.contains(hit),cell:hit?.closest('td')?.getAttribute('data-col-id')};
    },[x,y]);
    await page.touchscreen.tap(x,y);
    if(!(await details.count())){
     missed.push(name+' '+label+' intercepted by '+target.cell);
     continue;
    }
    await expect(details.getByLabel('标题',{exact:true})).toHaveValue(name);
    await close.tap();
    await expect(details).toHaveCount(0);
   }
  }

  const first=trigger(title);
  await checkTitle(title,first);
  const scrolled=await viewport.evaluate(node=>{node.scrollTop=node.scrollHeight;return node.scrollTop;});
  assert.ok(scrolled>100);
  const lastTitle=rows.at(-1)!.draft.title;
  await checkTitle(lastTitle,trigger(lastTitle));
  assert.deepEqual(missed,[],'all sampled title points must open the matching detail');
  console.log('WebKit',browser.version(),'opened title center and three lower points on both rows at scroll offsets 0 and',scrolled);

  await viewport.evaluate(node=>{node.scrollTop=0;});
  await first.focus();
  await expect(first).toBeFocused();
  await first.press('Enter');
  await expect(details.getByLabel('标题',{exact:true})).toHaveValue(title);
  await page.keyboard.press('Escape');
  await expect(details).toHaveCount(0);
  await expect(first).toBeFocused();
  await first.press('F2');
  await expect(grid.getByRole('textbox',{name:'编辑待办',exact:true})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(grid.getByRole('textbox',{name:'编辑待办',exact:true})).toHaveCount(0);

  const firstStatus=first.locator('xpath=ancestor::tr').locator('td[data-col-id="status"]');
  await firstStatus.tap();
  await expect(firstStatus).toHaveAttribute('data-cell-focused',/.*/);
  await expect(details).toHaveCount(0);

  const columns=grid.getByRole('button',{name:'列设置',exact:true});
  await columns.tap();
  const showDue=grid.getByRole('checkbox',{name:'显示到期日列',exact:true});
  await showDue.tap();
  await expect(showDue).not.toBeChecked();
  await expect(grid.locator('thead th[data-col-id="due"]')).toHaveCount(0);
  await showDue.tap();
  await expect(showDue).toBeChecked();
  await expect(grid.locator('thead th[data-col-id="due"]')).toHaveCount(1);
  const headers=grid.locator('thead th[data-col-id]');
  await grid.getByRole('button',{name:'向前移动到期日列',exact:true}).tap();
  await expect.poll(()=>headers.evaluateAll(cells=>cells.map(cell=>cell.getAttribute('data-col-id'))))
   .toEqual(['complete','title','due','status','detail']);
  await grid.getByRole('button',{name:'恢复默认列',exact:true}).tap();
  await expect.poll(()=>headers.evaluateAll(cells=>cells.map(cell=>cell.getAttribute('data-col-id'))))
   .toEqual(['complete','title','status','due','detail']);
  await columns.tap();

  const batch=grid.getByRole('button',{name:'批量修改状态',exact:true});
  await batch.tap();
  const selection=grid.getByRole('checkbox',{name:'选择待办：'+title,exact:true});
  await selection.tap();
  await expect(selection).toBeChecked();
  await selection.tap();
  await expect(selection).not.toBeChecked();
  await expect(details).toHaveCount(0);
  await expect(page).toHaveURL(taskUrl);
  await expect(page.getByRole('heading',{name:'本人工作台暂不可用',exact:true})).toHaveCount(0);
  assert.equal(workspaceReads,initialReads);
  assert.deepEqual(errors,[]);
  assert.deepEqual(writes,[]);
 }finally{
  await cleanupAuthThemeFixture({root,browser,browserServer,browserProcess,server});
 }
});
