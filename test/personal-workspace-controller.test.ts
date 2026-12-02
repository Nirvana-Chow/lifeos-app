import{test}from'node:test';import assert from'node:assert/strict';import{makePersonalCommand}from'../src/personal-candidate/client.ts';import{normalizePersonalFields}from'../src/personal-candidate/business.ts';import{validateInbox,validateTodo}from'../src/platform/domain.ts';import{PersonalWorkspaceController}from'../src/personal-candidate/workspace-controller.ts';
const id='11111111-1111-4111-8111-111111111111',sourceId='22222222-2222-4222-8222-222222222222';
function fixture(allowedTypes:unknown=['todo'],now=()=>0){let entry:any={createdAt:'2026-10-27T00:00:00Z',updatedAt:'2026-10-27T00:00:00Z',id,kind:'todo',draft:{title:'Fixture',notes:'Preserved',dueOn:null,status:'open'},source:{id:sourceId,system:'website',externalId:id,version:1,asOf:'2026-10-27T00:00:00Z',original:{marker:'personal-manual-v1',spaceId:'fixture-space',type:'todo',input:{}}},revision:3,syncState:'draft',externalStatus:null};const extras:any[]=[],receipts=new Map<string,any>();let authenticated=true,writable=true,truncate=false,lose=false,reads=0,detailReads=0,readbackAvailable=true,space='fixture-space',badSource=false;const writes:{key:string;body:any}[]=[],storage=new Map<string,string>();const response=(v:unknown,status=200)=>new Response(JSON.stringify(v),{status});
 const fetcher=async(input:RequestInfo|URL,init?:RequestInit)=>{const path=String(input);if(path.endsWith('availability'))return response({configured:true,loginAllowed:true,transport:'ssh-loopback',origin:'http://127.0.0.1:3331'});if(path.endsWith('status'))return authenticated?response({scope:'personal-manual-candidate',ownerId:'fixture-owner',spaceId:space,storageVerified:true,writable,allowedTypes}):response({},401);if(path.includes('/overview')){reads++;return response({items:[entry,...extras],total:1+extras.length,scope:'full-current-snapshot',truncated:truncate,today:'2026-10-27',observedAt:'2026-10-27T00:00:00Z'});}if(init?.method==='PATCH'||init?.method==='POST'&&path.endsWith('/todo')){const key=new Headers(init.headers).get('idempotency-key')!,body=JSON.parse(String(init.body));const duplicate=writes.some(w=>w.key===key);writes.push({key,body});if(!duplicate)entry=init?.method==='POST'?{...entry,id:'44444444-4444-4444-8444-444444444444',revision:1,draft:validateTodo(body.fields),source:{...entry.source,externalId:'44444444-4444-4444-8444-444444444444',original:{marker:'personal-manual-v1',spaceId:'fixture-space',type:'todo',input:body}}}:{...entry,draft:validateTodo(body.fields),revision:body.expectedRevision+1};if(!duplicate)receipts.set(key,structuredClone(entry));if(lose){lose=false;throw Error('connection lost after commit');}return response({entry:badSource?{...entry,source:{...entry.source,id:'55555555-5555-4555-8555-555555555555'}}:receipts.get(key),duplicate});}if(path==='/api/platform/personal/todo/'+entry.id&&!init?.method){detailReads++;return readbackAvailable?response({entry}):response({},503);}if(path.endsWith('sign-out'))return response({success:true});throw Error('unexpected '+path);};
 const controller=new PersonalWorkspaceController({fetcher,origin:'http://127.0.0.1:3331',today:()=> '2026-10-27',key:()=>crypto.randomUUID(),now,storage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>{storage.set(k,v);},removeItem:k=>{storage.delete(k);}}});return{externalEdit:()=>{entry={...entry,revision:entry.revision+1,draft:{...entry.draft,title:'Newer remote title',notes:'Newer remote body'}};},addEntry:(entry:any)=>extras.push(entry),changeSpace:()=>space='different-space',badSource:()=>badSource=true,controller,fetcher,writes,storage,setAuth:(v:boolean)=>authenticated=v,setWritable:(v:boolean)=>writable=v,setTruncated:()=>truncate=true,lose:()=>lose=true,reads:()=>reads,detailReads:()=>detailReads,setReadback:(value:boolean)=>readbackAvailable=value};}
test('controller reads full real endpoint and patches expected revision preserving fields',async()=>{const f=fixture();await f.controller.refresh();assert.equal(f.controller.getSnapshot().state.status,'ready');await f.controller.setTaskStatus({id,revision:3},'done');assert.equal(f.writes.length,1);assert.deepEqual(f.writes[0].body,{spaceId:'fixture-space',confirmed:true,expectedRevision:3,fields:{title:'Fixture',notes:'Preserved',dueOn:null,status:'done'}});const s=f.controller.getSnapshot();assert.equal(s.state.status==='ready'&&s.state.data.tasks[0].revision,4);});
test('expired session, disabled writes, stale row and incomplete snapshot never submit',async()=>{for(const mode of['auth','write','stale','truncate']){const f=fixture();await f.controller.refresh();if(mode==='auth')f.setAuth(false);if(mode==='write')f.setWritable(false);if(mode==='truncate'){f.setTruncated();await f.controller.refresh();}await f.controller.setTaskStatus({id,revision:mode==='stale'?2:3},'done');assert.equal(f.writes.length,0);}});
test('lost response keeps exact command/key; retry recovers receipt rather than fresh mutation',async()=>{const f=fixture();await f.controller.refresh();f.lose();await f.controller.setTaskStatus({id,revision:3},'done');assert.equal(f.controller.getSnapshot().uncertain,true);await f.controller.setTaskStatus({id,revision:3},'open');assert.equal(f.writes.length,1);await f.controller.retry();assert.equal(f.writes.length,2);assert.deepEqual(f.writes[0],f.writes[1]);assert.equal(f.storage.size,0);assert.equal(f.controller.getSnapshot().state.status,'ready');});
test('batch status verifies the selected target and preserves the existing Todo fields',async()=>{
 const f=fixture(),{controller}=f;
 await controller.refresh();
 assert.equal(controller.describeBatchStatus({id,revision:3},'open'),null);
 const target=controller.describeBatchStatus({id,revision:3},'done')!;
 const command=controller.prepareBatchStatus(target,'done')!;
 assert.equal(await controller.saveBatchStatus(target,command,false,'cancelled'),'unknown');
 assert.equal(f.writes.length,0);
 assert.equal(await controller.saveBatchStatus(target,command,false,'done'),'verified');
 assert.deepEqual(f.writes[0],{key:command.key,body:command.body});
 const written=validateTodo(f.writes[0].body.fields);
 assert.equal(written.notes,'Preserved');
 assert.equal(written.status,'done');
 assert.equal(controller.describeBatchStatus({id,revision:3},'open'),null);
 const reopened=controller.describeBatchStatus({id,revision:4},'open')!;
 const reopenCommand=controller.prepareBatchStatus(reopened,'open')!;
 assert.equal(await controller.saveBatchStatus(reopened,reopenCommand,false,'open'),'verified');
 assert.equal(f.writes[1].body.expectedRevision,4);
 assert.equal(f.writes[1].body.fields.status,'open');
});
test('batch status rechecks owner, space and write access after confirmation, and normal retry cannot send it',async()=>{
 for(const deny of ['owner','space','write'] as const){
  const f=fixture();await f.controller.refresh();
  const target=f.controller.describeBatchStatus({id,revision:3})!;
  const command=f.controller.prepareBatchStatus(target)!;
  if(deny==='owner')f.setAuth(false);
  if(deny==='space')f.changeSpace();
  if(deny==='write')f.setWritable(false);
  assert.equal(await f.controller.saveBatchStatus(target,command,false),'unknown');
  assert.equal(f.writes.length,0);
  assert.equal(f.controller.getEditorBinding(),null);
 }
 const f=fixture();await f.controller.refresh();
 const target=f.controller.describeBatchStatus({id,revision:3})!;
 const command=f.controller.prepareBatchStatus(target)!;
 f.lose();
 assert.equal(await f.controller.saveBatchStatus(target,command,false),'unknown');
 assert.equal(await f.controller.retry(),null);
 assert.equal(f.writes.length,1);
 f.setAuth(false);
 assert.equal(await f.controller.saveBatchStatus(target,command,true),'unknown');
 assert.equal(f.writes.length,1);
 assert.equal(f.storage.size,1);
});
test('suspend clears cached private rows and logout does not depend on business writes',async()=>{const f=fixture();await f.controller.refresh();f.controller.suspend();assert.deepEqual(f.controller.getSnapshot().state,{status:'unknown'});await f.controller.setTaskStatus({id,revision:3},'done');assert.equal(f.writes.length,0);f.setWritable(false);await f.controller.logout();assert.equal(f.controller.getSnapshot().access.authenticated,false);});
test('double click serializes during permission preflight',async()=>{const f=fixture();await f.controller.refresh();await Promise.all([f.controller.setTaskStatus({id,revision:3},'done'),f.controller.setTaskStatus({id,revision:3},'done')]);assert.equal(f.writes.length,1);});
test('cancel or suspend settles a held permission preflight before its late response and sends zero writes',async()=>{
 for(const stop of ['cancel','suspend'] as const)for(const stage of ['fetch','body']){const f=fixture();let delay=false,release!:()=>void,entered!:()=>void,signal:AbortSignal|undefined;const seen=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>release=r);const c=new PersonalWorkspaceController({fetcher:async(input,init)=>{if(delay&&String(input).endsWith('/status')){signal=init?.signal??undefined;entered();if(stage==='fetch')await gate;else{const response=await f.fetcher(input,init),json=response.json.bind(response);response.json=async()=>{await gate;return json();};return response;}}return f.fetcher(input,init);},origin:'http://127.0.0.1:3331',today:()=> '2026-10-27',key:()=>crypto.randomUUID()});await c.refresh();delay=true;let settled=false;const pending=c.saveTask({id,revision:3},{title:'Retained draft',text:'Keep',date:'',status:'done'}).then(result=>{settled=true;return result;});await seen;c[stop]();await new Promise<void>(r=>setImmediate(r));
 try{assert.equal(settled,true,'Cancellation must finish without releasing preflight');assert.equal(signal?.aborted,true);assert.equal(await pending,null);assert.equal(c.getSnapshot().saving,false);assert.equal(c.getSnapshot().uncertain,false);assert.equal(f.writes.length,0);}finally{release();await pending;}await new Promise<void>(r=>setImmediate(r));assert.equal(f.writes.length,0);
 }
});

test('verified status exposes exactly the allowed record types and clears them when suspended',async()=>{
 for(const allowedTypes of [['todo','journal'],['todo','journal','project','domain','topic']]){
  const f=fixture(allowedTypes);await f.controller.refresh();const snapshot=f.controller.getSnapshot();
  assert.equal(snapshot.state.status,'ready');assert.equal(snapshot.access.writable,true);assert.deepEqual(snapshot.access.allowedTypes,allowedTypes);
  f.controller.suspend();assert.equal(f.controller.getSnapshot().access.allowedTypes,undefined);
 }
});
test('unknown or malformed status type capabilities never reach an editable workspace',async()=>{
 for(const allowedTypes of [null,['todo','future'],['todo',null]]){
  const f=fixture(allowedTypes);await f.controller.refresh();const snapshot=f.controller.getSnapshot();
  assert.equal(snapshot.state.status,'error');assert.equal(snapshot.access.writable,false);assert.equal(snapshot.access.allowedTypes,undefined);
 }
});

// Catches an overview reload after a receipt, a lost Promise result, or PATCH identity loss.
test('saveTask edits from verified revision and applies only its receipt without loading or another overview',async()=>{
 const f=fixture();await f.controller.refresh();const states:string[]=[];f.controller.subscribe(()=>states.push(f.controller.getSnapshot().state.status));
 const original=f.controller.getTaskEntry({id,revision:3})!;
 const saved=await f.controller.saveTask({id,revision:3},{title:'Changed',text:'New notes',date:'2026-11-04',status:'in_progress'});
 assert.equal(saved?.id,id);assert.equal(saved?.revision,4);assert.deepEqual(saved?.source,original.source);
 assert.deepEqual(f.writes[0].body.fields,{title:'Changed',notes:'New notes',dueOn:'2026-11-04',status:'in_progress'});
 assert.equal(f.reads(),1);assert.equal(states.includes('loading'),false);assert.equal(states.includes('unknown'),false);
 assert.equal(f.controller.getTaskEntry({id,revision:3}),null);assert.equal(f.controller.getTaskEntry({id,revision:4})?.draft&&validateTodo(f.controller.getTaskEntry({id,revision:4})!.draft).title,'Changed');
});
test('create explicitly uses POST while missing, stale and readonly edits never create',async()=>{
 const f=fixture();await f.controller.refresh();
 for(const target of [{id:'33333333-3333-4333-8333-333333333333',revision:3},{id,revision:2}])assert.equal(await f.controller.saveTask(target,{title:'Bad',text:'',date:'',status:'open'}),null);
 assert.equal(f.writes.length,0);
 const saved=await f.controller.saveTask(null,{title:'Created',text:'Manual',date:'',status:'open'});
 assert.equal(saved?.revision,1);assert.equal('expectedRevision'in f.writes[0].body,false);assert.equal(f.reads(),1);assert.equal(f.detailReads(),1);
 f.setWritable(false);await f.controller.saveTask(null,{title:'Denied',text:'',date:'',status:'open'});assert.equal(f.writes.length,1);
});
test('creation with a known receipt recovers with an independent read and no repeat POST',async()=>{
 const f=fixture();await f.controller.refresh();f.setReadback(false);
 assert.equal(await f.controller.saveTask(null,{title:'Retained create',text:'',date:'',status:'open'}),null);
 assert.equal(f.controller.getSnapshot().uncertain,true);
 assert.equal(f.writes.length,1);
 assert.equal(f.detailReads(),1);
 f.setReadback(true);
 assert.equal((await f.controller.retry())?.revision,1);
 assert.equal(f.detailReads(),2);
 assert.equal(f.writes.length,1);
});
test('undo uses receipt revision and previous status within 10 seconds, never a stale whole draft',async()=>{
 let now=100;const f=fixture(['todo'],()=>now);await f.controller.refresh();
 await f.controller.setTaskStatus({id,revision:3},'in_progress');await f.controller.setTaskStatus({id,revision:4},'done');
 assert.equal(f.controller.getSnapshot().undoDeadline,10100);now=10099;await f.controller.undoTaskStatus();
 assert.equal(f.writes[2].body.expectedRevision,5);assert.equal(f.writes[2].body.fields.status,'in_progress');assert.equal(f.writes[2].body.fields.notes,'Preserved');assert.equal(f.controller.getSnapshot().undoDeadline,null);assert.equal(f.reads(),1);
});
test('undo expires at the boundary and is invalidated by editing, refresh or suspension',async()=>{
 for(const mode of ['deadline','edit','refresh','suspend']){let now=0;const f=fixture(['todo'],()=>now);await f.controller.refresh();await f.controller.setTaskStatus({id,revision:3},'done');
 if(mode==='deadline')now=10000;if(mode==='edit')await f.controller.saveTask({id,revision:4},{title:'Latest',text:'Latest body',date:'',status:'done'});if(mode==='refresh')await f.controller.refresh();if(mode==='suspend')f.controller.suspend();const count=f.writes.length;await f.controller.undoTaskStatus();assert.equal(f.writes.length,count);assert.equal(f.controller.getSnapshot().undoDeadline,null);}
});
test('lost edit receipt retries the same PATCH locally without fetching overview',async()=>{
 const f=fixture();await f.controller.refresh();f.lose();assert.equal(await f.controller.saveTask({id,revision:3},{title:'Changed',text:'Body',date:'',status:'done'}),null);assert.equal(f.controller.getSnapshot().uncertain,true);
 await f.controller.retry();assert.deepEqual(f.writes[0],f.writes[1]);assert.equal(f.reads(),1);assert.equal(f.controller.getTaskEntry({id,revision:4})?.draft&&validateTodo(f.controller.getTaskEntry({id,revision:4})!.draft).title,'Changed');
});

test('related entries retain stable source/version references and foreign bindings are rejected',async()=>{
 const f=fixture(['todo','project']);const projectId='66666666-6666-4666-8666-666666666666',projectSource='77777777-7777-4777-8777-777777777777';
 f.addEntry({id:projectId,kind:'inbox',draft:{title:'Project',text:'',occurredOn:null,disposition:'reference',personal:{type:'project',stage:'active',purpose:null,nextStep:'',domain:null,topics:[]}},source:{id:projectSource,system:'website',externalId:projectId,version:1,asOf:'2026-10-27T00:00:00Z',original:{marker:'personal-manual-v1',spaceId:'fixture-space',type:'project',input:{}}},revision:2,syncState:'draft',externalStatus:null});
 await f.controller.refresh();assert.equal(f.controller.getRelationOptions().project.length,1);
 const personal={domain:null,topics:[],project:{id:projectId,sourceId:projectSource,revision:2}};
 await f.controller.saveTask({id,revision:3},{title:'Related',text:'Keep',date:'',status:'open',personal});
 assert.deepEqual(f.writes[0].body.fields.personal,personal);assert.equal(f.controller.getRelationOptions().project[0].revision,2);
 const options=f.controller.getRelationOptions();options.project[0].revision=999;assert.equal(f.controller.getRelationOptions().project[0].revision,2);
 assert.equal(await f.controller.saveTask({id,revision:4},{title:'Foreign relation',text:'',date:'',status:'open',personal:{...personal,project:{...personal.project,sourceId:'88888888-8888-4888-8888-888888888888'}}}),null);assert.equal(f.writes.length,1);
 f.changeSpace();assert.equal(await f.controller.saveTask({id,revision:4},{title:'Other space',text:'',date:'',status:'open'}),null);assert.equal(f.writes.length,1);assert.equal(f.controller.getSpaceId(),null);
});
test('a source-changing receipt never replaces the trusted row',async()=>{
 const f=fixture();await f.controller.refresh();f.badSource();assert.equal(await f.controller.saveTask({id,revision:3},{title:'Changed',text:'',date:'',status:'done'}),null);assert.equal(f.controller.getTaskEntry({id,revision:3})?.source.id,sourceId);assert.match(f.controller.getSnapshot().mutationError??'',/来源/);
});
test('retained uncertain request can recover after suspend and authoritative reread',async()=>{
 const f=fixture();await f.controller.refresh();f.lose();await f.controller.saveTask({id,revision:3},{title:'Changed',text:'',date:'',status:'done'});f.controller.suspend();await f.controller.refresh();assert.equal(f.controller.getSnapshot().uncertain,true);await f.controller.retry();assert.equal(f.controller.getSnapshot().uncertain,false);assert.equal(f.writes.length,2);assert.deepEqual(f.writes[0],f.writes[1]);assert.equal(f.controller.getTaskEntry({id,revision:4})?.revision,4);
});
test('pure status cell save is undoable, subsequent text edit invalidates that undo',async()=>{
 const f=fixture();await f.controller.refresh();await f.controller.saveTask({id,revision:3},{title:'Fixture',text:'Preserved',date:'',status:'done'});assert.equal(f.controller.getSnapshot().undoDeadline,10000);await f.controller.undoTaskStatus();assert.equal(f.writes[1].body.fields.status,'open');
 await f.controller.saveTask({id,revision:5},{title:'Latest',text:'Edited text',date:'',status:'done'});assert.equal(f.controller.getSnapshot().undoDeadline,null);await f.controller.undoTaskStatus();assert.equal(f.writes.length,3);assert.equal(f.writes[2].body.fields.notes,'Edited text');
});

test('unknown older receipt confirms the original key without replacing newer content and unlocks later edits',async()=>{
 const f=fixture();await f.controller.refresh();f.lose();await f.controller.saveTask({id,revision:3},{title:'Old command',text:'Old body',date:'',status:'done'});f.externalEdit();f.controller.suspend();await f.controller.refresh();
 await f.controller.retry();const current=f.controller.getTaskEntry({id,revision:5});assert.equal(current?.revision,5);assert.equal(current&&validateTodo(current.draft).notes,'Newer remote body');assert.equal(f.controller.getSnapshot().uncertain,false);assert.equal(f.storage.size,0);assert.equal(f.writes.length,2);assert.deepEqual(f.writes[0],f.writes[1]);
 const saved=await f.controller.saveTask({id,revision:5},{title:'Next edit',text:'Newer remote body',date:'',status:'done'});assert.equal(saved?.revision,6);assert.equal(f.writes[2].body.expectedRevision,5);assert.notEqual(f.writes[2].key,f.writes[0].key);
});

test('shared pending journal/project/domain/topic commands recover their original type and unlock todo saves',async()=>{
 const recordId='99999999-9999-4999-8999-999999999999',recordSource='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
 for(const type of ['journal','project','domain','topic'] as const){for(const create of [false,true]){
  const f=fixture(['todo','journal','project','domain','topic']);
  const personal=type==='project'?{type,stage:'active',purpose:null,nextStep:'Next',domain:null,topics:[]}:type==='domain'||type==='topic'?{type}:undefined;
  const fields={title:'Recovered '+type,text:'Retained text',occurredOn:null,...(personal?{personal}:{})};
  const command=makePersonalCommand({ownerId:'fixture-owner',spaceId:'fixture-space'},type,create?null:recordId,fields,'retained-'+type+'-'+create,true,create?undefined:2);
  const draft=validateInbox({...normalizePersonalFields(type,fields),disposition:'reference'}),entry={id:recordId,kind:'inbox',draft,source:{id:recordSource,system:'website',externalId:recordId,version:1,asOf:'2026-10-27T00:00:00Z',original:{marker:'personal-manual-v1',spaceId:'fixture-space',type,input:create?command.body:{}}},revision:create?1:2,syncState:'draft',externalStatus:null};
  if(!create)f.addEntry(entry);const saved={...entry,revision:create?1:3};f.storage.set('lifeos.personal.pending.v1:fixture-owner:fixture-space',JSON.stringify(command));
  const recovered:{url:string;key:string;body:unknown;method:string}[]=[];
  const controller=new PersonalWorkspaceController({fetcher:async(input,init)=>{if(String(input)==='/api/platform/personal/'+type+(create?'':'/'+recordId)){recovered.push({url:String(input),key:new Headers(init?.headers).get('idempotency-key')!,body:JSON.parse(String(init?.body)),method:init?.method??''});return new Response(JSON.stringify({entry:saved,duplicate:true}),{status:create?201:200});}return f.fetcher(input,init);},origin:'http://127.0.0.1:3331',today:()=> '2026-10-27',key:()=>crypto.randomUUID(),storage:{getItem:k=>f.storage.get(k)??null,setItem:(k,v)=>{f.storage.set(k,v);},removeItem:k=>{f.storage.delete(k);}}});
  await controller.refresh();assert.equal(controller.getSnapshot().uncertain,true);const receipt=await controller.retry();assert.equal(receipt?.id,recordId);assert.equal(controller.getSnapshot().uncertain,false);assert.equal(f.storage.size,0);assert.deepEqual(recovered,[{url:'/api/platform/personal/'+type+(create?'':'/'+recordId),key:command.key,body:command.body,method:command.method}]);assert.equal(f.reads(),1);
  if(type!=='journal'){const relation=controller.getRelationOptions()[type];assert.equal(relation.length,1);assert.equal(relation[0].revision,create?1:3);}
  const next=await controller.saveTask({id,revision:3},{title:'Todo remains editable',text:'Preserved',date:'',status:'open'});assert.equal(next?.revision,4);assert.equal(f.writes.length,1);
 }}
});

test('a cancelled preflight cannot clear the saving state of a newer held attempt',async()=>{
 const f=fixture();let hold=false,release!:()=>void;const gate=new Promise<void>(r=>release=r);const c=new PersonalWorkspaceController({fetcher:async(input,init)=>{if(hold&&String(input).endsWith('/status'))await gate;return f.fetcher(input,init);},origin:'http://127.0.0.1:3331',today:()=> '2026-10-27',key:()=>crypto.randomUUID()});await c.refresh();hold=true;const fields={title:'New attempt',text:'Keep draft',date:'',status:'open' as const},old=c.saveTask({id,revision:3},fields);c.cancel();const next=c.saveTask({id,revision:3},fields);await old;await new Promise<void>(r=>setImmediate(r));
 try{assert.equal(c.getSnapshot().saving,true,'Old finally must not unlock a newer permission preflight');assert.equal(f.writes.length,0);}finally{c.cancel();release();await next;}
 assert.equal(f.writes.length,0);
});


test('saved planning is projected only after its individual authoritative readback',async()=>{
 const f=fixture();let reads=0,release!:()=>void;const gate=new Promise<void>(r=>release=r);
 const c=new PersonalWorkspaceController({fetcher:async(input,init)=>{if(String(input)==='/api/platform/personal/todo/'+id&&!init?.method){reads++;await gate;}return f.fetcher(input,init);},origin:'http://127.0.0.1:3331',today:()=> '2026-10-27',key:()=>crypto.randomUUID()});await c.refresh();
 const saving=c.saveTask({id,revision:3},{title:'Fixture',text:'Preserved',date:'',status:'open',plannedStartOn:'2030-11-05',plannedEndOn:'2030-11-10'});
 for(let i=0;i<8;i++)await new Promise<void>(r=>setImmediate(r));
 assert.equal(reads,1);const before=c.getSnapshot().state;assert.equal(before.status==='ready'&&before.data.tasks[0].plannedStartOn,null);release();assert.equal((await saving)?.revision,4);const after=c.getSnapshot().state;assert.equal(after.status==='ready'&&after.data.tasks[0].plannedStartOn,'2030-11-05');
});
test('failed planning readback keeps the old projection and requires refresh before any fresh write',async()=>{
 const f=fixture();const c=new PersonalWorkspaceController({fetcher:async(input,init)=>String(input)==='/api/platform/personal/todo/'+id&&!init?.method?Response.json({}, {status:503}):f.fetcher(input,init),origin:'http://127.0.0.1:3331',today:()=> '2026-10-27',key:()=>crypto.randomUUID()});await c.refresh();
 const fields={title:'Fixture',text:'Preserved',date:'',status:'open' as const,plannedStartOn:'2030-11-05',plannedEndOn:'2030-11-10'};assert.equal(await c.saveTask({id,revision:3},fields),null);const state=c.getSnapshot().state;assert.equal(state.status==='ready'&&state.data.tasks[0].plannedStartOn,null);assert.match(c.getSnapshot().mutationError??'',/回读/);await c.saveTask({id,revision:3},fields);assert.equal(f.writes.length,1);
});
test('a newer readback is projected without replacing it by the historical planning receipt',async()=>{
 const f=fixture();const c=new PersonalWorkspaceController({fetcher:async(input,init)=>{if(String(input)==='/api/platform/personal/todo/'+id&&!init?.method)f.externalEdit();return f.fetcher(input,init);},origin:'http://127.0.0.1:3331',today:()=> '2026-10-27',key:()=>crypto.randomUUID()});await c.refresh();const saved=await c.saveTask({id,revision:3},{title:'Fixture',text:'Preserved',date:'',status:'open',plannedStartOn:'2030-11-05',plannedEndOn:'2030-11-10'});assert.equal(saved?.revision,4);const state=c.getSnapshot().state;assert.equal(state.status==='ready'&&state.data.tasks[0].revision,5);assert.equal(state.status==='ready'&&state.data.tasks[0].title,'Newer remote title');
});
test('a malformed or source-swapped planning readback cannot reach the projection',async()=>{
 for(const mode of ['revision','source','body']){
  const f=fixture();const c=new PersonalWorkspaceController({fetcher:async(input,init)=>{const response=await f.fetcher(input,init);if(String(input)==='/api/platform/personal/todo/'+id&&!init?.method){const body=await response.json();if(mode==='revision')body.entry.revision=undefined;if(mode==='source')body.entry.source.id='55555555-5555-4555-8555-555555555555';if(mode==='body')body.entry.draft.plannedEndOn='2030-11-11';return Response.json(body);}return response;},origin:'http://127.0.0.1:3331',today:()=> '2026-10-27',key:()=>crypto.randomUUID()});await c.refresh();assert.equal(await c.saveTask({id,revision:3},{title:'Fixture',text:'Preserved',date:'',status:'open',plannedStartOn:'2030-11-05',plannedEndOn:'2030-11-10'}),null);const state=c.getSnapshot().state;assert.equal(state.status==='ready'&&state.data.tasks[0].plannedStartOn,null);assert.match(c.getSnapshot().mutationError??'',/回读/);
 }
});
test('cancelling a held planning readback settles without rendering late saved dates or submitting another write',async()=>{
 const f=fixture();let started=false,release!:()=>void;const gate=new Promise<void>(r=>release=r);const c=new PersonalWorkspaceController({fetcher:async(input,init)=>{if(String(input)==='/api/platform/personal/todo/'+id&&!init?.method){started=true;await gate;}return f.fetcher(input,init);},origin:'http://127.0.0.1:3331',today:()=> '2026-10-27',key:()=>crypto.randomUUID()});await c.refresh();let settled=false;const fields={title:'Fixture',text:'Preserved',date:'',status:'open' as const,plannedStartOn:'2030-11-05',plannedEndOn:'2030-11-10'},saving=c.saveTask({id,revision:3},fields).finally(()=>settled=true);for(let i=0;i<8;i++)await new Promise<void>(r=>setImmediate(r));assert.equal(started,true);c.cancel();for(let i=0;i<8;i++)await new Promise<void>(r=>setImmediate(r));assert.equal(settled,true);release();assert.equal(await saving,null);await c.saveTask({id,revision:3},fields);assert.equal(f.writes.length,1);const state=c.getSnapshot().state;assert.equal(state.status==='ready'&&state.data.tasks[0].plannedStartOn,null);
});

test('batch readback failure retains the original receipt across reload and recovers by GET',async()=>{
 const f=fixture();let readback=false,expired=false;const reads:string[]=[];
 const fetcher:typeof fetch=async(input,init)=>{const path=String(input);if(path.endsWith('/status')&&expired)return Response.json({}, {status:401});if(path.endsWith('/todo/44444444-4444-4444-8444-444444444444')){reads.push(path);if(!readback)throw Error('lost readback');const response=await f.fetcher('/api/platform/personal/overview');const data=await response.json();return Response.json({entry:data.items[0]});}return f.fetcher(input,init);};
 const storage={getItem:(k:string)=>f.storage.get(k)??null,setItem:(k:string,v:string)=>{f.storage.set(k,v);},removeItem:(k:string)=>{f.storage.delete(k);}};
 const create=()=>new PersonalWorkspaceController({fetcher,origin:'http://127.0.0.1:3331',storage,today:()=> '2026-10-27',key:()=>crypto.randomUUID()});
 const command=makePersonalCommand({ownerId:'fixture-owner',spaceId:'fixture-space'},'todo',null,{title:'明天交稿',notes:'',dueOn:null,status:'open'},'batch-exact-original',true);
 const first=create();await first.refresh();assert.equal(await first.saveBatchTask(command),null);assert.equal(first.getSnapshot().uncertain,true);assert.equal(reads.length,1);assert.equal(f.writes.length,1);first.suspend();
 const second=create();await second.refresh();assert.equal(second.getSnapshot().uncertain,true);expired=true;assert.equal(await second.saveBatchTask(command),null);assert.notEqual(second.getSnapshot().state.status,'ready');assert.equal(f.writes.length,1);
 expired=false;readback=true;await second.refresh();const saved=await second.saveBatchTask(command);assert.equal(saved?.id,'44444444-4444-4444-8444-444444444444');assert.equal(second.getSnapshot().uncertain,false);assert.deepEqual(reads,Array(2).fill('/api/platform/personal/todo/44444444-4444-4444-8444-444444444444'));assert.equal(f.writes.length,1);assert.equal(f.storage.size,0);
});
test('batch preflight preserves raw input while following the single writer title normalization',async()=>{
 const {TaskBatch}=await import('../src/personal-candidate/task-batch.ts');const f=fixture();await f.controller.refresh();const store=new Map<string,string>();const batch=new TaskBatch({ownerId:'fixture-owner',spaceId:'fixture-space'},{getItem:k=>store.get(k)??null,setItem:(k,v)=>{store.set(k,v);},removeItem:k=>{store.delete(k);}},()=>crypto.randomUUID());batch.preview('  明天交稿  ');await batch.run(c=>f.controller.saveBatchTask(c));assert.equal(f.writes.length,1);assert.equal(f.writes[0].body.fields.title,'明天交稿');assert.equal(batch.raw,'  明天交稿  ');
});

test('batch status and POST/GET authorization loss conceal private projections while preserving original command',async()=>{
 for(const loss of ['preflight','post','get'] as const){
  const f=fixture();let triggered=false;const fetcher:typeof fetch=async(input,init)=>{const path=String(input);if(triggered&&loss==='preflight'&&path.endsWith('/status'))return Response.json({}, {status:401});if(triggered&&loss==='post'&&init?.method==='POST')return Response.json({error:{code:'UNAUTHORIZED'}},{status:401});if(triggered&&loss==='get'&&path.includes('/todo/')&&!init?.method)return Response.json({error:{code:'FORBIDDEN'}},{status:403});return f.fetcher(input,init);};
  const c=new PersonalWorkspaceController({fetcher,origin:'http://127.0.0.1:3331',storage:{getItem:k=>f.storage.get(k)??null,setItem:(k,v)=>{f.storage.set(k,v);},removeItem:k=>{f.storage.delete(k);}},today:()=> '2026-10-27',key:()=>crypto.randomUUID()});await c.refresh();
  const command=makePersonalCommand({ownerId:'fixture-owner',spaceId:'fixture-space'},'todo',null,{title:'Private batch content',notes:'',dueOn:null,status:'open'},'batch-auth-boundary',true);
  if(loss==='preflight'){f.lose();await c.saveBatchTask(command);assert.equal(c.getSnapshot().uncertain,true);}
  triggered=true;await c.saveBatchTask(command);assert.notEqual(c.getSnapshot().state.status,'ready',loss);assert.equal(c.getEditorBinding(),null,loss);if(loss!=='preflight')assert.equal(f.storage.size,loss==='get'?2:1,'preserve the original command and any validated receipt');
 }
});
test('unattempted retained batch yields to an unrelated original unknown command',async()=>{const f=fixture();await f.controller.refresh();f.lose();await f.controller.saveTask(null,{title:'Original single task',text:'',date:'',status:'open'});assert.equal(f.controller.getSnapshot().uncertain,true);assert.equal(f.controller.matchesPendingBatchCommand(null),false);const pending=[...f.storage.values()].map(v=>JSON.parse(v))[0];assert.equal(f.controller.matchesPendingBatchCommand(pending),true);assert.equal(f.writes.length,1);});
test('batch post-readback status scope loss conceals owner space storage and writable mismatches',async()=>{for(const patch of [{ownerId:'other-owner'},{spaceId:'other-space'},{storageVerified:false},{writable:false},{scope:'wrong-scope'},{allowedTypes:[]}]){const f=fixture();const fetcher:typeof fetch=async(input,init)=>{const path=String(input);if(path.endsWith('/status')&&f.writes.length){const body=await (await f.fetcher(input,init)).json();return Response.json({...body,...patch});}if(path.includes('/todo/')&&!init?.method){const body=await (await f.fetcher('/api/platform/personal/overview')).json();return Response.json({entry:body.items[0]});}return f.fetcher(input,init);};const c=new PersonalWorkspaceController({fetcher,origin:'http://127.0.0.1:3331',storage:{getItem:k=>f.storage.get(k)??null,setItem:(k,v)=>{f.storage.set(k,v);},removeItem:k=>{f.storage.delete(k);}},today:()=> '2026-10-27',key:()=>crypto.randomUUID()});await c.refresh();const command=makePersonalCommand({ownerId:'fixture-owner',spaceId:'fixture-space'},'todo',null,{title:'Private batch',notes:'',dueOn:null,status:'open'},'batch-post-scope-loss',true);assert.equal(await c.saveBatchTask(command),null);assert.notEqual(c.getSnapshot().state.status,'ready',JSON.stringify(patch));assert.equal(c.getEditorBinding(),null);assert.equal(f.storage.size,2);assert.deepEqual(JSON.parse([...f.storage.values()][0]),command);}});
test('stopping a held batch retry preflight settles without losing command or posting late status',async()=>{const f=fixture();let hold=false,entered!:()=>void,release!:()=>void;const seen=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>release=r);const c=new PersonalWorkspaceController({fetcher:async(input,init)=>{if(hold&&String(input).endsWith('/status')){entered();await gate;}return f.fetcher(input,init);},origin:'http://127.0.0.1:3331',storage:{getItem:k=>f.storage.get(k)??null,setItem:(k,v)=>{f.storage.set(k,v);},removeItem:k=>{f.storage.delete(k);}},today:()=> '2026-10-27',key:()=>crypto.randomUUID()});await c.refresh();const command=makePersonalCommand({ownerId:'fixture-owner',spaceId:'fixture-space'},'todo',null,{title:'Synthetic retry',notes:'',dueOn:null,status:'open'},'held-batch-retry',true);f.lose();await c.saveBatchTask(command);hold=true;let settled=false;const retry=c.saveBatchTask(command).finally(()=>settled=true);await seen;c.cancel();for(let i=0;i<5;i++)await new Promise<void>(r=>setImmediate(r));try{assert.equal(settled,true);assert.equal(c.getSnapshot().uncertain,true);assert.equal(f.writes.length,1);assert.deepEqual(JSON.parse([...f.storage.values()][0]),command);}finally{release();await retry;}assert.equal(f.writes.length,1);});

test('verified tasks load while the optional login availability response is held',async()=>{
 const f=fixture();
 let release!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 const controller=new PersonalWorkspaceController({fetcher:async(input,init)=>{
  if(String(input).endsWith('/availability'))await gate;
  return f.fetcher(input,init);
 },origin:'http://127.0.0.1:3331',today:()=> '2026-10-27',key:()=>crypto.randomUUID()});
 try{
  const done=controller.refresh();
  await new Promise<void>(resolve=>setImmediate(resolve));
  assert.equal(controller.getSnapshot().state.status,'ready');
  assert.equal(controller.getSnapshot().access.loginAllowed,null);
  assert.equal(f.reads(),1);
  await done;
 }finally{release();}
 await new Promise<void>(resolve=>setImmediate(resolve));
 assert.equal(controller.getSnapshot().access.loginAllowed,true);
 assert.equal(f.writes.length,0);
});

test('read diagnostics distinguish authentication, storage verification and snapshot failure without echoing errors',async()=>{
 for(const [failure,expected,overviewReads] of [
  ['identity','身份服务暂不可用，请重试。',0],
  ['login','请登录本人账号。',0],
  ['storage','本人空间存储尚未核验，暂无法读取待办。',0],
  ['expired','登录已失效，请重新登录。',1],
  ['network','待办数据未能读取，请重试。',1],
  ['snapshot','待办快照未能核验，请重新读取。',1],
 ] as const){
  const f=fixture();
  let reads=0;
  const controller=new PersonalWorkspaceController({fetcher:async(input,init)=>{
   const path=String(input);
   if(path.endsWith('/status')){
    if(failure==='login')return new Response('Synthetic non-JSON denial',{status:401});
    if(failure==='identity')return Response.json({error:{code:'AUTH_UNAVAILABLE',message:'Synthetic hidden details'}},{status:503});
    if(failure==='storage')return Response.json({...await (await f.fetcher(input,init)).json(),storageVerified:false});
   }
   if(path.includes('/overview')){
    reads++;
    if(failure==='expired')return Response.json({}, {status:401});
    if(failure==='network')throw Error('Synthetic hidden details');
    if(failure==='snapshot')return Response.json({});
   }
   return f.fetcher(input,init);
  },origin:'http://127.0.0.1:3331',today:()=> '2026-10-27',key:()=>crypto.randomUUID()});
  await controller.refresh();
  assert.deepEqual(controller.getSnapshot().state,{status:failure==='expired'||failure==='login'?'forbidden':'error',message:expected});
  assert.equal(controller.getEditorBinding(),null);
  assert.equal(reads,overviewReads);
  assert.equal(f.writes.length,0);
 }
});

test('only an explicitly identified task can open read-only after a compatible list failure',async()=>{
 for(const mode of ['supported','missing','mismatch','foreign','denied-list','denied-detail'] as const){
  const f=fixture();
  let itemReads=0;
  const controller=new PersonalWorkspaceController({fetcher:async(input,init)=>{
   const path=String(input);
   if(path.includes('/overview'))return Response.json({error:{code:'DATA_READER_INCOMPATIBLE'}},{status:mode==='denied-list'?403:409});
   if(path.endsWith('/todo/'+id)){
    itemReads++;
    if(mode==='missing')return Response.json({}, {status:404});
    if(mode==='denied-detail')return Response.json({}, {status:401});
    const {entry}=await (await f.fetcher(input,init)).json();
    if(mode==='mismatch')entry.id=sourceId;
    if(mode==='foreign')entry.source.original.spaceId='foreign-space';
    return Response.json({entry});
   }
   return f.fetcher(input,init);
  },origin:'http://127.0.0.1:3331',today:()=> '2026-10-27',key:()=>crypto.randomUUID()});
  await controller.refresh(id);
  assert.equal(itemReads,mode==='denied-list'?0:1);
  const snapshot=controller.getSnapshot();
  assert.equal(snapshot.singleTask?.entry.id,mode==='supported'?id:undefined);
  assert.equal(snapshot.state.status,mode.startsWith('denied')?'forbidden':'error');
  assert.equal(snapshot.access.writable,false);
  assert.equal(controller.getEditorBinding(),null);
  assert.equal(await controller.saveTask({id,revision:3},{title:'No write',text:'',date:'',status:'open'}),null);
  assert.equal(f.writes.length,0);
  controller.suspend();
  assert.equal(controller.getSnapshot().singleTask,undefined);
 }
});

test('cold refresh and opening validated task snapshots survive without native structuredClone',async()=>{
 const f=fixture(),descriptor=Object.getOwnPropertyDescriptor(globalThis,'structuredClone')!;
 Object.defineProperty(globalThis,'structuredClone',{configurable:true,value:undefined});
 try{
  await f.controller.refresh();
  assert.equal(f.controller.getSnapshot().state.status,'ready');
  const task=f.controller.getTaskEntry({id,revision:3});
  assert.ok(task);
  task.revision=4;
  assert.equal(f.controller.getTaskEntry({id,revision:3})?.revision,3);
  assert.equal(f.writes.length,0);
 }finally{Object.defineProperty(globalThis,'structuredClone',descriptor);}
});

test('refresh times out waiting for status transport or overview body and ignores late data',async()=>{
 for(const stage of ['status-fetch','overview-body'] as const){
  const f=fixture();
  let release!:()=>void,enter!:()=>void,signal:AbortSignal|undefined,hold=true;
  const stalled=new Promise<void>(resolve=>release=resolve),entered=new Promise<void>(resolve=>enter=resolve);
  const c=new PersonalWorkspaceController({
   fetcher:async(input,init)=>{
    const path=String(input);
    if(hold&&stage==='status-fetch'&&path.endsWith('/status')){
     signal=init?.signal??undefined;enter();await stalled;
    }
    const response=await f.fetcher(input,init);
    if(hold&&stage==='overview-body'&&path.includes('/overview')){
     const json=response.json.bind(response);
     signal=init?.signal??undefined;
     response.json=async()=>{enter();await stalled;return json();};
    }
    return response;
   },
   origin:'http://127.0.0.1:3331',today:()=> '2026-10-27',key:()=>crypto.randomUUID(),readTimeoutMs:60,
  });
  const pending=c.refresh();
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
   await entered;
   const result=await Promise.race([pending.then(()=>true),new Promise<false>(resolve=>timer=setTimeout(()=>resolve(false),300))]);
   assert.equal(result,true,stage+' must settle while transport/body remains stalled');
   assert.equal(signal?.aborted,true);
   const snapshot=c.getSnapshot();
   assert.equal(snapshot.state.status,'error');
   assert.match(snapshot.state.message??'',/读取超时/);
   assert.equal(snapshot.access.writable,false);
   assert.equal(c.getTaskEntry({id,revision:3}),null);
   hold=false;f.setAuth(false);await c.refresh();
   assert.equal(c.getSnapshot().state.status,'forbidden');
   release();
   await new Promise<void>(resolve=>setImmediate(resolve));
   assert.equal(c.getSnapshot().state.status,'forbidden');
   assert.equal(c.getTaskEntry({id,revision:3}),null);
   assert.equal(f.writes.length,0);
  }finally{clearTimeout(timer);release();await pending;}
 }
});

test('only the connected task reader requests and accepts the distinct workspace snapshot', async()=>{
 const path='/api/platform/personal/todo/workspace-snapshot?today=2030-11-02&include=access';
 const full='/api/platform/personal/overview?today=2030-11-02';
 const date='2030-11-02',spaceId='synthetic-task-reader-space';
 for(const [taskWorkspace,expectedPath,scope] of [
  [true,path,'task-workspace-current-snapshot'],
  [false,full,'full-current-snapshot'],
  [true,path,'full-current-snapshot'],
 ] as const){
  const reads:string[]=[];
  const controller=new PersonalWorkspaceController({
   taskWorkspace,origin:'http://127.0.0.1:3000',today:()=>date,key:()=>crypto.randomUUID(),
   fetcher:async input=>{
    const route=String(input);
    reads.push(route);
    const access={scope:'personal-manual-candidate',ownerId:'synthetic-task-reader-owner',spaceId,storageVerified:true,allowedTypes:['todo'],writable:false};
    if(route.endsWith('/status'))return Response.json(access);
    if(route.endsWith('/availability'))return Response.json({});
    return Response.json({scope,truncated:false,total:0,items:[],today:date,observedAt:date+'T00:00:00Z',...(taskWorkspace&&{access})});
   },
  });
  await controller.refresh();
  assert.deepEqual(reads.filter(read=>read.includes('?today=')),[expectedPath]);
  assert.equal(reads.some(read=>read.endsWith('/status')),!taskWorkspace);
  const mismatched=taskWorkspace&&scope==='full-current-snapshot';
  assert.equal(controller.getSnapshot().state.status,mismatched?'error':'ready');
  assert.deepEqual(controller.getClassificationEntries(),taskWorkspace?null:[]);
 }
});

test('a bundled refresh conceals old records through an access loss and ignores its late response',async()=>{
 const f=fixture(),origin='http://127.0.0.1:3331',today='2026-10-27';
 const [previous,access]=await Promise.all([
  (await f.fetcher('/api/platform/personal/overview?today='+today)).json(),
  (await f.fetcher('/api/platform/personal/status')).json(),
 ]);
 const calls:string[]=[];
 let phase:'initial'|'late'|'denied'='initial',release!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve;});
 const controller=new PersonalWorkspaceController({taskWorkspace:true,origin,today:()=>today,key:()=>crypto.randomUUID(),fetcher:async input=>{
  const path=String(input);
  calls.push(path);
  if(path.endsWith('/availability'))return f.fetcher(path);
  if(phase==='late')await held;
  if(phase==='denied')return Response.json({error:{code:'LOGIN_REQUIRED'}},{status:401});
  return Response.json({...previous,scope:'task-workspace-current-snapshot',access});
 }});
 await controller.refresh();
 assert.equal(controller.getTaskEntry({id,revision:3})?.id,id);
 phase='late';
 const pending=controller.refresh();
 assert.equal(controller.getTaskEntry({id,revision:3}),null);
 controller.suspend();
 phase='denied';
 await controller.refresh();
 release();
 await pending;
 assert.equal(controller.getSnapshot().state.status,'forbidden');
 assert.equal(controller.getTaskEntry({id,revision:3}),null);
 assert.equal(calls.filter(path=>path.includes('/workspace-snapshot?')).length,3);
 assert.equal(calls.some(path=>path.endsWith('/status')),false);
});

test('a linked Todo uses a fresh status check only when the bundled list is unavailable',async()=>{
 const f=fixture(),origin='http://127.0.0.1:3331',calls:string[]=[];
 const controller=new PersonalWorkspaceController({taskWorkspace:true,origin,today:()=> '2026-10-27',key:()=>crypto.randomUUID(),fetcher:async input=>{
  const path=String(input);
  calls.push(path);
  if(path.includes('/workspace-snapshot?'))return Response.json({error:{code:'TASK_WORKSPACE_SNAPSHOT_UNAVAILABLE'}},{status:503});
  return f.fetcher(path);
 }});
 await controller.refresh(id);
 assert.equal(controller.getSnapshot().state.status,'error');
 assert.equal(controller.getSnapshot().singleTask?.entry.id,id);
 assert.equal(controller.getEditorBinding(),null);
 assert.deepEqual(calls.map(path=>new URL(path,origin).pathname),[
  '/api/platform/personal/availability','/api/platform/personal/todo/workspace-snapshot',
  '/api/platform/personal/status','/api/platform/personal/todo/'+id,
 ]);
});

test('bundled access cannot rebind visible Todo state to a different space while refreshing',async()=>{
 const f=fixture(),today='2026-10-27';
 const [previous,access]=await Promise.all([
  (await f.fetcher('/api/platform/personal/overview?today='+today)).json(),
  (await f.fetcher('/api/platform/personal/status')).json(),
 ]);
 let spaceId=access.spaceId;
 const controller=new PersonalWorkspaceController({
  taskWorkspace:true,origin:'http://127.0.0.1:3331',today:()=>today,key:()=>crypto.randomUUID(),
  fetcher:async input=>String(input).endsWith('/availability')?f.fetcher(input):
   Response.json({...previous,scope:'task-workspace-current-snapshot',access:{...access,spaceId}}),
 });
 await controller.refresh();
 assert.equal(controller.getTaskEntry({id,revision:3})?.id,id);
 spaceId='different-space';
 await controller.refresh();
 assert.deepEqual(controller.getSnapshot().state,{status:'error',message:'本人身份或空间发生变化，请重新读取。'});
 assert.equal(controller.getEditorBinding(),null);
 assert.equal(controller.getTaskEntry({id,revision:3}),null);
});

test('an explicit owner recheck retries the mounted Todo reader without replaying writes',async()=>{
 const f=fixture(),origin='http://127.0.0.1:3331',today='2026-10-27';
 const previous=await (await f.fetcher('/api/platform/personal/overview?today='+today)).json();
 const access=await (await f.fetcher('/api/platform/personal/status')).json();
 const browser=new EventTarget();
 const windowDescriptor=Object.getOwnPropertyDescriptor(globalThis,'window');
 Object.defineProperty(globalThis,'window',{configurable:true,value:browser});
 const methods:string[]=[];
 let snapshotStatus=200,snapshotReads=0;
 const controller=new PersonalWorkspaceController({
  taskWorkspace:true,origin,today:()=>today,key:()=>crypto.randomUUID(),
  fetcher:async(input,init)=>{
   const path=String(input);
   methods.push(init?.method??'GET');
   if(path.endsWith('/availability'))return f.fetcher(input);
   assert.match(path,/\/todo\/workspace-snapshot\?/);
   snapshotReads++;
   if(snapshotStatus===503)return Response.json({error:{code:'TASK_WORKSPACE_SNAPSHOT_UNAVAILABLE'}},{status:503});
   if(snapshotStatus!==200)return Response.json({}, {status:snapshotStatus});
   return Response.json({...previous,scope:'task-workspace-current-snapshot',access});
  },
 });
 const stop=controller.subscribe(()=>{});
 const recheck=async()=>{
  browser.dispatchEvent(new Event('lifeos:task-workspace-owner-rechecked'));
  await new Promise<void>(resolve=>setImmediate(resolve));
 };
 try{
  await controller.refresh();
  const complete=controller.getSnapshot().state;
  assert.equal(complete.status,'ready');
  assert.deepEqual(controller.getTaskEntry({id,revision:3})?.draft,previous.items[0].draft);
  controller.suspend();
  snapshotStatus=503;
  await controller.refresh();
  assert.equal(controller.getSnapshot().state.status,'error');
  assert.equal(controller.getTaskEntry({id,revision:3}),null);
  snapshotStatus=200;
  await recheck();
  assert.equal(snapshotReads,3,'one successful owner recheck retries the failed snapshot');
  assert.deepEqual(controller.getSnapshot().state,complete);
  await recheck();
  assert.equal(snapshotReads,4,'an explicit check also revalidates a snapshot from an earlier page restore');
  for(const denied of [401,403]){
   snapshotStatus=503;
   await controller.refresh();
   snapshotStatus=denied;
   await recheck();
   assert.equal(controller.getSnapshot().state.status,'forbidden');
   assert.equal(controller.getEditorBinding(),null);
   assert.equal(controller.getTaskEntry({id,revision:3}),null);
   const deniedReads:number=snapshotReads;
   snapshotStatus=200;
   await recheck();
   assert.equal(snapshotReads,deniedReads,'a completed denial stays concealed');
  }
  snapshotStatus=503;
  await controller.refresh();
  const readsBeforeUnmount=snapshotReads;
  stop();
  snapshotStatus=200;
  await recheck();
  assert.equal(snapshotReads,readsBeforeUnmount);
  assert.ok(methods.every(method=>method==='GET'));
 }finally{
  stop();
  controller.suspend();
  if(windowDescriptor)Object.defineProperty(globalThis,'window',windowDescriptor);
  else Reflect.deleteProperty(globalThis,'window');
 }
});
