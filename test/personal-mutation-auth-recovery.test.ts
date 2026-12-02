import assert from 'node:assert/strict';
import test from 'node:test';
import {createPersonalPlatformHandler} from '../src/personal-candidate/runtime-http.ts';
import {makePersonalCommand,PersonalMutationSession,type PersonalFetch} from '../src/personal-candidate/client.ts';
import {CookingScopeLost,verifyCookingMutationAccess} from '../src/cooking/log-access.ts';
import {MemoryPort} from './helpers/platform.ts';

const baseURL='https://mutation-auth-recovery.example.invalid';
const config={ownerId:'synthetic-auth-recovery-owner',ownerEmail:'recovery@example.invalid',
 spaceId:'synthetic-auth-recovery-space',databaseName:'fixture',baseURL,
 approval:'personal-manual-v1',allowedTypes:['todo','journal'],cookingEnabled:true} as const;
const binding={ownerId:config.ownerId,spaceId:config.spaceId};
const owner={userId:config.ownerId,email:config.ownerEmail};
const storageKey='lifeos.personal.pending.v1:'+config.ownerId+':'+config.spaceId;

function store(){
 const values=new Map<string,string>();
 return{values,port:{getItem:(key:string)=>values.get(key)??null,
  setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}}};
}

function fixture(loss:401|403){
 const repository=new MemoryPort();
 let actor:{userId:string;email:string}|null=owner;
 const handler=createPersonalPlatformHandler({repository,config,storageVerified:true,
  sessions:{read:async()=>actor},assertWritable:async()=>{}});
 const transact=repository.transaction.bind(repository);
 repository.transaction=async(ownerId,key,run)=>{
  const result=await transact(ownerId,key,run);
  actor=loss===401?null:{userId:'synthetic-other-auth-owner',email:'other@example.invalid'};
  return result;
 };
 const requests:{key:string|null;body:string;method:string}[]=[];
 const fetcher:PersonalFetch=async(input,init)=>{
  const headers=new Headers(init?.headers);headers.set('host',new URL(baseURL).host);
  if(init?.method==='POST'||init?.method==='PATCH'){
   headers.set('origin',baseURL);
   requests.push({key:headers.get('idempotency-key'),body:String(init.body),method:init.method});
  }
  return handler(new Request(new URL(String(input),baseURL),{...init,headers}));
 };
 return{repository,requests,fetcher,restore(){actor=owner;repository.transaction=transact;}};
}

for(const type of ['journal','todo'] as const){
 test(`${type} preserves a first post-commit 401/403 until exact owner-scoped recovery`,async t=>{
  for(const loss of [401,403] as const)await t.test(String(loss),async()=>{
   const f=fixture(loss),storage=store();
   const fields=type==='todo'?{title:'synthetic auth todo',notes:'Original synthetic input',dueOn:null,status:'open' as const}
    :{title:'synthetic auth journal',text:'Original synthetic input',occurredOn:null};
   const key=`synthetic-first-auth-${type}-${loss}`;
   const command=makePersonalCommand(binding,type,null,fields,key,true);
   const session=new PersonalMutationSession({binding,storage:storage.port,fetcher:f.fetcher,verifyReadback:true});
   await session.submit(command);
   assert.equal(session.getSnapshot().phase,'uncertain');
   assert.equal(session.getSnapshot().pending?.key,key);
   assert.deepEqual(session.getSnapshot().pending?.body,{spaceId:config.spaceId,confirmed:true,fields});
   assert.equal(session.getSnapshot().saved,null);assert.equal(f.requests.length,1,'no automatic retry');
   assert.deepEqual([...storage.values.keys()],[storageKey]);
   const originalBytes=storage.values.get(storageKey)!;
   assert.equal(JSON.parse(originalBytes).key,key);
   assert.equal(f.repository.rows.size,1);assert.equal(f.repository.receipts.size,1);

   for(const foreignBinding of [{ownerId:'synthetic-foreign-owner',spaceId:config.spaceId},
    {ownerId:config.ownerId,spaceId:'synthetic-foreign-space'}]){
    const foreign=new PersonalMutationSession({binding:foreignBinding,storage:storage.port,fetcher:f.fetcher});
    assert.equal(foreign.getSnapshot().phase,'idle');assert.equal(foreign.getSnapshot().pending,null);
    await foreign.retry();assert.equal(f.requests.length,1);
    assert.equal(storage.values.get(storageKey),originalBytes);
   }
   session.invalidateBinding();f.restore();await session.retry();assert.equal(f.requests.length,1);
   assert.equal(storage.values.get(storageKey),originalBytes);
   const recovered=new PersonalMutationSession({binding,storage:storage.port,fetcher:f.fetcher,verifyReadback:true});
   assert.equal(recovered.getSnapshot().phase,'uncertain');assert.equal(recovered.getSnapshot().pending?.key,key);
   await recovered.retry();
   assert.equal(recovered.getSnapshot().phase,'saved');assert.equal(recovered.getSnapshot().observed?.revision,1);
   assert.equal(storage.values.size,0);assert.equal(f.requests.length,2);
   assert.deepEqual(f.requests[1],f.requests[0]);
   assert.equal(f.repository.rows.size,1);assert.equal(f.repository.receipts.size,1);
   assert.equal(f.repository.historyRows.length,1);assert.equal(f.repository.events.length,1);
  });
 });
}

test('ordinary initial 400/404/409 still reject and clear, while prior-unknown commands stay retained',async t=>{
 for(const status of [400,404,409])await t.test(String(status),async()=>{
  const key='synthetic-known-rejection-'+status;
  const command=makePersonalCommand(binding,'journal',null,{title:'synthetic rejection',text:'Known input',occurredOn:null},key,true);
  const storage=store();let replies=0;
  const reject=()=>Response.json({error:{code:status===409?'REVISION_CONFLICT':status===404?'NOT_FOUND':'INVALID_BODY'}},{status});
  const known=new PersonalMutationSession({binding,storage:storage.port,fetcher:async()=>{replies++;return reject();}});
  await known.submit(command);assert.equal(known.getSnapshot().phase,'rejected');
  assert.equal(known.getSnapshot().pending,null);assert.equal(storage.values.size,0);assert.equal(replies,1);
  await known.retry();assert.equal(replies,1);

  storage.values.set(storageKey,JSON.stringify(command));
  const pending=new PersonalMutationSession({binding,storage:storage.port,fetcher:async()=>reject()});
  await pending.retry();assert.equal(pending.getSnapshot().phase,'uncertain');
  assert.equal(pending.getSnapshot().pending?.key,key);
  assert.equal(storage.values.get(storageKey),JSON.stringify(command));
 });
});

test('Cooking scope wrapper and real session retain post-commit 401 through the existing invalidation path',async()=>{
 const f=fixture(401),storage=store();
 let session:PersonalMutationSession;
 const fetcher:PersonalFetch=async(input,init)=>{
  const response=await f.fetcher(input,init);
  try{await verifyCookingMutationAccess(response,input,binding);}catch(error){
   if(error instanceof CookingScopeLost)session.invalidateBinding();
   throw error;
  }
  return response;
 };
 const fields={title:'synthetic cooking auth',text:'Original cooking note',occurredOn:'2030-02-28',
  personal:{type:'cooking' as const,schemaVersion:1 as const,recipe:null}};
 const key='synthetic-cooking-original-auth-key';
 session=new PersonalMutationSession({binding,storage:storage.port,fetcher,verifyReadback:true});
 await session.submit(makePersonalCommand(binding,'cooking',null,fields,key,true));
 assert.equal(session.getSnapshot().phase,'uncertain');assert.equal(session.getSnapshot().pending?.key,key);
 assert.equal(storage.values.size,1);assert.equal(f.requests.length,1);
 f.restore();await session.retry();assert.equal(f.requests.length,1,'invalidated instance stays inactive');
 session=new PersonalMutationSession({binding,storage:storage.port,fetcher,verifyReadback:true});
 await session.retry();assert.equal(session.getSnapshot().phase,'saved');assert.equal(storage.values.size,0);
 assert.deepEqual(f.requests[1],f.requests[0]);assert.equal(f.repository.rows.size,1);
 assert.equal(f.repository.receipts.size,1);assert.equal(f.repository.historyRows.length,1);
});

test('a known todo receipt survives reload and an unverified GET never authorizes repeat POST',async()=>{
 const repository=new MemoryPort(),storage=store(),requests:string[]=[];
 const handler=createPersonalPlatformHandler({repository,config,storageVerified:true,
  sessions:{read:async()=>owner},assertWritable:async()=>{}});
 let miss:401|403|404|503|null=503;
 const fetcher:PersonalFetch=async(input,init)=>{
  const url=new URL(String(input),baseURL);
  const headers=new Headers(init?.headers);headers.set('host',url.host);headers.set('origin',baseURL);
  requests.push((init?.method??'GET')+' '+url.pathname.split('/').at(-1));
  if(!init?.method&&miss&&url.pathname.includes('/todo/'))return Response.json({}, {status:miss});
  return handler(new Request(url,{...init,headers}));
 };
 const command=makePersonalCommand(binding,'todo',null,{title:'Synthetic committed todo',notes:'',dueOn:null,status:'open'},'synthetic-known-todo-receipt',true);
 const resume=()=>new PersonalMutationSession({binding,storage:storage.port,fetcher,verifyReadback:true});
 const first=resume();await first.submit(command);
 const [id]=repository.rows.keys();assert.ok(id);
 assert.deepEqual(requests,['POST todo','GET '+id]);
 assert.deepEqual(JSON.parse(storage.values.get(storageKey)!),command);
 miss=404;requests.length=0;
 await first.retry();
 assert.deepEqual(requests,['GET '+id]);assert.equal(first.getSnapshot().phase,'uncertain');
 for(const rejection of [401,403] as const){
  miss=rejection;requests.length=0;
  const held=resume();await held.retry();
  assert.deepEqual(requests,['GET '+id]);assert.equal(held.getSnapshot().phase,'uncertain');
  assert.equal(held.getSnapshot().saved,null);
  assert.deepEqual(held.getSnapshot().pending,command);
 }
 miss=null;requests.length=0;
 const settled=resume();await settled.retry();
 assert.deepEqual(requests,['GET '+id,'GET status']);
 assert.equal(settled.getSnapshot().saved?.id,id);
 assert.equal(repository.events.length,1);assert.equal(storage.values.size,0);
});

test('a lost todo POST response replays the original bytes and key before GET of its original ID',async()=>{
 const repository=new MemoryPort(),storage=store();
 const handler=createPersonalPlatformHandler({repository,config,storageVerified:true,
  sessions:{read:async()=>owner},assertWritable:async()=>{}});
 const requests:{method:string;path:string;key:string|null;body:string|undefined}[]=[];
 let loseResponse=true;
 const fetcher:PersonalFetch=async(input,init)=>{
  const url=new URL(String(input),baseURL),headers=new Headers(init?.headers);
  headers.set('host',url.host);headers.set('origin',baseURL);
  const method=init?.method??'GET';
  requests.push({method,path:url.pathname,key:headers.get('idempotency-key'),body:init?.body?.toString()});
  const response=await handler(new Request(url,{...init,headers}));
  if(method==='POST'&&loseResponse){loseResponse=false;throw Error('Synthetic lost create response');}
  return response;
 };
 const command=makePersonalCommand(binding,'todo',null,{title:'Synthetic lost response',notes:'Original body',dueOn:null,status:'open'},'synthetic-lost-todo-response',true);
 const resume=()=>new PersonalMutationSession({binding,storage:storage.port,fetcher,verifyReadback:true});

 const first=resume();await first.submit(command);
 assert.equal(first.getSnapshot().phase,'uncertain');
 const [id]=repository.rows.keys();
 assert.ok(id);
 assert.deepEqual(requests,[{method:'POST',path:'/api/platform/personal/todo',key:command.key,body:JSON.stringify(command.body)}]);
 assert.deepEqual(JSON.parse(storage.values.get(storageKey)!),command);

 const retry=resume();await retry.retry();
 assert.deepEqual(requests.slice(1),[
  requests[0],
  {method:'GET',path:'/api/platform/personal/todo/'+id,key:null,body:undefined},
  {method:'GET',path:'/api/platform/personal/status',key:null,body:undefined},
 ]);
 assert.equal(retry.getSnapshot().phase,'saved');
 assert.equal(retry.getSnapshot().observed?.id,id);
 assert.equal(repository.rows.size,1);
 assert.equal(repository.events.length,1);
 assert.equal(storage.values.size,0);
});

const todoReceiptKey=storageKey+':todo-create-receipt';

function todoReceiptStorageFixture(){
 const repository=new MemoryPort(),storage=store();
 const handler=createPersonalPlatformHandler({repository,config,storageVerified:true,
  sessions:{read:async()=>owner},assertWritable:async()=>{}});
 const command=makePersonalCommand(binding,'todo',null,{title:'Synthetic optional receipt',notes:'Original request',dueOn:null,status:'open'},'synthetic-receipt-storage',true);
 const requests:{method:string;path:string;key:string|null;body:string|undefined}[]=[];
 const fetcher:PersonalFetch=async(input,init)=>{
  const url=new URL(String(input),baseURL),headers=new Headers(init?.headers);
  headers.set('host',url.host);headers.set('origin',baseURL);
  requests.push({method:init?.method??'GET',path:url.pathname.split('/').at(-1)!,key:headers.get('idempotency-key'),body:init?.body?.toString()});
  return handler(new Request(url,{...init,headers}));
 };
 const resume=(port=storage.port)=>new PersonalMutationSession({binding,storage:port,fetcher,verifyReadback:true});
 return {repository,storage,command,requests,resume,handler};
}

test('an unavailable optional receipt cache never interrupts scoped immediate readback',async t=>{
 for(const fault of ['write throws','write drops','read throws'] as const)await t.test(fault,async()=>{
  const f=todoReceiptStorageFixture();
  const port={...f.storage.port,
   getItem:(key:string)=>{if(key===todoReceiptKey&&fault==='read throws')throw Error('Synthetic optional cache read failure');return f.storage.port.getItem(key);},
   setItem:(key:string,value:string)=>{
    if(key===todoReceiptKey&&fault==='write throws')throw Error('Synthetic optional cache write failure');
    if(key===todoReceiptKey&&fault==='write drops')return;
    f.storage.port.setItem(key,value);
   }};
  const session=f.resume(port);await session.submit(f.command);
  const [id]=f.repository.rows.keys();assert.ok(id);
  assert.deepEqual(f.requests.map(request=>request.method+' '+request.path),['POST todo','GET '+id,'GET status']);
  assert.equal(session.getSnapshot().phase,'saved');
  assert.equal(session.getSnapshot().observed?.id,id);
  assert.equal(f.repository.events.length,1);
  assert.equal(f.storage.values.size,0);
 });
});

test('an invalid optional receipt cache leaves the original v1 command recoverable',async t=>{
 for(const fault of ['corrupt JSON','wrong record','storage read throws'] as const)await t.test(fault,async()=>{
  const f=todoReceiptStorageFixture();
  // Independently seed the original committed command, as if its response were lost.
  const response=await f.handler(new Request(baseURL+'/api/platform/personal/todo',{
    method:'POST',headers:{host:new URL(baseURL).host,origin:baseURL,'content-type':'application/json','idempotency-key':f.command.key},
    body:JSON.stringify(f.command.body),
   }));
  assert.equal(response.status,201);
  const {entry}=await response.json();
  f.storage.values.set(storageKey,JSON.stringify(f.command));
  f.storage.values.set(todoReceiptKey,fault==='corrupt JSON'?'{broken':JSON.stringify({key:f.command.key,entry:{...entry,revision:2}}));
  const session=f.resume({...f.storage.port,getItem:(key:string)=>{
   if(key===todoReceiptKey&&fault==='storage read throws')throw Error('Synthetic optional cache read failure');
   return f.storage.port.getItem(key);
  }});
  assert.equal(session.getSnapshot().phase,'uncertain');
  assert.deepEqual(session.getSnapshot().pending,f.command);
  assert.deepEqual(f.requests,[],'reload never submits automatically');
  await session.retry();
  assert.deepEqual(f.requests,[
   {method:'POST',path:'todo',key:f.command.key,body:JSON.stringify(f.command.body)},
   {method:'GET',path:entry.id,key:null,body:undefined},
   {method:'GET',path:'status',key:null,body:undefined},
  ]);
  assert.equal(session.getSnapshot().phase,'saved');
  assert.equal(session.getSnapshot().observed?.id,entry.id);
  assert.equal(f.repository.events.length,1);
  assert.equal(f.storage.values.size,0);
 });
});
