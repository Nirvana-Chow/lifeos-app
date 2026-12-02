import assert from 'node:assert/strict';
import test from 'node:test';
import {createPersonalPlatformHandler} from '../src/personal-candidate/runtime-http.ts';
import {PersonalService,personalEntryType} from '../src/personal-candidate/service.ts';
import {makeNamedTodoCommand,PersonalMutationSession,type PersonalFetch} from '../src/personal-candidate/client.ts';
import {PersonalWorkspaceController} from '../src/personal-candidate/workspace-controller.ts';
import type {PersonalConfig} from '../src/personal-candidate/config.ts';
import type {Principal,Transaction} from '../src/platform/contracts.ts';
import {PlatformError} from '../src/platform/domain.ts';
import {MemoryPort} from './helpers/platform.ts';

const baseURL='https://named-todo.example.invalid';
const config:PersonalConfig={ownerId:'synthetic-named-owner',ownerEmail:'owner@example.invalid',spaceId:'synthetic-named-space',
 databaseName:'fixture',approval:'personal-manual-v1',baseURL,allowedTypes:['todo','topic','journal']};
const base={spaceId:config.spaceId,confirmed:true,fields:{title:'Synthetic named todo',notes:'',dueOn:null,status:'open',
 personal:{project:null,domain:null,topics:[]}}};
const root='/api/platform/personal/';

function fixture(options:{types?:PersonalConfig['allowedTypes'];failTodo?:boolean;writable?:boolean;principal?:()=>Principal|null}={}){
 const repository=new class extends MemoryPort {
  override transaction<T>(ownerId:string,key:string,fn:(tx:Transaction)=>Promise<T>){
   return super.transaction(ownerId,key,tx=>fn({...tx,write:async(entry,raw,create)=>{
    if(options.failTodo&&entry.kind==='todo')throw new PlatformError(503,'TEST_WRITE_FAILED','Synthetic Todo failed');
    await tx.write(entry,raw,create);
   }}));
  }
 }();
 repository.readCurrentSnapshot=async owner=>structuredClone([...repository.rows.values()].filter(entry=>entry.ownerId===owner));
 const taskSnapshot={
  async readTaskWorkspaceSnapshot(owner:string,spaceId:string,types:readonly string[]){
   return structuredClone([...repository.rows.values()].filter(entry=>entry.ownerId===owner&&types.includes(personalEntryType(entry,spaceId)??'')));
  },
 };
 Object.assign(repository,taskSnapshot);
 const localConfig={...config,allowedTypes:options.types??config.allowedTypes};
 const service=new PersonalService(repository,localConfig);
 const handler=createPersonalPlatformHandler({repository,config:localConfig,storageVerified:true,
  sessions:{read:async()=>options.principal?options.principal():({userId:config.ownerId,email:config.ownerEmail})},
  assertWritable:async()=>{if(options.writable===false)throw new PlatformError(403,'WRITES_REVOKED','Synthetic permit revoked');}});
 const request=(path:string,method:'GET'|'POST'|'PATCH',data?:unknown,key?:string)=>handler(new Request(baseURL+root+path,{
  method,headers:{host:new URL(baseURL).host,...(method==='GET'?{}:{origin:baseURL,'content-type':'application/json','idempotency-key':key!})},
  ...(data===undefined?{}:{body:JSON.stringify(data)}),
 }));
 const topic=(title:string,key:string)=>service.mutate(config.ownerId,'topic',null,
  {spaceId:config.spaceId,confirmed:true,fields:{title,text:'',occurredOn:null,personal:{type:'topic'}}},key);
 return {repository,request,topic};
}
function commandStorage(){
 const values=new Map<string,string>();
 return {getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);},
  removeItem:(key:string)=>{values.delete(key);}};
}

test('an explicit named Todo save reuses an existing label and creates one missing label with the same receipt',async()=>{
 const f=fixture();
 const existing=await f.topic('Synthetic existing','synthetic-existing-topic');
 const input={...base,topicNames:['  SYNTHETIC   existing  ','Synthetic new',' synthetic NEW ']};
 const response=await f.request('todo','POST',input,'synthetic-named-todo');
 assert.equal(response.status,201);
 const receipt=await response.json();
 const refs=receipt.entry.draft.personal.topics;
 assert.equal(refs.length,2);
 assert.equal(refs[0].id,existing.entry.id);
 assert.deepEqual(receipt.topicNamesReceipt.labels.map((label:{name:string})=>label.name),['SYNTHETIC existing','Synthetic new']);
 assert.deepEqual((await (await f.request('todo/'+receipt.entry.id,'GET')).json()).entry,receipt.entry);
 assert.equal((await (await f.request('topic/'+refs[1].id,'GET')).json()).entry.draft.title,'Synthetic new');
 const reply=await f.request('todo','POST',input,'synthetic-named-todo');
 assert.equal(reply.status,200);
 assert.deepEqual(await reply.json(),{...receipt,duplicate:true});
 assert.equal(f.repository.rows.size,3);
 assert.equal((await f.request('todo','POST',{...input,topicNames:['Different']},'synthetic-named-todo')).status,409);
});

test('named saving stops on historical ambiguous labels, missing authority or a failed Todo write',async()=>{
 const same=fixture();
 const first=await same.topic('Equivalent name','synthetic-first-topic');
 const second=await same.topic(' equivalent  NAME ','synthetic-second-topic');
 assert.notEqual(first.entry.id,second.entry.id,'ordinary explicit organization creation keeps independent IDs');
 const rejected=await same.request('todo','POST',{...base,topicNames:['New label','Equivalent name']},'synthetic-ambiguous');
 assert.equal(rejected.status,409);
 assert.equal((await rejected.json()).error.code,'TOPIC_NAME_AMBIGUOUS');
 assert.equal(same.repository.rows.size,2);

 const pinned={id:second.entry.id,sourceId:second.entry.source.id,revision:second.entry.revision};
 const explicit=await same.request('todo','POST',{...base,fields:{...base.fields,personal:{...base.fields.personal,topics:[pinned]}}},'synthetic-pinned');
 assert.equal(explicit.status,201);
 assert.deepEqual((await explicit.json()).entry.draft.personal.topics,[pinned]);

 for(const options of [{types:['todo'] as const},{writable:false},{failTodo:true}]){
  const blocked=fixture(options);
  const response=await blocked.request('todo','POST',{...base,topicNames:['Synthetic new']},'synthetic-blocked');
  assert.equal(response.status,'types'in options?400:'writable'in options?403:503);
  assert.equal(blocked.repository.rows.size,0);
  assert.equal(blocked.repository.receipts.size,0);
  assert.equal(blocked.repository.historyRows.length,0);
 }
});

test('a named draft retries the frozen wire only when its receipt was lost and rereads a known receipt after reload',async()=>{
 for(const forgetReceipt of [true,false]){
  const f=fixture(),values=new Map<string,string>(),binding={ownerId:config.ownerId,spaceId:config.spaceId};
  const storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);},
   removeItem:(key:string)=>{values.delete(key);}};
  const calls:{path:string;method:string;key:string|null;body:unknown}[]=[];
  let firstWrite=true,denyTodoRead=!forgetReceipt;
  const fetcher:PersonalFetch=async(input,init)=>{
   const path=String(input).slice(root.length),method=init?.method??'GET',key=new Headers(init?.headers).get('idempotency-key');
   const data=init?.body?JSON.parse(String(init.body)):undefined;
   calls.push({path,method,key,body:data});
   const response=await f.request(path,method as 'GET'|'POST'|'PATCH',data,key??undefined);
   if(method==='POST'&&firstWrite){
    firstWrite=false;
    assert.equal(response.status,201);
    if(forgetReceipt)throw Error('Synthetic response lost after commit');
   }
   if(denyTodoRead&&method==='GET'&&path.startsWith('todo/'))return new Response(null,{status:503});
   return response;
  };
  const command=makeNamedTodoCommand(binding,null,{...base.fields,status:'open'},['Synthetic recovered'],'synthetic-recover-label');
  await new PersonalMutationSession({binding,storage,fetcher}).submit(command);
  const restored=new PersonalMutationSession({binding,storage,fetcher});
  assert.equal(restored.getSnapshot().phase,'uncertain');
  assert.deepEqual(restored.getSnapshot().pending,command);
  denyTodoRead=false;
  await restored.retry();
  assert.equal(restored.getSnapshot().phase,'saved');
  assert.equal(restored.getSnapshot().observedTopics?.length,1);
  const writes=calls.filter(call=>call.method==='POST');
  assert.equal(writes.length,forgetReceipt?2:1);
  if(forgetReceipt)assert.deepEqual(writes[1],writes[0]);
  assert.ok(calls.some(call=>call.path.startsWith('topic/')));
  assert.equal(f.repository.rows.size,2);
  assert.equal(f.repository.receipts.size,1);
  assert.equal(values.size,0);
 }
});

test('unrelated owner history cannot displace the original topic revision during named receipt recovery',async()=>{
 const f=fixture(),binding={ownerId:config.ownerId,spaceId:config.spaceId},storage=commandStorage();
 let denyTopicRead=true,denyHistory=true;
 const writes:string[]=[],historyReads:string[]=[];
 const fetcher:PersonalFetch=async(input,init)=>{
  const path=String(input).slice(root.length),method=(init?.method??'GET') as 'GET'|'POST'|'PATCH';
  if(method==='POST')writes.push(path);
  if(method==='GET'&&path.startsWith('topic/')){
   if(denyTopicRead)return new Response(null,{status:503});
   if(path.includes('/history')){
    historyReads.push(path);
    if(denyHistory)return new Response(null,{status:503});
   }
  }
  return f.request(path,method,init?.body?JSON.parse(String(init.body)):undefined,new Headers(init?.headers).get('idempotency-key')??undefined);
 };
 const command=makeNamedTodoCommand(binding,null,{...base.fields,status:'open'},['Synthetic original name'],'synthetic-historical-topic');
 const session=new PersonalMutationSession({binding,storage,fetcher});
 await session.submit(command);
 assert.equal(session.getSnapshot().phase,'uncertain');
 const [topic]=[...f.repository.rows.values()].filter(row=>row.kind==='inbox');
 assert.ok(topic);
 const rename=await f.request('topic/'+topic.id,'PATCH',{spaceId:config.spaceId,confirmed:true,expectedRevision:1,
  fields:{title:'Synthetic later name',text:'',occurredOn:null,personal:{type:'topic'}}},'synthetic-later-topic');
 assert.equal(rename.status,200);
 for(let index=0;index<102;index++){
  const unrelated=await f.request('todo','POST',{...base,fields:{...base.fields,title:'Synthetic unrelated history '+index}},
   'synthetic-unrelated-history-'+index);
  assert.equal(unrelated.status,201);
 }
 const oldWindow=await (await f.request('topic/'+topic.id+'/history?limit=100','GET')).json();
 assert.equal(oldWindow.truncated,true);
 assert.equal(oldWindow.items.some((entry:{revision:number})=>entry.revision===1),false);
 denyTopicRead=false;
 const restored=new PersonalMutationSession({binding,storage,fetcher});
 await restored.retry();
 assert.equal(restored.getSnapshot().phase,'uncertain');
 denyHistory=false;
 await restored.retry();
 assert.equal(restored.getSnapshot().phase,'saved');
 assert.equal(restored.getSnapshot().observedTopics?.[0].revision,2);
 assert.deepEqual(writes,['todo']);
 const originalTodo=restored.getSnapshot().saved;
 assert.ok(originalTodo);
 assert.equal(f.repository.historyRows.filter(row=>row.id===originalTodo.id).length,1);
 assert.deepEqual(historyReads,Array(2).fill('topic/'+topic.id+'/history?revision=1&sourceId='+topic.source.id));
});

test('exact topic history requires the current owner, space, record, source and revision',async()=>{
 let signedIn=true;
 const f=fixture({writable:false,principal:()=>signedIn?{userId:config.ownerId,email:config.ownerEmail}:null});
 const label=(title:string)=>({title,text:'',occurredOn:null,personal:{type:'topic'}});
 const own=(await f.topic('Synthetic owner label','synthetic-exact-own')).entry;
 const unrelated=(await f.topic('Synthetic different label','synthetic-exact-wrong')).entry;
 const otherSpace={...config,spaceId:'synthetic-other-space'};
 const otherOwner={...config,ownerId:'synthetic-other-owner'};
 const foreign=await Promise.all([otherSpace,otherOwner].map((other,index)=>
  new PersonalService(f.repository,other).mutate(other.ownerId,'topic',null,
   {spaceId:other.spaceId,confirmed:true,fields:label('Synthetic inaccessible')},'synthetic-exact-foreign-'+index)));
 const query=(id:string,sourceId:string,revision=1)=>'topic/'+id+'/history?revision='+revision+'&sourceId='+sourceId;
 const path=query(own.id,own.source.id);
 const response=await f.request(path,'GET');
 assert.equal(response.status,200);
 assert.equal(response.headers.get('cache-control'),'private, no-store');
 assert.deepEqual(await response.json(),{scope:'topic-record-revision-v1',entry:own});
 for(const entry of foreign.map(result=>result.entry))
  assert.equal((await f.request(query(entry.id,entry.source.id),'GET')).status,404);
 assert.equal((await f.request(query(own.id,unrelated.source.id),'GET')).status,404);
 assert.equal((await f.request(query(own.id,own.source.id,2),'GET')).status,404);
 for(const invalid of [path+'&revision=1',path+'&limit=100',path.replace('revision=1','revision=2147483648'),path.replace('topic/','journal/')])
  assert.equal((await f.request(invalid,'GET')).status,400);

 const stored=f.repository.readRecordRevision.bind(f.repository);
 f.repository.readRecordRevision=async(...args)=>{
  const original=await stored(...args);
  signedIn=false;
  return original;
 };
 const ended=await f.request(path,'GET');
 assert.equal(ended.status,401);
 assert.equal(Object.hasOwn(await ended.json(),'entry'),false);
});

test('a reloaded workspace matching the exact named receipt projects a later verified Todo revision',async()=>{
 const f=fixture(),storage=commandStorage(),today='2030-12-02';
 const created=await f.request('todo','POST',base,'synthetic-named-original');
 assert.equal(created.status,201);
 const initial=(await created.json()).entry;
 let denyRead=true;
 const writes:string[]=[],reads:string[]=[];
 const fetcher:PersonalFetch=async(input,init)=>{
  const url=new URL(String(input),baseURL),path=url.pathname.slice(root.length)+url.search,method=(init?.method??'GET') as 'GET'|'POST'|'PATCH';
  if(method==='PATCH')writes.push(path);
  if(method==='GET')reads.push(path);
  if(method==='GET'&&denyRead&&url.pathname===root+'todo/'+initial.id)return new Response(null,{status:503});
  return f.request(path,method,init?.body?JSON.parse(String(init.body)):undefined,new Headers(init?.headers).get('idempotency-key')??undefined);
 };
 const controller=()=>new PersonalWorkspaceController({fetcher,storage,origin:baseURL,today:()=>today,
  key:()=> 'synthetic-named-update',taskWorkspace:true});
 const first=controller();
 await first.refresh();
 assert.equal(first.getSnapshot().state.status,'ready');
 await first.saveTask({id:initial.id,revision:1},{title:'Synthetic named edit',text:'',date:'',status:'open'},['Synthetic linked topic']);
 assert.equal(first.getSnapshot().uncertain,true);
 const revisionTwo=(await (await f.request('todo/'+initial.id,'GET')).json()).entry;
 assert.equal(revisionTwo.revision,2);
 const later=await f.request('todo/'+initial.id,'PATCH',{...base,expectedRevision:2,
  fields:{...revisionTwo.draft,title:'Synthetic later edit'}},'synthetic-later-todo');
 assert.equal(later.status,200);
 const topic=Array.from(f.repository.rows.values()).find(row=>row.kind==='inbox');
 assert.ok(topic);
 Object.assign(f.repository,{readTaskWorkspaceSnapshot:async()=>[
  {...revisionTwo,ownerId:config.ownerId},topic,
 ]});
 denyRead=false;
 const restored=controller();
 await restored.refresh();
 const cached=restored.getSnapshot().state;
 assert.equal(cached.status,'ready');
 if(cached.status==='ready')assert.equal(cached.data.tasks[0].revision,2);
 const settled=await restored.retry();
 assert.equal(settled?.revision,2);
 const current=restored.getSnapshot().state;
 assert.equal(current.status,'ready');
 if(current.status==='ready')assert.equal(current.data.tasks[0].revision,3);
 assert.equal(restored.getSnapshot().mutationError,null);
 assert.deepEqual(writes,['todo/'+initial.id]);
 assert.ok(reads.includes('todo/'+initial.id));
});
