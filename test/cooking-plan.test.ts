import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {projectCalendarRecords} from '../src/calendar-candidate/personal-projection.ts';
import {PersonalCalendarService} from '../src/calendar-candidate/personal-service.ts';
import {personalEntryType,PersonalService} from '../src/personal-candidate/service.ts';
import {createCookingPlanHandler,cookingPlansPath} from '../src/cooking/plan-http.ts';
import {CookingPlanNotCreated,freezeCookingPlan,keepCookingPlan,readPendingCookingPlan,submitCookingPlan} from '../src/cooking/plan-client.ts';
import {readPostgresCookingPlanEvidence} from '../src/cooking/plan-postgres.ts';
import {CookingPlanService} from '../src/cooking/plan-service.ts';
import {getRecordableRecipe} from '../src/cooking/catalog.ts';
import type {SqlClient,SqlPool} from '../src/platform/postgres.ts';
import {PlatformError} from '../src/platform/domain.ts';
import {MemoryPort} from './helpers/platform.ts';

const ownerId='synthetic-plan-owner',spaceId='synthetic-plan-space',baseURL='https://plan.example.invalid';
const date='2030-02-03',nextDate='2030-02-04',clock='2030-01-07T11:00:00.000Z';
const body={
  confirmed:true,expectedOwnerId:ownerId,expectedSpaceId:spaceId,
  intentId:'42a47878-8273-47ae-8cab-272372a455f7',recipeId:'535b8bd183a1277c',
  expectedSourceUrl:'https://en.wikibooks.org/w/index.php?title=Cookbook%3AGazpacho&oldid=4518408',
  schedule:{kind:'all-day',startDate:date,endDate:nextDate},
};
const key='synthetic-cooking-plan-key';

function fixture(actualSpace=spaceId){
  const repository=new MemoryPort();
  const config={ownerId,spaceId:actualSpace,baseURL,ownerEmail:'plan@example.invalid',
    allowedTypes:['calendar','cooking'] as const,approval:'personal-manual-v1' as const,databaseName:'synthetic',calendarEnabled:true as const};
  const transaction=repository.transaction.bind(repository);
  let failHistory=false,principal:string|null=ownerId,afterHistory:(()=>void)|undefined,afterCommit:(()=>void)|undefined;
  let checks=0,revokeAt=Infinity;
  repository.transaction=(owner,command,run)=>transaction(owner,command,tx=>run({
    ...tx,lockRecordIdentity:async()=>{},
    write:async(entry,raw,create)=>{
      await tx.write(entry,raw,create);
      if(failHistory)throw Error('Synthetic history write failure');
      afterHistory?.();
    },
  })).then(result=>{afterCommit?.();return result;});
  repository.readCurrentSnapshot=async owner=>[...repository.rows.values()].filter(entry=>entry.ownerId===owner);
  const pool:SqlPool={connect:async()=>{
    let active=false,scope:string|undefined;
    const client:SqlClient={release(){assert.equal(active,false);},async query(sql,values=[]){
      if(sql==='BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'){
        assert.equal(active,false);active=true;
      }else if(sql.startsWith('SELECT set_config(')){
        assert.equal(active,true);scope=values[0] as string;
      }else if(sql.includes('JOIN lifeos_platform.platform_source')){
        assert.equal(active,true);assert.equal(values[0],scope);assert.equal(values[1],'inbox');
        const entry=repository.rows.get(values[2] as string);
        if(entry&&entry.ownerId===scope&&entry.kind==='inbox'){
          return {rowCount:1,rows:[{id:entry.id,owner_id:entry.ownerId,kind:entry.kind,draft:entry.draft,
            revision:entry.revision,created_at:entry.createdAt,updated_at:entry.updatedAt,source_id:entry.source.id,
            source_version:entry.source.version,external_id:entry.source.externalId,as_of:entry.source.asOf,original:entry.source.original}]};
        }
      }else if(sql.includes('FROM lifeos_platform.platform_history')){
        assert.equal(active,true);assert.equal(values[0],scope);assert.match(sql,/record_id=\$2 AND revision=1 AND snapshot/);
        const [owner,id,source,marker]=values;
        const snapshot=repository.historyRows.find(row=>row.ownerId===owner&&row.id===id&&row.revision===1&&row.source.id===source);
        const event=(repository.events as {id:string;raw:{marker?:string};create:boolean}[])
          .find(row=>row.id===id&&row.create&&row.raw.marker===marker);
        if(snapshot&&event)return {rowCount:1,rows:[{snapshot,raw:event.raw}]};
      }else if(sql==='COMMIT'||sql==='ROLLBACK'){
        assert.equal(active,true);active=false;
      }else assert.fail('Unexpected PostgreSQL call');
      return {rowCount:0,rows:[]};
    }};
    return client;
  }};
  const calendar=new PersonalCalendarService(new PersonalService(repository,config),{...config,enabled:true,writable:true});
  function open(resolvedSpace=actualSpace){
    const service=new CookingPlanService(repository,{...config,spaceId:resolvedSpace},readPostgresCookingPlanEvidence(pool),()=>clock);
    return createCookingPlanHandler({baseURL,service,resolveOwner:async()=>principal,
      assertOwner:async owner=>{
        if(++checks>=revokeAt||owner!==principal)throw new PlatformError(403,'OWNER_ONLY','Fixture closed');
      },assertWritable:async()=>{}});
  }
  async function send({requestBody,command=key,id,signal,origin=baseURL,bearer,resolvedSpace}:{
    requestBody?:unknown;command?:string;id?:string;signal?:AbortSignal;origin?:string;bearer?:string;resolvedSpace?:string;
  }={}){
    const handler=open(resolvedSpace);
    const result=await handler(new Request(baseURL+cookingPlansPath+(id?'/'+id:''),{
      method:requestBody===undefined?'GET':'POST',signal,
      headers:{host:'plan.example.invalid',origin,'idempotency-key':command,'content-type':'application/json',...(bearer?{authorization:bearer}:{})},
      ...(requestBody===undefined?{}:{body:JSON.stringify(requestBody)}),
    }));
    assert.ok(result);
    return {status:result.status,body:await result.json(),cache:result.headers.get('cache-control')};
  }
  return {repository,calendar,send,failHistory(){failHistory=true;},restore(){failHistory=false;},
    revokeIn(steps:number){revokeAt=checks+steps;},setPrincipal(value:string|null){principal=value;},
    onHistory(action?:()=>void){afterHistory=action;},onCommit(action?:()=>void){afterCommit=action;}};
}

test('a fixed recipe plan is an ordinary calendar event with a separate verified association',async()=>{
  const {repository,calendar,send}=fixture();
  const result=await send({requestBody:body});
  assert.equal(result.status,201,JSON.stringify(result.body));
  assert.equal(result.cache,'private, no-store');
  const {entry,recipe,linkedRevision}=result.body.plan;
  assert.deepEqual(recipe,{id:body.recipeId,sourceUrl:'https://en.wikibooks.org/w/index.php?title=Cookbook%3AGazpacho&oldid=4518408'});
  assert.equal(entry.revision,1);
  assert.equal(linkedRevision,1);
  assert.equal(entry.fields.occurredOn,null);
  assert.deepEqual(entry.fields.personal.schedule,body.schedule);
  assert.equal(personalEntryType(repository.rows.get(entry.id)!,spaceId),'calendar');
  assert.deepEqual(await calendar.get(ownerId,entry.id),entry);
  assert.deepEqual((await send({id:entry.id})).body.plan,result.body.plan);
  assert.equal((await send({id:entry.id,resolvedSpace:'synthetic-other-space'})).status,404);
  const raw=(repository.events[0] as {raw:Record<string,unknown>}).raw;
  for(const [field,incorrect] of Object.entries({ownerId:'unrelated-owner',spaceId:'unrelated-space',
    eventId:'42a47878-8273-47ae-8cab-272372a455f7',sourceId:'42a47878-8273-47ae-8cab-272372a455f7',linkedRevision:2})){
    const correct=raw[field];
    raw[field]=incorrect;
    assert.equal((await send({id:entry.id})).status,404);
    raw[field]=correct;
  }
  assert.equal(repository.rows.size,1);
  assert.equal(repository.historyRows.length,1);
  assert.equal(repository.receipts.size,1);
  const changed=await calendar.mutate(ownerId,entry.id,{
    confirmed:true,spaceId,expectedRevision:1,
    fields:{...entry.fields,title:'修改后的计划'},
  },'synthetic-ordinary-edit');
  const current=(await send({id:entry.id})).body.plan;
  assert.deepEqual(current.entry,changed.entry);
  assert.deepEqual(current.recipe,recipe);
  const originalReceipt=await send({requestBody:body});
  assert.equal(originalReceipt.status,200);
  assert.deepEqual(originalReceipt.body,{duplicate:true,plan:result.body.plan});
  const parked=await calendar.mutate(ownerId,entry.id,{
    confirmed:true,spaceId,expectedRevision:2,
    fields:{...entry.fields,personal:{...entry.fields.personal,schedule:null}},
  },'synthetic-ordinary-unschedule');
  assert.equal((await send({id:entry.id})).body.plan.entry.fields.personal.schedule,null);
  assert.equal(parked.entry.revision,3);
  const saved=repository.rows.get(entry.id)!;
  saved.source.id='3dc428e3-802e-45df-afb0-327a1beb1300';
  assert.equal((await send({id:entry.id})).status,404);
  repository.rows.delete(entry.id);
  assert.equal((await send({id:entry.id})).status,404);
});

test('a changed fixed source and a retired recipe prove a fresh intent was not created',async()=>{
  const {repository,send}=fixture();
  const oldSourceUrl=body.expectedSourceUrl.replace('4518408','4518407');
  const changed=await send({requestBody:{...body,expectedSourceUrl:oldSourceUrl}});
  assert.equal(changed.status,409);
  assert.deepEqual(changed.body.rejected,{
    state:'not-created',key,ownerId,spaceId,intentId:body.intentId,recipeId:body.recipeId,expectedSourceUrl:oldSourceUrl,schedule:body.schedule,
  });
  const retired=await send({requestBody:{...body,recipeId:'0000000000000000'}});
  assert.equal(retired.status,404);
  assert.equal(retired.body.rejected.recipeId,'0000000000000000');
  assert.equal(retired.body.rejected.key,key);
  assert.equal(repository.rows.size,0);
  assert.equal(repository.historyRows.length,0);
  assert.equal(repository.receipts.size,0);
});

test('a proven rejection clears only its exact command, and unknown 404 responses remain retryable',async()=>{
  const binding={ownerId,spaceId};
  const command=freezeCookingPlan(binding,body.recipeId,body.expectedSourceUrl,null);
  const values=new Map<string,string>();
  const store={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);},
    removeItem:(key:string)=>{values.delete(key);}};
  keepCookingPlan(store,binding,command);
  const proof={state:'not-created',key:command.key,...binding,intentId:command.body.intentId,
    recipeId:body.recipeId,expectedSourceUrl:body.expectedSourceUrl,schedule:null};
  const message='此菜谱已无法新建安排，本次安排未保存。';
  const response=(rejected?:unknown):typeof fetch=>async(_url,init)=>{
    if(init?.method==='POST'){
      assert.equal(new Headers(init.headers).get('idempotency-key'),command.key);
      assert.deepEqual(JSON.parse(init.body as string),command.body);
      return Response.json({error:{code:'COOKING_PLAN_SOURCE_RETIRED',message},...(rejected?{rejected}:{})},{status:404});
    }
    return Response.json({scope:'personal-calendar-v1',configured:true,writable:true,sources:[],...binding});
  };
  const signal=new AbortController().signal;
  for(const rejected of [undefined,{...proof,key:'synthetic-unrelated-key'},{...proof,spaceId:'different-space'},
    {...proof,expectedSourceUrl:body.expectedSourceUrl.replace('4518408','4518409')},{...proof,schedule:body.schedule}]){
    await assert.rejects(submitCookingPlan(response(rejected),store,binding,command,signal),/原请求已保留/);
    assert.deepEqual(readPendingCookingPlan(store,binding),command);
  }
  await assert.rejects(submitCookingPlan(response(proof),store,binding,command,signal),CookingPlanNotCreated);
  assert.equal(readPendingCookingPlan(store,binding),null);
});

test('an unknown response replays the original command, and distinct keys cannot duplicate an intent',async()=>{
  const {repository,send}=fixture();
  const first=await send({requestBody:body});
  assert.equal(first.status,201);
  const replay=await send({requestBody:body});
  assert.equal(replay.status,200);
  assert.deepEqual(replay.body,{...first.body,duplicate:true});
  assert.equal((await send({requestBody:{...body,schedule:null}})).status,409);
  assert.equal((await send({requestBody:{...body,expectedSourceUrl:body.expectedSourceUrl.replace('4518408','4518409')}})).status,409);
  const collision=await send({requestBody:body,command:'synthetic-second-key'});
  assert.equal(collision.status,409);
  assert.deepEqual((await send({id:first.body.plan.entry.id})).body.plan,first.body.plan);
  assert.equal(repository.rows.size,1);
  assert.equal(repository.receipts.size,1);
});

test('older pending requests can recover already committed plans but cannot create a plan without a pinned version',async()=>{
  const {repository,send}=fixture();
  const {expectedSourceUrl:_,...legacy}=body;
  const initial=await send({requestBody:body});
  assert.equal(initial.status,201);
  const receipt=repository.receipts.get(JSON.stringify([ownerId,key]))!;
  receipt.digest=createHash('sha256').update(JSON.stringify([
    'personal-cooking-plan-v1',ownerId,spaceId,body.intentId,body.recipeId,
    JSON.stringify({endDate:nextDate,kind:'all-day',startDate:date}),
  ])).digest('hex');
  const recovered=await send({requestBody:legacy});
  assert.equal(recovered.status,200);
  assert.deepEqual(recovered.body,{...initial.body,duplicate:true});
  const rejected=await send({requestBody:{...legacy,intentId:'a2291ac3-d02f-4d94-b669-894ade4f5414'},command:'synthetic-legacy-fresh'});
  assert.equal(rejected.status,409);
  assert.equal(rejected.body.error.code,'COOKING_PLAN_SOURCE_UNCONFIRMED');
  assert.equal(rejected.body.rejected.expectedSourceUrl,null);
  assert.equal(repository.rows.size,1);
  assert.equal(repository.receipts.size,1);
});

test('a retired recipe is unavailable for new plans and its existing plan keeps the original fixed source',async()=>{
  const {repository,send}=fixture();
  const http=await send({requestBody:body});
  assert.equal(http.status,201);
  const eventId=http.body.plan.entry.id;
  // Simulate an older catalog and its already committed command under the same stable intent.
  const relativePath='dishes/meat/synthetic-retired.md';
  const recipeId=createHash('sha256').update(relativePath).digest('hex').slice(0,16);
  const fixedSource='https://github.com/Anduin2017/HowToCook/blob/'+'f'.repeat(40)+'/'+relativePath;
  const recipe={id:recipeId,sourceUrl:fixedSource};
  assert.equal(getRecordableRecipe(recipeId),undefined);
  const receipt=repository.receipts.get(JSON.stringify([ownerId,key]))!;
  const raw=(repository.events[0] as {raw:{recipe:typeof recipe}}).raw;
  raw.recipe=recipe;
  Object.assign(receipt.result,{cookingPlan:structuredClone(raw)});
  receipt.digest=createHash('sha256').update(JSON.stringify([
    'personal-cooking-plan-v1',ownerId,spaceId,body.intentId,recipeId,fixedSource,
    JSON.stringify({endDate:nextDate,kind:'all-day',startDate:date}),
  ])).digest('hex');
  const recovered=await send({requestBody:{...body,recipeId,expectedSourceUrl:fixedSource}});
  assert.equal(recovered.status,200);
  assert.deepEqual(recovered.body,{duplicate:true,plan:{...http.body.plan,recipe}});
  assert.deepEqual((await send({id:eventId})).body.plan,recovered.body.plan);
  assert.equal((await send({requestBody:{...body,recipeId,expectedSourceUrl:fixedSource,intentId:'a2291ac3-d02f-4d94-b669-894ade4f5414'},
    command:'synthetic-retired-fresh'})).status,404);
  assert.equal(repository.rows.size,1);
  assert.equal(repository.historyRows.length,1);
  assert.equal(repository.receipts.size,1);
});

test('unknown dates remain unscheduled and timed arrangements use the calendar zone rules',async()=>{
  const {send}=fixture();
  const noDate=await send({requestBody:{...body,schedule:null}});
  assert.equal(noDate.status,201);
  const unscheduled=noDate.body.plan.entry;
  const window={from:'2030-02-01',to:'2030-02-05',timeZone:'Asia/Shanghai',calendarKind:'event',cursor:null,search:'',limit:10} as const;
  const projected=projectCalendarRecords([unscheduled],window,clock);
  assert.deepEqual(projected.occurrences,[]);
  assert.deepEqual(projected.unscheduled,[unscheduled.id]);
  const schedule={kind:'timed',timeZone:'America/New_York',startAt:'2030-02-02T23:45:00-05:00',endAt:'2030-02-03T00:15:00-05:00'};
  const nextIntent={...body,intentId:'3dc428e3-802e-45df-afb0-327a1beb1300',schedule};
  const bad=await send({requestBody:{...nextIntent,schedule:{...schedule,startAt:'2030-02-02T23:45:00-04:00'}},command:'synthetic-timed'});
  assert.equal(bad.status,400);
  const good=await send({requestBody:nextIntent,command:'synthetic-timed'});
  assert.equal(good.status,201);
  assert.deepEqual(good.body.plan.entry.fields.personal.schedule,{
    kind:'timed',timeZone:'America/New_York',startAt:'2030-02-03T04:45:00.000Z',endAt:'2030-02-03T05:15:00.000Z',
  });
});

test('wrong authority, caller-supplied provenance and cancellation leave all three writes empty',async()=>{
  const f=fixture();
  assert.equal((await fixture('synthetic-other-space').send({requestBody:body})).status,403);
  assert.equal((await f.send({requestBody:body,origin:'https://foreign.example.invalid'})).status,403);
  assert.equal((await f.send({requestBody:body,bearer:'Bearer synthetic'})).status,403);
  assert.equal((await f.send({requestBody:{...body,sourceUrl:'https://fake.example.invalid'}})).status,400);
  assert.equal((await f.send({requestBody:{...body,recipeId:'0000000000000000'}})).status,404);
  const abort=new AbortController();abort.abort();
  assert.equal((await f.send({requestBody:body,signal:abort.signal})).status,409);
  f.setPrincipal('synthetic-foreign-owner');
  assert.equal((await f.send({requestBody:body})).status,403);
  f.setPrincipal(ownerId);f.revokeIn(3);
  assert.equal((await f.send({requestBody:body})).status,403);
  assert.equal(f.repository.rows.size,0);
  assert.equal(f.repository.historyRows.length,0);
  assert.equal(f.repository.receipts.size,0);
});

test('failure while storing the history association rolls back the event and its receipt',async()=>{
  const f=fixture();
  f.failHistory();
  assert.equal((await f.send({requestBody:body})).status,503);
  assert.equal(f.repository.rows.size,0);
  assert.equal(f.repository.events.length,0);
  assert.equal(f.repository.historyRows.length,0);
  assert.equal(f.repository.receipts.size,0);
  f.restore();
  assert.equal((await f.send({requestBody:body})).status,201);
});

test('cancellation after the attempted history insert still rolls back every write',async()=>{
  const f=fixture(),abort=new AbortController();
  f.onHistory(()=>abort.abort());
  assert.equal((await f.send({requestBody:body,signal:abort.signal})).status,409);
  assert.equal(f.repository.rows.size,0);
  assert.equal(f.repository.historyRows.length,0);
  assert.equal(f.repository.receipts.size,0);
  f.onHistory();
  assert.equal((await f.send({requestBody:body})).status,201);
});

test('a committed plan whose HTTP response cannot be confirmed recovers exactly once with the original key',async()=>{
  const f=fixture(),abort=new AbortController();
  f.onCommit(()=>abort.abort());
  const lost=await f.send({requestBody:body,signal:abort.signal});
  assert.equal(lost.status,409);
  assert.equal(lost.body.error.code,'REQUEST_CANCELLED');
  assert.equal(f.repository.rows.size,1);
  assert.equal(f.repository.receipts.size,1);
  f.onCommit();
  const recovered=await f.send({requestBody:body});
  assert.equal(recovered.status,200);
  assert.equal(recovered.body.duplicate,true);
  assert.deepEqual((await f.send({id:recovered.body.plan.entry.id})).body.plan,recovered.body.plan);
  assert.equal(f.repository.historyRows.length,1);
});
