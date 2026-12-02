import test from 'node:test';
import assert from 'node:assert/strict';
import {RequirementMutationSession,fetchRequirementRead,makeRequirementCommand,readRequirementItem} from '../src/requirements-candidate/client.ts';
const binding={ownerId:'requirements-owner',spaceId:'requirements-space'},fields={title:'Synthetic draft',body:'Private input',phaseId:'foundation',priority:'P3',plannedStartOn:null,plannedEndOn:null} as const;
const id='00000000-0000-4000-8000-000000000001',sourceId='00000000-0000-4000-8000-000000000002';
const item=(revision=1)=>({id,sourceId,revision,fields:{...fields,title:'Synthetic draft'},baselineBinding:null,baselineConflict:false,requirement:{}});
function store(){const values=new Map<string,string>();return{getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>{values.set(k,v);},removeItem:(k:string)=>{values.delete(k);},values};}
const response=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
test('requirement reader accepts saved update times, explicit baseline null and legacy items',()=>{
 const updatedAt='2026-12-01T08:00:00.000Z';
 const baseline={...item(0),id:'LO-REQ-001',sourceId:null,baselineBinding:{baselineVersion:'fixture-v1',itemVersion:1,digest:'a'.repeat(64)}};
 assert.equal(readRequirementItem({...item(),updatedAt}).updatedAt,updatedAt);
 assert.equal(readRequirementItem({...baseline,updatedAt:null}).updatedAt,null);
 assert.deepEqual(readRequirementItem(item()),item());
 for(const invalid of [null,123,'2026-12-01','2026-02-30T08:00:00.000Z'])assert.throws(()=>readRequirementItem({...item(),updatedAt:invalid}));
 assert.throws(()=>readRequirementItem({...baseline,updatedAt}));
 assert.throws(()=>readRequirementItem({...item(),updatedAt,ownerId:binding.ownerId}),{code:'UNKNOWN_FIELD'});
});
test('requirements client freezes exact unknown command and recovers receipt plus authoritative get before clearing secondary retention',async()=>{
 const storage=store(),updatedAt='2026-12-01T08:00:00.000Z',calls:{url:string;body:string|null;key:string|null}[]=[],command=makeRequirementCommand(binding,null,fields,'requirements-client-command');let fail=true;
 const session=new RequirementMutationSession({binding,storage,fetcher:async(url,init)=>{calls.push({url,body:init?.body as string??null,key:new Headers(init?.headers).get('idempotency-key')});if(fail){fail=false;throw Error('unknown response');}return init?.method==='GET'?response({entry:{...item(),updatedAt}}):response({entry:item(),duplicate:true});}});
 await session.submit(command);assert.equal(session.getSnapshot().phase,'uncertain');assert.equal(storage.values.size,1);
 (fields as {title:string}).title='Changed mutable input';await session.retry();(fields as {title:string}).title='Synthetic draft';
 assert.equal(calls[0].body,calls[1].body);assert.equal(calls[0].key,calls[1].key);assert.equal(calls[2].url,'/api/platform/personal/requirements/'+id+'?include=updatedAt');assert.equal(session.getSnapshot().phase,'saved');assert.equal(session.getSnapshot().observed?.updatedAt,updatedAt);assert.equal(storage.values.size,0);
});
test('a known old-server query rejection retries only the independent GET and settles without an update time',async()=>{
 const calls:{url:string;method:string|undefined}[]=[],storage=store();
 const legacy=new RequirementMutationSession({binding,storage,fetcher:async(url,init)=>{
  calls.push({url,method:init?.method});
  if(init?.method==='POST')return response({entry:item(),duplicate:false},201);
  if(url.includes('?'))return response({error:{code:'INVALID_QUERY'}},400);
  return response({entry:item()});
 }});
 await legacy.submit(makeRequirementCommand(binding,null,fields,'requirements-legacy-query'));
 const url='/api/platform/personal/requirements';
 assert.deepEqual(calls,[{url,method:'POST'},{url:url+'/'+id+'?include=updatedAt',method:'GET'},{url:url+'/'+id,method:'GET'}]);
 assert.equal(legacy.getSnapshot().phase,'saved');
 assert.equal(legacy.getSnapshot().observed?.updatedAt,undefined);assert.equal(storage.values.size,0);
});
test('requirement reads preserve unrelated errors and canceled requests without a fallback',async()=>{
 const coded={error:{code:'INVALID_QUERY'}},abort=new AbortController();abort.abort();
 const cases=[[400,{error:{code:'INVALID_ID'}}],[401,coded],[403,coded],[503,coded],[400,null],[400,coded,abort.signal]] as const;
 for(const [status,payload,signal] of cases){
  let reads=0;
  const result=await fetchRequirementRead('snapshot',async()=>{reads++;return response(payload,status);},signal);
  assert.equal(reads,1);assert.equal(result.status,status);assert.deepEqual(await result.json(),payload);
 }
 let reads=0;
 await assert.rejects(fetchRequirementRead('snapshot',async()=>{reads++;throw Error('offline');}),/offline/);
 assert.equal(reads,1);
});
test('receipt alone, unreadable readback, cancelled or changed-owner replies remain unknown and never claim saved',async()=>{
 for(const problem of ['readback','foreign','abort']){
  const storage=store();let active=true,session:RequirementMutationSession;
  session=new RequirementMutationSession({binding,storage,assertBinding:()=>active,fetcher:async(_url,init)=>{if(problem==='foreign'){active=false;return response({entry:item(),duplicate:false});}if(problem==='abort'){session.cancel();return response({entry:item(),duplicate:false});}if(init?.method==='GET')throw Error('read failed');return response({entry:item(),duplicate:false});}});
  await session.submit(makeRequirementCommand(binding,null,fields,'requirements-unknown-'+problem));assert.equal(session.getSnapshot().phase,'uncertain');assert.equal(session.getSnapshot().saved,null);assert.equal(storage.values.size,1);
 }
});
test('rejected initial conflict clears command but unknown replay rejection retains the original frozen command',async()=>{
 const s=store(),initial=new RequirementMutationSession({binding,storage:s,fetcher:async()=>response({error:{code:'REVISION_CONFLICT'}},409)});
 await initial.submit(makeRequirementCommand(binding,null,fields,'requirements-initial-conflict'));assert.equal(initial.getSnapshot().phase,'rejected');assert.equal(s.values.size,0);
 let lost=true;const second=new RequirementMutationSession({binding,storage:s,fetcher:async()=>{if(lost){lost=false;throw Error();}return response({error:{code:'BASELINE_CONFLICT'}},409);}});
 await second.submit(makeRequirementCommand(binding,null,fields,'requirements-replay-conflict'));await second.retry();assert.equal(second.getSnapshot().phase,'uncertain');assert.equal(s.values.size,1);
});
test('recovery is scoped to owner and space; denied secondary storage prevents a new write; immutable extra fields rejected',async()=>{
 const storage=store(),first=new RequirementMutationSession({binding,storage,fetcher:async()=>{throw Error();}});await first.submit(makeRequirementCommand(binding,null,fields,'requirements-retained-1'));
 const resumed=new RequirementMutationSession({binding,storage});assert.equal(resumed.getSnapshot().phase,'uncertain');
 const foreign=new RequirementMutationSession({binding:{...binding,ownerId:'another-owner'},storage});assert.equal(foreign.getSnapshot().phase,'idle');
 let calls=0;const denied=new RequirementMutationSession({binding,storage:{getItem:()=>null,setItem:()=>{throw Error();},removeItem:()=>{}},fetcher:async()=>{calls++;return response({});}});
 await denied.submit(makeRequirementCommand(binding,null,fields,'requirements-denied-1'));assert.equal(calls,0);assert.equal(denied.getSnapshot().phase,'rejected');
 assert.throws(()=>makeRequirementCommand(binding,null,{...fields,evidence:[]} as typeof fields,'requirements-forged-1'));
});

test('old PATCH omission accepts preserved workflow and unknown retry rereads newer workflow without changing its command',async()=>{
 const workflow={state:'in_progress',purpose:'保存业务用途',nextStep:'继续当前需求'},newer={...workflow,state:'blocked',nextStep:'等待资料'},storage=store(),calls:string[]=[];
 const command=makeRequirementCommand(binding,id,fields,'requirements-workflow-old-patch',1,null);let lost=true;
 const session=new RequirementMutationSession({binding,storage,fetcher:async(url,init)=>{if(init?.method==='PATCH'){calls.push(String(init.body));if(lost){lost=false;throw Error('lost after commit');}return response({entry:{...item(2),fields:{...fields,workflow}},duplicate:true});}return response({entry:{...item(3),fields:{...fields,workflow:newer}}});}});
 await session.submit(command);assert.equal(session.getSnapshot().phase,'uncertain');await session.retry();assert.equal(session.getSnapshot().phase,'saved');assert.equal(calls[0],calls[1]);assert.equal(JSON.parse(calls[0]).fields.workflow,undefined);assert.equal(session.getSnapshot().observed!.fields.workflow?.state,'blocked');assert.equal(storage.values.size,0);
});
test('explicit workflow command survives retained recovery and requires exact workflow in its receipt and same-revision readback',async()=>{
 const workflow={state:'planned',purpose:'保存用途',nextStep:'下一步'} as const,command=makeRequirementCommand(binding,null,{...fields,workflow},'requirements-workflow-new-command');
 for(const mismatch of ['receipt','readback']){
  const storage=store(),session=new RequirementMutationSession({binding,storage,fetcher:async(_url,init)=>response(init?.method==='GET'?{entry:{...item(),fields:{...fields,workflow:{...workflow,purpose:mismatch==='readback'?'wrong':workflow.purpose}}}}:{entry:{...item(),fields:{...fields,workflow:{...workflow,purpose:mismatch==='receipt'?'wrong':workflow.purpose}}},duplicate:false})});
  await session.submit(command);assert.equal(session.getSnapshot().phase,'uncertain');assert.equal(storage.values.size,1);assert.deepEqual(new RequirementMutationSession({binding,storage}).getSnapshot().pending!.body.fields.workflow,workflow);
  const resumed=new RequirementMutationSession({binding,storage,fetcher:async(_url,init)=>response(init?.method==='GET'?{entry:{...item(),fields:{...fields,workflow}}}:{entry:{...item(),fields:{...fields,workflow}},duplicate:true})});await resumed.retry();assert.equal(resumed.getSnapshot().phase,'saved');assert.deepEqual(resumed.getSnapshot().observed!.fields.workflow,workflow);assert.equal(storage.values.size,0);
 }
});
