import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {on} from 'node:events';
import {cp,mkdir,mkdtemp,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {chromium,expect,type Browser,type BrowserServer,type Route} from '@playwright/test';
import {emptyHealthFields} from '../src/personal-health/presentation.ts';
import {cleanupAuthThemeFixture,trackAuthThemeProcess,type FixtureProcess} from './helpers/auth-theme-fixture-lifecycle.ts';

const spaceId = 'synthetic-health-space';
const observedAt = '2030-11-02T00:00:00.000Z';
function healthRecord(n:number,title:string,kind:'sleep'|'strength'|'frisbee'|'body'|'other',state:'planned'|'completed'='completed',occurredOn:string|null='2030-11-02') {
  const defaults = emptyHealthFields(kind==='sleep'||kind==='body'?kind:'training','Asia/Shanghai');
  const fields = {...defaults,title,occurredOn};
  if (fields.personal.healthKind==='training') {
    fields.personal.activity = kind==='frisbee'||kind==='other'?'other':'strength';
    fields.personal.state = state;
    fields.personal.durationMinutes = 30;
  }
  if (fields.personal.healthKind==='body') {
    if(n===6){
      fields.personal.weight={value:70,unit:'kg'};
      fields.personal.bodyFatPercent=20;
      fields.personal.circumference={
        waist:{value:78,unit:'cm'},chest:{value:35,unit:'in'},hip:{value:90,unit:'cm'},
        upperArm:{value:28,unit:'cm'},thigh:{value:50,unit:'cm'},calf:{value:34,unit:'cm'},
      };
    }else if(n===8){
      fields.personal.circumference.calf={value:13,unit:'in'};
    }else if(n===10||n>=20){
      fields.personal.weight={value:151,unit:'lb'};
      fields.personal.circumference.waist={value:31,unit:'in'};
    }
  }
  const id = '10000000-0000-4000-8000-'+String(n).padStart(12,'0');
  return {
    id,revision:1,kind:'inbox',syncState:'draft',externalStatus:null,createdAt:observedAt,updatedAt:observedAt,
    draft:{...fields,disposition:'reference'},
    source:{id,system:'website',externalId:id,version:1,asOf:observedAt,
      original:{marker:'personal-manual-v1',spaceId,type:'health',input:{spaceId,confirmed:true,fields}}},
  };
}

test('OPT-IN canonical owner health route separates body indicators, exercise and sleep', {
  skip:process.env.RUN_HEALTH_FOUNDATION_BROWSER!=='1' && 'Requires isolated Next and Chromium',
  timeout:210000,
}, async t => {
  const source = resolve(import.meta.dirname,'..');
  const root = await mkdtemp(join(tmpdir(),'lifeos-auth-theme-health-foundation-'));
  let server:FixtureProcess|undefined,browserProcess:FixtureProcess|undefined,browser:Browser|undefined,browserServer:BrowserServer|undefined;
  t.after(() => cleanupAuthThemeFixture({root,server,browserProcess,browser,browserServer}));
  await mkdir(join(root,'app/personal/[...section]'),{recursive:true});
  await mkdir(join(root,'app/login'),{recursive:true});
  const appFiles = ['layout.tsx','globals.css','theme.css','personal/layout.tsx','personal/page.tsx','personal/[...section]/page.tsx'];
  await Promise.all([
    ...appFiles.map(file => cp(join(source,'app',file),join(root,'app',file))),
    cp(join(source,'postcss.config.mjs'),join(root,'postcss.config.mjs')),
    cp(join(source,'src'),join(root,'src'),{recursive:true}),
    symlink(join(source,'node_modules'),join(root,'node_modules')),
    symlink(join(source,'components'),join(root,'components')),
  ]);
  await writeFile(join(root,'app/login/page.tsx'),'export default function Login(){return <h1>合成登录页</h1>}');
  await writeFile(join(root,'next.config.mjs'),'export default {devIndicators:false};\n');
  await writeFile(join(root,'src/platform/runtime.ts'),`
export const readPlatformPagePrincipal = async (headers:Headers) => headers.get('cookie')?.includes('health-fixture=owner') ? {id:'synthetic-health-owner'} : null;
export const readPlatformPasswordCapability = async () => false;
export const readPlatformLoginCapability = async () => ({sessionDuration:false});`);
  const child = spawn(process.execPath,[join(source,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','0'],{
    cwd:root,detached:true,env:{PATH:process.env.PATH,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe'],
  });
  server = trackAuthThemeProcess(child,true);
  let origin = '', output = '';
  for await(const [chunk] of on(child.stdout,'data',{signal:AbortSignal.timeout(30000)})){
    output = (output+String(chunk)).slice(-4000);
    const address = output.match(/Local:\s+(http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    if(address && /Ready in\b/.test(output)){origin=address;break;}
  }
  assert.ok(origin);
  // Compile the real local routes before timing browser interactions.
  const startup = {redirect:'manual' as const,signal:AbortSignal.timeout(45000)};
  const anonymous = await fetch(origin+'/personal/health',startup);
  assert.equal(anonymous.status,307);
  assert.equal(anonymous.headers.get('location'),'/login');
  await anonymous.arrayBuffer();
  const login = await fetch(origin+'/login',startup);
  assert.equal(login.status,200);
  await login.arrayBuffer();
  const workspace = await fetch(origin+'/personal',{...startup,headers:{cookie:'health-fixture=owner'}});
  assert.equal(workspace.status,200);
  await workspace.arrayBuffer();
  browserServer = await chromium.launchServer({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH});
  browserProcess = trackAuthThemeProcess(browserServer.process());
  browser = await chromium.connect(browserServer.wsEndpoint());
  const context = await browser.newContext({viewport:{width:1365,height:900}});
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(origin+'/personal/health');
  await expect(page.getByRole('heading',{name:'合成登录页'})).toBeVisible();
  await context.addCookies([{name:'health-fixture',value:'owner',url:origin}]);

  let writable = false, revokeAfterHistory = false;
  let deniedRead:{path:string;status:400|401|403}|undefined;
  let verifiedSpace = spaceId;
  let healthEnabled = true, denied = false, truncated = false, foreign = false, reads = 0;
  let items = [
    healthRecord(1,'合成睡眠','sleep'),healthRecord(2,'合成健身','strength'),
    healthRecord(3,'合成飞盘计划','frisbee','planned'),healthRecord(4,'合成飞盘实绩','frisbee'),
    healthRecord(5,'合成健身计划','strength','planned','2031-02-01'),healthRecord(6,'合成完整测量','body'),
    healthRecord(8,'合成仅小腿围','body','completed',null),
    healthRecord(9,'合成没有读数','body'),
    healthRecord(10,'合成英制测量','body'),
  ];
  const writes:string[] = [];
  const detailReads:string[] = [];
  let savingCase:{
    where:'write'|'readback'|'status'; status:200|400|401|403; authorized:boolean;
    record:ReturnType<typeof healthRecord>; receipt?:ReturnType<typeof healthRecord>;
    requests:{key:string|null;body:unknown}[];
    statusReads?:number; waitForRefresh?:Promise<void>;
  }|undefined;
  const fixtureRoute=async (route:Route) => {
    const request = route.request(), url = new URL(request.url());
    if(request.method()!=='GET'){
      writes.push(request.method());
      const attempt=savingCase;
      if(request.method()!=='PATCH'||!attempt||url.pathname!=='/api/platform/personal/health/'+attempt.record.id)
        return route.fulfill({status:405,json:{}});
      const body=request.postDataJSON();
      attempt.requests.push({key:request.headers()['idempotency-key']??null,body});
      if(!attempt.authorized&&attempt.where==='write')
        return route.fulfill({status:attempt.status,json:{error:{code:attempt.status===400?'PERSONAL_TYPE_DENIED':'ACCESS_DENIED'}}});
      if(attempt.receipt)return route.fulfill({json:{entry:attempt.receipt,duplicate:true}});
      assert.equal(body.expectedRevision,attempt.record.revision);
      assert.equal(body.spaceId,spaceId);
      assert.equal(body.confirmed,true);
      attempt.receipt={...attempt.record,revision:attempt.record.revision+1,draft:{...body.fields,disposition:'reference'}};
      items=items.map(item=>item.id===attempt.record.id?attempt.receipt!:item);
      return route.fulfill({json:{entry:attempt.receipt,duplicate:false}});
    }
    if(savingCase?.receipt&&!savingCase.authorized&&savingCase.where==='readback'&&
      url.pathname==='/api/platform/personal/health/'+savingCase.record.id)
      return route.fulfill({status:savingCase.status,json:{error:{code:savingCase.status===400?'PERSONAL_TYPE_DENIED':'ACCESS_DENIED'}}});
    if(deniedRead?.path===url.pathname){
      const error={message:'合成健康原件读取被拒绝',
        ...(deniedRead.status===400?{code:'PERSONAL_TYPE_DENIED'}:{})};
      return route.fulfill({status:deniedRead.status,json:{error}});
    }
    if(url.pathname.endsWith('/availability'))return route.fulfill({json:{configured:true,loginAllowed:true,transport:'ssh-loopback',origin}});
    if(url.pathname.endsWith('/status')){
      const status={scope:'personal-manual-candidate',ownerId:'synthetic-health-owner',spaceId:verifiedSpace,
        storageVerified:true,writable,allowedTypes:['todo','journal'],healthEnabled};
      const attempt=savingCase;
      if(attempt?.where==='status'&&attempt.receipt&&!attempt.authorized&&url.pathname==='/api/platform/personal/status'){
        attempt.statusReads=(attempt.statusReads??0)+1;
        if(attempt.statusReads===1)return route.fulfill({json:{...status,healthEnabled:false}});
        // A later refresh must remain pending while the post-save UI is inspected.
        await attempt.waitForRefresh;
      }
      return route.fulfill({json:status});
    }
    if(url.pathname.endsWith('/health/snapshot')){
      reads++;
      if(denied)return route.fulfill({status:403,json:{error:{message:'合成读取拒绝'}}});
      const snapshot = foreign || verifiedSpace!==spaceId ? items.map(item=>{
        const original=item.source.original;
        return {...item,source:{...item.source,original:{
          ...original,spaceId:foreign?'synthetic-foreign-space':verifiedSpace,input:{...original.input,spaceId:verifiedSpace},
        }}};
      }) : items;
      return route.fulfill({json:{scope:'full-current-snapshot',total:snapshot.length,truncated,items:snapshot,observedAt}});
    }
    if(url.pathname.endsWith('/todo/workspace-snapshot'))return route.fulfill({json:{scope:'task-workspace-current-snapshot',access:{scope:'personal-manual-candidate',ownerId:'synthetic-health-owner',spaceId:spaceId,storageVerified:true,writable:false,allowedTypes:['todo','journal']},total:0,truncated:false,items:[],today:url.searchParams.get('today'),observedAt}});
    if(url.pathname.endsWith('/overview'))return route.fulfill({json:{scope:'full-current-snapshot',total:0,truncated:false,items:[],today:url.searchParams.get('today'),observedAt}});
    const record = items.find(item=>url.pathname.endsWith('/health/'+item.id));
    if(record){detailReads.push(record.id);return route.fulfill({json:{entry:record}});}
    if(url.pathname.endsWith('/history')){
      if(revokeAfterHistory&&url.pathname.includes('/personal/health/')){
        revokeAfterHistory=false;
        healthEnabled=false;
      }
      return route.fulfill({json:{items:[]}});
    }
    return route.fulfill({status:404,json:{}});
  };
  await page.route('**/api/platform/**',fixtureRoute);

  await t.test('direct detail and history denials conceal health data until rechecked',async()=>{
    const list=origin+'/personal/health#body-weight';
    const id=items[5].id;
    const detailPath='/api/platform/personal/health/'+id;
    const row=(name:string)=>page.getByRole('button',{name,exact:true});
    const nav=page.getByRole('navigation',{name:'健康分区'});
    const complete=page.getByRole('link',{name:'合成完整测量',exact:true});
    const dialog=page.getByRole('dialog');
    const title=dialog.getByRole('textbox',{name:'标题',exact:true});
    const create=row('新增身体测量');
    const trend=page.getByRole('region',{name:'健康趋势'});
    const concealment=async(path:string,status:400|401|403,open:()=>Promise<unknown>,reopensOriginal=false)=>{
      deniedRead={path,status};
      const response=page.waitForResponse(result=>new URL(result.url()).pathname===path&&result.status()===status);
      await open();
      await response;
      await expect(page.getByRole('alert').filter({hasText:'健康记录访问权限须重新核对'})).toBeVisible();
      assert.deepEqual(await Promise.all([nav.count(),complete.count(),trend.count(),dialog.count()]),[0,0,0,0]);
      assert.equal(await create.isDisabled(),true);
      assert.deepEqual(writes,[]);
      deniedRead=undefined;
      await row('刷新').click();
      if(reopensOriginal)await expect(dialog.getByRole('button',{name:'保存',exact:true})).toBeEnabled();
      else await expect(create).toBeEnabled();
      t.diagnostic((path.endsWith('/history')?'history':'detail')+' '+status+' concealed data and recovered after refresh');
    };
    try{
      writable=true;
      await page.goto(list);
      await expect(create).toBeEnabled();
      for(const path of [detailPath,detailPath+'/history']){
        for(const status of [400,401,403] as const){
          await expect(complete).toBeVisible();
          await concealment(path,status,()=>complete.click());
          await expect(page).toHaveURL(list);
        }
      }

      await row('趋势').click();
      await expect(trend).toBeVisible();
      await concealment(detailPath,401,()=>page.evaluate(hash=>{window.location.hash=hash;},'body-weight/'+id),true);
      await expect(title).toHaveValue('合成完整测量');
      await title.fill('合成失效草稿');
      await concealment(detailPath+'/history',403,()=>page.evaluate(()=>{
        window.dispatchEvent(new Event('pagehide'));
        window.dispatchEvent(new Event('pageshow'));
      }),true);
      await expect(title).toHaveValue('合成完整测量');
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(create).toBeEnabled();
      assert.deepEqual(writes,[]);
    }finally{
      deniedRead=undefined;
      writable=false;
    }
  });
  await page.goto(origin+'/personal');
  const modules = page.locator('header').getByRole('navigation',{name:'切换模块',exact:true});
  await modules.getByRole('link',{name:'身体基础',exact:true}).click();
  await expect(page).toHaveURL(origin+'/personal/health');
  const nav = page.getByRole('navigation',{name:'健康分区'});
  const body = nav.getByRole('link',{name:'身体指标',exact:true});
  const exercise = nav.getByRole('link',{name:'运动',exact:true});
  const sleep = nav.getByRole('link',{name:'睡眠',exact:true});
  const row = (name:string) => page.getByRole('button',{name,exact:true});
  const dialog = page.getByRole('dialog');
  const heatmap = page.getByRole('group',{name:'已读运动日历热力图',exact:true});
  const filters = page.getByRole('region',{name:'运动记录筛选'});
  const skip = page.getByRole('link',{name:'跳到主要内容',exact:true});
  const main = page.locator('main#personal-main');
  async function useSkipLink() {
    for(let tab=0; tab<60 && !await skip.evaluate(link=>link===document.activeElement); tab++)
      await page.keyboard.press('Tab');
    await expect(skip).toBeFocused();
    await page.keyboard.press('Enter');
  }
  const bodyNav=page.getByRole('navigation',{name:'身体指标记录',exact:true});
  const weight=bodyNav.getByRole('link',{name:'体重',exact:true});
  const fat=bodyNav.getByRole('link',{name:'体脂',exact:true});
  const circumference=bodyNav.getByRole('link',{name:'围度',exact:true});
  const complete=page.getByRole('link',{name:'合成完整测量',exact:true});
  const calfOnly=page.getByRole('link',{name:'合成仅小腿围',exact:true});
  const bodyTable=page.getByRole('table');
  const id=items[5].id;
  const canonical=origin+'/personal/health';
  const proof=process.env.LIFEOS_HEALTH_PROOF_DIR;
  const title=dialog.getByRole('textbox',{name:'标题',exact:true});
  for(const width of [390,430,1365]){
    await page.setViewportSize({width,height:900});
    await body.click();
    await expect(page).toHaveURL(canonical+'#body');
    await expect(body).toHaveAttribute('aria-current','location');
    await expect(bodyTable).toHaveCount(0);
    await expect(page.getByText('饮食 · 未接入')).toBeVisible();
    for(const link of [weight,fat,circumference]){
      await expect(link).toBeInViewport({ratio:1});
      await expect.poll(async()=>Math.floor((await link.boundingBox())?.height??0)).toBeGreaterThanOrEqual(width===1365?32:44);
    }
    if(proof)await page.screenshot({path:join(proof,`body-entrances-${width}.png`),animations:'disabled'});
    for(const [section,link,summary] of [
      ['weight',weight,'70 kg'],['fat',fat,'20%'],
      ['circumference',circumference,'腰围 78 cm · 胸围 35 in · 臀围 90 cm · 上臂围 28 cm · 大腿围 50 cm · 小腿围 34 cm'],
    ] as const){
      await link.focus();
      await page.keyboard.press('Enter');
      await expect(link).toBeFocused();
      await expect(link).toHaveAttribute('aria-current','location');
      const fragment='#body-'+section;
      await expect(page).toHaveURL(canonical+fragment);
      await expect(complete).toHaveAttribute('href',fragment+'/'+id);
      await expect(bodyTable.getByText(summary,{exact:true})).toBeVisible();
      await expect.poll(()=>bodyTable.getByText(summary,{exact:true}).evaluate(element=>{
        const range=document.createRange();
        range.selectNodeContents(element);
        const viewport=element.closest('[data-slot="data-grid-table-viewport"]')!.getBoundingClientRect();
        return [...range.getClientRects()].every(rect=>rect.left>=viewport.left && rect.right<=Math.min(viewport.right,innerWidth));
      })).toBe(true);
      await expect(calfOnly).toHaveCount(section==='circumference'?1:0);
      await expect(page.getByText('合成没有读数',{exact:true})).toHaveCount(0);
      if(section==='circumference'){
        await expect(bodyTable.getByText('小腿围 13 in',{exact:true})).toBeVisible();
        await expect(calfOnly.locator('..').locator('time')).toHaveCount(0);
        if(proof)await page.screenshot({path:join(proof,`body-circumference-${width}.png`),animations:'disabled'});
      }
      const readsBefore=detailReads.length;
      await complete.click();
      await expect(page).toHaveURL(canonical+fragment+'/'+id);
      await expect(title).toHaveValue('合成完整测量');
      assert.deepEqual(detailReads.slice(readsBefore),[id]);
      await expect(dialog.getByRole('button',{name:'保存',exact:true})).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(page).toHaveURL(canonical+fragment);
      await expect(complete).toBeFocused();
    }
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    t.diagnostic('body categories and original ID at '+width+' px: '+id);
  }

  await page.goForward();
  await expect(title).toHaveValue('合成完整测量');
  await page.reload();
  await expect(title).toHaveValue('合成完整测量');
  await dialog.getByText('身体围度（可留空）',{exact:true}).click();
  await expect(dialog.getByLabel('腰围',{exact:true})).toHaveValue('78');
  await expect(dialog.getByLabel('小腿围',{exact:true})).toHaveValue('34');
  await page.goBack();
  await expect(dialog).toHaveCount(0);
  await expect(complete).toBeFocused();
  await page.goBack();
  await expect(fat).toHaveAttribute('aria-current','location');
  await expect(fat).toBeFocused();
  await page.goForward();
  await expect(circumference).toBeFocused();
  await row('趋势').click();
  await expect(page.getByLabel('查看指标').locator('option')).toHaveText(['腰围','胸围','臀围','上臂围','大腿围','小腿围']);
  await expect(page.getByRole('img',{name:/^腰围，cm，1 条有日期的记录/})).toBeVisible();
  await expect(page.getByRole('img',{name:/^腰围，in，1 条有日期的记录/})).toBeVisible();
  await expect(page.getByText(/1 条日期未知，1 条指标未知/)).toBeVisible();
  await t.test('canonical circumference trend uses a readable ReUI chart at desktop and phone widths',async()=>{
    const chart=page.getByRole('img',{name:'腰围，cm，1 条有日期的记录',exact:true});
    await expect(chart).toHaveAttribute('data-slot','chart');
    await expect(chart.locator('svg')).toBeVisible();
    for(const width of [1365,390,430]){
      await page.setViewportSize({width,height:900});
      await expect.poll(()=>chart.evaluate(host=>{
        const svg=host.querySelector('svg');
        return !!svg&&svg.getBoundingClientRect().width===host.clientWidth&&host.clientWidth<=innerWidth;
      })).toBe(true);
    }
    await page.setViewportSize({width:390,height:900});
    try{
      for(const colorScheme of ['light','dark'] as const){
        await page.emulateMedia({colorScheme});
        await expect(page.locator('html')).toHaveAttribute('data-lifeos-theme',colorScheme);
        const contrast=await chart.evaluate(host=>{
          const marker=host.querySelector('.recharts-scatter-symbol path');
          const tick=host.querySelector('.recharts-cartesian-axis-tick-value');
          if(!marker||!tick)throw Error('Scatter marker or axis tick missing');
          const paint=document.createElement('canvas').getContext('2d')!;
          function luminance(color:string){
            paint.clearRect(0,0,1,1);
            paint.fillStyle=color;
            paint.fillRect(0,0,1,1);
            const [r,g,b]=Array.from(paint.getImageData(0,0,1,1).data).map(value=>{
              const channel=value/255;
              return channel<=0.04045?channel/12.92:((channel+0.055)/1.055)**2.4;
            });
            return 0.2126*r+0.7152*g+0.0722*b;
          }
          let surface:Element=document.documentElement;
          for(let element:Element|null=host;element;element=element.parentElement){
            if(getComputedStyle(element).backgroundColor!=='rgba(0, 0, 0, 0)'){
              surface=element;
              break;
            }
          }
          const background=luminance(getComputedStyle(surface).backgroundColor);
          const ratio=(element:Element)=>{
            const foreground=luminance(getComputedStyle(element).fill);
            return (Math.max(foreground,background)+0.05)/(Math.min(foreground,background)+0.05);
          };
          return {marker:ratio(marker),tick:ratio(tick)};
        });
        assert.ok(contrast.marker>=3,colorScheme+' marker contrast '+contrast.marker);
        assert.ok(contrast.tick>=4.5,colorScheme+' axis text contrast '+contrast.tick);
        t.diagnostic(colorScheme+' circumference chart contrast: point '+contrast.marker.toFixed(2)+':1, tick '+contrast.tick.toFixed(2)+':1');
      }
    }finally{
      await page.emulateMedia({colorScheme:'light'});
      await page.setViewportSize({width:1365,height:900});
    }
  });
  await t.test('circumference trends select only recorded sites and open the same original',async()=>{
    const originalItems=items;
    const measurement=(n:number,title:string,date:string|null,site:'upperArm'|'thigh',value:number,unit:'cm'|'in')=>{
      const record=healthRecord(n,title,'body','completed',date);
      const fields=record.source.original.input.fields;
      if(fields.personal.healthKind!=='body')throw Error('body expected');
      fields.personal.circumference[site]={value,unit};
      return record;
    };
    const arm=measurement(11,'合成上臂原件','2030-11-01','upperArm',28.123456789,'cm');
    const thigh=measurement(12,'合成大腿原件','2030-11-03','thigh',50,'cm');
    const metric=page.getByRole('combobox',{name:'查看指标',exact:true});
    const trend=page.getByRole('region',{name:'健康趋势',exact:true});
    const search=page.getByRole('textbox',{name:/^搜索/});
    items=[arm,thigh,
      measurement(13,'合成英制上臂','2030-11-04','upperArm',12,'in'),
      measurement(14,'合成未标日期上臂',null,'upperArm',29,'cm'),
      healthRecord(15,'合成只有标题','body'),
    ];
    try{
      await page.setViewportSize({width:390,height:900});
      await row('刷新').click();
      await expect(metric.locator('option')).toHaveText(['上臂围','大腿围']);
      await expect(metric).toHaveValue('upperArm');
      const metricChart=(name:string)=>trend.getByRole('img',{name,exact:true});
      const armCm=metricChart('上臂围，cm，1 条有日期的记录');
      const armIn=metricChart('上臂围，in，1 条有日期的记录');
      for(const [chart,date,value] of [[armCm,'2030-11-01','28.123456789 cm'],[armIn,'2030-11-04','12 in']] as const){
        await expect(chart).toHaveAttribute('data-slot','chart');
        const series=chart.locator('..');
        await series.getByText('数据明细（1 条）',{exact:true}).click();
        const rows=series.getByRole('table').getByRole('row');
        await expect(rows).toHaveCount(2);
        await expect(rows.nth(1).getByRole('cell')).toHaveText([date,value,'1']);
      }
      for(const width of [390,430,1365]){
        await page.setViewportSize({width,height:900});
        await expect.poll(()=>armCm.evaluate(host=>{
          const svg=host.querySelector('svg');
          const ticks=Array.from(host.querySelectorAll('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value'));
          if(!svg||!ticks.length)return false;
          const bounds=svg.getBoundingClientRect();
          return ticks.every(tick=>{
            const label=tick.getBoundingClientRect();
            return label.width>0&&label.left>=bounds.left&&label.right<=bounds.right;
          });
        })).toBe(true);
      }
      await page.setViewportSize({width:390,height:900});
      await expect(trend.getByText(/1 条日期未知，2 条指标未知/)).toBeVisible();

      await row('刷新').focus();
      await page.keyboard.press('Tab');
      await expect(metric).toBeFocused();
      if(process.platform==='darwin'){
        const keyboard=await context.newCDPSession(page);
        try{await keyboard.send('Input.dispatchKeyEvent',{type:'char',key:'大',text:'大'});}
        finally{await keyboard.detach();}
      }else await page.keyboard.press('End');
      await expect(metric).toHaveValue('thigh');
      await expect(metricChart('大腿围，cm，1 条有日期的记录')).toBeVisible();
      await expect(armCm).toHaveCount(0);
      await expect(metric).toBeFocused();

      await search.fill('合成上臂原件');
      await expect(metric.locator('option')).toHaveText(['上臂围']);
      await expect(armCm).toBeVisible();
      await search.fill('合成未标日期上臂');
      await expect(trend.getByText(/1 条日期未知/)).toBeVisible();
      await expect(trend.getByRole('img')).toHaveCount(0);
      await search.fill('合成只有标题');
      await expect(metric).toHaveCount(0);
      await expect(trend.getByText('当前筛选没有围度记录。',{exact:true})).toBeVisible();
      await expect(trend.getByText(/0 条日期未知，1 条指标未知/)).toBeVisible();
      await search.fill('');
      await expect(metric).toHaveValue('thigh');
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);

      await row('表格').click();
      const original=page.getByRole('link',{name:'合成上臂原件',exact:true});
      await expect(original).toHaveAttribute('href','#body-circumference/'+arm.id);
      const readsBefore=detailReads.length;
      await original.click();
      await expect(page).toHaveURL(canonical+'#body-circumference/'+arm.id);
      await expect(title).toHaveValue('合成上臂原件');
      assert.deepEqual(detailReads.slice(readsBefore),[arm.id]);
      await dialog.getByText('身体围度（可留空）',{exact:true}).click();
      await expect(dialog.getByLabel('上臂围',{exact:true})).toHaveValue('28.123456789');
      await page.keyboard.press('Escape');
      await expect(original).toBeFocused();
      await row('趋势').click();
      await expect(metric).toHaveValue('thigh');
      assert.deepEqual(writes,[]);
    }finally{
      items=originalItems;
      await row('刷新').click();
      await page.setViewportSize({width:1365,height:900});
    }
  });
  await weight.click();
  await row('趋势').click();
  await expect(page.getByRole('img',{name:/^体重，kg，1 条有日期的记录/})).toBeVisible();
  await expect(page.getByRole('img',{name:/^体重，lb，1 条有日期的记录/})).toBeVisible();

  await page.setViewportSize({width:390,height:900});
  await body.click();
  await page.getByRole('link',{name:'查看全部原始身体测量',exact:true}).click();
  await expect(page).toHaveURL(canonical+'#body-originals');
  await row('合成没有读数').click();
  await expect(title).toHaveValue('合成没有读数');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  const originalItems=items;
  items=[...items,...Array.from({length:35},(_,i)=>healthRecord(i+20,'合成滚动测量 '+i,'body'))];
  await weight.click();
  await row('刷新').click();
  await expect(page.getByText('37 条',{exact:true})).toBeVisible();
  const viewport=page.locator('[data-slot="data-grid-table-viewport"]');
  await viewport.evaluate(element=>{element.scrollTop=1300;});
  await expect.poll(()=>viewport.evaluate(element=>element.scrollTop)).toBeGreaterThan(1000);
  const scrollRecord=page.getByRole('link',{name:'合成滚动测量 15',exact:true});
  await scrollRecord.click();
  await expect(title).toHaveValue('合成滚动测量 15');
  await page.keyboard.press('Escape');
  await expect(scrollRecord).toBeFocused();
  assert.ok(await viewport.evaluate(element=>element.scrollTop)>1000);
  const rowOffset=()=>scrollRecord.evaluate(element=>element.getBoundingClientRect().top-
   element.closest('[data-slot="data-grid-table-viewport"]')!.getBoundingClientRect().top);
  const beforeSwitch=await rowOffset();
  await fat.click();
  await page.goBack();
  await expect(weight).toBeFocused();
  await expect.poll(async()=>Math.abs((await rowOffset())-beforeSwitch)).toBeLessThan(16);
  assert.ok(await viewport.evaluate(element=>element.scrollTop)>1000);
  t.diagnostic('390 px list restored the same row within 16px after category traversal');
  const farId=items.find(record=>record.draft.title==='合成滚动测量 29')!.id;
  await page.goto(canonical+'#body-weight/'+farId);
  await expect(title).toHaveValue('合成滚动测量 29');
  await page.reload();
  await expect(title).toHaveValue('合成滚动测量 29');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('link',{name:'合成滚动测量 29',exact:true})).toBeFocused();
  items=originalItems;

  await page.goto(canonical+'#body-circumference/'+items[6].id);
  await expect(title).toHaveValue('合成仅小腿围');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(canonical+'#body-circumference');
  await expect(calfOnly).toBeFocused();
  const beforeUnknown=detailReads.length;
  await page.goto(canonical+'#body-weight/'+items[6].id);
  await expect(page.getByText('这条身体测量记录不在当前分区的已读列表。',{exact:true})).toBeVisible();
  assert.equal(detailReads.length,beforeUnknown);

  await page.goto(canonical+'#body-fat');
  await page.reload();
  await expect(complete).toBeVisible();
  revokeAfterHistory=true;
  await complete.click();
  await expect(page.getByRole('alert').filter({hasText:'此模块尚未开放。'})).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(complete).toHaveCount(0);
  await expect(bodyNav).toHaveCount(0);
  const revokedReads=detailReads.length;
  await page.goto(canonical+'#body-fat/'+id);
  await expect(page.getByRole('alert').filter({hasText:'此模块尚未开放。'})).toBeVisible();
  assert.equal(detailReads.length,revokedReads);
  assert.deepEqual(writes,[]);
  healthEnabled=true;
  await page.setViewportSize({width:1365,height:900});
  await page.goto(canonical+'#body');
  await page.reload();
  await expect(body).toHaveAttribute('aria-current','location');
  await expect(weight).toBeVisible();
  await expect(row('合成睡眠')).toHaveCount(0);
  await expect(row('合成健身')).toHaveCount(0);
  await t.test('canonical exercise heatmap restores focus to the selected record on a multi-record day',async()=>{
    await page.goto(origin+'/personal/health#exercise');
    await row('日历').click();
    const date = heatmap.getByRole('button',{name:'2030-11-02，运动次数 2',exact:true});
    await expect(date).toBeVisible();
    await expect(heatmap.getByRole('button')).toHaveCount(1);
    await date.press('Enter');
    const records = page.getByRole('group',{name:'2030-11-02 的运动记录',exact:true});
    const trigger = records.getByRole('button',{name:/^合成健身/});
    await expect(records).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(records.getByRole('button',{name:'收起当日记录',exact:true})).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(trigger).toBeFocused();
    const before = detailReads.length;
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('textbox',{name:'标题',exact:true})).toHaveValue('合成健身');
    await expect(dialog.getByRole('button',{name:'保存',exact:true})).toBeDisabled();
    assert.deepEqual(detailReads.slice(before),[items[1].id]);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await records.getByRole('button',{name:'收起当日记录',exact:true}).press('Enter');
    await expect(date).toBeFocused();
  });
  await t.test('canonical exercise heatmap restores focus to a single-record date after keyboard readback',async()=>{
    await page.goto(origin+'/personal/health#exercise');
    await row('日历').click();
    await page.getByRole('textbox',{name:'搜索健康',exact:true}).fill('合成飞盘实绩');
    const date = heatmap.getByRole('button',{name:'2030-11-02，运动次数 1',exact:true});
    await expect(heatmap.getByRole('button')).toHaveCount(1);
    await expect(date).toBeVisible();
    const before = detailReads.length;
    await date.press('Space');
    await expect(dialog.getByRole('textbox',{name:'标题',exact:true})).toHaveValue('合成飞盘实绩');
    await expect(dialog.getByRole('button',{name:'保存',exact:true})).toBeDisabled();
    assert.deepEqual(detailReads.slice(before),[items[3].id]);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(date).toBeFocused();
  });
  await page.goto(canonical+'#body');
  await page.reload();
  await expect(weight).toBeVisible();
  await sleep.click();
  await expect(page).toHaveURL(origin+'/personal/health#sleep');
  await expect(row('合成睡眠')).toBeVisible();
  await expect(complete).toHaveCount(0);
  await expect(row('合成健身')).toHaveCount(0);
  await page.reload();
  await expect(sleep).toHaveAttribute('aria-current','location');
  await row('趋势').click();
  await expect(page.getByLabel('查看指标')).toHaveValue('sleepMinutes');
  await useSkipLink();
  await expect(sleep).toHaveAttribute('aria-current','location');
  await expect(row('趋势')).toHaveAttribute('aria-pressed','true');
  await expect(main).toBeFocused();
  await expect(page).toHaveURL(origin+'/personal/health#sleep');
  await page.keyboard.press('Tab');
  assert.ok(await main.evaluate(element=>element.contains(document.activeElement)));
  await exercise.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(origin+'/personal/health#exercise');
  await expect(exercise).toHaveAttribute('aria-current','location');
  await expect(page.getByRole('heading',{name:'运动日历',exact:true})).toBeVisible();
  await page.goBack();
  await expect(row('合成睡眠')).toBeVisible();
  await page.goForward();
  await expect(page.getByRole('heading',{name:'运动日历',exact:true})).toBeVisible();
  const exerciseLink=origin+'/personal/health#exercise';
  const gym=filters.getByRole('button',{name:'健身训练',exact:true});
  const frisbee=filters.getByRole('button',{name:'飞盘',exact:true});
  const exerciseStatus=filters.getByLabel('运动状态');
  async function chooseExerciseStatus(value:'planned'|'completed',keyboardOnly=false){
    if(process.platform==='darwin'){
      // Chromium on macOS matches native select options by their displayed text.
      const label=value==='planned'?'计划':'已完成';
      await expect(exerciseStatus.locator('option[value="'+value+'"]')).toHaveText(label);
      // Each selection starts a fresh type-ahead sequence.
      await exerciseStatus.blur();
      await exerciseStatus.focus();
      await expect(exerciseStatus).toBeFocused();
      const keyboard=await context.newCDPSession(page);
      try{await keyboard.send('Input.dispatchKeyEvent',{type:'char',key:label[0],text:label[0]});}
      finally{await keyboard.detach();}
    }else if(keyboardOnly){
      await exerciseStatus.focus();
      await expect(exerciseStatus).toBeFocused();
      await page.keyboard.press('End');
    }else{
      await exerciseStatus.selectOption(value);
    }
    await expect(exerciseStatus).toHaveValue(value);
  }
  items=[...items,healthRecord(7,'合成其他运动','other')];
  writable=true;
  await page.reload();
  for(const width of [390,430,1365]){
    await page.setViewportSize({width,height:844});
    await page.goto(exerciseLink);
    await expect(exercise).toHaveAttribute('aria-current','location');
    await expect(page.getByRole('heading',{name:'运动日历',exact:true})).toBeVisible();
    for(const control of [gym,frisbee,exerciseStatus]){
      const rect=await control.boundingBox();
      assert.ok(rect&&rect.y>=0&&rect.y+rect.height<=844&&rect.x>=0&&rect.x+rect.width<=width,
        'the exercise filter must be fully visible on the first screen at '+width+'px');
    }
    await gym.focus();
    await page.keyboard.press('Enter');
    await expect(gym).toHaveAttribute('aria-pressed','true');
    await expect(row('表格')).toHaveAttribute('aria-pressed','true');
    await expect(row('合成健身')).toBeVisible();
    await expect(row('合成其他运动')).toBeVisible();
    await expect(row('合成飞盘实绩')).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(exerciseLink);
    await expect(page.getByRole('heading',{name:'运动日历',exact:true})).toBeVisible();
    await page.goForward();
    await expect(row('合成健身')).toBeVisible();
    await frisbee.click();
    await expect(row('合成其他运动')).toHaveCount(0);
    await chooseExerciseStatus('planned');
    await expect(row('合成飞盘计划')).toBeVisible();
    await expect(row('合成飞盘实绩')).toHaveCount(0);
    await chooseExerciseStatus('completed');
    const completed=row('合成飞盘实绩');
    await expect(completed).toBeVisible();
    await expect(row('合成飞盘计划')).toHaveCount(0);
    const proof=process.env.LIFEOS_HEALTH_PROOF_DIR;
    if(proof)await page.screenshot({path:join(proof,`exercise-filter-${width}.png`),animations:'disabled'});
    await completed.focus();
    const detailLocation=page.url();
    const listScroll=await page.evaluate(()=>window.scrollY);
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('textbox',{name:'标题',exact:true})).toHaveValue('合成飞盘实绩');
    assert.equal(detailReads.at(-1),items[3].id);
    if(width===390){
      const beforeReload=detailReads.length;
      await page.reload();
      await expect(page).toHaveURL(detailLocation);
      await expect(dialog.getByRole('textbox',{name:'标题',exact:true})).toHaveValue('合成飞盘实绩');
      assert.equal(detailReads.length,beforeReload+1);
      assert.equal(detailReads.at(-1),items[3].id);
      await expect.poll(()=>dialog.evaluate(node=>node.contains(document.activeElement))).toBe(true);
    }
    await page.goBack();
    await expect(page).toHaveURL(detailLocation);
    await expect(dialog).toHaveCount(0);
    await expect(completed).toBeFocused();
    assert.equal(await page.evaluate(()=>window.scrollY),listScroll);
    await expect(frisbee).toHaveAttribute('aria-pressed','true');
    await expect(exerciseStatus).toHaveValue('completed');
    await page.goForward();
    const titleField=dialog.getByRole('textbox',{name:'标题',exact:true});
    await expect(titleField).toHaveValue('合成飞盘实绩');
    assert.equal(detailReads.at(-1),items[3].id);
    await expect(dialog.getByRole('button',{name:'保存',exact:true})).toBeEnabled();
    if(width===390){
      await titleField.fill('未保存的原详情修改');
      page.once('dialog',confirmation=>void confirmation.dismiss());
      await page.goBack();
      await expect(titleField).toHaveValue('未保存的原详情修改');
      await titleField.fill('合成飞盘实绩');
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(exerciseStatus).toHaveValue('completed');

    if(width===390){
      await chooseExerciseStatus('planned');
      const planned=row('合成飞盘计划');
      await planned.click();
      await expect(titleField).toHaveValue('合成飞盘计划');
      await page.reload();
      await expect(titleField).toHaveValue('合成飞盘计划');
      assert.equal(detailReads.at(-1),items[2].id);
      await dialog.getByRole('button',{name:'关闭',exact:true}).click();
      await expect(dialog).toHaveCount(0);
      await expect(planned).toBeFocused();
      await expect(frisbee).toHaveAttribute('aria-pressed','true');
      await expect(exerciseStatus).toHaveValue('planned');
      await expect(completed).toHaveCount(0);
      await page.goForward();
      await expect(titleField).toHaveValue('合成飞盘计划');
      await page.goBack();
      await expect(planned).toBeFocused();
      await expect(exerciseStatus).toHaveValue('planned');
      await chooseExerciseStatus('completed',true);
      await expect(completed).toBeVisible();
      await expect(exerciseStatus).toHaveValue('completed');
    }

    const beforeSleep=page.url();
    await sleep.click();
    await expect(row('合成睡眠')).toBeVisible();
    const sleepLocation=new URL(beforeSleep);
    sleepLocation.hash='sleep';
    await expect(page).toHaveURL(sleepLocation.href);
    await expect(sleep).toHaveAttribute('aria-current','location');
    await page.goBack();
    await expect(page).toHaveURL(beforeSleep);
    await expect(completed).toBeVisible();
    await expect(exerciseStatus).toHaveValue('completed');
    await page.goForward();
    await expect(row('合成睡眠')).toBeVisible();
    await expect(page).toHaveURL(sleepLocation.href);
    await exercise.click();
    await expect(completed).toBeVisible();
    await expect(exerciseStatus).toHaveValue('completed');

    await body.click();
    for(const [category,link] of [['weight',weight],['fat',fat],['circumference',circumference]] as const){
      await link.click();
      const listLocation=new URL(beforeSleep);
      listLocation.hash='body-'+category;
      const sourceLocation=new URL(listLocation);
      sourceLocation.hash+='/'+id;
      await expect(page).toHaveURL(listLocation.href);
      await complete.click();
      await expect(page).toHaveURL(sourceLocation.href);
      await expect(titleField).toHaveValue('合成完整测量');
      assert.equal(detailReads.at(-1),id);
      await page.goBack();
      await expect(page).toHaveURL(listLocation.href);
      await expect(dialog).toHaveCount(0);
      await expect(complete).toBeFocused();
      await page.goForward();
      await expect(page).toHaveURL(sourceLocation.href);
      await expect(titleField).toHaveValue('合成完整测量');
      await page.keyboard.press('Escape');
      await expect(complete).toBeFocused();
    }
    await sleep.click();
    await expect(page).toHaveURL(sleepLocation.href);
    await expect(row('合成睡眠')).toBeVisible();
    await page.goBack();
    await expect(circumference).toHaveAttribute('aria-current','location');
    await expect(complete).toBeVisible();
    await exercise.click();
    await expect(page).toHaveURL(beforeSleep);
    await expect(completed).toBeVisible();
    await expect(frisbee).toHaveAttribute('aria-pressed','true');
    await expect(exerciseStatus).toHaveValue('completed');

    if(width===390){
      await body.click();
      await weight.click();
      revokeAfterHistory=true;
      await complete.click();
      const closed=page.getByRole('alert').filter({hasText:'此模块尚未开放。'});
      await expect(closed).toBeVisible();
      assert.equal(detailReads.at(-1),id);
      await page.goBack();
      await page.goForward();
      await expect(closed).toBeVisible();
      await expect(dialog).toHaveCount(0);
      await expect(complete).toHaveCount(0);
      await expect(completed).toHaveCount(0);
      healthEnabled=true;
      await page.goto(beforeSleep);
      await page.reload();
      await expect(completed).toBeVisible();
    }
    t.diagnostic('exercise history, three body originals, sleep and restored exercise filters at '+width+' px');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    assert.deepEqual(writes,[]);
  }
  await row('合成飞盘实绩').click();
  await expect(dialog.getByRole('textbox',{name:'标题',exact:true})).toHaveValue('合成飞盘实绩');
  const previousRecords=items;
  const missingId=items[3].id;
  const beforeMissing=detailReads.length;
  items=items.filter(item=>item.id!==missingId);
  await page.reload();
  const missing=page.getByRole('status').filter({hasText:'这条运动记录不在当前已读列表。'});
  await expect(missing).toBeVisible();
  await expect(page.getByText('当前筛选下暂无已读记录。',{exact:true})).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(exerciseStatus).toHaveValue('completed');
  await page.goBack();
  await expect(missing).toHaveCount(0);
  await page.goForward();
  await expect(missing).toBeVisible();
  assert.equal(detailReads.length,beforeMissing);
  await page.goBack();
  items=previousRecords;
  await row('刷新').click();
  await expect(row('合成飞盘实绩')).toBeVisible();

  // A fresh valid snapshot in another space may contain the same synthetic ID.
  // The old history entry still must not open a detail there.
  await row('合成飞盘实绩').click();
  await expect(dialog.getByRole('textbox',{name:'标题',exact:true})).toHaveValue('合成飞盘实绩');
  const beforeSpaceChange=detailReads.length;
  verifiedSpace='synthetic-other-health-space';
  await page.reload();
  await expect(row('合成飞盘实绩')).toBeVisible();
  await expect(dialog).toHaveCount(0);
  assert.equal(detailReads.length,beforeSpaceChange);
  verifiedSpace=spaceId;

  items=items.slice(0,-1);
  writable=false;
  await page.goto(exerciseLink);
  await page.reload();
  await row('表格').click();
  await expect(complete).toHaveCount(0);
  await expect(row('合成睡眠')).toHaveCount(0);
  await filters.getByRole('button',{name:'健身训练',exact:true}).click();
  await expect(row('合成健身')).toBeVisible();
  await expect(row('合成飞盘实绩')).toHaveCount(0);
  await chooseExerciseStatus('planned');
  await expect(row('合成健身计划')).toBeVisible();
  await expect(row('合成健身')).toHaveCount(0);
  await chooseExerciseStatus('completed');
  await expect(row('合成健身')).toBeVisible();
  await expect(row('合成健身计划')).toHaveCount(0);
  await filters.getByRole('button',{name:'飞盘',exact:true}).click();
  await expect(filters.getByText(/只显示活动类别为「其他」/)).toBeVisible();
  await chooseExerciseStatus('planned');
  await expect(row('合成飞盘计划')).toBeVisible();
  await expect(row('合成飞盘实绩')).toHaveCount(0);
  await chooseExerciseStatus('completed');
  await expect(row('合成飞盘实绩')).toBeVisible();
  await expect(row('合成飞盘计划')).toHaveCount(0);
  await useSkipLink();
  await expect(exercise).toHaveAttribute('aria-current','location');
  await expect(row('表格')).toHaveAttribute('aria-pressed','true');
  await expect(filters.getByRole('button',{name:'飞盘',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(filters.getByLabel('运动状态')).toHaveValue('completed');
  await expect(main).toBeFocused();
  await expect(page).toHaveURL(url=>url.pathname==='/personal/health'&&url.hash==='#exercise'&&url.searchParams.get('exerciseStatus')==='completed');
  await page.evaluate(()=>{window.location.hash='#personal-main';});
  await expect(page).toHaveURL(url=>url.pathname==='/personal/health'&&url.hash==='#personal-main');
  await expect(exercise).toHaveAttribute('aria-current','location');
  await expect(filters.getByLabel('运动状态')).toHaveValue('completed');
  await page.goBack();
  await expect(page).toHaveURL(url=>url.pathname==='/personal/health'&&url.hash==='#exercise'&&url.searchParams.get('exerciseStatus')==='completed');
  await expect(row('合成飞盘实绩')).toBeVisible();
  await row('合成飞盘实绩').click();
  await expect(dialog.getByRole('button',{name:'保存',exact:true})).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await filters.getByRole('button',{name:'全部运动',exact:true}).click();
  await row('日历').click();
  await expect(page.getByRole('heading',{name:'运动日历',exact:true})).toBeVisible();
  await expect(page.getByText(/空白日期的实际活动未知.*自动同步未接入/)).toBeVisible();
  const plans = page.getByRole('region',{name:'运动计划',exact:true});
  const plan = plans.getByRole('button',{name:'合成健身计划',exact:true});
  const completion = row('合成健身');
  const calendar = page.getByRole('region',{name:'运动日历与记录',exact:true});
  await expect(heatmap.getByRole('button')).toHaveCount(1);
  await expect(plans.getByRole('row',{name:/2031-02-01.*合成健身计划/})).toBeVisible();
  const analysisHeading = calendar.getByRole('heading',{name:'训练日记分析'});
  for (const activity of [calendar.getByRole('heading',{name:'最近已读运动'}),plans,calendar.getByRole('heading',{name:/^运动热力图/})]) {
    assert.ok((await activity.boundingBox())!.y < (await analysisHeading.boundingBox())!.y,
      'personal exercise content must appear before the optional analytics panel');
  }
  for (const width of [1365,390]) {
    await page.setViewportSize({width,height:900});
    await expect(plans.getByRole('button',{name:'合成健身',exact:true})).toHaveCount(0);
    await expect(completion).toHaveCount(1);
    for (const [button,title] of [[plan,'合成健身计划'],[completion,'合成健身']] as const) {
      await button.click();
      await expect(dialog.getByRole('textbox',{name:'标题',exact:true})).toHaveValue(title);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    }
    await expect(nav).toBeVisible();
    await expect(body).toBeVisible();
    await expect(sleep).toBeVisible();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);

    if(proof) {
      await nav.scrollIntoViewIfNeeded();
      await page.screenshot({path:join(proof,`exercise-${width}.png`),animations:'disabled'});
    }
    if(width===1365&&process.env.LIFEOS_HEALTH_PLAN_SCREENSHOT){
      await plans.scrollIntoViewIfNeeded();
      await page.screenshot({path:process.env.LIFEOS_HEALTH_PLAN_SCREENSHOT,animations:'disabled'});
    }
  }
  await page.setViewportSize({width:1365,height:900});
  const search = page.getByRole('textbox',{name:'搜索健康',exact:true});
  await search.fill('合成飞盘实绩');
  await expect(calendar.getByRole('button',{name:'合成飞盘实绩',exact:true})).toBeVisible();
  const filteredDate = heatmap.getByRole('button',{name:'2030-11-02，运动次数 1',exact:true});
  await expect(heatmap.getByRole('button')).toHaveCount(1);
  const beforeFilteredRead = detailReads.length;
  await filteredDate.click();
  await expect(dialog.getByRole('textbox',{name:'标题',exact:true})).toHaveValue('合成飞盘实绩');
  await expect(dialog.getByRole('button',{name:'保存',exact:true})).toBeDisabled();
  assert.deepEqual(detailReads.slice(beforeFilteredRead),[items[3].id]);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(filteredDate).toBeFocused();
  await expect(plans.getByText('当前没有匹配的运动计划。',{exact:true})).toBeVisible();
  await expect(plan).toHaveCount(0);
  await search.focus();
  await expect(search).toBeFocused();
  await search.clear();
  await expect(search).toHaveValue('');
  await expect(plan).toBeVisible();
  await expect(plans.getByText('当前没有匹配的运动计划。',{exact:true})).toHaveCount(0);
  await row('趋势').click();
  await expect(page.getByLabel('查看指标')).toBeVisible();
  await page.getByLabel('查看指标').selectOption('trainingMinutes');
  await expect(page.getByText(/2 条训练计划已排除/)).toBeVisible();
  const completedChart = page.getByRole('img',{name:/^已完成训练时长，min，2 条有日期的记录/});
  await expect(completedChart).toHaveAttribute('data-slot','chart');
  await expect(completedChart.locator('svg')).toBeVisible();
  for (const width of [390,430]) {
    await page.setViewportSize({width,height:844});
    await expect(page.getByRole('button',{name:'切换到桌面版',exact:true})).toBeVisible();
    const chartWidths = () => completedChart.evaluate(host=>({
      chart:host.clientWidth,
      svg:host.querySelector('svg')?.getBoundingClientRect().width,
      region:host.closest('section[aria-label="健康趋势"]')!.clientWidth,
    }));
    const {region} = await chartWidths();
    assert.ok(region>0 && region<=width);
    await expect.poll(chartWidths,{message:'the completed training chart must fit the active mobile trend region'})
      .toEqual({chart:region,svg:region,region});
    t.diagnostic('mobile trend '+width+'px '+JSON.stringify(await chartWidths()));
  }
  await row('表格').click();
  items = [];
  await row('刷新').click();
  await expect(page.getByText('当前分区暂无已读记录。',{exact:true})).toBeVisible();
  await expect(page.getByText(/历史覆盖未知/)).toBeVisible();
  await row('日历').click();
  await expect(plans.getByText('当前没有匹配的运动计划。',{exact:true})).toBeVisible();
  await expect(page.getByText('暂无已读完成记录。',{exact:true})).toBeVisible();
  items = [healthRecord(5,'合成健身计划','strength','planned','2031-02-01')];
  await row('刷新').click();
  await expect(plan).toBeVisible();
  await expect(heatmap).toHaveCount(0);
  await row('表格').click();

  items = [healthRecord(4,'合成飞盘实绩','frisbee')];
  await filters.getByRole('button',{name:'全部运动',exact:true}).click();
  await row('刷新').click();
  await expect(row('合成飞盘实绩')).toBeVisible();
  // A successful snapshot, detail and history can be followed by a same-space feature revocation.
  for(const action of ['open','reload'] as const){
    const detail=row('合成飞盘实绩');
    if(action==='reload'){
      await detail.click();
      await expect(dialog.getByRole('textbox',{name:'标题',exact:true})).toHaveValue('合成飞盘实绩');
    }
    const beforeRevocation=detailReads.length;
    const finalStatus=page.waitForResponse(async response=>{
      if(!response.url().endsWith('/personal/status')||!response.ok())return false;
      const after=await response.json();
      return after.healthEnabled===false&&after.spaceId===spaceId&&after.ownerId==='synthetic-health-owner';
    });
    revokeAfterHistory=true;
    if(action==='reload')await page.reload();
    else await detail.click();
    await finalStatus;
    assert.equal(detailReads.length,beforeRevocation+1);
    assert.equal(detailReads.at(-1),items[0].id);
    await expect(page.getByRole('alert').filter({hasText:'此模块尚未开放。'})).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await expect(detail).toHaveCount(0);
    await expect(filters).toHaveCount(0);
    const afterRevocation=detailReads.length;
    if(action==='reload'){
      await page.goBack();
      await page.goForward();
      await expect(dialog).toHaveCount(0);
      await expect(detail).toHaveCount(0);
    }
    await row('刷新').click();
    await expect(page.getByRole('alert').filter({hasText:'此模块尚未开放。'})).toBeVisible();
    assert.equal(detailReads.length,afterRevocation);
    healthEnabled=true;
    await page.goto(exerciseLink);
    await page.reload();
    await row('表格').click();
    await expect(detail).toBeVisible();
  }
  for(const [testDenied,testTruncated,message] of [[true,false,'合成读取拒绝'],[false,true,'完整记录未读取完成。']] as const){
    denied = testDenied;
    truncated = testTruncated;
    await row('刷新').click();
    await expect(page.getByRole('alert').filter({hasText:message})).toBeVisible();
    await expect(filters).toHaveCount(0);
    await expect(row('合成飞盘实绩')).toHaveCount(0);
  }
  truncated = false;
  foreign = true;
  await row('刷新').click();
  await expect(page.getByRole('alert').filter({hasText:'记录来源无法核对。'})).toBeVisible();
  await expect(nav).toHaveCount(0);
  await expect(row('合成飞盘实绩')).toHaveCount(0);
  healthEnabled = false;
  const before = reads;
  await row('刷新').click();
  await expect(page.getByRole('alert').filter({hasText:'此模块尚未开放。'})).toBeVisible();
  await expect(filters).toHaveCount(0);
  assert.equal(reads,before);
  assert.deepEqual(writes,[]);

  await t.test('save denials conceal health records and keep the original request until explicit recovery',async()=>{
    denied=false;
    foreign=false;
    healthEnabled=true;
    writable=true;
    await page.setViewportSize({width:1365,height:900});
    const pendingKey='lifeos.personal.pending.v1:synthetic-health-owner:synthetic-health-space';
    const pending=()=>page.evaluate(key=>localStorage.getItem(key),pendingKey);
    const scenarios=[
      ['status',200],
      ['write',401],['write',403],['write',400],
      ['readback',401],['readback',403],['readback',400],
    ] as const;
    for(const [where,status] of scenarios){
      const record=healthRecord(6,'合成保存前测量','body');
      let allowRefresh=()=>{};
      const waitForRefresh=where==='status'?new Promise<void>(resolve=>{allowRefresh=resolve;}):undefined;
      const attempt:NonNullable<typeof savingCase>={where,status,authorized:false,record,requests:[],waitForRefresh};
      savingCase=attempt;
      items=[record];
      try{
        await page.goto(origin+'/personal/health#body-weight');
        await page.reload();
        await page.getByRole('link',{name:record.draft.title,exact:true}).click();
        const dialog=page.getByRole('dialog');
        await dialog.getByRole('textbox',{name:'标题',exact:true}).fill('合成更新后测量');
        const closingStatus=where==='status'?page.waitForResponse(response=>
          new URL(response.url()).pathname==='/api/platform/personal/status'):null;
        await dialog.getByRole('button',{name:'保存',exact:true}).click();
        if(closingStatus){
          const response=await closingStatus;
          assert.equal(response.status(),200);
          assert.deepEqual(await response.json(),{scope:'personal-manual-candidate',
            ownerId:'synthetic-health-owner',spaceId,storageVerified:true,writable:true,
            allowedTypes:['todo','journal'],healthEnabled:false});
        }
        await expect(dialog,`${where} ${status} should close the health detail`).toHaveCount(0);
        await expect(page.getByRole('navigation',{name:'健康分区'}),
          `${where} ${status} should conceal the health workbench before another refresh`).toHaveCount(0);
        await expect(page.locator(`[data-health-record="${record.id}"]`)).toHaveCount(0);
        await expect(page.locator('[data-record-notice]')).toHaveCount(0);
        await expect(page.getByRole('button',{name:'新增身体测量',exact:true})).toBeDisabled();
        const retained=await pending();
        assert.ok(retained);
        assert.equal(JSON.parse(retained).key,attempt.requests[0]?.key);
        assert.equal(attempt.requests.length,1);
        assert.equal(items[0].revision,where==='write'?1:2);

        attempt.authorized=true;
        allowRefresh();
        await page.getByRole('button',{name:'刷新',exact:true}).click();
        const recover=page.getByRole('button',{name:/继续上次保存/});
        await expect(recover).toBeEnabled();
        await expect(dialog).toHaveCount(0);
        assert.equal(await pending(),retained);
        assert.equal(attempt.requests.length,1);
        await recover.click();
        await expect(page.locator('[data-record-notice]')).toHaveText(/已保存/);
        assert.deepEqual(attempt.requests,[attempt.requests[0],attempt.requests[0]]);
        assert.equal(items[0].revision,2);
        assert.equal(await pending(),null);
        t.diagnostic(`health save ${where} ${status} concealed records and recovered the original request`);
      }finally{allowRefresh();}
    }
    savingCase=undefined;
  });

  for(const width of [1365,390]) await t.test(`training date totals use the selected date at ${width}px`,async()=>{
    const analyticsContext=await context.browser()!.newContext({viewport:{width,height:900},hasTouch:width===390});
    const analysisPage=await analyticsContext.newPage();
    analysisPage.setDefaultTimeout(10000);
    await analyticsContext.addCookies([{name:'health-fixture',value:'owner',url:origin}]);
    await analysisPage.route('**/api/platform/**',fixtureRoute);
    const initialWrites=writes.length;
    const priorHealthEnabled=healthEnabled;
    healthEnabled=true;
    try{
      await analysisPage.goto(origin+'/personal/health#exercise');
      const analytics=analysisPage.getByRole('region',{name:'训练日记分析',exact:true});
      await expect(analytics).toBeVisible();
      const day=(date:string,status:string,sets:unknown[]=[])=>({date:'2026-11-'+date,status,sets});
      const set=(exercise:string,muscle:string,reps:number,amount:number,unit:string)=>({exercise,muscle,reps,load:{amount,unit}});
      await analytics.getByLabel('选择训记分析文件').setInputFiles({
        name:'synthetic-training-days.json',mimeType:'application/json',
        buffer:Buffer.from(JSON.stringify({schemaVersion:1,source:'xunji',days:[
          day('02','complete',[set('合成卧推','chest',10,20,'kg'),set('合成划船','back',5,10,'kg')]),
          day('04','complete'),
          day('06','unavailable'),
          day('07','partial',[set('合成划船','back',5,40,'lb'),{exercise:'合成未归类',muscle:null,reps:8,load:null}]),
        ]})),
      });
      const period=analytics.getByRole('region',{name:'所选周期概览',exact:true});
      const detail=analytics.getByRole('region',{name:'日期明细',exact:true});
      const date=detail.getByRole('combobox',{name:/^查看日期/});
      const figures=detail.locator('dl');
      const values=figures.locator('dd');
      await expect(period.getByText('250 kg',{exact:true})).toBeVisible();
      await expect(period.getByText('200 lb',{exact:true})).toBeVisible();
      await date.selectOption('2026-11-02');
      await expect(values).toHaveText(['2 组','2 / 10','250 kg','未知'],{timeout:3000});
      await expect(detail.getByText('2026-11-02 · 来源完整。',{exact:true})).toBeVisible();
      await analytics.getByRole('combobox',{name:/^统计范围/}).selectOption('chest');
      await expect(values).toHaveText(['1 组','2 / 10','200 kg','未知']);
      await expect(detail.getByText('合成划船',{exact:true})).toHaveCount(0);
      await analytics.getByRole('combobox',{name:/^统计范围/}).selectOption('all');
      await date.selectOption('2026-11-07');
      await expect(values).toHaveText(['2 组','至少 1 / 10','未知','200 lb']);
      await expect(detail.getByText('2026-11-07 · 来源部分可读。',{exact:true})).toBeVisible();
      await expect(detail.getByText(/1 组未纳入外负荷容量/)).toBeVisible();
      await date.selectOption('2026-11-04');
      await expect(values).toHaveText(['0 组','0 / 10','未知','未知']);
      await expect(detail.getByText(/当日没有符合当前范围的已读完成组/)).toBeVisible();
      await date.selectOption('2026-11-06');
      await expect(values).toHaveText(['未知','未知 / 10','未知','未知']);
      await expect(detail.getByText('2026-11-06 · 来源未知。',{exact:true})).toBeVisible();
      await expect(period.getByText('250 kg',{exact:true})).toBeVisible();
      await expect(period.getByText('200 lb',{exact:true})).toBeVisible();
      await analytics.getByRole('button',{name:'月',exact:true}).click();
      await expect(period.getByText('250 kg',{exact:true})).toBeVisible();
      await expect(period.getByText('200 lb',{exact:true})).toBeVisible();
      await date.selectOption('2026-11-07');
      await expect(values).toHaveText(['2 组','至少 1 / 10','未知','200 lb']);
      await analytics.getByRole('button',{name:'日',exact:true}).click();
      await analytics.getByRole('combobox',{name:/^所选周期/}).selectOption('2026-11-05');
      await expect(values).toHaveText(['未知','未知 / 10','未知','未知']);
      await expect(detail.getByText('2026-11-05 · 来源未知。',{exact:true})).toBeVisible();
      assert.equal(await figures.evaluate(element=>element.scrollWidth<=element.clientWidth+1),true);
      assert.equal(writes.length,initialWrites);

      healthEnabled=false;
      await analysisPage.getByRole('button',{name:'刷新',exact:true}).click();
      await expect(analytics).toHaveCount(0);
      healthEnabled=true;
      await analysisPage.reload();
      await expect(analytics).toBeVisible();
      await expect(analytics.getByRole('region',{name:'日期明细',exact:true})).toHaveCount(0);
      assert.equal(writes.length,initialWrites);
    }finally{
      healthEnabled=priorHealthEnabled;
      await analyticsContext.close();
    }
  });
});
