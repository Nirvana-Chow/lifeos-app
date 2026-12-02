import assert from 'node:assert/strict';
import test from 'node:test';
import {isRecipeSelectionEntry} from '../src/cooking/recipe-selection-domain.ts';
import {createAgentHandler} from '../src/agent-api/http.ts';
import {businessMcpOperations,policyOAuthBusinessMcpOperations} from '../src/agent-api/capabilities.ts';
import {policyAuthorizationScopes} from '../src/agent-api/business-policy.ts';
import {recipeSelectionOperations} from '../src/agent-api/personal-operation-registry.ts';
import {readCurrentAgentGrant} from '../src/agent-api/runtime.ts';
import {createPersonalPlatformHandler} from '../src/personal-candidate/runtime-http.ts';
import {DraftService} from '../src/platform/service.ts';
import {RecordWindowService} from '../src/platform/window-service.ts';
import {MemoryPort} from './helpers/platform.ts';

const recipeId='535b8bd183a1277c';
const route='cooking/recipes';
const config={ownerId:'synthetic-cooking-owner',ownerEmail:'cook@example.invalid',spaceId:'synthetic-cooking-space',databaseName:'fixture',baseURL:'https://cook.example.invalid',approval:'personal-manual-v1',allowedTypes:['todo','journal'],cookingEnabled:true,recipeSelectionEnabled:true} as const;

function fixture(options:{enabled?:boolean;storage?:boolean;lock?:boolean;recipeEnabled?:boolean;spaceId?:string}={}){
  const repository=new MemoryPort();
  const transaction=repository.transaction.bind(repository);
  repository.readCurrentSnapshot=async owner=>structuredClone([...repository.rows.values()].filter(row=>row.ownerId===owner));
  repository.readRecipeSelectionSnapshot=async owner=>structuredClone([...repository.rows.values()].filter(row=>row.ownerId===owner&&isRecipeSelectionEntry(row)));
  repository.transaction=(owner,key,run)=>transaction(owner,key,tx=>run({...tx,...(options.lock===false?{}:{lockRecordIdentity:async()=>{}})}));
  let principal:{userId:string;email:string}|null={userId:config.ownerId,email:config.ownerEmail};
  let writable=true;
  const handler=()=>createPersonalPlatformHandler({repository,config:{...config,spaceId:options.spaceId??config.spaceId,cookingEnabled:options.enabled===false?undefined:true,recipeSelectionEnabled:options.recipeEnabled===false?undefined:true},
    storageVerified:options.storage!==false,sessions:{read:async()=>principal},assertWritable:async()=>{if(!writable)throw Error('closed');}});
  function open(){const handle=handler();return async(path:string,method='GET',body?:unknown,key='synthetic-recipe-command',origin=config.baseURL)=>{
    const response=await handle(new Request(config.baseURL+'/api/platform/personal/'+path,{method,headers:{
      host:'cook.example.invalid',origin,'content-type':'application/json','idempotency-key':key,
    },...(body===undefined?{}:{body:JSON.stringify(method==='PUT'?{expectedOwnerId:config.ownerId,expectedSpaceId:config.spaceId,...body as object}:body)})}));
    return {status:response.status,body:await response.json(),cache:response.headers.get('cache-control')};
  };}
  return {repository,open,setOwner(value:typeof principal){principal=value;},closeWrites(){writable=false;}};
}

const save={selected:true,expectedRevision:null};

test('owner saves, reads, removes and reselects a recipe without creating a meal',async()=>{
  const {repository,open}=fixture(),send=open(),item=route+'/'+recipeId;
  assert.equal((await send(item)).body.entry,null);
  const created=await send(item,'PUT',save);
  assert.equal(created.status,201,JSON.stringify(created.body));
  assert.equal(created.cache,'private, no-store');
  const row=created.body.entry;
  assert.deepEqual(row.recipe,{id:recipeId,title:'西班牙番茄冷汤',platform:'Wikibooks Cookbook',sourceUrl:'https://en.wikibooks.org/w/index.php?title=Cookbook%3AGazpacho&oldid=4518408',version:'4518408',authorsUrl:'https://en.wikibooks.org/w/index.php?title=Cookbook%3AGazpacho&action=history'});
  assert.deepEqual((await open()(item)).body.entry,row);
  assert.equal((await send(item,'PUT',save)).body.duplicate,true);
  assert.equal((await send(item,'PUT',{selected:false,expectedRevision:1})).status,409);
  const removed=await send(item,'PUT',{selected:false,expectedRevision:1},'synthetic-recipe-remove');
  assert.equal(removed.status,200);
  assert.equal(removed.body.entry.selected,false);
  assert.equal((await open()(route)).body.items[0].selected,false);
  const reselected=await send(item,'PUT',{selected:true,expectedRevision:2},'synthetic-recipe-restore');
  assert.deepEqual(reselected.body.entry,{...row,selected:true,revision:3,updatedAt:reselected.body.entry.updatedAt});
  assert.deepEqual((await send(item+'/history')).body.items.map((entry:{revision:number})=>entry.revision),[3,2,1]);
  assert.equal(repository.rows.size,1);
  assert.equal((await send('cooking/snapshot')).body.total,0);
  assert.equal((await send('overview?today=2030-01-02')).body.items.length,0);

  const legacy=new DraftService(repository),windowed=new RecordWindowService(repository);
  assert.deepEqual(await legacy.list(config.ownerId,'inbox'),[]);
  await assert.rejects(legacy.get(config.ownerId,'inbox',row.id),{status:404});
  await assert.rejects(legacy.history(config.ownerId,'inbox',row.id),{status:404});
  await assert.rejects(legacy.mutate(config.ownerId,'inbox',row.id,{title:'not a legacy inbox item',expectedRevision:3},'synthetic-generic-recipe-update'),{status:404});
  await assert.rejects(legacy.createTodoFromInbox(config.ownerId,row.id,{expectedRevision:3},'synthetic-generic-recipe-convert'),{status:404});
  assert.equal((await send(item,'DELETE')).status,405);
  assert.equal((await send(item,'PUT',{selected:true,expectedRevision:3},'synthetic-recipe-no-change')).body.entry.revision,3);
  assert.equal(repository.historyRows.length,3);
  assert.deepEqual(await legacy.exportSnapshot(config.ownerId),{entries:[],history:[]});
  assert.deepEqual((await windowed.page(config.ownerId,'search',new URLSearchParams({q:'西班牙',includeSynthetic:'true'}))).items,[]);
});

test('selection endpoint denies invalid authority and cannot attach caller-supplied sources',async()=>{
  const item=route+'/'+recipeId,f=fixture(),send=f.open();
  assert.equal((await send(item,'PUT',{...save,sourceUrl:'https://press.example.invalid'})).status,400);
  assert.equal((await send(item,'PUT',save,'synthetic-foreign-origin','https://foreign.example.invalid' as typeof config.baseURL)).status,403);
  assert.equal((await send(route+'/0000000000000000','PUT',save)).status,404);
  assert.equal((await fixture({enabled:false}).open()(route)).status,404);
  assert.equal((await fixture({storage:false}).open()(route)).status,404);
  assert.equal((await fixture({lock:false}).open()(item,'PUT',save)).status,503);
  f.setOwner({userId:'synthetic-other',email:'other@example.invalid'});
  assert.equal((await send(item)).status,403);
  f.setOwner(null);
  assert.equal((await send(item)).status,401);
  f.setOwner({userId:config.ownerId,email:config.ownerEmail});
  f.closeWrites();
  assert.equal((await send(item,'PUT',save)).status,503);
  assert.equal(f.repository.rows.size,0);
});

test('a same-owner space change after preflight rejects the frozen command before any write',async()=>{
  const before=fixture(),after=fixture({spaceId:'synthetic-other-space'});
  const baseline=await before.open()('status');
  assert.equal(baseline.body.spaceId,config.spaceId);
  assert.equal(baseline.body.recipeSelectionEnabled,true);
  const item=route+'/'+recipeId,send=after.open();
  const denied=await send(item,'PUT',save);
  assert.equal(denied.status,403);
  assert.equal(denied.body.error.code,'RECIPE_SELECTION_SCOPE_CHANGED');
  assert.equal((await send(item,'PUT',{...save,expectedSpaceId:'synthetic-other-space',expectedOwnerId:'synthetic-other-owner'})).status,403);
  assert.equal((await send(item,'PUT',{...save,expectedSpaceId:null})).status,400);
  assert.equal(after.repository.rows.size,0);
  assert.equal(after.repository.receipts.size,0);
  assert.equal((await send(item,'PUT',{...save,expectedSpaceId:'synthetic-other-space'})).status,201);
});

test('native collection defaults closed while ordinary Cooking stays available',async()=>{
  const send=fixture({recipeEnabled:false}).open();
  assert.equal((await send('status')).body.cookingEnabled,true);
  assert.equal((await send('status')).body.recipeSelectionEnabled,false);
  assert.equal((await send(route)).status,404);
  assert.equal((await send(route+'/'+recipeId,'PUT',save)).status,404);
  assert.equal((await send('cooking/snapshot')).status,200);
});

test('competing first saves serialize against one owner/catalog identity',async()=>{
  const {repository,open}=fixture(),send=open(),item=route+'/'+recipeId;
  const results=await Promise.all([send(item,'PUT',save,'synthetic-race-selection-a'),send(item,'PUT',save,'synthetic-race-selection-b')]);
  assert.deepEqual(results.map(result=>result.status).sort(),[201,409]);
  assert.equal(repository.rows.size,1);
  assert.equal(repository.historyRows.length,1);
});

test('dedicated Agent recipe grants discover and verify only their current exact operations',async()=>{
  const repository=new MemoryPort(),transact=repository.transaction.bind(repository);
  repository.readRecipeSelectionSnapshot=async owner=>structuredClone([...repository.rows.values()].filter(row=>row.ownerId===owner&&isRecipeSelectionEntry(row)));
  let locked=true,ready=true,reads=0,changedAfterRead=false;
  const nonsecret={grantId:'recipe-fixture-grant',ownerId:config.ownerId,spaceId:config.spaceId};
  const readGrant={...nonsecret,scopes:['recipe-selection:read'] as const};
  const writeGrant={...nonsecret,scopes:['recipe-selection:read','recipe-selection:write'] as const};
  const todoGrant={...nonsecret,scopes:['todo:read'] as const};
  const broadGrant={...writeGrant,businessDataPolicy:'all-personal-business-v1' as const,allowedOperationIds:['saveRecipeSelection']};
  let original:typeof readGrant|typeof writeGrant|typeof todoGrant|typeof broadGrant=writeGrant;
  let current: typeof writeGrant|typeof readGrant|typeof todoGrant|typeof broadGrant|null=original;
  const read=repository.readRecipeSelectionSnapshot;
  repository.readRecipeSelectionSnapshot=async(owner,spaceId)=>{reads++;const result=await read(owner,spaceId);if(changedAfterRead)current=null;return result;};
  const recorded:{id?:string;scopes:readonly string[]}[]=[];
  repository.transaction=(owner,key,run)=>transact(owner,key,tx=>run({...tx,lockRecordIdentity:async()=>{},
    lockRecipeSelectionAgentGrant:async (binding,scopes)=>{recorded.push({id:binding.operationId,scopes});return locked&&binding.grantId===nonsecret.grantId&&binding.ownerId===owner&&binding.spaceId===config.spaceId;}}));
  const opts={config,repository,enabled:true,modules:{organization:false,classification:false,recipeSelection:true},
    verify:async()=>original,readCurrentGrant:async()=>current,operationAvailable:()=>true,
    recipeSelectionReady:async()=>ready,assertWritable:async()=>{},fenceWrites:true};
  function http(handler=createAgentHandler(opts)){
    return async(path:string,method='GET',body?:unknown,key='synthetic-api-recipe-key')=>{
      const response=await handler(new Request(config.baseURL+path,{method,headers:{
        host:'cook.example.invalid',authorization:'Bearer synthetic-owner-cooking-agent-token','content-type':'application/json','idempotency-key':key,
      },...(body===undefined?{}:{body:JSON.stringify(body)})}));
      return {status:response.status,body:await response.json(),cache:response.headers.get('cache-control')};
    };
  }
  const all=['snapshotRecipeSelections','getRecipeSelection','getRecipeSelectionHistory','saveRecipeSelection','removeRecipeSelection'];
  const route='/v1/recipe-selections',item=route+'/'+recipeId,discover='/v2/capabilities';
  const send=http(),off=http(createAgentHandler({...opts,recipeSelectionReady:undefined}));
  const notActivated=http(createAgentHandler({...opts,config:{...config,recipeSelectionEnabled:undefined}}));
  assert.equal((await notActivated(item)).status,404);
  assert.deepEqual((await notActivated(discover)).body.operations.map(({id}:{id:string})=>id),['discoverV2']);
  assert.equal((await off(item)).status,404);
  assert.deepEqual((await off(discover)).body.operations.map(({id}:{id:string})=>id),['discoverV2']);
  ready=false;
  assert.equal((await send(item)).status,503);
  assert.deepEqual((await send(discover)).body.operations.map(({id}:{id:string})=>id),['discoverV2']);
  ready=true;
  original=current=todoGrant;
  const legacy=await send('/v1/capabilities');
  assert.equal(legacy.status,200);
  assert.ok(legacy.body.operations.some(({id}:{id:string})=>id==='getTodo'));
  assert.equal((await send(item)).status,403);
  original=current=broadGrant;
  assert.equal((await send(item,'PATCH',{confirmed:true,expectedRevision:null})).status,403);
  original=current=readGrant;
  assert.deepEqual((await send(discover)).body.operations.map(({id}:{id:string})=>id),[...all.slice(0,3),'discoverV2']);
  assert.equal((await send(item,'PATCH',{confirmed:true,expectedRevision:null})).status,403);
  original=current=writeGrant;
  assert.deepEqual((await send(discover)).body.operations.map(({id}:{id:string})=>id),[...all,'discoverV2']);
  assert.equal((await send(item,'PATCH',{confirmed:false,expectedRevision:null})).status,400);
  assert.equal((await send(item,'PATCH',{confirmed:true,expectedRevision:null,recipe:{id:recipeId}})).status,400);
  assert.equal(repository.rows.size,0);
  locked=false;
  assert.equal((await send(item,'PATCH',{confirmed:true,expectedRevision:null})).status,403);
  assert.equal(repository.receipts.size,0);
  locked=true;
  const saved=await send(item,'PATCH',{confirmed:true,expectedRevision:null});
  assert.equal(saved.status,201,JSON.stringify(saved.body));
  assert.equal(saved.cache,'private, no-store');
  assert.equal((await send(item)).body.entry.sourceId,saved.body.entry.sourceId);
  assert.deepEqual(recorded.at(-1),{id:'saveRecipeSelection',scopes:['recipe-selection:read','recipe-selection:write']});
  assert.equal((await send(item,'PATCH',{confirmed:true,expectedRevision:null})).body.duplicate,true);
  assert.equal((await send(item+'/remove','POST',{confirmed:true,expectedRevision:1},'synthetic-removed-recipe-key')).body.entry.selected,false);
  assert.deepEqual((await send(item+'/history')).body.items.map((value:{revision:number})=>value.revision),[2,1]);
  assert.equal(repository.historyRows.length,2);
  const historical=await send(item,'PATCH',{confirmed:true,expectedRevision:null});
  assert.equal(historical.body.entry.revision,1);
  assert.equal((await send(item)).body.entry.revision,2);
  assert.deepEqual(repository.events.at(-1),{id:saved.body.entry.id,create:false,raw:{recipeId,selected:false,expectedRevision:1,
    actor:{kind:'agent-grant',grantId:nonsecret.grantId,operationId:'removeRecipeSelection'}}});
  changedAfterRead=true;
  const blocked=await send(route);
  assert.equal(blocked.status,403);
  assert.deepEqual(Object.keys(blocked.body),['error']);
  current=writeGrant;
  assert.equal((await send(route+'?spaceId=foreign')).status,404);
  assert.equal(reads,1);

  assert.equal(businessMcpOperations.some(op=>all.includes(op.id)),false);
  assert.equal(policyOAuthBusinessMcpOperations.some(op=>all.includes(op.id)),false);
  assert.equal(recipeSelectionOperations.every(op=>policyAuthorizationScopes(op)===null),true);
});

test('qualified grant resolution recognizes only the dedicated opted-in record',async()=>{
  const row={id:'synthetic-grant',referenceId:config.ownerId,metadata:{spaceId:config.spaceId,recipeSelectionAccess:'recipe-selection-v1'},
    permissions:{'recipe-selection':['read','write']},enabled:true,expiresAt:'2098-01-01T00:00:00.000Z'};
  const grants=(value:unknown,enabled=false)=>readCurrentAgentGrant({query:async()=>({rows:[value]})},row.id,undefined,false,false,false,enabled);
  assert.equal(await grants(row),null);
  assert.deepEqual((await grants(row,true))?.scopes,['recipe-selection:read','recipe-selection:write']);
  assert.equal(await grants({...row,expiresAt:null},true),null);
  assert.equal(await grants({...row,enabled:false},true),null);
  assert.equal(await grants({...row,permissions:{'recipe-selection':['write']}},true),null);
  assert.equal(await grants({...row,metadata:{...row.metadata,businessDataPolicy:'all-personal-business-v1'}},true),null);
  assert.equal(await grants({...row,permissions:{...row.permissions,todo:['read']}},true),null);
});
