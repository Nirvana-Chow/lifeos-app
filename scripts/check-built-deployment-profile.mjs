// Same compiled standalone, isolated presentation-only fixtures; never enables storage.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {access,lstat,mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,join,resolve} from 'node:path';
import {candidateBuildDirectory} from '../src/platform/build-directory.ts';

assert.equal(process.env.LIFEOS_PLATFORM_CANDIDATE,'0','Closed verification only');
await assert.rejects(lstat('/run/lifeos-platform/runtime.json'),{code:'ENOENT'},'Never run against a mounted private runtime');
const cancellation=new AbortController();let ownedChild;
const cancel=()=>{cancellation.abort(Error('FILING_CHECK_CANCELLED'));ownedChild?.kill('SIGTERM');};
process.once('SIGTERM',cancel);process.once('SIGINT',cancel);
const dist=resolve(candidateBuildDirectory()),standalone=join(dist,'standalone');
const buildId=(await readFile(join(dist,'BUILD_ID'),'utf8')).trim();
assert.ok(buildId);
assert.equal((await readFile(join(standalone,'.next','BUILD_ID'),'utf8')).trim(),buildId);
const prerender=JSON.parse(await readFile(join(dist,'prerender-manifest.json'),'utf8'));
assert.equal(prerender.routes?.['/_not-found'],undefined,'Runtime footer must not become static not-found HTML');
assert.equal(prerender.routes?.['/404'],undefined,'Runtime footer must not become static 404 HTML');
const profile={LIFEOS_DEPLOYMENT_PROFILE:'personal-host-v1',LIFEOS_PERSONAL_DATABASE_NAME:'lifeos_platform_test_filing_fixture',LIFEOS_PERSONAL_OWNER_ALIAS:'filing_fixture_alias'};
const filing='京ICP备12345678号-1'; // Synthetic only; no owner value enters this check.
const cases=[{name:'absent',env:{},filing:false},{name:'profile-only',env:profile,filing:false},
 {name:'synthetic-filing',env:{...profile,LIFEOS_PERSONAL_FILING_NUMBER:filing},filing:true}];
const checks=[];
for(const fixture of cases){
 cancellation.signal.throwIfAborted();
 const home=await mkdtemp(join(tmpdir(),'lo-ops-ci-filing-'));
 console.log(JSON.stringify({resource:'created',owner:'LO-OPS-001',case:basename(home)}));
 let child,exited;
 try{
  const probe=createServer();
  await new Promise((accept,reject)=>{probe.once('error',reject);probe.listen(0,'127.0.0.1',accept);});
  const address=probe.address();assert.ok(address&&typeof address==='object');const port=address.port;
  await new Promise((accept,reject)=>probe.close(error=>error?reject(error):accept()));
  // No inherited tokens, personal settings, database URLs or bootstrap authority.
  cancellation.signal.throwIfAborted();
  child=spawn(process.execPath,[join(standalone,'server.js')],{cwd:standalone,env:{
   PATH:process.env.PATH??'/usr/bin:/bin',HOME:home,TMPDIR:home,NODE_ENV:'production',
   HOSTNAME:'127.0.0.1',PORT:String(port),NEXT_TELEMETRY_DISABLED:'1',FORCE_COLOR:'0',
   LIFEOS_PLATFORM_CANDIDATE:'0',...fixture.env,
  },stdio:['ignore','pipe','pipe']});
  ownedChild=child;
  console.log(JSON.stringify({resource:'started',owner:'LO-OPS-001',case:basename(home),pid:child.pid,port}));
  exited=new Promise(accept=>child.once('exit',accept));
  await new Promise((accept,reject)=>{
   let output='';const timeout=setTimeout(()=>finish(Error('FILING_SERVER_START_TIMEOUT')),20000);
   const finish=error=>{clearTimeout(timeout);child.stdout.off('data',data);child.stderr.off('data',data);child.off('exit',exit);child.off('error',finish);error?reject(error):accept();};
   const data=chunk=>{output=(output+String(chunk)).slice(-65536);if(/Ready in /i.test(output))finish();};
   const exit=()=>finish(Error('FILING_SERVER_EXITED_BEFORE_READY'));
   child.stdout.on('data',data);child.stderr.on('data',data);child.once('exit',exit);child.once('error',finish);
  });
  // Drain bounded output, never return page bodies or configuration in reports.
  child.stdout.resume();child.stderr.resume();
  const origin='http://127.0.0.1:'+port;
  const get=async path=>{
   let url=new URL(path,origin);
   for(let i=0;i<5;i++){
    const response=await fetch(url,{redirect:'manual',signal:AbortSignal.any([cancellation.signal,AbortSignal.timeout(10000)])});
    assert.equal(response.headers.get('set-cookie'),null,'Closed fixtures cannot create sessions');
    if([301,302,303,307,308].includes(response.status)){
     const location=response.headers.get('location');assert.ok(location);url=new URL(location,url);
     assert.equal(url.origin,origin,'No external redirects in a closed fixture');await response.body?.cancel();continue;
    }
    return response;
   }
   throw Error('FILING_REDIRECT_LIMIT');
  };
  for(const path of ['/','/login','/lo-ops-ci-filing-not-found']){
   const response=await get(path);assert.equal(response.status,path.endsWith('not-found')?404:200);
   const html=await response.text();assert.ok(html.length>0&&html.length<8*1024*1024);
   const footers=html.match(/<footer class="lifeos-filing-footer">/g)??[];
   assert.equal(footers.length,fixture.filing?1:0);
   assert.equal(html.includes(filing),fixture.filing);
   if(fixture.filing)assert.ok(html.includes('<a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">'+filing+'</a>'));
   assert.equal(html.includes(profile.LIFEOS_PERSONAL_DATABASE_NAME),false);
   assert.equal(html.includes(profile.LIFEOS_PERSONAL_OWNER_ALIAS),false);
   checks.push({case:fixture.name,path,status:response.status,footer:fixture.filing});
  }
  const closed=await get('/api/platform/status');assert.equal(closed.status,503);
  assert.equal((await closed.json()).error.code,'PLATFORM_UNAVAILABLE');assert.match(closed.headers.get('cache-control')??'',/no-store/);
  const manifest=await get('/api/platform/install/manifest.webmanifest');assert.equal(manifest.status,200);
  assert.equal((await manifest.json()).start_url,'/personal');
 }finally{
  if(child?.pid&&child.exitCode===null&&child.signalCode===null){
   const timeout=setTimeout(()=>child.kill('SIGKILL'),5000);timeout.unref();child.kill('SIGTERM');
   await exited;clearTimeout(timeout);
  }
  // home is the exact directory returned by this runner's own mkdtemp above.
  assert.equal(resolve(home).startsWith(resolve(tmpdir())+'/lo-ops-ci-filing-'),true);
  ownedChild=undefined;
  await rm(home,{recursive:true,force:false});
  await assert.rejects(access(home),{code:'ENOENT'});
  console.log(JSON.stringify({resource:'removed',owner:'LO-OPS-001',case:basename(home)}));
 }
}
assert.equal((await readFile(join(dist,'BUILD_ID'),'utf8')).trim(),buildId);
process.off('SIGTERM',cancel);process.off('SIGINT',cancel);
console.log(JSON.stringify({passed:true,buildId,checks,scope:'same compiled standalone; loopback HTTP and presentation-only synthetic environments',databaseTested:false,browserTested:false,externalCalls:0}));
