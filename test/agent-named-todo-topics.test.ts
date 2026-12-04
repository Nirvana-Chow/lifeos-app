import assert from 'node:assert/strict';
import test from 'node:test';
import {createAgentHandler} from '../src/agent-api/http.ts';
import type {NamedTodoTopicApproval,NamedTodoTopicBinding,NamedTodoTopicOperation} from '../src/agent-api/named-todo-topics.ts';
import type {AgentScope} from '../src/agent-api/scopes.ts';
import type {PersonalConfig} from '../src/personal-candidate/config.ts';
import {MemoryPort} from './helpers/platform.ts';

const config:PersonalConfig={ownerId:'synthetic-named-owner',ownerEmail:'named-topic@example.invalid',
 spaceId:'synthetic-named-space',baseURL:'http://127.0.0.1:3190',databaseName:'fixture',approval:'personal-manual-v1',allowedTypes:['todo','topic']};
const create='createTodoWithTopicNames',update='updateTodoWithTopicNames',names=[create,update];
const requiredScopes=['todo:read','todo:write','organization:read','organization:write'] as const;
const fields={title:'Synthetic named Todo',notes:'',status:'open',dueOn:null,personal:{project:null,domain:null,topics:[]}};
const original={fields,confirmed:true,topicNames:['Synthetic named label']};
const grantId='synthetic-named-grant';
const post='/v1/todos/named-topics';
const pathFor=(id:string)=>'/v1/todos/'+id+'/named-topics';

function fixture({enable=true,lockAvailable=true,hostReady=true,todoOnly=false}={}){
 const repository=new MemoryPort(),transaction=repository.transaction.bind(repository);
 const scopes:readonly AgentScope[]=todoOnly?['todo:read','todo:write']:requiredScopes;
 const grant={
  grantId,ownerId:config.ownerId,spaceId:config.spaceId,businessDataPolicy:'all-personal-business-v1' as const,
  scopes,
  allowedOperationIds:['getTodo','createTodo','updateTodo',...(todoOnly?[]:['createOrganization','updateOrganization','getOrganization'])],
 };
 const activeOperations=new Set(grant.allowedOperationIds);
 let actualScopes=grant.scopes;
 const approvals=new Map<NamedTodoTopicOperation,{approved:boolean;revision:number}>([[create,{approved:true,revision:1}],[update,{approved:true,revision:1}]]);
 let override:Partial<NamedTodoTopicApproval>={};
 let pauseBefore:ReturnType<typeof barrier>|undefined,pauseAfter:ReturnType<typeof barrier>|undefined;
 let shared:ReturnType<typeof Promise.withResolvers<void>>|undefined;
 let pendingChange:Promise<void>|undefined;
 const lockCalls:NamedTodoTopicApproval[]=[];
 let approvalReads=0,receiptReads=0;
 const matches=(binding:NamedTodoTopicBinding)=>binding.grantId===grantId&&binding.ownerId===config.ownerId&&binding.spaceId===config.spaceId;
 const setApproval=(operationId:NamedTodoTopicOperation,approved:boolean)=>{
  const change=async()=>{
   if(shared)await shared.promise;
   approvals.set(operationId,{approved,revision:(approvals.get(operationId)?.revision??0)+1});
  };
  pendingChange=change();
  return pendingChange;
 };
 repository.transaction=async (owner,key,run)=>{
  let locked:ReturnType<typeof Promise.withResolvers<void>>|undefined;
  try{
   return await transaction(owner,key,tx=>run({...tx,
    receipt:async()=>{receiptReads++;return tx.receipt();},
    lockAgentGrant:async () => true,
    ...(lockAvailable?{lockNamedTodoTopicApproval:async (approval:NamedTodoTopicApproval)=>{
     lockCalls.push(approval);
     if(pauseBefore)await pauseBefore.wait();
     const saved=approvals.get(approval.operationId);
     if(!matches(approval)||owner!==approval.ownerId||!saved?.approved||saved.revision!==approval.revision||
        approval.requiredScopes.join(',')!==requiredScopes.join(',')||!requiredScopes.every(scope=>actualScopes.includes(scope))||
        approval.requiredOperations.some(id=>!activeOperations.has(id)))return false;
     locked=shared=Promise.withResolvers<void>();
     if(pauseAfter)await pauseAfter.wait();
     return true;
    }}:{}),
   }));
  }finally{
   if(locked){shared=undefined;locked.resolve();await pendingChange;}
  }
 };
 const handler=createAgentHandler({
  config,repository,enabled:true,mountPath:'/api/platform/agent',modules:{organization:true,classification:false,businessDataPolicy:true},
  fenceWrites:true,operationAvailable:()=>true,assertWritable:async()=>{},verify:async()=>grant,
  readCurrentGrant:async()=>({...grant,allowedOperationIds:[...activeOperations]}),
  ...(enable?{namedTodoTopics:{ready:async()=>hostReady,readApproval:async(binding:NamedTodoTopicBinding)=>{
   approvalReads++;
   const approval=approvals.get(binding.operationId);
   return matches(binding)&&approval?.approved?{...binding,revision:approval.revision,...override}:null;
  }}}:{}),
 });
 const send=async (path:string,method='GET',body?:unknown,key?:string)=>{
  const response=await handler(new Request(config.baseURL+'/api/platform/agent'+path,{
   method,headers:{host:'127.0.0.1:3190',authorization:'Bearer synthetic-exact-approval',...(key?{'idempotency-key':key}:{}),
    ...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),
  }));
  return {status:response.status,body:await response.json()};
 };
 const capabilities=async(path='/v2/capabilities')=>{
  const result=await send(path);
  assert.equal(result.status,200);
  return result.body.operations.map((value:{id:string})=>value.id) as string[];
 };
 return {repository,send,capabilities,lockCalls,setApproval,
  approvalReads:()=>approvalReads,receiptReads:()=>receiptReads,
  beforeFence:()=>{pauseBefore=barrier();return pauseBefore;},
  afterFence:()=>{pauseAfter=barrier();return pauseAfter;},
  overrideProof:(value:Partial<NamedTodoTopicApproval>)=>{override=value;},
  removeActualScope:(scope:AgentScope)=>{actualScopes=actualScopes.filter(value=>value!==scope);},
  closeOperation:(id:string)=>{activeOperations.delete(id);},
 };
}

function barrier(){
 const reached=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 return {reached:reached.promise,release:()=>release.resolve(),wait:async()=>{reached.resolve();await release.promise;}};
}

test('named Todo routes are default closed and preserve ordinary discovery and organization creation',async()=>{
 const closed=fixture({enable:false});
 const catalog=await closed.capabilities();
 assert.ok(catalog.includes('createTodo'));
 assert.ok(names.every(id=>!catalog.includes(id)));
 assert.equal((await closed.send(post,'POST',original,'synthetic-closed')).status,404);
 assert.equal((await closed.send('/v1/todos','POST',original,'synthetic-reject-new-shape')).status,400);
 assert.equal((await closed.send('/v1/todos','POST',{fields},'synthetic-original-todo')).status,201);
 const payload={fields:{title:'Synthetic ordinary duplicate',text:'',occurredOn:null,personal:{type:'topic'}}};
 const first=await closed.send('/v1/organization/topic','POST',payload,'synthetic-original-topic-a');
 const second=await closed.send('/v1/organization/topic','POST',payload,'synthetic-original-topic-b');
 assert.equal(first.status,201);
 assert.equal(second.status,201);
 assert.notEqual(first.body.entry.id,second.body.entry.id);
 const noFence=fixture({lockAvailable:false});
 const unavailable=await noFence.send(post,'POST',original,'synthetic-no-fence');
 assert.equal(unavailable.status,503);
 assert.equal(noFence.receiptReads(),0);
 assert.equal(noFence.repository.rows.size,0);
 const unready=fixture({hostReady:false});
 assert.ok(!(await unready.capabilities()).some(id=>names.includes(id)));
 assert.equal((await unready.send(post,'POST',original,'synthetic-host-not-ready')).status,503);
 assert.equal(unready.approvalReads(),0);
});

test('revocation before the transaction fence blocks all data and receipt access even after reapproval',async()=>{
 for(const reapprove of [false,true]){
  const f=fixture(),fence=f.beforeFence();
  const request=f.send(post,'POST',original,'synthetic-revoke-before');
  try{
   const reached=await Promise.race([fence.reached.then(()=>true),request.then(()=>false)]);
   assert.equal(reached,true,'the request must enter the same-transaction approval check');
   await f.setApproval(create,false);
   if(reapprove)await f.setApproval(create,true);
  }finally{fence.release();}
  const result=await request;
  assert.equal(result.status,403);
  assert.equal(f.receiptReads(),0);
  assert.equal(f.repository.rows.size,0);
  assert.equal(f.repository.historyRows.length,0);
  assert.equal(f.repository.receipts.size,0);
 }
});

test('disabling one underlying policy operation after admission stops the write even when another operation retains its scopes',async()=>{
 for(const changes of [{method:'POST',disabled:'createOrganization'},{method:'POST',disabled:'createTodo'},
  {method:'PATCH',disabled:'updateTodo'}] as const){
  const f=fixture();
  const initial=changes.method==='PATCH'?await f.send('/v1/todos','POST',{fields},'synthetic-initial-standard-todo'):null;
  if(initial)assert.equal(initial.status,201);
  const baseline={records:f.repository.rows.size,history:f.repository.historyRows.length,receipts:f.repository.receipts.size,reads:f.receiptReads()};
  const path=initial?pathFor(initial.body.entry.id):post,body=initial?{...original,expectedRevision:1}:original;
  const fence=f.beforeFence(),request=f.send(path,changes.method,body,'synthetic-base-operation-race');
  try{
   assert.equal(await Promise.race([fence.reached.then(()=>true),request.then(()=>false)]),true);
   f.closeOperation(changes.disabled);
  }finally{fence.release();}
  assert.deepEqual(await request,{status:403,body:{error:'WRITE_GRANT_REVOKED'}},changes.disabled);
  assert.equal(f.repository.rows.size,baseline.records);
  assert.equal(f.repository.historyRows.length,baseline.history);
  assert.equal(f.repository.receipts.size,baseline.receipts);
  assert.equal(f.receiptReads(),baseline.reads);
 }
});

test('a writing transaction wins approval before revocation and the exact command remains recoverable',async()=>{
 const f=fixture(),fence=f.afterFence(),key='synthetic-revoke-after';
 const request=f.send(post,'POST',original,key);
 let revoked:Promise<void>|undefined,settled=false;
 try{
  assert.equal(await Promise.race([fence.reached.then(()=>true),request.then(()=>false)]),true);
  revoked=f.setApproval(create,false).then(()=>{settled=true;});
  await Promise.resolve();
  assert.equal(settled,false);
 }finally{fence.release();}
 const committed=await request;
 await revoked;
 assert.equal(committed.status,201);
 assert.equal(f.approvalReads(),1,'the committed response does not re-read authority outside the transaction');
 assert.equal(f.repository.rows.size,2);
 assert.equal(f.repository.historyRows.length,2);
 assert.equal(f.repository.receipts.size,1);
 assert.ok(!(await f.capabilities()).includes(create));
 const beforeDeniedReplay=f.receiptReads();
 assert.equal((await f.send(post,'POST',original,key)).status,403);
 assert.equal(f.receiptReads(),beforeDeniedReplay);
 await f.setApproval(create,true);
 const recovered=await f.send(post,'POST',original,key);
 assert.deepEqual(recovered,{status:200,body:{...committed.body,duplicate:true}});
 const reference=recovered.body.topicNamesReceipt.labels[0].reference;
 assert.deepEqual(await f.send('/v1/todos/'+recovered.body.entry.id),{status:200,body:recovered.body.entry});
 const topic=await f.send('/v1/organization/topic/'+reference.id);
 assert.equal(topic.status,200);
 assert.equal(topic.body.sourceId,reference.sourceId);
 assert.equal(topic.body.fields.title,'Synthetic named label');
 assert.equal(f.repository.historyRows.length,2);
 assert.equal(f.repository.receipts.size,1);
});

test('the exact named operation and four actual scopes independently bind approval and discovery',async()=>{
 const narrow=fixture({todoOnly:true});
 assert.ok(!(await narrow.capabilities()).some(id=>names.includes(id)));
 assert.equal((await narrow.send(post,'POST',original,'synthetic-todo-only')).status,403);
 assert.equal(narrow.approvalReads(),0);
 assert.equal(narrow.receiptReads(),0);

 const f=fixture();
 assert.deepEqual((await f.capabilities()).filter(id=>names.includes(id)),names);
 assert.ok(!(await f.capabilities('/v1/capabilities')).some(id=>names.includes(id)));
 assert.equal((await f.send(post,'POST',{...original,confirmed:false},'synthetic-unconfirmed')).status,400);
 for(const bad of [{grantId:'synthetic-other-grant'},{ownerId:'synthetic-other-owner'},{spaceId:'synthetic-other-space'},
  {operationId:update},{revision:0}] satisfies Partial<NamedTodoTopicApproval>[]){
  f.overrideProof(bad);
  assert.equal((await f.send(post,'POST',original,'synthetic-wrong-proof')).status,403);
 }
 assert.equal(f.lockCalls.length,0);
 f.overrideProof({});
 const missing=f.beforeFence(),blocked=f.send(post,'POST',original,'synthetic-scope-lost');
 try{
  assert.equal(await Promise.race([missing.reached.then(()=>true),blocked.then(()=>false)]),true);
  f.removeActualScope('organization:write');
 }finally{missing.release();}
 assert.equal((await blocked).status,403);
 assert.equal(f.receiptReads(),0);
 assert.equal(f.repository.rows.size,0);

 const good=fixture();
 const created=await good.send(post,'POST',original,'synthetic-create-todo');
 assert.equal(created.status,201);
 const id=created.body.entry.id;
 const rename={fields:{...created.body.entry.fields,title:'Synthetic named edit'},expectedRevision:1,confirmed:true,topicNames:['Another label']};
 await good.setApproval(update,false);
 assert.equal((await good.send(pathFor(id),'PATCH',rename,'synthetic-update-todo')).status,403);
 await good.setApproval(update,true);
 const changed=await good.send(pathFor(id),'PATCH',rename,'synthetic-update-todo');
 assert.equal(changed.status,200);
 assert.equal(changed.body.entry.revision,2);
 assert.equal(changed.body.entry.fields.personal.topics.length,2);
 assert.deepEqual(good.lockCalls.map(({operationId,revision,requiredScopes:scopes,requiredOperations})=>[operationId,revision,scopes,requiredOperations]),
  [[create,1,requiredScopes,['createOrganization','createTodo']],[update,3,requiredScopes,['createOrganization','updateTodo']]]);
});
