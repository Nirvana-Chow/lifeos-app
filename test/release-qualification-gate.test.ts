import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import * as gate from '../scripts/release-qualification.ts';

const sha='a'.repeat(40),repo={id:1443243170,full_name:'Nirvana-Chow/lifeos-app'};
function fixture(){
 const directory=mkdtempSync(join(tmpdir(),'lifeos-visual-gate-'));
 const git=(...args:string[])=>execFileSync('git',['-c','user.name=Synthetic Fixture','-c','user.email=fixture@example.invalid',...args],{cwd:directory,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const put=(path:string,value:string)=>{mkdirSync(join(directory,path,'..'),{recursive:true});writeFileSync(join(directory,path),value);};
 const commit=()=>{git('add','.');git('commit','-qm','synthetic gate fixture');return git('rev-parse','HEAD');};
 git('init','-q','-b','main');put('docs/readme.md','initial');const before=commit();
 const context=(after:string)=>({sha:after,event:'push',headBranch:'main',payload:{before,after,ref:'refs/heads/main',deleted:false,forced:false,repository:repo}});
 return {directory,git,put,commit,before,context,close:()=>rmSync(directory,{recursive:true,force:true})};
}
test('exact OAuth metadata and UI paths both preserve push provenance',()=>{
 const f=fixture();try{
  f.put('app/.well-known/oauth-authorization-server/[[...issuer]]/route.ts','synthetic metadata');
  f.put('app/.well-known/oauth-protected-resource/[[...resource]]/route.ts','synthetic metadata');
  const metadata=f.commit();gate.verifyReleaseScope(f.context(metadata),f.directory);
  f.put('src/business-mcp-oauth/panel.tsx','synthetic UI');const ui=f.commit();gate.verifyReleaseScope(f.context(ui),f.directory);
 }finally{f.close();}
});

test('release control changes preserve push provenance',()=>{
 const f=fixture();try{
  f.put('scripts/release-qualification.ts','synthetic gate fix');f.put('.github/workflows/ci.yml','synthetic workflow fix');
  const head=f.commit();gate.verifyReleaseScope(f.context(head),f.directory);
 }finally{f.close();}
});
test('real pushed Git scope includes added deleted and earlier multicommit UI changes',()=>{
 const f=fixture();try{
  f.put('src/cooking/detail.tsx','add UI');f.commit();f.put('docs/readme.md','latest docs');const head=f.commit();gate.verifyReleaseScope(f.context(head),f.directory);
  const before=head;f.git('rm','src/cooking/detail.tsx');const after=f.commit();const context=f.context(after);context.payload.before=before;gate.verifyReleaseScope(context,f.directory);
 }finally{f.close();}
});
test('renames, unknown events and excessive paths fail closed',()=>{
 const f=fixture();try{
  f.put('docs/readme.md','docs');let head=f.commit();gate.verifyReleaseScope(f.context(head),f.directory);
  const renameBefore=head;f.git('mv','docs/readme.md','docs/renamed.md');head=f.commit();const rename=f.context(head);rename.payload.before=renameBefore;assert.throws(()=>gate.verifyReleaseScope(rename,f.directory),/RELEASE_SCOPE_UNCONFIRMED/);
  for(const change of [{before:'0'.repeat(40)},{after:'b'.repeat(40)},{forced:true},{ref:'refs/heads/elsewhere'}]){const context=f.context(head);Object.assign(context.payload,change);assert.throws(()=>gate.verifyReleaseScope(context,f.directory),/RELEASE_SCOPE_UNCONFIRMED/);}
 }finally{f.close();}
 const many=fixture();try{for(let i=0;i<301;i++)many.put(`docs/${i}.md`,'large push');const head=many.commit();assert.throws(()=>gate.verifyReleaseScope(many.context(head),many.directory),/RELEASE_SCOPE_UNCONFIRMED/);}finally{many.close();}
});
test('unexpected hidden paths fail closed',()=>{
 const f=fixture();try{
  f.put('src/.hidden/view.tsx','synthetic');const head=f.commit();
  assert.throws(()=>gate.verifyReleaseScope(f.context(head),f.directory),/RELEASE_SCOPE_UNCONFIRMED/);
 }finally{f.close();}
});

const workflowPath='.github/workflows/ci.yml';
const workflow=readFileSync(new URL('../'+workflowPath,import.meta.url),'utf8');
const jobSections=Object.fromEntries([...workflow.split('jobs:\n')[1]!.matchAll(/^  ([a-z-]+):\n([\s\S]*?)(?=^  [a-z-]+:\n|$(?![\s\S]))/gm)]
 .filter(match=>match[2].includes('    runs-on: ubuntu-24.04'))
 .map(match=>[match[1],{
  name:/^    name: (.+)$/m.exec(match[2])![1]!,
  steps:[...match[2].matchAll(/^      - (?:id: [^\n]+\n        )?name: (.+)\n((?:(?!^      - )[\s\S])*)/gm)]
   .map(step=>({name:step[1]!,condition:/^        if: (.+)$/m.exec(step[2])?.[1]})),
 }]));
const capture='Upload only named synthetic images and their finite manifest';
const captureGuard='Verify finite synthetic capture manifest and PNGs';
const attemptUrl=(runId:number,attempt:number)=>`/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`;
function attempt(profile:'routine'|'full',{sha:source=sha,runId=51,attempt=1,audit=profile==='full',event='push' as 'push'|'workflow_dispatch'}={}){
 const identity={sha:source,runId,attempt},key=`${source}:${runId}:${attempt}`,suffix=key.replaceAll(':','-');
 const full=profile==='full';
 const results={'policy':'success','checks':'success','platform':full?'success':'skipped',
  'recovery-pg':full?'success':'skipped','rendered':'success'};
 const needs=Object.fromEntries(Object.entries(results).map(([name,result])=>[name,{result,outputs:{} as Record<string,string>}]));
 needs.policy.outputs={identity:key,profile,audit:String(audit)};
 needs.rendered.outputs={identity:key,'build-id':'synthetic_build','compiled-id':'601','image-id':'sha256:'+'d'.repeat(64),...(event==='push'?{'image-artifact-id':'602','manifest-sha256':'e'.repeat(64)}:{})};
 const ran=(condition?:string)=>{
  if(!condition||condition==='always()')return true;
  if(condition.includes('false'))return false;
  if(condition.includes('github.event_name'))return event==='push';
  if(condition.includes("!= 'full'"))return !full;
  return condition.includes('outputs.audit')?audit:full;
 };
 const url=`https://github.com/${repo.full_name}/actions/runs/${runId}`;
 const jobs=Object.entries(jobSections).map(([name,section],i)=>{
  const id=100+i,conclusion=results[name as keyof typeof results]??'success';
  return {id,name:section.name,run_id:runId,run_attempt:attempt,head_sha:source,html_url:url+'/job/'+id,
   status:name==='eligibility'?'in_progress':'completed',conclusion,
   steps:section.steps.map(step=>({name:step.name,status:'completed',conclusion:ran(step.condition)?'success':'skipped'}))};
 });
 const response={total_count:jobs.length,jobs};
 const rendered=jobs.find(job=>job.name===jobSections.rendered.name)!;
 const artifact=(id:number,name:string)=>({id,name,expired:false,size_in_bytes:100,digest:'sha256:'+'c'.repeat(64),
  workflow_run:{id:runId,repository_id:repo.id,head_repository_id:repo.id,head_branch:'main',head_sha:source}});
 const compiled=artifact(601,'lifeos-compiled-'+suffix),image=artifact(602,'lifeos-ci-image-v2-'+suffix);
 const calls:string[]=[];
 const api=async (path:string)=>{
  calls.push(path);
  if(path===attemptUrl(runId,attempt))return response;
  if(path==='/actions/artifacts/601')return compiled;
  if(path==='/actions/artifacts/602')return image;
  throw Error('Unexpected evidence request '+path);
 };
 return {identity,needs,response,jobs,rendered,compiled,image,api,calls,event,verify:()=>gate.verifyAttempt(identity,needs,api,async()=>{},event)};
}
for(const profile of ['routine','full'] as const)test(`exact-attempt producers close profile=${profile}`,async()=>{
 const a=attempt(profile);
 assert.deepEqual(await a.verify(),{sourceSha:sha,runId:51,runAttempt:1,profile,visual:'not-scheduled'});
 assert.deepEqual(a.calls,[attemptUrl(51,1),'/actions/artifacts/601','/actions/artifacts/602']);
});


function observations(a:ReturnType<typeof attempt>,...snapshots:typeof a.response[]){
 const waits:number[]=[];
 const read=async(path:string)=>{
  if(path!==attemptUrl(a.identity.runId,a.identity.attempt))return a.api(path);
  a.calls.push(path);
  return snapshots.shift()??a.response;
 };
 return {waits,verify:()=>gate.verifyAttempt(a.identity,a.needs,read,async ms=>{waits.push(ms);})};
}

function withoutRendered(a:ReturnType<typeof attempt>){
 return {total_count:a.response.total_count-1,jobs:a.jobs.filter(job=>job!==a.rendered)};
}
function pendingRendered(a:ReturnType<typeof attempt>){
 const response=structuredClone(a.response);
 Object.assign(response.jobs.find(job=>job.id===a.rendered.id)!,{
  status:'in_progress',conclusion:null,steps:[],
 });
 return response;
}
test('re-observes missing and pending required producers under the same exact attempt',async()=>{
 const a=attempt('full',{attempt:2});
 const search=observations(a,withoutRendered(a),pendingRendered(a));
 assert.deepEqual(await search.verify(),{
  sourceSha:sha,runId:51,runAttempt:2,profile:'full',visual:'not-scheduled',
 });
 assert.equal(search.waits.length,2);
 assert.deepEqual(a.calls,[attemptUrl(51,2),'/actions/artifacts/601','/actions/artifacts/602',attemptUrl(51,2),attemptUrl(51,2)]);
});
for(const [label,unready] of [['missing',withoutRendered],['pending',pendingRendered]] as const){
 test('fails closed after bounded reads while a required producer stays '+label,async()=>{
  const a=attempt('full');
  const snapshot=unready(a);
  const search=observations(a,...Array(8).fill(snapshot));
  await assert.rejects(search.verify(),/REQUIRED_JOB_UNCONFIRMED/);
  assert.deepEqual(search.waits,[1000,2000,4000,8000,15000,30000,30000]);
  assert.equal(a.calls.filter(path=>path===attemptUrl(51,1)).length,8);
 });
}
const recoveryMfa='Run isolated native MFA PostgreSQL acceptance';
const recoveryKeys='Verify isolated Agent key management after native MFA provisioning';
const recoveryLock='Confirm verification preserved the committed lock';
function partiallyReportedRecovery(a:ReturnType<typeof attempt>){
 const response=structuredClone(a.response);
 const recovery=response.jobs.find(job=>job.name===jobSections['recovery-pg'].name)!;
 assert.equal(recovery.status,'completed');
 assert.equal(recovery.conclusion,'success');
 Object.assign(recovery.steps.find(step=>step.name===recoveryMfa)!,{status:'in_progress',conclusion:null});
 Object.assign(recovery.steps.find(step=>step.name===recoveryKeys)!,{status:'pending',conclusion:null});
 recovery.steps=recovery.steps.filter(step=>step.name!==recoveryLock);
 return {response,recovery};
}
test('re-observes incomplete named steps for an already successful producer',async()=>{
 const a=attempt('full',{attempt:2}),{response}=partiallyReportedRecovery(a);
 const search=observations(a,response);
 assert.deepEqual(await search.verify(),{sourceSha:sha,runId:51,runAttempt:2,profile:'full',visual:'not-scheduled'});
 assert.deepEqual(search.waits,[1000]);
 assert.deepEqual(a.calls,[attemptUrl(51,2),'/actions/artifacts/601','/actions/artifacts/602',attemptUrl(51,2)]);
});
test('named steps that appear 60 seconds later still verify without another run',async()=>{
 const a=attempt('full'),{response}=partiallyReportedRecovery(a);
 const search=observations(a,...Array(6).fill(response));
 assert.deepEqual(await search.verify(),{sourceSha:sha,runId:51,runAttempt:1,profile:'full',visual:'not-scheduled'});
 assert.deepEqual(search.waits,[1000,2000,4000,8000,15000,30000]);
 assert.equal(a.calls.filter(path=>path===attemptUrl(51,1)).length,7);
 assert.equal(a.calls.filter(path=>path==='/actions/artifacts/601').length,1);
});
test('an already successful producer never qualifies with persistently incomplete named steps',async()=>{
 const a=attempt('full'),{response}=partiallyReportedRecovery(a);
 const search=observations(a,...Array(8).fill(response));
 await assert.rejects(search.verify(),/NAMED_STEP_EVIDENCE_UNCONFIRMED/);
 assert.deepEqual(search.waits,[1000,2000,4000,8000,15000,30000,30000]);
 assert.equal(a.calls.filter(path=>path===attemptUrl(51,1)).length,8);
});
test('an incomplete step cannot conceal contradictory, duplicate or malformed exact step evidence',async()=>{
 for(const contradiction of ['failed','unexpected-skip','duplicate','malformed'] as const){
  const a=attempt('full'),{response,recovery}=partiallyReportedRecovery(a);
  const step=recovery.steps.find(row=>row.name===recoveryKeys)!;
  if(contradiction==='duplicate')recovery.steps.push({...step});
  else if(contradiction==='malformed')Object.assign(step,{conclusion:undefined});
  else Object.assign(step,{status:'completed',conclusion:contradiction==='failed'?'failure':'skipped'});
  const search=observations(a,response);
  await assert.rejects(search.verify(),/NAMED_STEP_EVIDENCE_UNCONFIRMED/,contradiction);
  assert.deepEqual(search.waits,[],contradiction);
 }
});
test('an authorization error on the second observation ends the check',async()=>{
 const a=attempt('full'),{response}=partiallyReportedRecovery(a),waits:number[]=[];
 let count=0;
 const read=async(path:string)=>{
  if(path!==attemptUrl(51,1))return a.api(path);
  if(++count===1)return response;
  throw Error('GITHUB_EVIDENCE_UNAVAILABLE');
 };
 await assert.rejects(gate.verifyAttempt(a.identity,a.needs,read,async ms=>{waits.push(ms);}),/GITHUB_EVIDENCE_UNAVAILABLE/);
 assert.equal(count,2);
 assert.deepEqual(waits,[1000]);
});
test('a pending producer with an explicit wrong named step refuses immediately',async()=>{
 const a=attempt('full'),response=pendingRendered(a);
 const step={...a.rendered.steps.find(step=>step.name==='Build the exact public source image and read back its source proof')!,conclusion:'failure'};
 response.jobs.find(job=>job.id===a.rendered.id)!.steps.push(step);
 const search=observations(a,response);
 await assert.rejects(search.verify(),/NAMED_STEP_EVIDENCE_UNCONFIRMED/);
 assert.deepEqual(search.waits,[]);
});
test('a terminal failed producer on re-observation stops before a later green response',async()=>{
 const a=attempt('full'),failure=structuredClone(a.response);
 failure.jobs.find(job=>job.id===a.rendered.id)!.conclusion='failure';
 const search=observations(a,pendingRendered(a),failure);
 await assert.rejects(search.verify(),/REQUIRED_JOB_UNCONFIRMED/);
 assert.deepEqual(search.waits,[1000]);
});
test('fails immediately on joined contradictions despite another pending producer',async()=>{
 const failures=[
  ['wrong source','ATTEMPT_JOBS_UNCONFIRMED',(a:ReturnType<typeof attempt>)=>{a.jobs[0].head_sha='b'.repeat(40);}],
  ['terminal job failure','REQUIRED_JOB_UNCONFIRMED',(a:ReturnType<typeof attempt>)=>{a.jobs.find(job=>job.name===jobSections.platform.name)!.conclusion='failure';}],
  ['contradictory steps','NAMED_STEP_EVIDENCE_UNCONFIRMED',(a:ReturnType<typeof attempt>)=>{
   const policy=a.jobs.find(job=>job.name===jobSections.policy.name)!;
   policy.steps.find(step=>step.name==='Confirm exact source identity')!.conclusion='failure';
  }],
  ['bad artifact evidence','NAMED_ARTIFACT_UNCONFIRMED',(a:ReturnType<typeof attempt>)=>{a.compiled.expired=true;}],
  ['duplicate job','ATTEMPT_JOBS_UNCONFIRMED',(a:ReturnType<typeof attempt>)=>{a.jobs[0].name=a.jobs[1].name;}],
  ['unexpected job','ATTEMPT_JOBS_UNCONFIRMED',(a:ReturnType<typeof attempt>)=>{a.jobs[0].name='Synthetic stranger';}],
 ] as const;
 for(const [label,code,change] of failures){
  const a=attempt('full');
  change(a);
  const search=observations(a,withoutRendered(a));
  await assert.rejects(search.verify(),new RegExp(code),label);
  assert.deepEqual(search.waits,[],label);
 }
});
test('never retries an API authorization failure or accepts a replaced producer identity',async()=>{
 const auth=attempt('full');
 let reads=0;
 await assert.rejects(gate.verifyAttempt(auth.identity,auth.needs,async ()=>{
  reads++;
  throw Error('GITHUB_EVIDENCE_UNAVAILABLE');
 },async()=>assert.fail('API error must not be retried')),/GITHUB_EVIDENCE_UNAVAILABLE/);
 assert.equal(reads,1);

 const a=attempt('full');
 const pending=pendingRendered(a),replaced=structuredClone(a.response);
 const job=replaced.jobs.find(row=>row.id===a.rendered.id)!;
 job.id=999;
 job.html_url=job.html_url.replace(/\/job\/\d+$/,'/job/999');
 const search=observations(a,pending,replaced);
 await assert.rejects(search.verify(),/ATTEMPT_JOBS_UNCONFIRMED/);
 assert.equal(search.waits.length,1);
});

const failures:[string,(value:ReturnType<typeof attempt>)=>void][]=[
 ['failed DAG prerequisite',a=>{a.needs.checks.result='failure';}],
 ['unplanned skipped DAG prerequisite',a=>{a.needs.rendered.result='skipped';}],
 ['cancelled recovery',a=>{a.needs['recovery-pg'].result='cancelled';}],
 ['failed named job',a=>{a.rendered.conclusion='failure';}],
 ['cancelled named job',a=>{a.rendered.conclusion='cancelled';}],
 ['timed-out named job',a=>{a.rendered.conclusion='timed_out';}],
 ['skipped named job',a=>{a.rendered.conclusion='skipped';}],
 ['still running required job',a=>{a.rendered.status='in_progress';}],
 ['wrong producer SHA',a=>{a.rendered.head_sha='b'.repeat(40);}],
 ['wrong producer run',a=>{a.rendered.run_id=52;}],
 ['old producer attempt',a=>{a.rendered.run_attempt=1;}],
 ['old policy output attempt',a=>{a.needs.policy.outputs.identity=sha+':51:1';}],
 ['missing producer with a green DAG result',a=>{a.jobs.splice(a.jobs.indexOf(a.rendered),1);a.response.total_count--; }],
 ['two jobs with the same name',a=>{a.jobs[0].name=a.jobs[1].name;}],
 ['two jobs with the same ID',a=>{a.jobs[0].id=a.jobs[1].id;}],
 ['missing capture guard',a=>{a.rendered.steps=a.rendered.steps.filter(step=>step.name!==captureGuard);}],
 ['duplicate capture guard',a=>{a.rendered.steps.push({...a.rendered.steps.find(step=>step.name===captureGuard)!});}],
 ['successful capture guard',a=>{a.rendered.steps.find(step=>step.name===captureGuard)!.conclusion='success';}],
 ['failed capture guard',a=>{a.rendered.steps.find(step=>step.name===captureGuard)!.conclusion='failure';}],
 ['pending capture guard',a=>{a.rendered.steps.find(step=>step.name===captureGuard)!.status='in_progress';}],
 ['successful named upload',a=>{a.rendered.steps.find(step=>step.name===capture)!.conclusion='success';}],
 ['required security case absent',a=>{const p=a.jobs.find(job=>job.name===jobSections.platform.name)!;p.steps=p.steps.filter(step=>!step.name.startsWith('Qualify native MFA'));}],
 ['dependency audit required but absent',a=>{const j=a.jobs.find(job=>job.name===jobSections.policy.name)!;j.steps=j.steps.filter(step=>!step.name.includes('security audit'));}],
 ['unexpected screenshot artifact ID',a=>{a.needs.rendered.outputs['capture-id']='602';}],
 ['missing compiled artifact ID',a=>{delete a.needs.rendered.outputs['compiled-id'];}],
 ['expired compiled archive',a=>{a.compiled.expired=true;}],
 ['wrong compiled digest',a=>{a.compiled.digest='';}],
 ['artifact from the wrong attempt',a=>{a.compiled.name=a.compiled.name.replace(/-2$/,'-1');}],
 ['artifact from another SHA',a=>{a.compiled.workflow_run.head_sha='b'.repeat(40);}],
 ['artifact from another run',a=>{a.compiled.workflow_run.id=52;}],
 ['artifact from another repository',a=>{a.compiled.workflow_run.head_repository_id=1;}],
];
for(const [name,mutate] of failures)test('rejects '+name,async()=>{
 const a=attempt('full',{attempt:2});mutate(a);await assert.rejects(a.verify());
});

test('only expected skips are accepted and a full rerun can supply all fresh producers',async()=>{
 const a=attempt('routine');
 const optional=a.jobs.findIndex(job=>job.name===jobSections.platform.name);
 a.jobs.splice(optional,1);a.response.total_count--;
 await a.verify();
 a.needs.platform.result='success';await assert.rejects(a.verify(),/DAG_SCOPE_UNCONFIRMED/);
 a.needs.platform.result='skipped';
 a.jobs.splice(a.jobs.indexOf(a.rendered),1);a.response.total_count--;
 await assert.rejects(a.verify(),/REQUIRED_JOB_UNCONFIRMED/);
 await attempt('full',{attempt:2}).verify();
});

test('routine UI requires this attempt image and compiled output without full TLS qualification',async()=>{
 const a=attempt('routine');
 await a.verify();
 a.needs.rendered.result='skipped';
 await assert.rejects(a.verify(),/DAG_SCOPE_UNCONFIRMED/);
 a.needs.rendered.result='success';
 delete a.needs.rendered.outputs['compiled-id'];
 await assert.rejects(a.verify(),/NAMED_ARTIFACT_UNCONFIRMED/);
});

test('audit follows dependency edits or the existing manual qualification entry',async()=>{
 const ordinary={profile:'routine',reason:'presentation-only-since-full-green',baselineSha:sha,changedPaths:['src/ui-review/requirements-page.tsx']} as const;
 assert.equal(gate.dependencyAuditRequired({...ordinary,changedPaths:[...ordinary.changedPaths]},'push'),false);
 assert.equal(gate.dependencyAuditRequired({...ordinary,profile:'full',changedPaths:['src/platform/auth.ts']},'push'),false);
 assert.equal(gate.dependencyAuditRequired({...ordinary,profile:'full',changedPaths:['package-lock.json']},'push'),true);
 assert.equal(gate.dependencyAuditRequired({...ordinary,changedPaths:[]},'workflow_dispatch'),true);
 await attempt('full',{audit:false}).verify();
});

test('dispatch verifies main identity and rejects unsupported events',()=>{
 const context={sha,event:'workflow_dispatch',headBranch:'main',payload:{}};
 gate.verifyReleaseScope(context);
 assert.throws(()=>gate.verifyReleaseScope({...context,headBranch:'elsewhere'}),/RELEASE_SCOPE_UNCONFIRMED/);
 assert.throws(()=>gate.verifyReleaseScope({...context,event:'unknown'}),/RELEASE_SCOPE_UNCONFIRMED/);
});

test('real CLI retains exact-attempt custody only after successful canonical qualification',()=>{
 const f=fixture();
 try {
  f.put('src/screen.tsx','synthetic UI');
  const workflowBytes='name: Synthetic qualification pin\n';
  f.put(workflowPath,workflowBytes);
  const head=f.commit(),eventFile=join(f.directory,'event.json'),preload=join(f.directory,'preload.mjs'),output=join(f.directory,'output');
  const runnerTemp=join(f.directory,'runner-temp'),receipt=join(runnerTemp,'lifeos-ci-image-custody.json');
  mkdirSync(runnerTemp);
  writeFileSync(eventFile,JSON.stringify(f.context(head).payload));
  const a=attempt('full',{sha:head});
  const responses={[attemptUrl(51,1)]:a.response,'/actions/artifacts/601':a.compiled,'/actions/artifacts/602':a.image};
  const run=(mode:string,fixtureResponses:unknown,resolvedWorkflow=workflowPath,needs=a.needs,event='push')=>{
   writeFileSync(preload,`const rows=${JSON.stringify(fixtureResponses)};globalThis.fetch=async url=>{const suffix=url.replace('https://api.github.com/repos/${repo.full_name}','');return {ok:Object.hasOwn(rows,suffix),text:async()=>JSON.stringify(rows[suffix])};};`);
   return spawnSync(process.execPath,['--import',preload,new URL('../scripts/release-qualification.ts',import.meta.url).pathname,mode],{
    cwd:f.directory,encoding:'utf8',timeout:5000,
    env:{NODE_ENV:'test',PATH:process.env.PATH,SOURCE_SHA:head,GITHUB_SHA:head,GITHUB_WORKFLOW_SHA:head,GITHUB_WORKFLOW_REF:repo.full_name+'/'+resolvedWorkflow+'@refs/heads/main',
     GITHUB_EVENT_NAME:event,GITHUB_EVENT_PATH:eventFile,GITHUB_REPOSITORY:repo.full_name,GITHUB_REPOSITORY_ID:String(repo.id),
     GITHUB_REF:'refs/heads/main',GITHUB_RUN_ID:'51',GITHUB_RUN_ATTEMPT:'1',GITHUB_OUTPUT:output,CI_NEEDS:JSON.stringify(needs),
     RUNNER_TEMP:runnerTemp},
   });
  };
  const classifyResult=run('--classify',{});
  assert.equal(classifyResult.status,0,classifyResult.stderr);
  assert.match(readFileSync(output,'utf8'),/^profile=full\naudit=true\nidentity=/);
  const good=run('--verify',responses);
  assert.equal(good.status,0,good.stderr);
  assert.deepEqual(JSON.parse(good.stdout),{sourceSha:head,runId:51,runAttempt:1,profile:'full',visual:'not-scheduled'});
  const custody={
   format:'lifeos-ci-image-custody-v1',
   identity:{repository:repo.full_name,repositoryId:repo.id,sourceSha:head,runId:'51',runAttempt:'1',
    workflowId:404768741,workflowPath,workflowSha256:createHash('sha256').update(workflowBytes).digest('hex')},
   event:'push',ref:'refs/heads/main',
   artifact:{id:602,name:a.image.name,digest:a.image.digest,bytes:a.image.size_in_bytes},
   manifestSha256:'e'.repeat(64),image:{id:'sha256:'+'d'.repeat(64),buildId:'synthetic_build'},
   deploymentAuthorization:'none',
  };
  assert.deepEqual(JSON.parse(readFileSync(receipt,'utf8')),custody);
  assert.equal(run('--verify',responses).status,1,'an existing custody file must never be overwritten');
  assert.deepEqual(JSON.parse(readFileSync(receipt,'utf8')),custody);
  unlinkSync(receipt);
  const manual=attempt('full',{sha:head,event:'workflow_dispatch'});
  const manualResult=run('--verify',{[attemptUrl(51,1)]:manual.response,'/actions/artifacts/601':manual.compiled},workflowPath,manual.needs,'workflow_dispatch');
  assert.equal(manualResult.status,0,manualResult.stderr);
  assert.equal(existsSync(receipt),false);
  const wrongArtifact={...responses,'/actions/artifacts/602':{...a.image,name:a.image.name.replace(/-1$/,'-2')}};
  assert.match(run('--verify',wrongArtifact).stderr,/NAMED_ARTIFACT_UNCONFIRMED/);
  assert.equal(existsSync(receipt),false);
  assert.match(run('--verify',responses,'.github/workflows/other.yml').stderr,/SOURCE_IDENTITY_UNCONFIRMED/);
  a.rendered.status='in_progress';
  const rejected=run('--verify',responses);
  assert.equal(rejected.status,1);
  assert.match(rejected.stderr,/REQUIRED_JOB_UNCONFIRMED/);
  assert.equal(existsSync(receipt),false);
 }finally{f.close();}
});

for(const profile of ['routine','full'] as const){
 test(profile+' rejects missing, malformed and contradictory immutable image outputs',async()=>{
  for(const field of ['identity','build-id','compiled-id','image-id','image-artifact-id','manifest-sha256']){
   for(const value of [undefined,'',true,[],{},'not valid!','\n']){
    const a=attempt(profile),outputs=a.needs.rendered.outputs as Record<string,unknown>;
    if(value===undefined)delete outputs[field];else outputs[field]=value;
    await assert.rejects(a.verify(),field+':'+String(value));
   }
  }
  for(const [field,value] of [['build-id','synthetic_build'+String.fromCharCode(10)],['image-id','sha256:'+'d'.repeat(64)+String.fromCharCode(10)],['manifest-sha256','e'.repeat(64)+String.fromCharCode(10)],['image-artifact-id','601'],['image-artifact-id','0602'],['image-artifact-id','9007199254740992']]){
   const a=attempt(profile);a.needs.rendered.outputs[field]=value;await assert.rejects(a.verify());
  }
 });
 test(profile+' rejects failed, skipped, missing or duplicate export/upload/cleanup evidence',async()=>{
  for(const name of ['Export immutable image bundle from the canonical Actions attempt','Publish exact immutable image bundle','Clean exported image archive after artifact handoff']){
   for(const mutation of ['failed','skipped','missing','duplicate']){
    const a=attempt(profile),step=a.rendered.steps.find(row=>row.name===name)!;
    assert.ok(step,'fixture must use actual workflow step');
    if(mutation==='missing')a.rendered.steps=a.rendered.steps.filter(row=>row!==step);
    else if(mutation==='duplicate')a.rendered.steps.push({...step});
    else step.conclusion=mutation==='failed'?'failure':'skipped';
    await assert.rejects(a.verify(),/NAMED_STEP_EVIDENCE_UNCONFIRMED/);
   }
  }
 });
 test(profile+' rejects image artifact identity, expiry, digest and exact-attempt mismatches',async()=>{
  const changes=[{id:601},{id:'602'},{name:'other'},{expired:true},{expired:'false'},{size_in_bytes:0},{digest:'sha256:bad'},{digest:'sha256:'+'a'.repeat(64)+String.fromCharCode(10)},
   {name:'lifeos-ci-image-v2-'+sha+'-51-1'}];
  for(const change of changes){const a=attempt(profile,{attempt:2});Object.assign(a.image,change);await assert.rejects(a.verify(),/NAMED_ARTIFACT_UNCONFIRMED/);}
  for(const change of [{id:52},{head_sha:'b'.repeat(40)},{head_branch:'feature'},{repository_id:1},{head_repository_id:1}]){
   const a=attempt(profile);Object.assign(a.image.workflow_run,change);await assert.rejects(a.verify(),/NAMED_ARTIFACT_UNCONFIRMED/);
  }
 });
}

test('manual main full qualification retains image ID and compiled proof but never an image handoff',async()=>{
 const a=attempt('full',{event:'workflow_dispatch'});await a.verify();
 assert.deepEqual(a.calls,[attemptUrl(51,1),'/actions/artifacts/601']);
 await assert.rejects(attempt('routine',{event:'workflow_dispatch'}).verify(),/POLICY_EVIDENCE_UNCONFIRMED/);
 for(const field of ['image-artifact-id','manifest-sha256']){
  const changed=attempt('full',{event:'workflow_dispatch'});changed.needs.rendered.outputs[field]='forbidden';
  await assert.rejects(changed.verify(),/UNEXPECTED_IMAGE_EVIDENCE/);
 }
 for(const name of ['Export immutable image bundle from the canonical Actions attempt','Publish exact immutable image bundle']){
  const changed=attempt('full',{event:'workflow_dispatch'});changed.rendered.steps.find(row=>row.name===name)!.conclusion='success';
  await assert.rejects(changed.verify(),/NAMED_STEP_EVIDENCE_UNCONFIRMED/);
 }
 for(const field of ['image-artifact-id','manifest-sha256'])for(const value of [false,0,null,[],{}]){
  const changed=attempt('full',{event:'workflow_dispatch'});(changed.needs.rendered.outputs as Record<string,unknown>)[field]=value;
  await assert.rejects(changed.verify(),/UNEXPECTED_IMAGE_EVIDENCE/);
 }
 const cleanup=attempt('full',{event:'workflow_dispatch'});
 cleanup.rendered.steps.find(row=>row.name==='Clean exported image archive after artifact handoff')!.conclusion='skipped';
 await assert.rejects(cleanup.verify(),/NAMED_STEP_EVIDENCE_UNCONFIRMED/);
 const noBuild=attempt('full',{event:'workflow_dispatch'});delete noBuild.needs.rendered.outputs['compiled-id'];await assert.rejects(noBuild.verify());
 const unsupported=attempt('full');
 await assert.rejects(gate.verifyAttempt(unsupported.identity,unsupported.needs,unsupported.api,async()=>{},'pull_request' as any),/ATTEMPT_EVENT_UNCONFIRMED/);
});
