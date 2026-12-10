import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {cp,mkdir,mkdtemp,readFile,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {test,type TestContext} from 'node:test';
import {chromium,expect,type Browser,type BrowserServer,type Page} from '@playwright/test';
import {createPersonalPlatformHandler} from '../src/personal-candidate/runtime-http.ts';
import {PersonalService} from '../src/personal-candidate/service.ts';
import {freezePersonalCalendarCommand} from '../src/calendar-candidate/personal-client.ts';
import type {PersonalConfig} from '../src/personal-candidate/config.ts';
import {MemoryPort} from './helpers/platform.ts';
import {cleanupAuthThemeFixture,trackAuthThemeProcess,type FixtureProcess} from './helpers/auth-theme-fixture-lifecycle.ts';

test('OPT-IN owner schedule keeps actual records across readable month, week and day views', {
  skip:process.env.RUN_PERSONAL_CALENDAR_LAYOUT_BROWSER!=='1'&&'Requires an isolated loopback Next and Chromium fixture',
  timeout:150_000,
},async t=>{
  const source=resolve(import.meta.dirname,'..'),root=await mkdtemp(join(tmpdir(),'lifeos-auth-theme-calendar-layout-'));
  let browser:Browser|undefined,browserServer:BrowserServer|undefined,browserProcess:FixtureProcess|undefined,server:FixtureProcess|undefined;
  t.after(()=>cleanupAuthThemeFixture({root,browser,browserServer,browserProcess,server}));
  const path=join(root,'app/personal/schedule');
  await mkdir(path,{recursive:true});
  await Promise.all([
    cp(join(source,'src'),join(root,'src'),{recursive:true}),
    ...['layout.tsx','globals.css','theme.css','personal/layout.tsx','personal/schedule/page.tsx'].map(file=>cp(join(source,'app',file),join(root,'app',file))),
    cp(join(source,'postcss.config.mjs'),join(root,'postcss.config.mjs')),
    symlink(join(source,'node_modules'),join(root,'node_modules')),
    symlink(join(source,'components'),join(root,'components')),
  ]);
  await writeFile(join(root,'src/platform/runtime.ts'), `
    export const readPlatformLoginCapability=async()=>({mode:'personal',enabled:true,sessionDuration:true,ownerAlias:'owner'});
    export const readPlatformPagePrincipal=async()=>({userId:'synthetic-calendar-owner'});
  `);
  const child=spawn(process.execPath,[join(source,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','0'],
    {cwd:root,detached:true,env:{PATH:process.env.PATH,NODE_ENV:'development',TZ:'PST8PDT',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe']});
  server=trackAuthThemeProcess(child,true);
  const origin=await new Promise<string>((accept,reject)=>{
    let log='';
    const timer=setTimeout(()=>reject(Error('calendar fixture startup: '+log)),30_000);
    const collect=(chunk:Buffer)=>{
      log=(log+String(chunk)).slice(-3000);
      const address=log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if(address){clearTimeout(timer);accept(address);}
    };
    child.stdout.on('data',collect);child.stderr.on('data',collect);
    child.once('exit',()=>{clearTimeout(timer);reject(Error('calendar fixture exited: '+log));});
  });
  browserServer=await chromium.launchServer({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH});
  browserProcess=trackAuthThemeProcess(browserServer.process());
  const connectedBrowser=await chromium.connect(browserServer.wsEndpoint());
  browser=connectedBrowser;

  const config:PersonalConfig={ownerId:'synthetic-calendar-owner',ownerEmail:'synthetic@example.test',spaceId:'synthetic-calendar-space',
    databaseName:'lifeos_platform_test_local',baseURL:origin,approval:'personal-manual-v1',allowedTypes:['calendar'],calendarEnabled:true};
  const repository=new MemoryPort();
  repository.readCurrentSnapshot=async owner=>structuredClone([...repository.rows.values()].filter(entry=>entry.ownerId===owner));
  const service=new PersonalService(repository,config);
  const seed=async(title:string,schedule:unknown,key:string)=>{
    const {entry}=await service.mutate(config.ownerId,'calendar',null,{
    spaceId:config.spaceId,confirmed:true,fields:{title,text:'',occurredOn:null,personal:{type:'calendar',schemaVersion:1,
      calendarKind:'event',schedule,links:{project:null,domain:null,people:[]}}},
    },key);
    return {id:entry.id,title};
  };
  const allDay=await seed('合成全天日程',{kind:'all-day',startDate:'2030-10-31',endDate:'2030-11-02'},'calendar-layout-all-day');
  const timed=await seed('合成跨夜长标题日程，用于核对手机明细行能完整显示标题',{kind:'timed',startAt:'2030-11-01T23:30:00+08:00',
    endAt:'2030-11-02T01:05:00+08:00',timeZone:'Asia/Shanghai'},'calendar-layout-timed');
  const initial=structuredClone([...repository.rows.values()]);
  type Access='unavailable'|'anonymous'|'denied'|'closed'|'ready';
  function makeHandler(access:Access,writable=false){
    return createPersonalPlatformHandler({repository,config:{...config,calendarEnabled:access==='closed'?undefined:true},storageVerified:true,
      sessions:{read:async()=>{
        if(access==='unavailable')throw Error('Synthetic session store unavailable');
        if(access==='anonymous')return null;
        return {userId:access==='denied'?'synthetic-other-owner':config.ownerId,email:config.ownerEmail};
      }},assertWritable:async()=>{if(!writable)throw Error('Read-only fixture');}});
  }
  const handlers={
    unavailable:makeHandler('unavailable'),anonymous:makeHandler('anonymous'),denied:makeHandler('denied'),
    closed:makeHandler('closed'),ready:makeHandler('ready'),
  };
  const shell=await fetch(origin+'/personal/schedule');
  assert.equal(shell.status,200);
  await shell.text();
  await t.test('calendar keyboard focus',async keyboardTest=>{
    async function openMonth(caseTest:TestContext,width=1365){
      const page=await connectedBrowser.newPage({viewport:{width,height:720},timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});
      caseTest.after(()=>page.close());
      const ready=makeHandler('ready');
      const requests:{method:string;url:URL}[]=[];
      await page.route('**/*',async route=>{
        const request=route.request(),url=new URL(request.url());
        if(url.origin!==origin)return route.abort();
        if(!url.pathname.startsWith('/api/'))return route.continue();
        requests.push({method:request.method(),url});
        if(request.method()!=='GET')return route.abort();
        if(url.pathname==='/api/platform/auth/get-session')return route.fulfill({json:{
          session:{mfaVerified:true,sessionDurationMode:'fixed',sessionDurationSeconds:1800,expiresAt:new Date(Date.now()+180_000).toISOString()},
        }});
        const response=await ready(new Request(request.url(),{headers:{host:url.host}}));
        return route.fulfill({status:response.status,body:await response.text(),headers:Object.fromEntries(response.headers)});
      });
      caseTest.after(()=>assert.ok(requests.every(({method})=>method==='GET')));
      await page.goto(origin+'/personal/schedule',{waitUntil:'domcontentloaded'});
      await page.getByLabel('月历月份').fill('2030-11');
      const month=(date:string)=>page.getByRole('table',{name:date.slice(0,7)+' 月历',exact:true});
      const dateButton=(date:string)=>month(date).getByRole('button',{name:`查看 ${date} 的日程`,exact:true});
      const agenda=page.getByRole('region',{name:'所选日期日程'});
      await expect(month('2030-11')).toBeVisible();
      return {page,month,dateButton,agenda,requests};
    }
    await keyboardTest.test('arrows move by a day or week without scrolling into the agenda',async caseTest=>{
      const {page,dateButton,agenda,requests}=await openMonth(caseTest);
      const reads=()=>requests.filter(({url})=>url.pathname==='/api/platform/personal/calendar'&&url.searchParams.has('from')).length;
      const before=reads();
      await dateButton('2030-11-12').focus();
      for(const [key,date] of [
        ['ArrowRight','2030-11-13'],['ArrowDown','2030-11-20'],
        ['ArrowLeft','2030-11-19'],['ArrowUp','2030-11-12'],
      ]){
        await page.keyboard.press(key);
        await expect(dateButton(date)).toBeFocused();
        await expect(dateButton(date)).toBeInViewport();
        await expect(dateButton(date)).toHaveAttribute('aria-pressed','true');
      }
      assert.equal(reads(),before);
      await page.keyboard.press('Enter');
      await expect(agenda.getByRole('heading',{name:'2030-11-12',exact:true})).toBeFocused();
    });
    await keyboardTest.test('arrows keep date focus when crossing the month in either direction',async caseTest=>{
      const {page,dateButton,requests}=await openMonth(caseTest);
      await dateButton('2030-11-01').focus();
      for(const [key,date,from,to] of [
        ['ArrowLeft','2030-10-31','2030-10-01','2030-11-01'],
        ['ArrowRight','2030-11-01','2030-11-01','2030-12-01'],
      ]){
        const before=requests.length;
        await page.keyboard.press(key);
        await expect(dateButton(date)).toBeFocused();
        await expect(dateButton(date)).toBeInViewport();
        await expect(dateButton(date)).toHaveAttribute('aria-pressed','true');
        assert.ok(requests.slice(before).some(({url})=>url.searchParams.get('from')===from&&url.searchParams.get('to')===to));
      }
      const nextMonth=page.getByRole('button',{name:'下月',exact:true});
      await nextMonth.press('Enter');
      await expect(dateButton('2030-12-01')).toHaveAttribute('aria-pressed','true');
      await expect(nextMonth).toBeFocused();
    });
    for(const [width,trigger,closeButton] of [[1365,'grid',false],[390,'agenda',true]] as const){
      await keyboardTest.test(`closing returns focus to the ${trigger} event at ${width}px`,async caseTest=>{
        const {page,month,dateButton,agenda}=await openMonth(caseTest,width);
        if(trigger==='agenda')await dateButton('2030-11-01').press('Enter');
        const event=(trigger==='grid'?month('2030-11'):agenda).getByRole('button',{name:allDay.title,exact:true});
        await event.focus();
        const before=(await event.boundingBox())!.y;
        await page.keyboard.press('Enter');
        const dialog=page.getByRole('dialog',{name:'编辑日程',exact:true});
        await expect(dialog).toBeVisible();
        if(closeButton)await dialog.getByRole('button',{name:'关闭',exact:true}).click();
        else await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        await expect(event).toBeFocused();
        await expect(event).toBeInViewport();
        assert.ok(Math.abs((await event.boundingBox())!.y-before)<=2,'closing preserves the event scroll position');
      });
    }
  });
  await t.test('single calendar export', async exportTest=>{
    const fractional=await seed('合成毫秒日程',{kind:'timed',startAt:'2030-11-01T07:00:00.250Z',
      endAt:'2030-11-01T08:00:00Z',timeZone:'UTC'},'calendar-export-millisecond');
    try{
      for(const width of [1365,390])await exportTest.test(`viewport ${width}`,async viewportTest=>{
        const page=await connectedBrowser.newPage({viewport:{width,height:900},hasTouch:width===390,timezoneId:'Asia/Shanghai'});
        viewportTest.after(()=>page.close());
        let access:Access='ready',writes=0,downloads=0,shifted=false,otherSpace=false;
        let afterDetail:'deny'|'change-space'|'hold-status'|undefined;
        let pauseStatus:{started:ReturnType<typeof Promise.withResolvers<void>>;release:ReturnType<typeof Promise.withResolvers<void>>}|undefined;
        let holdFinalStatus=false;
        let pauseDetail:{started:ReturnType<typeof Promise.withResolvers<void>>;release:ReturnType<typeof Promise.withResolvers<void>>}|undefined;
        const ready=makeHandler('ready',true),calendar='/api/platform/personal/calendar';
        const requests:string[]=[];
        page.on('download',()=>{downloads++;});
        await page.route('**/api/platform/**',async route=>{
          const request=route.request(),url=new URL(request.url()),method=request.method();
          assert.equal(url.origin,origin);
          if(method!=='GET'){writes++;return route.abort();}
          if(url.pathname==='/api/platform/auth/get-session')return route.fulfill({json:{session:{
            mfaVerified:true,sessionDurationMode:'fixed',sessionDurationSeconds:1800,expiresAt:new Date(Date.now()+180_000).toISOString(),
          }}});
          requests.push(url.pathname);
          if(holdFinalStatus&&pauseStatus&&url.pathname===calendar+'/status'){
            holdFinalStatus=false;
            pauseStatus.started.resolve();
            await pauseStatus.release.promise;
          }
          if(pauseDetail&&url.pathname===calendar+'/'+allDay.id){
            const paused=pauseDetail;pauseDetail=undefined;paused.started.resolve();await paused.release.promise;
          }
          const result=await(access==='ready'||url.pathname==='/api/platform/status'?ready:handlers[access])(new Request(request.url(),{headers:{host:url.host}}));
          if(otherSpace&&url.pathname===calendar+'/status'){
            otherSpace=false;
            return route.fulfill({json:{...await result.json(),spaceId:'different-synthetic-space'}});
          }
          if(afterDetail&&url.pathname===calendar+'/'+allDay.id&&result.ok){
            if(afterDetail==='deny')access='denied';
            else if(afterDetail==='change-space')otherSpace=true;
            else holdFinalStatus=true;
            afterDetail=undefined;
          }
          if(shifted&&url.pathname===calendar+'/'+allDay.id&&result.ok){
            const value=await result.json();
            value.entry.revision++;
            value.entry.fields.personal.schedule.endDate='2030-11-03';
            return route.fulfill({json:value});
          }
          return route.fulfill({status:result.status,body:await result.text(),headers:Object.fromEntries(result.headers)});
        });
        await page.goto(origin+'/personal/schedule',{waitUntil:'domcontentloaded',timeout:80_000});
        await page.getByLabel('月历月份').fill('2030-11');
        await page.getByRole('button',{name:'表格',exact:true}).click();
        const show=async (title:string)=>{
          await page.getByRole('button',{name:'查看日程：'+title,exact:true}).click();
          const dialog=page.getByRole('dialog',{name:'编辑日程',exact:true});
          await expect(dialog).toBeVisible();
          await expect(dialog.getByRole('textbox',{name:'名称',exact:true})).toHaveValue(title);
          return dialog;
        };
        const downloadButton=()=>page.getByRole('button',{name:'下载日历文件（.ics）',exact:true});
        const promisedFile=async ()=>{
          const received=page.waitForEvent('download');
          await downloadButton().click();
          const download=await received;
          assert.equal(download.suggestedFilename(),'lifeos-event.ics');
          const file=join(root,`single-event-${width}-${downloads}.ics`);
          await download.saveAs(file);
          return readFile(file,'utf8');
        };

        const allDayDialog=await show(allDay.title);
        await expect(downloadButton()).toBeEnabled({timeout:4_000});
        const before=requests.length;
        const allDayFile=await promisedFile();
        assert.ok(requests.slice(before).includes(calendar+'/'+allDay.id));
        assert.match(allDayFile,/DTSTART;VALUE=DATE:20301031\r\nDTEND;VALUE=DATE:20301102\r\n/);
        assert.match(allDayFile,/SUMMARY:合成全天日程\r\n/);
        assert.equal((allDayFile.match(/BEGIN:VEVENT/g)??[]).length,1);
        assert.doesNotMatch(allDayFile,/DESCRIPTION|RELATED-TO|ATTENDEE|ORGANIZER|synthetic-calendar-owner|synthetic-calendar-space/);
        assert.ok(!allDayFile.includes(allDay.id));
        await expect(allDayDialog.getByText('已导出该日程。',{exact:true})).toBeVisible();
        await allDayDialog.getByRole('textbox',{name:'名称',exact:true}).fill('未保存的日程标题');
        await expect(downloadButton()).toBeDisabled();
        await allDayDialog.getByRole('textbox',{name:'名称',exact:true}).fill(allDay.title);

        shifted=true;
        await downloadButton().click();
        await expect(allDayDialog.getByText('日程已变化，请重新打开后导出。',{exact:true})).toBeVisible();
        shifted=false;
        assert.equal(downloads,1);

        const oldStored=structuredClone(repository.rows.get(allDay.id)!);
        const historyCount=repository.historyRows.length,eventCount=repository.events.length;
        const rescheduleKey='calendar-export-racing-reschedule-'+width;
        const held={started:Promise.withResolvers<void>(),release:Promise.withResolvers<void>()};
        try{
          pauseStatus=held;afterDetail='hold-status';
          await downloadButton().click();
          await held.started.promise;
          const outdated=allDayDialog.getByText('日程已变化，请重新打开后导出。',{exact:true});
          await expect(outdated).toHaveCount(0);
          const moved=await service.mutate(config.ownerId,'calendar',allDay.id,{
            spaceId:config.spaceId,confirmed:true,expectedRevision:oldStored.revision,
            fields:{title:allDay.title,text:'',occurredOn:null,personal:{type:'calendar',schemaVersion:1,calendarKind:'event',
              schedule:{kind:'all-day',startDate:'2030-10-31',endDate:'2030-11-03'},links:{project:null,domain:null,people:[]}}},
          },rescheduleKey);
          assert.equal(moved.entry.revision,oldStored.revision+1);
          const outcome=Promise.race([
            page.waitForEvent('download').then(()=>'downloaded the previous revision'),
            outdated.waitFor({state:'visible'}).then(()=>'blocked the previous revision'),
          ]);
          held.release.resolve();
          assert.equal(await outcome,'blocked the previous revision');
        }finally{
          held.release.resolve();pauseStatus=undefined;
          repository.rows.set(allDay.id,oldStored);
          repository.historyRows.length=historyCount;
          repository.events.length=eventCount;
          repository.receipts.delete(JSON.stringify([config.ownerId,rescheduleKey]));
        }
        assert.equal(downloads,1);

        const interrupted={started:Promise.withResolvers<void>(),release:Promise.withResolvers<void>()};
        try{
          pauseDetail=interrupted;
          await downloadButton().click();
          await interrupted.started.promise;
          await allDayDialog.getByRole('button',{name:'关闭',exact:true}).click();
          await show(timed.title);
        }finally{interrupted.release.resolve();}
        assert.equal(downloads,1);
        const timedFile=await promisedFile();
        assert.match(timedFile,/DTSTART:20301101T153000Z\r\nDTEND:20301101T170500Z\r\n/);
        assert.ok(!timedFile.includes(allDay.title));
        assert.equal(downloads,2);

        await page.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click();
        const fractionalDialog=await show(fractional.title);
        await downloadButton().click();
        await expect(fractionalDialog.getByText('该日程含毫秒，无法无损导出。',{exact:true})).toBeVisible();
        assert.equal(downloads,2);

        await fractionalDialog.getByRole('button',{name:'关闭',exact:true}).click();
        const accessDialog=await show(allDay.title);
        afterDetail='deny';
        const deniedStatus=page.waitForResponse(response=>response.url()===origin+calendar+'/status'&&response.status()===403);
        await downloadButton().click();
        await deniedStatus;
        await expect(accessDialog.getByText('无法核对当前日程，未导出。',{exact:true})).toBeVisible();
        access='ready';
        afterDetail='change-space';
        const wrongSpace=page.waitForResponse(async response=>response.url()===origin+calendar+'/status'&&response.ok()&&
          (await response.json()).spaceId==='different-synthetic-space');
        await downloadButton().click();
        await wrongSpace;
        await expect(accessDialog.getByText('无法核对当前日程，未导出。',{exact:true})).toBeVisible();
        assert.equal(downloads,2);
        const fields={title:allDay.title,text:'',occurredOn:null,personal:{
          type:'calendar',schemaVersion:1,calendarKind:'event',schedule:{kind:'all-day',startDate:'2030-10-31',endDate:'2030-11-02'},
          links:{project:null,domain:null,people:[]},
        }};
        const binding={ownerId:config.ownerId,spaceId:config.spaceId};
        const key='lifeos.personal.calendar.pending.v1:'+JSON.stringify(binding);
        const pending=freezePersonalCalendarCommand(binding,fields,null,'calendar-export-unknown-write');
        await page.evaluate(({key,pending})=>sessionStorage.setItem(key,JSON.stringify(pending)),{key,pending});
        await page.reload({waitUntil:'domcontentloaded'});
        await expect(page.getByRole('dialog',{name:'待确认日程',exact:true})).toBeVisible();
        await expect(downloadButton()).toHaveCount(0);
        assert.equal(downloads,2);
        assert.equal(writes,0);
      });
    }finally{
      repository.rows.delete(fractional.id);
      repository.historyRows=repository.historyRows.filter(row=>row.id!==fractional.id);
    }
  });
  for(const [width,theme] of [[1365,'light'],[390,'dark']] as const)await t.test(`viewport ${width}`,async viewportTest=>{
    const page:Page=await connectedBrowser.newPage({viewport:{width,height:900},hasTouch:width===390,colorScheme:theme,timezoneId:width===390?'PST8PDT':'Asia/Shanghai'});
    viewportTest.after(()=>page.close());
    if(width===390)await page.addInitScript(()=>{
      const resolved=Intl.DateTimeFormat.prototype.resolvedOptions;
      Intl.DateTimeFormat.prototype.resolvedOptions=function(){return {...resolved.call(this),timeZone:'PST8PDT'};};
    });
    let failDetailOnce=true,access:Access='unavailable';
    const initialStatusGate=Promise.withResolvers<void>();
    const requests:{method:string;url:URL}[]=[],errors:string[]=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url());
      if(url.origin!==origin)return route.abort();
      if(!url.pathname.startsWith('/api/'))return route.continue();
      requests.push({method:request.method(),url});
      if(request.method()!=='GET')return route.abort();
      if(url.pathname==='/api/platform/auth/get-session')return route.fulfill({json:{
        session:{mfaVerified:true,sessionDurationMode:'fixed',sessionDurationSeconds:1800,expiresAt:new Date(Date.now()+180_000).toISOString()},
      }});
      if(url.pathname==='/api/platform/status'){
        const response=await handlers.ready(new Request(request.url(),{headers:{host:url.host}}));
        return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
      }
      if(failDetailOnce&&url.pathname==='/api/platform/personal/calendar/'+timed.id){
        failDetailOnce=false;
        return route.fulfill({status:503,json:{error:{message:'合成单项读取暂不可用'}}});
      }
      if(access==='unavailable'&&pathIsCalendarStatus(url))await initialStatusGate.promise;
      const result=await handlers[access](new Request(request.url(),{headers:{host:url.host}}));
      return route.fulfill({status:result.status,headers:Object.fromEntries(result.headers),body:await result.text()});
    });
    function pathIsCalendarStatus(url:URL){return url.pathname==='/api/platform/personal/calendar/status';}
    const reread=page.getByRole('button',{name:'重新读取',exact:true});
    const calendarTable=page.getByRole('table',{name:/月历$/});
    const closedHeading=page.getByRole('heading',{name:'个人日程尚未开放',exact:true});
    const newRecord=page.getByRole('button',{name:'新建日程',exact:true});
    const firstStatus=page.waitForResponse(response=>pathIsCalendarStatus(new URL(response.url())));
    try{
      await page.goto(origin+'/personal/schedule',{waitUntil:'domcontentloaded',timeout:80_000});
      await expect(page.getByRole('status').filter({hasText:'正在核对日程模块…'})).toBeVisible();
      await expect(newRecord).toBeDisabled();
    }finally{initialStatusGate.resolve();}
    const temporary=await firstStatus;
    assert.equal(temporary.status(),503);
    assert.equal((await temporary.json()).error.code,'AUTH_UNAVAILABLE');
    await expect(page.getByRole('heading',{name:'暂时无法核对日程模块',exact:true})).toBeVisible();
    await expect(page.getByRole('alert').filter({hasText:'身份服务暂不可用。'})).toBeVisible();
    await expect(closedHeading).toHaveCount(0);
    await expect(calendarTable).toHaveCount(0);
    async function retryCalendar(next:Access,expectedStatus:number){
      access=next;
      const pendingStatus=page.waitForResponse(response=>pathIsCalendarStatus(new URL(response.url())));
      await reread.click();
      const response=await pendingStatus;
      assert.equal(response.status(),expectedStatus);
      return response.json();
    }
    const anonymous=await retryCalendar('anonymous',401);
    assert.equal(anonymous.error.code,'LOGIN_REQUIRED');
    await expect(page.getByRole('heading',{name:'请登录后查看日程',exact:true})).toBeVisible();
    await expect(closedHeading).toHaveCount(0);
    const denied=await retryCalendar('denied',403);
    assert.equal(denied.error.code,'ACCOUNT_NOT_ALLOWED');
    await expect(page.getByRole('heading',{name:'当前账号无法查看日程',exact:true})).toBeVisible();
    await expect(closedHeading).toHaveCount(0);
    await expect(calendarTable).toHaveCount(0);
    await expect(newRecord).toBeDisabled();
    assert.equal((await retryCalendar('closed',200)).configured,false);
    await expect(closedHeading).toBeVisible();
    await expect(calendarTable).toHaveCount(0);
    assert.equal(requests.filter(({url})=>url.pathname==='/api/platform/personal/calendar').length,0);
    assert.equal((await retryCalendar('ready',200)).configured,true);
    await expect(calendarTable).toBeVisible();
    const timeZone=page.getByLabel('查看时区',{exact:true});
    await expect(timeZone).toHaveValue(width===390?'UTC':'Asia/Shanghai');
    if(width===390)await timeZone.fill('Asia/Shanghai');
    const views=page.getByRole('group',{name:'日程视图'});
    await expect(views.getByRole('button',{name:'月历',exact:true})).toHaveAttribute('aria-pressed','true');
    await page.getByLabel('月历月份').fill('2030-11');
    const month=page.getByRole('table',{name:'2030-11 月历',exact:true});
    await expect(month).toBeVisible();
    await expect(month.getByRole('button',{name:'查看 2030-11-01 的日程',exact:true})).toContainText('2 条');
    assert.equal((await retryCalendar('unavailable',503)).error.code,'AUTH_UNAVAILABLE');
    await expect(page.getByRole('heading',{name:'暂时无法核对日程模块',exact:true})).toBeVisible();
    await expect(month).toHaveCount(0);
    await expect(page.getByText('Apple 日历预演',{exact:true})).toHaveCount(0);
    assert.equal((await retryCalendar('ready',200)).configured,true);
    await expect(month).toBeVisible();
    await expect(month.getByRole('button',{name:'查看 2030-10-31 的日程',exact:true})).toHaveCount(0);
    const agenda=page.getByRole('region',{name:'所选日期日程'});
    const monthDates=page.getByRole('region',{name:'本月有日程的日期'});
    const listedDays=monthDates.getByRole('list').getByRole('button');
    await expect(listedDays.locator('time')).toHaveText(['11月1日','11月2日']);
    await expect(listedDays.nth(0)).toContainText('2 条');
    await expect(listedDays.nth(1)).toContainText('1 条');
    const snapshotReads=()=>requests.filter(({url})=>url.pathname==='/api/platform/personal/calendar'&&url.searchParams.has('from')).length;
    const beforeDayChanges=snapshotReads();
    assert.ok(beforeDayChanges>0);
    await listedDays.nth(1).press('Enter');
    await expect(agenda.getByRole('heading',{name:'2030-11-02'})).toBeFocused();
    await expect(listedDays.nth(1)).toHaveAttribute('aria-pressed','true');
    await expect(agenda).toContainText('至 01:05');
    await expect(agenda.getByRole('button',{name:allDay.title,exact:true})).toHaveCount(0);
    await expect(month.getByRole('button',{name:'查看 2030-11-02 的日程',exact:true})).toHaveAttribute('aria-pressed','true');
    await monthDates.getByRole('button',{name:'月底',exact:true}).click();
    await expect(agenda.getByRole('heading',{name:'2030-11-30'})).toBeFocused();
    await expect(agenda).toContainText('已读取的来源中，这一天没有日程。');
    await expect(month.getByRole('button',{name:'查看 2030-11-30 的日程',exact:true})).toHaveAttribute('aria-pressed','true');
    assert.equal(snapshotReads(),beforeDayChanges,'switching days reuses the displayed snapshot');
    const scheduledCell=month.getByRole('button',{name:'查看 2030-11-01 的日程',exact:true});
    if(width===390)await scheduledCell.tap();else await scheduledCell.press('Enter');
    const selectedDateHeading=agenda.getByRole('heading',{name:'2030-11-01',exact:true});
    await expect(selectedDateHeading).toBeVisible();
    await expect(selectedDateHeading).toBeFocused();
    await expect(selectedDateHeading).toBeInViewport();
    await expect(scheduledCell).toHaveAttribute('aria-pressed','true');
    assert.equal(snapshotReads(),beforeDayChanges,'focusing a day in the grid reuses the displayed snapshot');
    await expect(agenda).toContainText('全天');
    await expect(agenda).toContainText('23:30 起');
    await expect(agenda.getByRole('button',{name:timed.title,exact:true})).toBeVisible();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    const calendarWidth=(await month.boundingBox())!.width;
    console.log('CALENDAR_LAYOUT '+JSON.stringify({viewport:width,calendarWidth,theme}));
    assert.ok(calendarWidth<=width+1);

    await views.getByRole('button',{name:'日视图',exact:true}).click();
    await expect(page.getByLabel('查看日期',{exact:true})).toHaveValue('2030-11-01');
    await expect(agenda.getByRole('heading',{name:'2030-11-01',exact:true})).toBeVisible();
    await expect(agenda).toContainText('23:30 起');
    await expect(month).toHaveCount(0);
    await expect(monthDates).toHaveCount(0);
    assert.ok(requests.some(({url})=>url.searchParams.get('from')==='2030-11-01'&&url.searchParams.get('to')==='2030-11-02'));
    await page.getByRole('button',{name:'上一天',exact:true}).click();
    await expect(agenda.getByRole('heading',{name:'2030-10-31',exact:true})).toBeVisible();
    await expect(agenda.getByRole('button',{name:allDay.title,exact:true})).toBeVisible();
    await expect(agenda.getByRole('button',{name:timed.title,exact:true})).toHaveCount(0);
    await page.getByRole('button',{name:'下一天',exact:true}).click();
    await expect(agenda.getByRole('heading',{name:'2030-11-01',exact:true})).toBeVisible();
    await page.getByLabel('查看日期',{exact:true}).fill('2030-11-02');
    await expect(agenda).toContainText('至 01:05');
    await expect(agenda.getByRole('button',{name:allDay.title,exact:true})).toHaveCount(0);
    await views.getByRole('button',{name:'月历',exact:true}).click();
    await expect(month.getByRole('button',{name:'查看 2030-11-02 的日程',exact:true})).toHaveAttribute('aria-pressed','true');
    await month.getByRole('button',{name:'查看 2030-11-01 的日程',exact:true}).click();

    await views.getByRole('button',{name:'周历',exact:true}).click();
    const week=page.getByRole('table',{name:'2030-10-28 起的周历',exact:true});
    await expect(week).toBeVisible();
    await expect(monthDates).toHaveCount(0);
    await week.getByRole('button',{name:'查看 2030-10-31 的日程',exact:true}).click();
    await expect(agenda.getByRole('button',{name:allDay.title,exact:true})).toBeVisible();
    await expect(agenda.getByRole('button',{name:timed.title,exact:true})).toHaveCount(0);
    await week.getByRole('button',{name:'查看 2030-11-02 的日程',exact:true}).click();
    await expect(agenda).toContainText('至 01:05');
    await expect(agenda.getByRole('button',{name:allDay.title,exact:true})).toHaveCount(0);
    const openTimed=agenda.getByRole('button',{name:timed.title,exact:true});
    await openTimed.click();
    await expect(page.getByRole('alert').filter({hasText:'合成单项读取暂不可用'})).toBeVisible();
    await expect(agenda).toBeVisible();
    await openTimed.click();
    await expect(page.getByRole('dialog').getByLabel('名称',{exact:true})).toHaveValue(timed.title);
    await page.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click();

    await page.getByRole('button',{name:'下周',exact:true}).click();
    await expect(page.getByRole('table',{name:'2030-11-04 起的周历',exact:true})).toBeVisible();
    await expect(agenda).toContainText('已读取的来源中，这一天没有日程。');
    await views.getByRole('button',{name:'表格',exact:true}).click();
    await expect(page.getByRole('button',{name:'查看日程：'+timed.title,exact:true})).toBeVisible();
    await views.getByRole('button',{name:'月历',exact:true}).click();
    await page.getByLabel('月历月份').fill('2032-02');
    await expect(page.getByRole('table',{name:'2032-02 月历',exact:true})).toBeVisible();
    await expect(monthDates).toContainText('当前筛选下，本月没有日程。');
    await monthDates.getByRole('button',{name:'月底',exact:true}).click();
    await expect(agenda.getByRole('heading',{name:'2032-02-29'})).toBeFocused();
    await expect(page.getByText('订阅节假日与节气：未连接',{exact:true})).toBeVisible();
    assert.ok(requests.every(({method})=>method==='GET'));
    assert.ok(requests.some(({url})=>url.pathname.endsWith(timed.id)));
    assert.ok(requests.some(({url})=>url.searchParams.get('from')==='2030-10-28'&&url.searchParams.get('to')==='2030-11-04'));
    assert.deepEqual(errors,[]);
  });
  assert.deepEqual([...repository.rows.values()],initial);

  for(const width of [1365,390])await t.test(`newer calendar detail and close win over delayed responses at ${width}px`,async detailTest=>{
    const page=await connectedBrowser.newPage({viewport:{width,height:900},hasTouch:width===390,timezoneId:'Asia/Shanghai'});
    detailTest.after(()=>page.close());
    const writes:string[]=[],ready=makeHandler('ready',true);
    const earlierDetail='/api/platform/personal/calendar/'+allDay.id;
    let delayed:{release:Promise<void>;fail:boolean}|undefined;
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url());
      if(url.origin!==origin)return route.abort();
      if(!url.pathname.startsWith('/api/'))return route.continue();
      if(request.method()!=='GET'){writes.push(request.method()+' '+url.pathname);return route.abort();}
      if(url.pathname==='/api/platform/auth/get-session')return route.fulfill({json:{
        session:{mfaVerified:true,sessionDurationMode:'fixed',sessionDurationSeconds:1800,expiresAt:new Date(Date.now()+180_000).toISOString()},
      }});
      const hold=url.pathname===earlierDetail?delayed:undefined;
      if(hold){
        await hold.release;
        if(hold.fail)return route.fulfill({status:503,json:{error:{message:'合成旧详情读取失败'}}});
      }
      const response=await ready(new Request(url,{headers:{host:url.host}}));
      return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
    });
    await page.goto(origin+'/personal/schedule',{waitUntil:'domcontentloaded'});
    await expect(page.getByRole('table',{name:/月历$/})).toBeVisible();
    await page.getByLabel('月历月份').fill('2030-11');
    await page.getByRole('button',{name:'查看 2030-11-01 的日程',exact:true}).click();
    const agenda=page.getByRole('region',{name:'所选日期日程'});
    const first=agenda.getByRole('button',{name:allDay.title,exact:true});
    const second=agenda.getByRole('button',{name:timed.title,exact:true});
    const open=(button:typeof first)=>width===390?button.tap():button.press('Enter');
    const editor=page.getByRole('dialog',{name:'编辑日程',exact:true});
    const name=editor.getByRole('textbox',{name:'名称',exact:true});
    const body=editor.getByRole('textbox',{name:'正文',exact:true});
    const close=()=>editor.getByRole('button',{name:'关闭',exact:true}).click();
    async function releaseOlder(fail:boolean,beforeRelease:()=>Promise<void>){
      const hold=Promise.withResolvers<void>();
      delayed={release:hold.promise,fail};
      try{
        const started=page.waitForRequest(request=>new URL(request.url()).pathname===earlierDetail);
        await open(first);
        await started;
        await open(second);
        await expect(name).toHaveValue(timed.title);
        await expect(name).toBeFocused();
        await beforeRelease();
        const received=page.waitForResponse(response=>new URL(response.url()).pathname===earlierDetail);
        hold.resolve();
        const response=await received;
        assert.equal(response.status(),fail?503:200);
        await response.finished();
        await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      }finally{delayed=undefined;hold.resolve();}
    }
    await releaseOlder(false,()=>body.fill('合成较新的未保存正文'));
    await expect(name).toHaveValue(timed.title);
    await expect(body).toHaveValue('合成较新的未保存正文');
    await expect(body).toBeFocused();
    page.once('dialog',dialog=>void dialog.accept());
    await close();
    await expect(editor).toHaveCount(0);

    await releaseOlder(true,async()=>{});
    await expect(name).toHaveValue(timed.title);
    await expect(page.getByText('合成旧详情读取失败',{exact:true})).toHaveCount(0);
    await close();
    await expect(editor).toHaveCount(0);

    await releaseOlder(false,close);
    await expect(editor).toHaveCount(0);
    assert.deepEqual(writes,[]);
  });
  assert.deepEqual([...repository.rows.values()],initial);

  await t.test('schedule releases its modal during owner reauthentication and restores the same draft and request',async modalTest=>{
    const page=await connectedBrowser.newPage({viewport:{width:390,height:844},hasTouch:true});
    modalTest.after(()=>page.close());
    const destination=origin+'/personal/schedule?from=calendar';
    const ready=makeHandler('ready',true),writes:{key:string;body:string}[]=[],authPosts:string[]=[],documents:string[]=[];
    let ownerAllowed=true,holdPreflight:Promise<void>|undefined;
    page.on('request',request=>{if(request.resourceType()==='document')documents.push(request.url());});
    await page.route(origin+'/api/platform/**',async route=>{
      const request=route.request(),url=new URL(request.url()),method=request.method();
      if(url.pathname==='/api/platform/auth/get-session'){
        return route.fulfill({json:{session:{mfaVerified:true,sessionDurationMode:'fixed',sessionDurationSeconds:1800,expiresAt:new Date(Date.now()+180_000).toISOString()}}});
      }
      if(url.pathname==='/api/platform/auth/sign-in/email'&&method==='POST'){
        authPosts.push(url.pathname);
        return route.fulfill({json:{twoFactorRedirect:true}});
      }
      if(url.pathname==='/api/platform/auth/two-factor/verify-totp'&&method==='POST'){
        authPosts.push(url.pathname);
        assert.equal(request.postDataJSON().code,'123456');
        ownerAllowed=true;
        return route.fulfill({json:{user:{id:config.ownerId}}});
      }
      const headers=new Headers(await request.allHeaders());
      headers.set('host',url.host);
      const body=request.postData();
      const input=new Request(url,{headers,method,...(body?{body}:{})});
      const result=await (ownerAllowed?ready:handlers.anonymous)(input);
      if(url.pathname==='/api/platform/personal/calendar/status'&&method==='GET')await holdPreflight;
      if(url.pathname==='/api/platform/personal/calendar'&&method==='POST'){
        writes.push({key:headers.get('idempotency-key')??'',body:body??''});
      }
      return route.fulfill({status:result.status,headers:Object.fromEntries(result.headers),body:await result.text()});
    });
    await page.goto(destination,{waitUntil:'domcontentloaded',timeout:60_000});
    await page.getByRole('button',{name:'新建日程',exact:true}).click();
    const title='合成待恢复日程',body='合成日程原草稿';
    const editor=page.getByRole('dialog',{name:'新建日程',exact:true});
    await editor.getByLabel('名称',{exact:true}).fill(title);
    await editor.getByRole('textbox',{name:'正文',exact:true}).fill(body);
    const relogin=page.getByRole('button',{name:'重新登录',exact:true});
    const expiry=async()=>{
      ownerAllowed=false;
      const denied=page.waitForResponse(response=>response.url()===origin+'/api/platform/status'&&response.status()===401);
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await denied;
      await expect(relogin).toBeVisible();
    };
    await expiry();
    await page.keyboard.press('Tab');
    await expect(relogin).toBeFocused();
    await relogin.click();
    await expect(editor).toHaveCount(0);
    const password=page.getByLabel('密码',{exact:true});
    await expect(password).toBeEnabled();
    await password.fill('Synthetic-calendar-password');
    await page.getByLabel('验证器动态码',{exact:true}).fill('123456');
    await page.getByRole('button',{name:'登录',exact:true}).click();
    await expect(editor.getByLabel('名称',{exact:true})).toHaveValue(title);
    await expect(editor.getByRole('textbox',{name:'正文',exact:true})).toHaveValue(body);
    await expect(page).toHaveURL(destination);
    assert.deepEqual(writes,[]);

    const preflight=Promise.withResolvers<void>();
    const calendarStatus=origin+'/api/platform/personal/calendar/status';
    const recoveryKey='lifeos.personal.calendar.pending.v1:'+JSON.stringify({ownerId:config.ownerId,spaceId:config.spaceId});
    const savedRequest=()=>page.evaluate(key=>sessionStorage.getItem(key),recoveryKey);
    let frozen:string|null=null;
    try{
      holdPreflight=preflight.promise;
      const started=page.waitForRequest(request=>request.url()===calendarStatus);
      await editor.getByRole('button',{name:'保存日程',exact:true}).click();
      await started;
      frozen=await savedRequest();
      assert.ok(frozen,'the original request is preserved before its status preflight');
      await expiry();
      await expect(page.getByRole('dialog',{name:'待确认日程',exact:true})).toHaveCount(0);
      const responded=page.waitForResponse(response=>response.url()===calendarStatus&&response.ok());
      preflight.resolve();
      await responded;
      assert.deepEqual(writes,[]);
      assert.equal(await savedRequest(),frozen);
    }finally{holdPreflight=undefined;preflight.resolve();}
    ownerAllowed=true;
    await page.getByRole('button',{name:'已完成登录，继续编辑',exact:true}).click();
    const pending=page.getByRole('dialog',{name:'待确认日程',exact:true});
    await expect(pending.getByLabel('名称',{exact:true})).toHaveValue(title);
    await expect(pending.getByRole('textbox',{name:'正文',exact:true})).toHaveValue(body);
    assert.deepEqual(writes,[]);
    assert.equal(await savedRequest(),frozen);
    await pending.getByRole('button',{name:'重试原请求',exact:true}).click();
    await expect(page.getByText('已保存并读回日程。',{exact:true})).toBeVisible();
    const original=JSON.parse(frozen!);
    assert.deepEqual(writes,[{key:original.key,body:JSON.stringify(original.body)}]);
    assert.equal(await savedRequest(),null);
    assert.deepEqual(documents,[destination]);
    assert.deepEqual(authPosts,['/api/platform/auth/sign-in/email','/api/platform/auth/two-factor/verify-totp']);
  });
});
