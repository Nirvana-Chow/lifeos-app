import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {once} from 'node:events';
import test from 'node:test';
import {createAgentHandler} from '../src/agent-api/http.ts';
import {isBusinessMcpOperation,isBusinessMcpApiRoute} from '../src/mcp-http/business-policy.ts';
import {readCookingPlanAgentApproval} from '../src/cooking/plan-agent.ts';
import {CookingPlanService} from '../src/cooking/plan-service.ts';
import {cookingPlanCalendarFenceReady} from '../src/cooking/plan-calendar-fence.ts';
import type {SqlPool} from '../src/platform/postgres.ts';
import type {OperationScope} from '../src/agent-api/personal-operation-registry.ts';
import {MemoryPort} from './helpers/platform.ts';

const ownerId='cooking-agent-owner',spaceId='cooking-agent-space',grantId='approved-cooking-grant';
const baseURL='https://plans.example.invalid',mount='/api/platform/agent';
const collection='/v1/cooking-plans',key='synthetic-cooking-agent-command';
const approval={grantId,ownerId,spaceId};
const command={confirmed:true,intentId:'a009a07e-9e64-457c-a7c9-480b6eb71041',
  recipeId:'535b8bd183a1277c',expectedSourceUrl:'https://en.wikibooks.org/w/index.php?title=Cookbook%3AGazpacho&oldid=4518408',schedule:null};

function fixture(options:{enabled?:boolean;calendar?:boolean;ready?:boolean;wrongApproval?:boolean;namedTopics?:boolean}={}){
  const repo=new MemoryPort(),transaction=repo.transaction.bind(repo);
  const config={ownerId,spaceId,calendarEnabled:options.calendar!==false?true as const:undefined,baseURL,approval:'personal-manual-v1',
    ownerEmail:'synthetic@example.invalid',databaseName:'fixture',allowedTypes:['todo','journal',...(options.namedTopics?['topic'] as const:[])]} as const;
  const modules={organization:options.namedTopics===true,classification:false,businessDataPolicy:true,personalRecords:true};
  let current=true,readAllowed=true,writeAllowed=true,scopeAllowed=true,revokedAt='',stages=0,receiptReads=0;
  const readEvidence=async(owner:string,id:string)=>{
    const currentEntry=await repo.get(owner,'inbox',id);
    const creation=repo.historyRows.find(row=>row.ownerId===owner&&row.id===id&&row.revision===1);
    const event=(repo.events as {id:string;create:boolean;raw:unknown}[]).find(row=>row.id===id&&row.create);
    if(revokedAt==='read')current=false;
    return currentEntry&&creation&&event?{current:currentEntry,creation,raw:event.raw}:null;
  };
  repo.transaction=(owner,requestKey,run)=>transaction(owner,requestKey,tx=>{
    if(revokedAt==='transaction-entry')readAllowed=false;
    return run({...tx,lockRecordIdentity:async()=>{},
    lockCookingPlanCalendarGrant:async binding=>{
      stages++;
      assert.deepEqual([owner,binding.grantId,binding.ownerId,binding.spaceId],
        [ownerId,grantId,ownerId,spaceId]);
      return current&&readAllowed&&writeAllowed;
    },
    receipt:async()=>{receiptReads++;const result=await tx.receipt();if(revokedAt==='receipt')current=false;return result;},
    saveReceipt:async result=>{await tx.saveReceipt(result);if(revokedAt==='saveReceipt')current=false;},
    });
  });
  const apiGrant=(id=grantId)=>({
    ownerId,spaceId,grantId:id,businessDataPolicy:'all-personal-business-v1' as const,
    scopes:['todo:read',...(scopeAllowed&&(readAllowed||writeAllowed)?['calendar:read']:[]),
      ...(scopeAllowed&&writeAllowed?['calendar:write']:[]),
      ...(options.namedTopics?['todo:write','organization:read','organization:write']:[])] as OperationScope[],
    allowedOperationIds:[...(readAllowed?['getCalendar']:[]),...(writeAllowed?['createCalendar']:[]),
      ...(options.namedTopics?['createTodo','updateTodo','createOrganization']:[])],
  });
  const forToken=(token:string)=>token==='synthetic-approved'?apiGrant():
    token==='synthetic-unapproved'?apiGrant('another-policy-grant'):
    token==='synthetic-other-space'?{...apiGrant(),spaceId:'other-space'}:
    token==='synthetic-legacy'?{ownerId,spaceId,grantId:'legacy-cooking-grant',scopes:['todo:read'] as const}:
    token==='synthetic.oauth.token'?{...apiGrant(),oauthFence:{tokenId:'token',bindingId:'binding',bindingRevision:1,expiresAt:Date.UTC(2031,0,1)}}:null;
  const handler=createAgentHandler({enabled:true,config,modules,repository:repo,fenceWrites:true,mountPath:mount,
    ...(options.enabled===false?{}:{cookingPlans:{approval:options.wrongApproval?{...approval,spaceId:'wrong-space'}:approval,
      readEvidence,ready:async()=>options.ready!==false}}),
    ...(options.namedTopics?{namedTodoTopics:{ready:async()=>true,readApproval:async binding=>
      binding.grantId===grantId&&binding.operationId==='createTodoWithTopicNames'?{...binding,revision:1}:null}}:{}),
    verify:async token=>current?forToken(token):null,readCurrentGrant:async (id,oauth)=>!current?null:
      id==='legacy-cooking-grant'?forToken('synthetic-legacy'):oauth?forToken('synthetic.oauth.token'):apiGrant(id),
    operationAvailable:async id=>options.ready!==false&&(id==='getCalendar'?readAllowed:id==='createCalendar'?writeAllowed:true),
    assertWritable:async()=>{},
  });
  async function send(path:string,settings:{method?:'GET'|'POST';body?:unknown;commandKey?:string;token?:string;direct?:boolean}={}){
    const request=new Request(baseURL+mount+path,{
      method:settings.method??'GET',headers:{host:'plans.example.invalid',authorization:'Bearer '+(settings.token??'synthetic-approved'),
        'idempotency-key':settings.commandKey??key,'x-lifeos-agent-source':'direct',
        ...(settings.body?{'content-type':'application/json'}:{})},
      ...(settings.body?{body:JSON.stringify(settings.body)}:{}),
    });
    const response=await handler(request,settings.direct===false?'internal':'direct');
    return {status:response.status,body:await response.json()};
  }
  const web=new CookingPlanService(repo,config,readEvidence);
  return {repo,send,handler,web,stages:()=>stages,receiptReads:()=>receiptReads,revokeAt(value:string){revokedAt=value;},setRead(value:boolean){readAllowed=value;},
    setWrite(value:boolean){writeAllowed=value;},dropScopes(){scopeAllowed=false;}};
}
const ids=(body:{operations:{id:string}[]})=>body.operations.map(row=>row.id).filter(id=>id.endsWith('CookingPlan'));

test('the qualified pair pins both original operations before the original grant and rejects a missing proof',async()=>{
  const migration=readFileSync(new URL('../db/0032_cooking_plan_calendar_fence.proposed.sql',import.meta.url),'utf8');
  const body=migration.split('$calendar_fence$')[1]!;
  const digest=createHash('sha256').update(body).digest('hex');
  assert.ok(body.indexOf('business_policy_control')<body.indexOf("operation_id='createCalendar'"));
  assert.ok(body.indexOf("operation_id='createCalendar'")<body.indexOf("operation_id='getCalendar'"));
  assert.ok(body.indexOf("operation_id='getCalendar'")<body.indexOf('assert_current_business_grant'));
  let qualified=false,released=0;
  const pool:SqlPool={connect:async()=>({
    release(){released++;},
    async query(sql,values){
      assert.match(sql,/p\.prosecdef/);
      assert.match(sql,/a\.grantee<>p\.proowner/);
      assert.deepEqual(values,['synthetic-cooking-plan',digest]);
      return {rows:[{qualified}],rowCount:1};
    },
  })};
  assert.equal(await cookingPlanCalendarFenceReady(pool,'synthetic-cooking-plan'),false);
  qualified=true;
  assert.equal(await cookingPlanCalendarFenceReady(pool,'synthetic-cooking-plan'),true);
  assert.equal(released,2);
});

test('the direct plan approval requires the exact version, grant, owner, space and native Calendar modules',()=>{
  const policy={organization:false,classification:false,businessDataPolicy:true,personalRecords:true};
  const config={ownerId,spaceId,calendarEnabled:true,baseURL,approval:'personal-manual-v1',
    ownerEmail:'synthetic@example.invalid',databaseName:'fixture',allowedTypes:['todo']} as const;
  const valid={version:'cooking-plan-agent-v1',...approval};
  const env={LIFEOS_PERSONAL_COOKING_PLANS:'cooking-plans-v1',LIFEOS_AGENT_COOKING_PLAN_APPROVAL:JSON.stringify(valid)};
  assert.deepEqual(readCookingPlanAgentApproval(env,config,policy),approval);
  assert.equal(readCookingPlanAgentApproval({},config,policy),null);
  assert.equal(readCookingPlanAgentApproval({...env,LIFEOS_PERSONAL_COOKING_PLANS:'1'},config,policy),null);
  assert.equal(readCookingPlanAgentApproval(env,{...config,calendarEnabled:undefined},policy),null);
  assert.equal(readCookingPlanAgentApproval(env,config,{...policy,businessDataPolicy:false}),null);
  for(const change of [{grantId:''},{ownerId:'foreign-owner'},{spaceId:'foreign-space'},{version:'1'},{extra:true}]){
    assert.equal(readCookingPlanAgentApproval({...env,LIFEOS_AGENT_COOKING_PLAN_APPROVAL:JSON.stringify({...valid,...change})},config,policy),null);
  }
});

test('only the explicitly bound calendar grant sees plan operations in direct v2 discovery',async()=>{
  const {send}=fixture();
  assert.deepEqual(ids((await send('/v2/capabilities')).body).sort(),['createCookingPlan','getCookingPlan']);
  assert.deepEqual(ids((await send('/v1/capabilities')).body),[]);
  assert.deepEqual(ids((await send('/v2/capabilities',{direct:false})).body),[]);
  assert.deepEqual(ids((await send('/v2/capabilities',{token:'synthetic-unapproved'})).body),[]);
  assert.deepEqual(ids((await send('/v2/capabilities',{token:'synthetic-legacy'})).body),[]);
  assert.deepEqual(ids((await send('/v2/capabilities',{token:'synthetic.oauth.token'})).body),[]);
  assert.equal((await send(collection,{method:'POST',body:command,direct:false})).status,404);
  assert.equal((await send(collection,{method:'POST',body:command,token:'synthetic.oauth.token'})).status,403);
  assert.equal((await send(collection,{method:'POST',body:command,token:'synthetic-other-space'})).status,403);
  assert.equal((await send(collection,{method:'POST',body:command,token:'synthetic-unapproved'})).status,403);
  for(const options of [{enabled:false},{calendar:false},{ready:false},{wrongApproval:true}]){
    const closed=fixture(options);
    assert.deepEqual(ids((await closed.send('/v2/capabilities')).body),[]);
    assert.ok([403,404,503].includes((await closed.send(collection,{method:'POST',body:command})).status));
    assert.equal(closed.repo.rows.size,0);
  }
  for(const id of ['createCookingPlan','getCookingPlan'])assert.equal(isBusinessMcpOperation(id),false);
  assert.equal(isBusinessMcpApiRoute('POST',collection),false);
});

test('the approved cooking plan and named label operations coexist without sharing approval',async()=>{
  const {send,setRead}=fixture({namedTopics:true});
  const capabilities=async(settings:Parameters<typeof send>[1]={})=>{
    const response=await send('/v2/capabilities',settings);
    assert.equal(response.status,200);
    return response.body.operations.map(({id}:{id:string})=>id)
      .filter((id:string)=>id.endsWith('CookingPlan')||id.endsWith('WithTopicNames')).sort();
  };
  assert.deepEqual(await capabilities(),['createCookingPlan','createTodoWithTopicNames','getCookingPlan']);
  assert.deepEqual(await capabilities({token:'synthetic-unapproved'}),[]);
  assert.equal(isBusinessMcpOperation('createTodoWithTopicNames'),false);
  setRead(false);
  assert.deepEqual(await capabilities(),['createTodoWithTopicNames']);
});

test('an explicitly confirmed plan uses the existing SQL Calendar fence, receipt and independent GET',async()=>{
  const {repo,send,stages,web}=fixture();
  const open={method:'POST',body:command} as const;
  const initial=await send(collection,open);
  assert.equal(initial.status,201,JSON.stringify(initial.body));
  const plan=initial.body.plan;
  assert.equal(plan.recipe.sourceUrl,command.expectedSourceUrl);
  assert.equal(plan.fields.personal.schedule,null);
  assert.ok(stages()>=6);
  assert.equal(repo.rows.size,1);
  assert.equal(repo.receipts.size,1);
  assert.equal((await send('/v1/records/calendar/'+plan.id)).body.entry.sourceId,plan.sourceId);
  assert.deepEqual((await send(collection+'/'+plan.id)).body,{plan});
  assert.deepEqual((await send(collection,open)).body,{plan,duplicate:true});
  assert.equal((await send(collection,{method:'POST',body:{...command,expectedSourceUrl:command.expectedSourceUrl.replace('4518408','4518409')}})).status,409);
  assert.equal((await send(collection,{method:'POST',body:{...command,expectedOwnerId:'other'}})).status,400);
  await assert.rejects(web.create(ownerId,{...command,expectedOwnerId:ownerId,expectedSpaceId:spaceId},key,async()=>{}),
    {code:'COMMAND_CONFLICT'});
  assert.equal(repo.rows.size,1);
});

test('a replaced source cannot create an Agent plan, and its proven rejection carries the exact command',async()=>{
  const {repo,send,stages}=fixture();
  const expectedSourceUrl=command.expectedSourceUrl.replace('4518408','4518407');
  const rejected=await send(collection,{method:'POST',body:{...command,expectedSourceUrl}});
  assert.equal(rejected.status,409);
  assert.deepEqual(rejected.body,{error:'COOKING_PLAN_SOURCE_CHANGED',rejected:{
    state:'not-created',key,intentId:command.intentId,recipeId:command.recipeId,expectedSourceUrl,schedule:null,
  }});
  assert.equal(repo.rows.size,0);
  assert.equal(repo.receipts.size,0);
  assert.ok(stages()>=2);
});

test('loopback direct HTTP discovers, writes, rereads and retries a single authorized plan',async()=>{
  const {handler,repo}=fixture();
  const server=createServer(async(incoming,outgoing)=>{
    try{
      const chunks:Uint8Array[]=[];
      for await(const chunk of incoming)chunks.push(chunk as Uint8Array);
      const body=Buffer.concat(chunks);
      const headers=new Headers();
      for(const [name,value] of Object.entries(incoming.headers)){
        if(typeof value==='string')headers.set(name,value);
      }
      // Transport the synthetic HTTPS authority over an isolated loopback socket.
      headers.set('host','plans.example.invalid');
      const answer=await handler(new Request(baseURL+(incoming.url??'/'),{method:incoming.method,headers,
        ...(body.length?{body:body.toString('utf8')}:{}),
      }),'direct');
      outgoing.writeHead(answer.status,Object.fromEntries(answer.headers));
      outgoing.end(await answer.text());
    }catch{outgoing.writeHead(500).end();}
  });
  server.listen(0,'127.0.0.1');
  try{
    await once(server,'listening');
    const address=server.address();
    assert.ok(address&&typeof address!=='string');
    const origin='http://127.0.0.1:'+address.port+mount;
    const authorized={authorization:'Bearer synthetic-approved'};
    const discovered=await fetch(origin+'/v2/capabilities',{headers:authorized});
    assert.deepEqual(ids(await discovered.json()).sort(),['createCookingPlan','getCookingPlan']);
    const request={method:'POST',headers:{...authorized,'content-type':'application/json','idempotency-key':key},body:JSON.stringify(command)};
    const created=await fetch(origin+collection,request);
    assert.equal(created.status,201);
    const receipt=await created.json();
    const detail=await fetch(origin+collection+'/'+receipt.plan.id,{headers:authorized});
    assert.equal(detail.status,200);
    assert.deepEqual(await detail.json(),{plan:receipt.plan});
    const repeated=await fetch(origin+collection,request);
    assert.equal(repeated.status,200);
    assert.deepEqual(await repeated.json(),{...receipt,duplicate:true});
    assert.equal(repo.rows.size,1);
    assert.equal(repo.receipts.size,1);
  }finally{
    await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  }
});

test('revocation and scope changes fail closed at the existing Calendar write and read boundaries',async()=>{
  for(const stage of ['receipt','saveReceipt']){
    const f=fixture();
    f.revokeAt(stage);
    assert.equal((await f.send(collection,{method:'POST',body:command})).status,403);
    assert.equal(f.repo.rows.size,0);
    assert.equal(f.repo.receipts.size,0);
  }
  const f=fixture();
  const created=await f.send(collection,{method:'POST',body:command});
  assert.equal(created.status,201);
  f.setWrite(false);
  assert.equal((await f.send(collection,{method:'POST',body:command})).status,403);
  assert.deepEqual(ids((await f.send('/v2/capabilities')).body),['getCookingPlan']);
  f.revokeAt('read');
  assert.equal((await f.send(collection+'/'+created.body.plan.id)).status,403);
  const unscoped=fixture();
  unscoped.dropScopes();
  assert.deepEqual(ids((await unscoped.send('/v2/capabilities')).body),[]);
  assert.equal((await unscoped.send(collection,{method:'POST',body:command})).status,403);
  const noReadback=fixture();
  noReadback.setRead(false);
  assert.deepEqual(ids((await noReadback.send('/v2/capabilities')).body),[]);
  assert.equal((await noReadback.send(collection,{method:'POST',body:command})).status,403);
  assert.equal(noReadback.repo.rows.size,0);
});

test('revoking the Calendar read operation at transaction entry blocks writes and receipt replay',async()=>{
  const fresh=fixture();
  fresh.revokeAt('transaction-entry');
  const denied=await fresh.send(collection,{method:'POST',body:command});
  assert.deepEqual({status:denied.status,rows:fresh.repo.rows.size,receipts:fresh.repo.receipts.size,reads:fresh.receiptReads()},
    {status:403,rows:0,receipts:0,reads:0});
  const f=fixture();
  assert.equal((await f.send(collection,{method:'POST',body:command})).status,201);
  const before=f.receiptReads();
  f.revokeAt('transaction-entry');
  const replay=await f.send(collection,{method:'POST',body:command});
  assert.deepEqual({status:replay.status,rows:f.repo.rows.size,receipts:f.repo.receipts.size,reads:f.receiptReads()},
    {status:403,rows:1,receipts:1,reads:before});
});
