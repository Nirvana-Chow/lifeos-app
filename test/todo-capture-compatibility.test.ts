import assert from 'node:assert/strict';
import test from 'node:test';
import {createAgentHandler} from '../src/agent-api/http.ts';
import {editorFromEntry} from '../src/personal-candidate/editor.ts';
import {createPersonalPlatformHandler} from '../src/personal-candidate/runtime-http.ts';
import {todoCaptureSource} from '../src/personal-candidate/todo-capture.ts';
import {searchRow} from '../src/personal-search/model.ts';
import type {PublicEntry} from '../src/platform/contracts.ts';
import {MemoryPort} from './helpers/platform.ts';
import {seedTodoCapture} from './helpers/todo-capture-fixture.ts';

const ownerId='fixture-capture-review-owner',spaceId='fixture-capture-review-space';
const config={ownerId,spaceId,ownerEmail:'capture@example.invalid',baseURL:'https://capture.example.invalid',
 databaseName:'fixture',allowedTypes:['todo'],approval:'personal-manual-v1'} as const;
const fields={title:'Synthetic accepted todo',notes:'Confirmed and edited',dueOn:null,status:'open'};
const raw={spaceId,confirmed:true,fields};
const originalLine='  未发布的合成原始行  ';
type Evidence=Parameters<typeof seedTodoCapture>[5];
const variants:Evidence[]=[
 {},{originalLine},{channel:'owner-web',expression:'written'},{channel:'agent-api'},
 {originalLine,channel:'owner-web',expression:'spoken'},
];

function fixture(){
 const repository=new MemoryPort();
 repository.readCurrentSnapshot=async owner=>structuredClone([...repository.rows.values()].filter(row=>row.ownerId===owner));
 function transport(options:{userId?:string;spaceId?:string;anonymous?:boolean}={}){
  const handler=createPersonalPlatformHandler({config:{...config,spaceId:options.spaceId??spaceId},repository,
   storageVerified:true,sessions:{read:async()=>options.anonymous?null:{userId:options.userId??ownerId,email:config.ownerEmail}},
   assertWritable:async()=>{}});
  return async(path:string,method='GET',body?:unknown,key='fixture-capture-default')=>{
   const response=await handler(new Request(config.baseURL+'/api/platform/personal/'+path,{method,
    headers:{host:'capture.example.invalid',origin:config.baseURL,'content-type':'application/json','idempotency-key':key},
    ...(body===undefined?{}:{body:JSON.stringify(body)})}));
   return {status:response.status,body:await response.json(),cache:response.headers.get('cache-control')};
  };
 }
 return {repository,transport};
}

test('owner Todo detail, list, and history read each approved stored format',async()=>{
 const {repository,transport}=fixture(),send=transport();
 const records=[];
 for(const [index,evidence] of variants.entries()){
  const stored=await seedTodoCapture(repository,ownerId,spaceId,'capture-reviewed-'+index,fields,evidence);
  const detail=await send('todo/'+stored.id);
  assert.equal(detail.status,200,JSON.stringify(evidence));
  assert.equal(detail.cache,'private, no-store');
  const entry:PublicEntry=detail.body.entry;
  assert.deepEqual(entry.source.original,stored.source.original);
  assert.deepEqual(todoCaptureSource(entry,spaceId),{initial:fields,channel:evidence.channel??null,
   expression:evidence.expression??null,...(evidence.originalLine!==undefined?{originalLine:evidence.originalLine}:{})});
  assert.equal(editorFromEntry(entry,spaceId).fields.title,fields.title);
  const row=searchRow(entry,spaceId,fields.title);
  assert.equal(row.title,fields.title);
  assert.doesNotMatch(JSON.stringify(row),/未发布的合成原始行/);
  const history=await send('todo/'+stored.id+'/history');
  assert.equal(history.status,200);
  assert.deepEqual(history.body.items[0].source,entry.source);
  records.push(stored.id);
 }
 const list=await send('todo');
 assert.equal(list.status,200);
 assert.deepEqual(new Set(list.body.items.map((entry:PublicEntry)=>entry.id)),new Set(records));
 const rawSearch=await send('search?q='+encodeURIComponent(originalLine.trim()));
 assert.deepEqual(rawSearch.body.items,[]);
});

test('owner can replay an exact historical receipt, while fresh provenance requests leave storage untouched',async()=>{
 const {repository,transport}=fixture(),send=transport();
 for(const [index,evidence] of variants.entries()){
  const key='capture-reviewed-'+index;
  const stored=await seedTodoCapture(repository,ownerId,spaceId,key,fields,evidence);
  const input=(stored.source.original as {input:unknown}).input;
  const replay=await send('todo','POST',input,key);
  if(evidence.channel==='agent-api'){
   assert.equal(replay.status,409);
   assert.equal(replay.body.error.code,'COMMAND_CONFLICT');
  }else{
   assert.equal(replay.status,200);
   assert.equal(replay.body.duplicate,true);
   assert.equal(replay.body.entry.id,stored.id);
  }
 }
 for(const body of [{originalLine},{expression:'written'},{originalLine,expression:'spoken'}]){
  const result=await send('todo','POST',{...raw,...body},'capture-unwritten');
  assert.equal(result.status,409);
  assert.equal(result.body.error.code,'TODO_CAPTURE_WRITE_DISABLED');
 }
 const mismatch=await send('todo','POST',{...raw,originalLine:'other text'},'capture-reviewed-1');
 assert.equal(mismatch.status,409);
 assert.equal(mismatch.body.error.code,'COMMAND_CONFLICT');
 assert.equal(repository.rows.size,variants.length);
 assert.equal(repository.receipts.size,variants.length);
 assert.equal(repository.events.length,variants.length);
 const fresh=await send('todo','POST',raw,'capture-legacy-new');
 assert.equal(fresh.status,201);
 assert.deepEqual(fresh.body.entry.source.original,{marker:'personal-manual-v1',spaceId,type:'todo',input:raw});
});

test('missing source authority and wrong owner or space cannot reveal an original line',async()=>{
 const {repository,transport}=fixture();
 const valid=await seedTodoCapture(repository,ownerId,spaceId,'capture-private',fields,{originalLine});
 const malformed=await seedTodoCapture(repository,ownerId,spaceId,'capture-malformed',fields,{originalLine,expression:'written'});
 assert.equal(todoCaptureSource(valid,'fixture-capture-other-space'),null);
 assert.equal(todoCaptureSource(malformed,spaceId),null);
 assert.equal(todoCaptureSource({...valid,source:{...valid.source,externalId:malformed.id}},spaceId),null);
 const calls=[
  [transport()('todo/'+malformed.id),404],
  [transport({spaceId:'fixture-capture-other-space'})('todo/'+valid.id),404],
  [transport({userId:'fixture-capture-other-owner'})('todo/'+valid.id),403],
  [transport({anonymous:true})('todo/'+valid.id),401],
 ] as const;
 for(const [response,status] of calls){
  const result=await response;
  assert.equal(result.status,status);
  assert.doesNotMatch(JSON.stringify(result.body),/未发布的合成原始行/);
 }
});

test('a normal edit preserves the verbatim source and history without accepting provenance on PATCH',async()=>{
 const {repository,transport}=fixture(),send=transport();
 const stored=await seedTodoCapture(repository,ownerId,spaceId,'capture-original',fields,{originalLine});
 const path='todo/'+stored.id,editedFields={...fields,title:'Later confirmed edit'};
 const edit={...raw,fields:editedFields,expectedRevision:1};
 const refused=await send(path,'PATCH',{...edit,originalLine:'attempted replacement'},'capture-replace-source');
 assert.equal(refused.status,400);
 const written=await send(path,'PATCH',edit,'capture-edit');
 assert.equal(written.status,200);
 assert.equal(written.body.entry.revision,2);
 assert.equal(written.body.entry.draft.title,editedFields.title);
 assert.deepEqual(written.body.entry.source,stored.source);
 assert.deepEqual(todoCaptureSource(written.body.entry,spaceId),{initial:fields,originalLine,channel:null,expression:null});
 const replay=await send(path,'PATCH',edit,'capture-edit');
 assert.equal(replay.status,200);
 assert.equal(replay.body.duplicate,true);
 const history=await send(path+'/history');
 assert.deepEqual(history.body.items.map((entry:PublicEntry)=>entry.revision),[2,1]);
 assert(history.body.items.every((entry:PublicEntry)=>todoCaptureSource(entry,spaceId)?.originalLine===originalLine));
 assert.equal(repository.events.length,2);
});

test('the existing Todo-only Agent detail and snapshot project confirmed fields without capture provenance',async()=>{
 const {repository}=fixture();
 const stored=await seedTodoCapture(repository,ownerId,spaceId,'capture-agent-reader',fields,
  {originalLine,channel:'owner-web',expression:'spoken'});
 const grant={grantId:'synthetic-todo-only',ownerId,spaceId,scopes:['todo:read'] as const};
 const handler=createAgentHandler({config,repository,enabled:true,verify:async()=>grant,
  readCurrentGrant:async()=>grant,operationAvailable:()=>true,assertWritable:async()=>{}});
 const get=(path:string)=>handler(new Request(config.baseURL+'/v1/todos/'+path,
  {headers:{host:'capture.example.invalid',authorization:'Bearer synthetic-todo-reader'}}));
 const detail=await get(stored.id);
 assert.equal(detail.status,200);
 const expected={id:stored.id,sourceId:stored.source.id,revision:1,fields:{...fields,personal:null}};
 assert.deepEqual(await detail.json(),expected);
 const snapshot=await get('snapshot');
 assert.equal(snapshot.status,200);
 assert.deepEqual((await snapshot.json()).items,[expected]);
});
