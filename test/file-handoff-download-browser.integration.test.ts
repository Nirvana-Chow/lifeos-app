import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cp,mkdir,mkdtemp,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {chromium,expect,type Browser,type BrowserServer} from '@playwright/test';
import type {FileEntry} from '../src/file-handoff/public.ts';
import {cleanupAuthThemeFixture,trackAuthThemeProcess,type FixtureProcess} from './helpers/auth-theme-fixture-lifecycle.ts';

test('a failed file handoff download leaves feedback visible after refocus and allows retry',{
 skip:process.env.RUN_FILE_HANDOFF_BROWSER_TESTS!=='1'&&'Requires an isolated Next/Chromium fixture',timeout:120000,
},async t=>{
 const source=resolve(import.meta.dirname,'..');
 const routePath='personal/file-handoffs';
 const root=await mkdtemp(join(tmpdir(),'lifeos-auth-theme-file-download-'));
 let browser:Browser|undefined,browserServer:BrowserServer|undefined,browserProcess:FixtureProcess|undefined,server:FixtureProcess|undefined;
 t.after(()=>cleanupAuthThemeFixture({root,browser,browserServer,browserProcess,server}));
 await mkdir(join(root,'app',routePath),{recursive:true});
 await Promise.all([
  cp(join(source,'src'),join(root,'src'),{recursive:true}),
  cp(join(source,'app',routePath,'page.tsx'),join(root,'app',routePath,'page.tsx')),
  ...['layout.tsx','globals.css','theme.css'].map(name=>cp(join(source,'app',name),join(root,'app',name))),
  cp(join(source,'postcss.config.mjs'),join(root,'postcss.config.mjs')),
  symlink(join(source,'node_modules'),join(root,'node_modules')),
  symlink(join(source,'components'),join(root,'components')),
 ]);
 await writeFile(join(root,'src/platform/runtime.ts'),"export const readPlatformPagePrincipal=async()=>({id:'synthetic-file-owner'});\n");
 const child=spawn(process.execPath,[join(source,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','0'],{
  cwd:root,detached:true,env:{PATH:process.env.PATH,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe'],
 });
 server=trackAuthThemeProcess(child,true);
 const origin=await new Promise<string>((accept,reject)=>{
  let output='';
  const timer=setTimeout(()=>reject(Error('file download fixture start timed out')),30000);
  child.stdout.on('data',chunk=>{
   output=(output+String(chunk)).slice(-4000);
   const match=output.match(/http:\/\/127\.0\.0\.1:\d+/);
   if(match){clearTimeout(timer);accept(match[0]);}
  });
  child.once('exit',()=>{clearTimeout(timer);reject(Error('file download fixture exited during startup'));});
 });

 const id='00000000-0000-4000-8000-000000000001';
 const bytes=Buffer.from('synthetic file handoff download\n');
 const sha256=createHash('sha256').update(bytes).digest('hex');
 const timestamp='2026-12-10T09:00:00.000Z';
 let entry:FileEntry={id,revision:2,state:'ready',sourceFileId:'file_synthetic_download',name:'synthetic-download.txt',mimeType:'text/plain',
  target:{id:'LO-FILES-001',sourceId:'00000000-0000-4000-8000-000000000002',revision:1},retention:{kind:'retained'},
  sha256,bytes:bytes.length,createdAt:timestamp,receivedAt:timestamp,acknowledgments:{}};
 let failDownload=true,ackWrites=0,pausedMetadata:Promise<void>|undefined;
 browserServer=await chromium.launchServer({executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH});
 browserProcess=trackAuthThemeProcess(browserServer.process());
 browser=await chromium.connect(browserServer.wsEndpoint());
 const page=await browser.newPage();
 const base='/api/platform/personal';
 const filePath=`${base}/file-handoffs/${id}`;
 await page.route('**'+base+'/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path===base+'/status')return route.fulfill({json:{fileHandoffEnabled:true,ownerId:'synthetic-file-owner',spaceId:'synthetic-file-space'}});
  if(path===filePath){await pausedMetadata;return route.fulfill({json:{entry}});}
  if(path===filePath+'/content'){
   if(failDownload)return route.fulfill({status:503,json:{error:'FILE_DOWNLOAD_UNAVAILABLE'}});
   return route.fulfill({body:bytes,headers:{'content-length':String(bytes.length),'X-LifeOS-File-SHA256':sha256,'X-LifeOS-File-Revision':String(entry.revision)}});
  }
  if(path===filePath+'/acknowledgments'){
   assert.deepEqual(route.request().postDataJSON(),{expectedRevision:entry.revision,sha256,bytes:bytes.length});
   ackWrites++;
   entry={...entry,revision:entry.revision+1,acknowledgments:{website:{sha256,bytes:bytes.length,receivedAt:timestamp}}};
   return route.fulfill({json:{entry,duplicate:false}});
  }
  return route.fulfill({status:404});
 });
 await page.goto(`${origin}/${routePath}?id=${id}`,{timeout:70000});
 const panel=page.getByRole('region',{name:'文件交接',exact:true});
 const downloadButton=panel.getByRole('button',{name:'下载、校验并确认',exact:true});
 const status=panel.getByRole('status');
 const failure='下载或校验未完成，未记录确认；原件保留。';
 await downloadButton.click();
 await expect(status).toHaveText(failure);
 await expect(panel).toHaveAttribute('aria-busy','false');
 await expect(downloadButton).toBeEnabled();
 assert.equal(ackWrites,0);

 const refresh=Promise.withResolvers<void>();
 pausedMetadata=refresh.promise;
 try{
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(downloadButton).toHaveCount(0);
 }finally{refresh.resolve();pausedMetadata=undefined;}
 await expect(downloadButton).toBeEnabled();
 await expect(status).toHaveText(failure);

 failDownload=false;
 const download=page.waitForEvent('download');
 await downloadButton.click();
 assert.equal((await download).suggestedFilename(),entry.name);
 await expect(status).toContainText('已独立读回');
 await expect(panel).toHaveAttribute('aria-busy','false');
 assert.equal(ackWrites,1);
});
