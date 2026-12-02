import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp,mkdir,mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test,{type TestContext} from 'node:test';
import {chromium,expect,type Browser,type Page} from '@playwright/test';
import {createPersonalPlatformHandler} from '../src/personal-candidate/runtime-http.ts';
import {MemoryPort} from './helpers/platform.ts';
import {journalFixture} from './helpers/journal-history.ts';

const source=resolve(import.meta.dirname,'..');
const browserGate=process.env.RUN_PERSONAL_ARTICLE_BROWSER_TEST!=='1'&&'Requires disposable Next fixture and Chromium';

async function startArticleFixture(t:TestContext,articleEnabled:boolean){
  const relative=join('app','personal','articles','page.tsx');
  const routeSource=await readFile(join(source,relative),'utf8');
  const root=await mkdtemp(join(tmpdir(),'lifeos-article-browser-'));
  let dispose=async()=>{};
  t.after(async()=>{try{await dispose();}finally{await rm(root,{recursive:true,force:true});}});
  await mkdir(join(root,'app','personal','articles'),{recursive:true});
  await Promise.all([
    ...['layout.tsx','globals.css','theme.css'].map(name=>cp(join(source,'app',name),join(root,'app',name))),
    cp(join(source,'postcss.config.mjs'),join(root,'postcss.config.mjs')),
    cp(join(source,'src'),join(root,'src'),{recursive:true}),
    symlink(join(source,'components'),join(root,'components')),
    symlink(join(source,'node_modules'),join(root,'node_modules')),
  ]);
  const principalImport="import {readPlatformPagePrincipal} from '../../../src/platform/runtime';";
  assert.ok(routeSource.includes(principalImport));
  await writeFile(join(root,relative),routeSource.replace(principalImport,
    "const readPlatformPagePrincipal=async (headers: Pick<Headers,'get'>)=>headers.get('x-fixture-owner')==='confirmed'?{}:null;",
  ));
  const recordsRoute=join('app','personal','journal','page.tsx');
  const recordsSource=await readFile(join(source,recordsRoute),'utf8');
  assert.ok(recordsSource.includes(principalImport));
  await mkdir(join(root,'app','personal','journal'),{recursive:true});
  await writeFile(join(root,recordsRoute),recordsSource.replace(principalImport,
    "const readPlatformPagePrincipal=async (headers: Pick<Headers,'get'>)=>headers.get('x-fixture-owner')==='confirmed'?{}:null;",
  ));
  if(articleEnabled)await writeFile(join(root,'app','personal','layout.tsx'),
    "export {DeviceSessionGuard as default} from '../../src/session-duration/guard';");
  const server=spawn(process.execPath,[join(source,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','0'],{
    cwd:root,env:{
      PATH:process.env.PATH,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1',
      LIFEOS_PLATFORM_CANDIDATE:'1',LIFEOS_PLATFORM_TARGET:'isolated-test',
      LIFEOS_PLATFORM_TRANSPORT:'https-origin',LIFEOS_PLATFORM_BASE_URL:'https://article.example.test',
      LIFEOS_PLATFORM_HTTPS_HOST:'article.example.test',LIFEOS_PLATFORM_OWNER_ID:'article-browser-owner',
      LIFEOS_PLATFORM_OWNER_EMAIL:'article@example.test',LIFEOS_PLATFORM_SECRET:'synthetic-article-fixture-secret-never-live',
      LIFEOS_PLATFORM_TEST_DATABASE_URL:'postgres://lifeos_platform_candidate_runtime:unused@127.0.0.1:55432/lifeos_platform_test_local',
      LIFEOS_PERSONAL_ENABLED:'1',LIFEOS_PERSONAL_APPROVED:'personal-manual-v1',
      LIFEOS_PERSONAL_OWNER_ID:'article-browser-owner',LIFEOS_PERSONAL_OWNER_EMAIL:'article@example.test',
      LIFEOS_PERSONAL_SPACE_ID:'article-browser-space',LIFEOS_PERSONAL_DATABASE_NAME:'lifeos_platform_test_local',
      LIFEOS_PERSONAL_ALLOWED_TYPES:'todo,journal',
      ...(articleEnabled?{LIFEOS_PERSONAL_ARTICLE:'personal-article-v1'}:{}),
    },stdio:['ignore','pipe','pipe'],
  });
  const stopped=once(server,'exit');
  let browser:Browser|undefined;
  dispose=async()=>{
    try{await browser?.close();}finally{
      if(server.exitCode===null)server.kill('SIGTERM');
      const force=setTimeout(()=>server.kill('SIGKILL'),5000);
      try{await stopped;}finally{clearTimeout(force);}
    }
  };
  const origin=await new Promise<string>((accept,reject)=>{
    let output='';
    const timer=setTimeout(()=>reject(Error('Article browser fixture did not start')),30_000);
    server.once('exit',()=>{clearTimeout(timer);reject(Error('Article browser fixture exited'));});
    server.stdout.on('data',chunk=>{
      output+=String(chunk);
      const match=output.match(/http:\/\/127\.0\.0\.1:\d+/);
      if(match){clearTimeout(timer);accept(match[0]);}
    });
  });
  const anonymous=await fetch(origin+'/personal/articles',{redirect:'manual'});
  assert.equal(anonymous.status,307);
  assert.equal(anonymous.headers.get('location'),'/login');

  browser=await chromium.launch({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH});
  for(const headers of [{},{'x-fixture-owner':'foreign'}] as Record<string,string>[]){
    const denied=await browser.newPage({extraHTTPHeaders:headers});
    await denied.goto(origin+'/personal/articles',{waitUntil:'domcontentloaded'});
    await expect(denied).toHaveURL(origin+'/login');
    await denied.close();
  }
  return {origin,browser};
}

test('OPT-IN disabled native Article retains the legacy tabs and local preview', {
  skip:browserGate,timeout:150_000,
},async t=>{
  const {origin,browser}=await startArticleFixture(t,false);
  const page=await browser.newPage({viewport:{width:1280,height:860},extraHTTPHeaders:{'x-fixture-owner':'confirmed'}});
  const writes:string[]=[];
  const nativeReads:string[]=[];
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/api/platform/auth/get-session')return route.fulfill({json:{
      session:{mfaVerified:true,sessionDurationMode:'fixed',sessionDurationSeconds:3600,
        expiresAt:new Date(Date.now()+3600000).toISOString()},
    }});
    if(url.pathname.startsWith('/api/platform/personal/article'))nativeReads.push(url.pathname);
    if(!['GET','HEAD'].includes(request.method()))writes.push(request.method()+' '+url.pathname);
    return route.continue();
  });
  await page.goto(origin+'/personal/articles',{waitUntil:'domcontentloaded'});
  const resources=page.getByRole('button',{name:'阅读资料',exact:true});
  const articles=page.getByRole('button',{name:'文章',exact:true});
  const resourceHeading=page.getByRole('heading',{name:'阅读资料列表'});
  await expect(async()=>{
    await resources.click({timeout:2000});
    await expect(resourceHeading).toBeVisible({timeout:1000});
  }).toPass({timeout:15000});
  await articles.click();
  const article=page.getByRole('form',{name:'文章未保存草稿'});
  const title=article.getByLabel('草稿：标题',{exact:true});
  const body=article.getByLabel('草稿：正文 / 原文',{exact:true});
  await title.fill('合成旧草稿');
  await body.fill('未保存的原正文');
  await article.getByLabel('草稿：内容归属',{exact:true}).selectOption({label:'原创'});
  await resources.click();
  await expect(resourceHeading).toBeVisible();
  await articles.click();
  await expect(title).toHaveValue('合成旧草稿');
  await expect(body).toHaveValue('未保存的原正文');
  await article.getByRole('button',{name:'预览草稿'}).click();
  await expect(article).toContainText('未保存的原正文');
  await article.getByRole('button',{name:'继续编辑'}).click();
  await expect(body).toHaveValue('未保存的原正文');
  await expect(article.getByRole('button',{name:'保存 · 未接入'})).toBeDisabled();
  await article.getByRole('button',{name:'取消草稿'}).click();
  await expect(title).toHaveValue('');
  await expect(page.getByRole('status').filter({hasText:'草稿已取消，没有保存'})).toBeVisible();
  assert.deepEqual(nativeReads,[]);
  assert.deepEqual(writes,[]);
  const stored=await page.evaluate(()=>[...Object.values(localStorage),...Object.values(sessionStorage)].join('\n'));
  assert.doesNotMatch(stored,/合成旧草稿|未保存的原正文/);
});

test('OPT-IN native Article route reads, saves, recovers and edits private articles', {
  skip:browserGate,timeout:150_000,
},async t=>{
  const {origin,browser}=await startArticleFixture(t,true);
  const page=await browser.newPage({viewport:{width:390,height:860},colorScheme:'dark',extraHTTPHeaders:{'x-fixture-owner':'confirmed'}});
  const config={ownerId:'article-browser-owner',ownerEmail:'article@example.invalid',spaceId:'article-browser-space',databaseName:'lifeos_platform_test_local',allowedTypes:['todo','journal'],approval:'personal-manual-v1',baseURL:origin,articleEnabled:true} as const;
  const repo=new MemoryPort();
  repo.readCurrentSnapshot=async owner=>structuredClone([...repo.rows.values()].filter(row=>row.ownerId===owner));
  let mainSessionActive=true,deviceSessionActive=true;
  let heldPreflight:{started:()=>void;release:Promise<void>}|undefined;
  let articleEnabled=true,articleWritable=true,otherSpace=false;
  let historyFailure:404|503|undefined;
  const handlerOptions={
    repository:repo,storageVerified:true,
    assertWritable:async()=>{if(!articleWritable)throw Error('Synthetic write permission closed');},
    sessions:{read:async (headers:Headers)=>!mainSessionActive&&headers.get('x-fixture-client')==='main'?null:{userId:config.ownerId,email:config.ownerEmail}},
  };
  const handler=createPersonalPlatformHandler({...handlerOptions,config});
  const otherSpaceHandler=createPersonalPlatformHandler({...handlerOptions,config:{...config,spaceId:'article-other-space'}});
  const disabledHandler=createPersonalPlatformHandler({
    ...handlerOptions,config:{...config,articleEnabled:undefined},
  });

  const writes:{key:string|null;body:string|null}[]=[];
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  let dropResponse=true;
  const mount=(client:Page,identity:string)=>client.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/api/platform/status')return route.fulfill({status:200,json:{}});
    if(url.pathname==='/api/platform/auth/get-session')return route.fulfill(deviceSessionActive
      ?{json:{session:{mfaVerified:true,sessionDurationMode:'fixed',sessionDurationSeconds:3600,
        expiresAt:new Date(Date.now()+3600000).toISOString()}}}
      :{status:401,json:{}});
    if(identity==='main'&&url.pathname==='/api/platform/personal/status'&&heldPreflight){
      const gate=heldPreflight;
      heldPreflight=undefined;
      gate.started();
      await gate.release;
    }
    if(!url.pathname.startsWith('/api/platform/personal/'))return route.continue();
    const headers=new Headers(req.headers());
    headers.set('host',url.host);
    headers.set('x-fixture-client',identity);
    const input=req.postData();
    if(historyFailure&&req.method()==='GET'&&url.pathname.endsWith('/history')){
      return route.fulfill({status:historyFailure,json:{error:{code:historyFailure===404?'NOT_FOUND':'PERSONAL_UNAVAILABLE'}}});
    }
    const currentHandler=otherSpace?otherSpaceHandler:articleEnabled?handler:disabledHandler;
    const response=await currentHandler(new Request(url,{method:req.method(),headers,...(input?{body:input}:{})}));
    if(req.method()==='POST'||req.method()==='PATCH'){
      writes.push({key:headers.get('idempotency-key'),body:input});
      if(dropResponse&&response.status===201){dropResponse=false;return route.abort();}
    }
    return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
  });
  await mount(page,'main');
  await page.goto(origin+'/personal/articles',{waitUntil:'domcontentloaded'});
  const create=page.getByRole('button',{name:'新建文章',exact:true});
  await expect(page.getByRole('button',{name:'阅读资料',exact:true})).toHaveCount(0);
  await create.click();
  await page.getByRole('button',{name:'取消',exact:true}).click();
  assert.equal(writes.length,0);
  await create.click();
  await page.getByLabel('标题',{exact:true}).fill('合成文章');
  const body='第一段。\n\n第二段含 <script>literal</script>';
  await page.getByLabel('正文',{exact:true}).fill(body);
  await page.getByRole('button',{name:'保存文章',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('至少填写作者或原文链接');
  assert.equal(writes.length,0);
  await page.getByLabel('作者',{exact:true}).fill('合成作者');
  await page.getByLabel('原文链接',{exact:true}).fill('https://source.example.invalid/original');
  await page.getByRole('button',{name:'保存文章',exact:true}).click();
  await expect(page.getByRole('button',{name:'重试原保存请求'})).toBeVisible();
  assert.equal(repo.rows.size,1);
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'重试原保存请求'}).click();
  await expect(page.getByRole('status').filter({hasText:'文章已保存'})).toBeVisible();
  assert.deepEqual(writes[0],writes[1]);
  assert.equal(repo.rows.size,1);

  await t.test('Records opens the original long note and returns without leaving Records',async()=>{
    const recordsUrl=origin+'/personal/journal';
    const denied=await fetch(recordsUrl,{redirect:'manual'});
    assert.equal(denied.status,307);
    assert.equal(denied.headers.get('location'),'/login');
    const records=await browser.newPage({viewport:{width:390,height:860},extraHTTPHeaders:{'x-fixture-owner':'confirmed'}});
    try{
      const entries=[
        journalFixture(44,'2026-11-12','Synthetic linked journal original.'),
        journalFixture(45,'2026-11-13','Synthetic second journal original.'),
      ].map(entry=>{
        const {title,text,occurredOn}=entry.draft as {title:string;text:string;occurredOn:string};
        return {...entry,source:{...entry.source,original:{marker:'personal-manual-v1',spaceId:config.spaceId,type:'journal',
          input:{spaceId:config.spaceId,confirmed:true,fields:{title,text,occurredOn}}}}};
      });
      const [entry,secondEntry]=entries;
      const recordReads:string[]=[];
      await mount(records,'records');
      await records.route('**/api/platform/personal/journal/**',async route=>{
        const path=new URL(route.request().url()).pathname;
        const journal='/api/platform/personal/journal/';
        if(path===journal+'snapshot')return route.fulfill({json:{
          scope:'full-current-snapshot',items:entries,total:entries.length,truncated:false,observedAt:'2026-11-13T00:00:00.000Z',
        }});
        const match=entries.find(entry=>path===journal+entry.id||path===journal+entry.id+'/history');
        if(match){
          recordReads.push(path);
          return route.fulfill({json:path.endsWith('/history')
            ?{scope:'bounded-record-history',truncated:false,items:[match]}:{entry:match}});
        }
        return route.fallback();
      });
      await records.goto(recordsUrl,{waitUntil:'domcontentloaded'});
      const views=records.getByRole('group',{name:'记录内容'});
      const notes=views.getByRole('button',{name:'长文笔记',exact:true});
      const journal=views.getByRole('button',{name:'日记与思考',exact:true});
      await expect(journal).toHaveAttribute('aria-pressed','true');
      await notes.press('Enter');
      await expect(notes).toHaveAttribute('aria-pressed','true');
      const index=records.getByRole('region',{name:'文章列表'});
      await index.getByRole('button',{name:'合成文章',exact:true}).press('Enter');
      const reader=records.getByRole('article',{name:'合成文章',exact:true});
      await expect(reader).toContainText('合成作者');
      await expect(reader).toContainText('第二段含 <script>literal</script>');
      await expect(reader.getByRole('link',{name:'打开原文'})).toHaveAttribute('href','https://source.example.invalid/original');
      await expect(records).toHaveURL(recordsUrl);
      await journal.press('Enter');
      await expect(journal).toHaveAttribute('aria-pressed','true');
      await expect(index).toHaveCount(0);
      await expect(records).toHaveURL(recordsUrl);
      assert.equal(writes.length,2);

      await notes.click();
      await expect(index).toBeVisible();
      const recordHref='/personal/journal?record='+entry.id;
      const followRecord=()=>records.evaluate(href=>window.history.pushState({recordsFixture:true},'',href),recordHref);
      await index.getByRole('button',{name:'合成文章',exact:true}).press('Enter');
      await records.getByRole('button',{name:'编辑文章',exact:true}).click();
      const draft=records.getByLabel('正文',{exact:true});
      await draft.fill('Synthetic unsaved article text.');
      records.once('dialog',async dialog=>{
        assert.equal(dialog.message(),'放弃尚未保存的修改？');
        await dialog.dismiss();
      });
      await followRecord();
      await expect(records).toHaveURL(recordsUrl);
      assert.equal(await records.evaluate(()=>window.history.state.recordsFixture),true);
      await expect(records.getByRole('dialog',{name:'编辑文章'})).toBeVisible();
      await expect(draft).toHaveValue('Synthetic unsaved article text.');
      assert.deepEqual(recordReads,[]);
      assert.equal(writes.length,2);

      records.once('dialog',dialog=>dialog.accept());
      await followRecord();
      await expect(records).toHaveURL(origin+recordHref);
      const original=records.getByRole('article',{name:'日记原文'});
      await expect(original).toContainText('Synthetic linked journal original.');
      await expect(journal).toHaveAttribute('aria-pressed','true');
      await expect(index).toHaveCount(0);
      await expect(original.getByRole('heading',{name:'日记原文',exact:true})).toBeFocused();
      assert.deepEqual([...new Set(recordReads)],[
        '/api/platform/personal/journal/'+entry.id,
        '/api/platform/personal/journal/'+entry.id+'/history',
      ]);
      const firstHref=recordHref+'&person=10000000-0000-4000-8000-000000000050#personal-main';
      const secondHref='/personal/journal?record='+secondEntry.id;
      const follow=(href:string)=>records.evaluate(href=>window.history.pushState({recordsFixture:true},'',href),href);
      await follow(firstHref);
      await expect(records).toHaveURL(origin+firstHref);
      await notes.click();
      await index.getByRole('button',{name:'合成文章',exact:true}).press('Enter');
      await records.getByRole('button',{name:'编辑文章',exact:true}).click();
      await draft.fill('Synthetic draft before switching exact originals.');
      const readsBeforeCancel=recordReads.length;
      records.once('dialog',dialog=>dialog.dismiss());
      await follow(secondHref);
      await expect(records).toHaveURL(origin+firstHref);
      await expect(draft).toHaveValue('Synthetic draft before switching exact originals.');
      assert.equal(recordReads.length,readsBeforeCancel);

      records.once('dialog',dialog=>dialog.accept());
      await follow(secondHref);
      await expect(original).toContainText('Synthetic second journal original.');
      const originalHeading=original.getByRole('heading',{name:'日记原文',exact:true});
      await expect(originalHeading).toBeFocused();
      await records.evaluate(()=>history.back());
      await expect(records).toHaveURL(origin+firstHref);
      await expect(original).toContainText('Synthetic linked journal original.');
      await expect(originalHeading).toBeFocused();
      await records.evaluate(()=>history.forward());
      await expect(records).toHaveURL(origin+secondHref);
      await expect(original).toContainText('Synthetic second journal original.');
      await expect(originalHeading).toBeFocused();

      const originalReadCount=recordReads.length;
      await original.getByRole('button',{name:'关闭原文',exact:true}).press('Enter');
      await expect(records).toHaveURL(recordsUrl);

      await notes.click();
      await records.getByRole('button',{name:'新建文章',exact:true}).click();
      let unknownRequests=0;
      await records.route('**/api/platform/personal/article',route=>{
        if(route.request().method()!=='POST')return route.fallback();
        unknownRequests++;
        return route.abort();
      });
      await records.getByLabel('标题',{exact:true}).fill('Synthetic unknown article');
      await records.getByLabel('正文',{exact:true}).fill('Synthetic unknown save.');
      await records.getByLabel('作者',{exact:true}).fill('合成作者');
      await records.getByRole('button',{name:'保存文章',exact:true}).click();
      const recovery=records.getByRole('button',{name:'重试原保存请求'});
      await expect(recovery).toBeVisible();
      await follow(secondHref);
      await expect(records).toHaveURL(recordsUrl);
      await expect(recovery).toBeVisible();
      assert.equal(unknownRequests,1);
      assert.equal(recordReads.length,originalReadCount);
      articleEnabled=false;
      await records.reload({waitUntil:'domcontentloaded'});
      await expect(records.getByRole('button',{name:'写日记',exact:true})).toBeVisible();
      await expect(notes).toHaveCount(0);
      await expect(index).toHaveCount(0);
      assert.equal(writes.length,2);
    }finally{articleEnabled=true;await records.close();}
  });

  await page.getByRole('button',{name:'合成文章',exact:true}).click();
  await expect(page.getByRole('article',{name:'合成文章'})).toContainText('第二段含 <script>literal</script>');
  await expect(page.getByRole('article',{name:'合成文章'})).toContainText('合成作者');
  await page.getByRole('button',{name:'编辑文章',exact:true}).click();
  await page.getByLabel('正文',{exact:true}).fill('第二版。');
  await page.getByLabel('原文链接',{exact:true}).fill('https://source.example.invalid/article');
  await page.getByRole('button',{name:'保存文章',exact:true}).click();
  await expect(page.getByRole('article',{name:'合成文章'})).toContainText('第二版。');
  await expect(page.getByRole('link',{name:'打开原文'})).toHaveAttribute('href','https://source.example.invalid/article');
  await page.getByText('版本历史',{exact:true}).click();
  const historyWrites=writes.length;
  const original=page.getByRole('button',{name:'版本 1',exact:true});
  await original.press('Enter');
  await expect(original).toBeFocused();
  await expect(original).toHaveAttribute('aria-pressed','true');
  await expect(page.getByRole('article',{name:'合成文章'})).toContainText('第一段。');
  await expect(page.getByRole('link',{name:'打开原文'})).toHaveAttribute('href','https://source.example.invalid/original');
  await expect(page.getByRole('button',{name:'编辑文章',exact:true})).toHaveCount(0);
  await expect(page.getByText('历史版本 1（只读）',{exact:true})).toBeVisible();
  const current=page.getByRole('button',{name:'当前版本 2',exact:true});
  await current.press('Enter');
  await expect(current).toBeFocused();
  await expect(current).toHaveAttribute('aria-pressed','true');
  await expect(page.getByRole('article',{name:'合成文章'})).toContainText('第二版。');
  await expect(page.getByRole('link',{name:'打开原文'})).toHaveAttribute('href','https://source.example.invalid/article');
  assert.equal(writes.length,historyWrites);
  const other=await browser.newPage({viewport:{width:1280,height:860},extraHTTPHeaders:{'x-fixture-owner':'confirmed'}});
  await mount(other,'second');
  await other.goto(origin+'/personal/articles',{waitUntil:'domcontentloaded'});
  await other.getByRole('button',{name:'合成文章',exact:true}).click();
  await other.getByRole('button',{name:'编辑文章',exact:true}).click();
  await page.getByRole('button',{name:'编辑文章',exact:true}).click();
  await expect(page.getByLabel('正文',{exact:true})).toHaveValue('第二版。');
  await expect(page.getByLabel('原文链接',{exact:true})).toHaveValue('https://source.example.invalid/article');
  await page.getByLabel('正文',{exact:true}).fill('本页保留的草稿');
  await other.getByLabel('正文',{exact:true}).fill('另一窗口先保存的正文');
  await other.getByRole('button',{name:'保存文章',exact:true}).click();
  await expect(other.getByRole('article',{name:'合成文章'})).toContainText('另一窗口先保存的正文');
  await page.getByRole('button',{name:'保存文章',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('版本冲突');
  await expect(page.getByLabel('正文',{exact:true})).toHaveValue('本页保留的草稿');
  await expect(page.getByRole('button',{name:'保存文章',exact:true})).toBeDisabled();
  assert.equal(repo.historyRows.length,3);

  mainSessionActive=false;
  await page.getByRole('button',{name:'读取最新版本',exact:true}).click();
  await expect(page.getByRole('alert').filter({hasText:'本人会话已失效'})).toBeVisible();
  await expect(page.getByLabel('正文',{exact:true})).toHaveCount(0);
  await expect(page.getByRole('article',{name:'合成文章'})).toHaveCount(0);
  assert.equal(repo.historyRows.length,3);

  mainSessionActive=true;
  await page.getByRole('button',{name:'重新核对',exact:true}).click();
  await expect(page.getByLabel('正文',{exact:true})).toHaveValue('本页保留的草稿');
  await page.getByRole('button',{name:'读取最新版本',exact:true}).click();
  const comparison=page.getByRole('region',{name:'最新保存版本'});
  await expect(comparison).toContainText('另一窗口先保存的正文');
  await expect(page.getByLabel('正文',{exact:true})).toHaveValue('本页保留的草稿');
  await expect(page.getByRole('button',{name:'保存文章',exact:true})).toBeDisabled();
  const writesBeforeConfirm=writes.length;
  await page.getByRole('button',{name:'确认以版本 3 继续编辑',exact:true}).click();
  assert.equal(writes.length,writesBeforeConfirm);
  await page.getByRole('button',{name:'保存文章',exact:true}).click();
  await expect(page.getByRole('article',{name:'合成文章'})).toContainText('本页保留的草稿');
  assert.equal(JSON.parse(writes.at(-1)?.body??'{}').expectedRevision,3);
  assert.equal(repo.historyRows.length,4);
  assert.equal(repo.receipts.size,4);

  const title=page.getByRole('button',{name:'合成文章',exact:true});
  const reader=page.getByRole('article',{name:'合成文章'});
  const edit=page.getByRole('button',{name:'编辑文章',exact:true});
  const confirmedWrites=writes.length;

  await t.test('an ordinary 404 or temporary article-history failure preserves the verified view and allows reopening',async()=>{
    const retryableError=page.getByRole('alert').filter({hasText:'暂时无法读取文章，请重试。'});
    for(const status of [404,503] as const){
      historyFailure=status;
      try{
        await title.click();
        await expect(retryableError).toBeVisible();
        await expect(reader).toContainText('本页保留的草稿');
      }finally{historyFailure=undefined;}
      await Promise.all([
        page.waitForResponse(response=>response.url()===origin+'/api/platform/personal/status'&&response.ok()),
        title.click(),
      ]);
      await expect(retryableError).toHaveCount(0);
      await expect(reader).toContainText('本页保留的草稿');
    }
    assert.equal(writes.length,confirmedWrites);
  });

  await t.test('readonly article access preserves historical text and sources, and reopening restores current editing when permitted',async()=>{
    articleWritable=false;
    try{
      await title.click();
      await expect(create).toBeDisabled();
      await expect(edit).toHaveCount(0);
      await page.getByText('版本历史',{exact:true}).click();
      await page.getByRole('button',{name:'版本 1',exact:true}).click();
      await expect(reader).toContainText('第一段。');
      await expect(reader.getByRole('link',{name:'打开原文'})).toHaveAttribute('href','https://source.example.invalid/original');
    }finally{articleWritable=true;}
    await title.click();
    await page.getByRole('button',{name:'当前版本 4',exact:true}).click();
    await expect(edit).toBeEnabled();
    assert.equal(writes.length,confirmedWrites);
  });

  await t.test('closing the article module conceals all previously read articles until a successful recheck',async()=>{
    articleEnabled=false;
    try{
      await title.click();
      await expect(title).toHaveCount(0);
      await expect(reader).toHaveCount(0);
      await expect(create).toBeDisabled();
      await expect(page.getByRole('alert').filter({hasText:'文章模块尚未开放。'})).toBeVisible();
    }finally{articleEnabled=true;}
    await page.getByRole('button',{name:'重新核对',exact:true}).click();
    await title.click();
    await expect(reader).toContainText('本页保留的草稿');
    await expect(edit).toBeEnabled();
    assert.equal(writes.length,confirmedWrites);
  });

  await t.test('opt-in article autosave updates an existing revision and preserves manual save',async()=>{
    await edit.click();
    const body=page.getByLabel('正文',{exact:true});
    const autosave=page.getByRole('button',{name:'本篇自动保存',exact:true});
    await expect(autosave).toHaveAttribute('aria-pressed','false');
    await autosave.press('Enter');
    await expect(autosave).toHaveAttribute('aria-pressed','true');
    await body.fill('自动保存后的完整正文。');
    await expect(page.getByRole('dialog').getByRole('status')).toHaveText('文章已自动保存。');
    await expect(body).toHaveValue('自动保存后的完整正文。');
    await expect(body).toBeFocused();
    assert.equal(writes.length,confirmedWrites+1);
    assert.equal(JSON.parse(writes.at(-1)?.body??'{}').expectedRevision,4);

    await page.reload({waitUntil:'domcontentloaded'});
    await title.click();
    await expect(reader).toContainText('自动保存后的完整正文。');
    await edit.click();
    await expect(autosave).toHaveAttribute('aria-pressed','false');
    await body.fill('手动保存的下一版。');
    await page.getByRole('button',{name:'保存文章',exact:true}).click();
    await expect(reader).toContainText('手动保存的下一版。');
    assert.equal(writes.length,confirmedWrites+2);
    assert.equal(JSON.parse(writes.at(-1)?.body??'{}').expectedRevision,5);
  });

  await t.test('a device lock during autosave preflight sends no write and preserves the unsent draft',async()=>{
    await edit.click();
    const writesBefore=writes.length;
    const body=page.getByLabel('正文',{exact:true});
    const autosave=page.getByRole('button',{name:'本篇自动保存',exact:true});
    await autosave.click();

    const started=Promise.withResolvers<void>();
    const release=Promise.withResolvers<void>();
    heldPreflight={started:started.resolve,release:release.promise};
    try{
      await body.fill('设备锁定时尚未提交的正文。');
      await started.promise;
      deviceSessionActive=false;
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await expect(page.getByRole('heading',{name:'登录已到期或需要重新验证'})).toBeVisible();
    }finally{release.resolve();}
    await page.waitForTimeout(350);
    assert.equal(writes.length,writesBefore);

    deviceSessionActive=true;
    await page.getByRole('button',{name:'已完成登录，继续编辑'}).click();
    await expect(body).toBeVisible();
    await expect(body).toHaveValue('设备锁定时尚未提交的正文。');
    await expect(autosave).toHaveAttribute('aria-pressed','false');
    page.once('dialog',dialog=>dialog.accept());
    await page.getByRole('button',{name:'取消',exact:true}).click();
    await title.click();
    await expect(reader).toContainText('手动保存的下一版。');
    assert.equal(writes.length,writesBefore);
  });

  await t.test('autosave leaves source edits for manual save and will not resume under a different space',async()=>{
    await edit.click();
    const body=page.getByLabel('正文',{exact:true});
    const source=page.getByLabel('原文链接',{exact:true});
    const autosave=page.getByRole('button',{name:'本篇自动保存',exact:true});
    await autosave.click();
    await source.fill('https://source.example.invalid/unconfirmed');
    await body.fill('仅保留在初始空间的草稿。');
    await page.waitForTimeout(1400);
    assert.equal(writes.length,confirmedWrites+2);

    mainSessionActive=false;
    await source.fill('https://source.example.invalid/article');
    await expect(page.getByRole('alert').filter({hasText:'本人会话已失效'})).toBeVisible();
    await expect(body).toHaveCount(0);
    assert.equal(writes.length,confirmedWrites+2);

    mainSessionActive=true;
    otherSpace=true;
    await page.getByRole('button',{name:'重新核对',exact:true}).click();
    await expect(create).toBeEnabled();
    await expect(body).toHaveCount(0);
    await page.waitForTimeout(1400);
    assert.equal(writes.length,confirmedWrites+2);
  });

  assert.deepEqual(errors,[]);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
});
