import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createKeyIssuer,readKeyIssuerConfig} from '../src/agent-api/key-issuer.ts';
import {createKeyManagementHandler} from '../src/agent-api/key-web.ts';
import {PlatformError} from '../src/platform/domain.ts';
import {createNamedTopicApprovalManagement,type NamedTopicApprovalChange,type NamedTopicApprovalRead,type NamedTopicApprovalResult}
 from '../src/agent-api/named-todo-topic-management.ts';

const origin='https://named-management.example.invalid',id='synthetic-grant',digest='a'.repeat(64);
const operation='createTodoWithTopicNames',updateOperation='updateTodoWithTopicNames';
const path='/api/platform/account/api-keys/'+id+'/named-todo-topics/'+operation;
const cookie='synthetic-owner-mfa-cookie';
const body={confirmed:true as const,approved:true,expectedApprovalRevision:0,expectedGrantDigest:digest};
const request=(method:string,url=path,body?:unknown,headers:Record<string,string>={})=>new Request(origin+url,{
 method,headers:{host:new URL(origin).host,cookie,...(method==='PATCH'?{origin}:{}),...headers,
  ...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),
});

function fixture(ready:boolean|'error'=true){
 type Receipt=NonNullable<NamedTopicApprovalResult['receipt']>;
 const receipts=new Map<string,Receipt>(),calls:unknown[]=[];
 let revision=0,approved=false,mfa=true,loseResponse=false;
 const view=(input:NamedTopicApprovalRead):NamedTopicApprovalResult=>{
  if(input.id!==id)throw new PlatformError(404,'NOT_FOUND','Synthetic missing key');
  if(input.operationId===updateOperation)return {approval:{id,operationId:updateOperation,revision:0,approved:false,grantDigest:digest},receipt:null};
  return {approval:{id,operationId:operation,revision,approved,grantDigest:digest},
   receipt:input.commandId?receipts.get(input.commandId)??null:null};
 };
 const issuer=createKeyIssuer({
  authenticate:async value=>mfa&&value===cookie,list:async()=>({keys:[]}),issue:async()=>assert.fail('No key issued'),
  revoke:async()=>assert.fail('No entire key revoked'),namedTodoTopics:{
   ready:async()=>{if(ready==='error')throw Error('synthetic readiness unavailable');return ready;},
   read:async input=>{calls.push(input);return view(input);},
   change:async (input:NamedTopicApprovalChange)=>{
    calls.push(input);
    if(input.id!==id)throw new PlatformError(404,'NOT_FOUND','Synthetic missing key');
    if(input.operationId!==operation)throw new PlatformError(403,'ACCESS_DENIED','No synthetic approval');
    const previous=receipts.get(input.commandId);
    if(previous){
     if(previous.expectedGrantDigest!==input.expectedGrantDigest||previous.expectedApprovalRevision!==input.expectedApprovalRevision||previous.approved!==input.approved)
      throw new PlatformError(409,'KEY_CONFLICT','Command already used');
     return view(input);
    }
    if(input.expectedGrantDigest!==digest||input.expectedApprovalRevision!==revision)throw new PlatformError(409,'KEY_CONFLICT','Synthetic stale state');
    if(approved!==input.approved){revision++;approved=input.approved;}
    receipts.set(input.commandId,{id,operationId:operation,commandId:input.commandId,revision,approved,
     expectedApprovalRevision:input.expectedApprovalRevision,expectedGrantDigest:input.expectedGrantDigest});
    return view(input);
   },
  },
 },Date.now,'requirements-v1');
 const handle=createKeyManagementHandler(origin,async (operation,seenCookie,input)=>{
  const result=await issuer(operation,seenCookie,input);
  if(loseResponse&&result.status===200&&operation==='setNamedTodoTopicApproval'){
   loseResponse=false;
   throw Error('Synthetic issuer response interrupted');
  }
  return Response.json(result.body,{status:result.status});
 });
 return {handle,calls,receipts,lockSession:()=>{mfa=false;},drop:()=>{loseResponse=true;}};
}

test('the key list only advertises the named approval manager when qualified',async()=>{
 const list='/api/platform/account/api-keys';
 const enabled=await fixture().handle(request('GET',list));
 assert.equal(enabled.status,200);
 assert.equal((await enabled.json()).availableNamedTodoTopics,'named-todo-topic-approval-v1');
 for(const readiness of [false,'error'] as const){
  const response=await fixture(readiness).handle(request('GET',list));
  assert.equal(response.status,200,'the ordinary key list works with this manager unavailable');
  assert.equal(Object.hasOwn(await response.json(),'availableNamedTodoTopics'),false);
 }
});

test('the ordinary protected key endpoint reads and recovers an exact confirmed approval without exposing another operation',async()=>{
 const f=fixture(),commandId=randomUUID(),cmd={...body,commandId};
 const initial=await f.handle(request('GET'));
 assert.equal(initial.status,200);
 assert.equal(initial.headers.get('cache-control'),'private, no-store');
 assert.deepEqual(await initial.json(),{approval:{id,operationId:operation,revision:0,approved:false,grantDigest:digest},receipt:null});
 f.drop();
 assert.equal((await f.handle(request('PATCH',path,cmd))).status,503);
 const loaded=(await (await f.handle(request('GET',path+'?commandId='+commandId))).json()) as NamedTopicApprovalResult;
 assert.equal(loaded.approval.revision,1);assert.equal(loaded.approval.approved,true);
 assert.deepEqual(loaded.receipt,{id,operationId:operation,commandId,revision:1,approved:true,expectedApprovalRevision:0,expectedGrantDigest:digest});
 const other=await f.handle(request('GET',path.replace(operation,updateOperation)+'?commandId='+commandId));
 assert.equal((await other.json()).receipt,null);
 assert.equal((await f.handle(request('PATCH',path,{...cmd,approved:false}))).status,409);
 const revoke={...body,commandId:randomUUID(),approved:false,expectedApprovalRevision:1};
 const changed=await f.handle(request('PATCH',path,revoke));
 assert.equal(changed.status,200);
 assert.equal((await changed.json()).approval.revision,2);
 const repeated=await f.handle(request('PATCH',path,cmd));
 assert.equal(repeated.status,200);
 const value=await repeated.json();
 assert.deepEqual(value.receipt,loaded.receipt);
 assert.equal(value.approval.revision,2);assert.equal(value.approval.approved,false);
 assert.equal(f.receipts.size,2);
 f.lockSession();
 const denied=await f.handle(request('GET',path+'?commandId='+commandId));
 assert.equal(denied.status,401);assert.deepEqual(await denied.json(),{error:'AUTH_REQUIRED'});
});

test('the named approval path excludes unsafe origins and fields and remains closed when the issuer is unqualified',async()=>{
 const cmd={...body,commandId:randomUUID()},f=fixture();
 assert.equal((await f.handle(request('PATCH',path,cmd,{authorization:'Bearer synthetic'}))).status,401);
 assert.equal((await f.handle(request('PATCH',path,cmd,{origin:'https://different.example.invalid'}))).status,403);
 assert.equal((await f.handle(request('GET',path,undefined,{'sec-fetch-site':'cross-site'}))).status,403);
 for(const changes of [{id:'other-grant'},{ownerId:'other-owner'},{spaceId:'other-space'},{operationId:updateOperation},
  {confirmed:false},{scopes:['todo:write']},{commandId:'bad'},{expectedApprovalRevision:-1}])
  assert.equal((await f.handle(request('PATCH',path,{...cmd,...changes}))).status,400);
 assert.equal((await f.handle(request('GET',path+'?commandId=wrong'))).status,400);
 assert.equal((await f.handle(request('PATCH',path+'?commandId='+cmd.commandId,cmd))).status,404);
 assert.equal(f.calls.length,0);
 assert.equal((await fixture(false).handle(request('GET'))).status,503);
});

test('the restricted issuer requires its own exact private named approval setting',()=>{
 const base={socketPath:'/private/tmp/fixture/issuer.sock',baseURL:origin,
  databaseURL:'postgresql://lifeos_agent_key_manager:fixture-only@127.0.0.1:55449/lifeos_platform_test_local',
  ownerId:'synthetic-owner',ownerEmail:'owner@example.invalid',spaceId:'synthetic-space',
  sessionSecret:'synthetic-owner-session-value-00000000',agentSecret:'synthetic-key-issuer-value-00000000',
  businessScopes:'requirements-v1',businessDataPolicy:'all-personal-business-v1'};
 const enabled={...base,namedTodoTopics:'named-todo-topic-approval-v1'};
 assert.equal(readKeyIssuerConfig(enabled).namedTodoTopics,'named-todo-topic-approval-v1');
 assert.equal(readKeyIssuerConfig(base).namedTodoTopics,undefined);
 assert.throws(()=>readKeyIssuerConfig({...enabled,namedTodoTopics:'1'}));
 const {businessDataPolicy:_,...scopeOnly}=enabled;
 assert.throws(()=>readKeyIssuerConfig(scopeOnly));
});

test('the restricted PostgreSQL adapter sends only the exact current MFA and approval command to pinned functions',async()=>{
 const owner='synthetic-owner',space='synthetic-space',email='owner@example.invalid',database='lifeos_platform_test_local';
 const commandId=randomUUID(),calls:{sql:string;args:unknown[]}[]=[];
 let qualified=true,released=0;
 const management=createNamedTopicApprovalManagement({connect:async()=>({
  query:async(sql,args=[])=>{
   calls.push({sql,args});
   return {rows:[sql.startsWith('WITH expected')?{qualified}:{value:'synthetic-db-result'}],rowCount:1};
  },release:()=>{released++;},
 })},{ownerId:owner,ownerEmail:email,spaceId:space,databaseName:database},value=>value===cookie?'synthetic-current-owner-session':null);
 assert.equal(await management.ready(),true);
 const binding={id,operationId:operation,commandId} as const;
 await management.read(binding,cookie);
 await management.change({...binding,...body},cookie);
 const identity=['synthetic-current-owner-session',id,owner,email,space,operation];
 assert.deepEqual(calls.filter(call=>call.sql.startsWith('SELECT lifeos_agent.')).map(call=>call.args),
  [[...identity,commandId],[...identity,digest,0,true,commandId]]);
 assert.deepEqual(calls[0]?.args.slice(1),['lifeos_agent_key_manager',database,owner,space]);
 const sql=readFileSync(new URL('../db/0031_named_todo_topic_approval_management.proposed.sql',import.meta.url),'utf8');
 const pins=JSON.parse(String(calls[0]?.args[0])) as [string,string[]][];
 assert.deepEqual(pins.slice(0,2).map(([,digests])=>digests[0]),['named_management_read','named_management_write'].map(tag=>{
  const source=sql.split('$'+tag+'$')[1];
  assert.ok(source);
  return createHash('sha256').update(source).digest('hex');
 }));
 await assert.rejects(management.read(binding,'unverified'),{status:401});
 qualified=false;
 assert.equal(await management.ready(),false);
 await assert.rejects(management.change({...binding,...body},cookie),{status:503});
 assert.equal(calls.filter(call=>call.sql.startsWith('SELECT lifeos_agent.')).length,2);
 assert.equal(released,5);
});
