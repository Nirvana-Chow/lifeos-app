import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import type {Pool} from 'pg';
import {createAgentHandler} from '../../src/agent-api/http.ts';
import {readCurrentAgentGrant} from '../../src/agent-api/runtime.ts';
import {readBusinessPolicyCatalog} from '../../src/agent-api/business-policy-postgres.ts';
import {agentOperations} from '../../src/agent-api/capabilities.ts';
import {cookingPlanCalendarFenceReady} from '../../src/cooking/plan-calendar-fence.ts';
import {readPostgresCookingPlanEvidence} from '../../src/cooking/plan-postgres.ts';
import {PostgresPlatformRepository,type SqlPool} from '../../src/platform/postgres.ts';

type Fixture={admin:Pool;runtime:Pool;verifier:Pool;database:string;ownerId:string;spaceId:string;ownerEmail:string};

/** Both entry points have already verified their own disposable cluster before calling this helper. */
export async function qualifyCookingPlanCalendar({admin,runtime,verifier,database,ownerId,spaceId,ownerEmail}:Fixture){
  const grantId=randomUUID(),baseURL='https://plan-pg.example.invalid';
  const modules={organization:false,classification:false,businessDataPolicy:true,personalRecords:true};
  const apply=(name:string)=>readFile(new URL('../../db/'+name,import.meta.url),'utf8');
  assert.equal(database,'lifeos_platform_test_local');
  const setup=await admin.connect();
  let policyWasEnabled:boolean;
  try{
    await setup.query(`SELECT set_config('lifeos.agent_expected_database',$1,false),
      set_config('lifeos.agent_expected_owner',$2,false),set_config('lifeos.agent_expected_space',$3,false),
      set_config('lifeos.business_records_approved','1',false)`,[database,ownerId,spaceId]);
    await setup.query(await apply('0017_personal_records_agent_operations.proposed.sql'));
    const before=await readBusinessPolicyCatalog(verifier);
    policyWasEnabled=before.enabled;
    assert.equal(await cookingPlanCalendarFenceReady(runtime as SqlPool,database),false);
    await assert.rejects(setup.query(await apply('0032_cooking_plan_calendar_fence.proposed.sql')),/Exact Calendar fence target/);
    await setup.query('ROLLBACK');
    await setup.query("SET lifeos.cooking_plan_calendar_fence_migration='cooking-plan-calendar-fence-v1'");
    await setup.query(await apply('0032_cooking_plan_calendar_fence.proposed.sql'));
    assert.equal(await cookingPlanCalendarFenceReady(runtime as SqlPool,database),true);
    assert.deepEqual(await readBusinessPolicyCatalog(verifier),before);
  }finally{setup.release(true);}

  try{
    await admin.query('UPDATE lifeos_agent.business_policy_control SET enabled=true');
    await admin.query("UPDATE lifeos_agent.business_policy_operation SET enabled=true WHERE operation_id IN ('createCalendar','getCalendar')");
    await admin.query(`INSERT INTO lifeos_agent.apikey(id,"configId","referenceId",key,enabled,"createdAt","updatedAt","expiresAt",metadata,permissions)
      VALUES($1,'default',$2,$3,true,clock_timestamp(),clock_timestamp(),clock_timestamp()+interval '1 hour',$4,$5)`,
    [grantId,ownerId,'synthetic-cooking-plan-hash-'+grantId,JSON.stringify({spaceId,businessDataPolicy:'all-personal-business-v1'}),JSON.stringify({todo:['read']})]);

    await assert.rejects(verifier.query('SELECT lifeos_agent.assert_cooking_plan_calendar_grant($1,$2,$3)',[grantId,ownerId,spaceId]),{code:'42501'});
    await assert.rejects(runtime.query("UPDATE lifeos_agent.business_policy_operation SET enabled=false WHERE operation_id='getCalendar'"),{code:'42501'});
    assert.equal((await runtime.query('SELECT lifeos_agent.assert_cooking_plan_calendar_grant($1,$2,$3) AS allowed',[grantId,ownerId,spaceId])).rows[0].allowed,false);
    await admin.query('GRANT EXECUTE ON FUNCTION lifeos_agent.assert_cooking_plan_calendar_grant(text,text,text) TO PUBLIC');
    try{assert.equal(await cookingPlanCalendarFenceReady(runtime as SqlPool,database),false);}
    finally{await admin.query('REVOKE EXECUTE ON FUNCTION lifeos_agent.assert_cooking_plan_calendar_grant(text,text,text) FROM PUBLIC');}
    assert.equal(await cookingPlanCalendarFenceReady(runtime as SqlPool,database),true);

    const changes=[
      {name:'global policy',close:'UPDATE lifeos_agent.business_policy_control SET enabled=false',
        open:'UPDATE lifeos_agent.business_policy_control SET enabled=true',args:[]},
      ...['createCalendar','getCalendar'].map(name=>({name,
        close:'UPDATE lifeos_agent.business_policy_operation SET enabled=false WHERE operation_id=$1',
        open:'UPDATE lifeos_agent.business_policy_operation SET enabled=true WHERE operation_id=$1',args:[name]})),
      {name:'original grant',close:'UPDATE lifeos_agent.apikey SET enabled=false WHERE id=$1',
        open:'UPDATE lifeos_agent.apikey SET enabled=true WHERE id=$1',args:[grantId]},
    ];
    for(const change of changes){
      const writer=await runtime.connect(),closer=await admin.connect();
      let closing:Promise<unknown>|undefined;
      try{
        await writer.query('BEGIN');
        await writer.query("SELECT set_config('lifeos.owner_id',$1,true)",[ownerId]);
        assert.equal((await writer.query('SELECT lifeos_agent.assert_cooking_plan_calendar_grant($1,$2,$3) AS allowed',
          [grantId,ownerId,'wrong-synthetic-space'])).rows[0].allowed,false);
        assert.equal((await writer.query('SELECT lifeos_agent.assert_cooking_plan_calendar_grant($1,$2,$3) AS allowed',
          [grantId,ownerId,spaceId])).rows[0].allowed,true);
        const writerPid=(await writer.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        const closerPid=(await closer.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        closing=closer.query(change.close,change.args);
        void closing.catch(()=>undefined);
        let blocked=false;
        for(let i=0;i<100&&!blocked;i++){
          blocked=(await admin.query('SELECT $2::int=ANY(pg_blocking_pids($1)) AS held',[closerPid,writerPid])).rows[0].held;
          if(!blocked)await new Promise(resolve=>setTimeout(resolve,10));
        }
        assert.equal(blocked,true,change.name);
        await writer.query('COMMIT');
        await closing;
      }finally{
        await writer.query('ROLLBACK').catch(()=>undefined);
        await closing?.catch(()=>undefined);
        writer.release();closer.release();
        await admin.query(change.open,change.args);
      }
    }

    const real=new PostgresPlatformRepository(runtime as SqlPool,true,true,modules);
    let closeReadOnEntry=false;
    const repository=new Proxy(real,{get(target,key){
      if(key==='transaction')return (async(owner,command,fn)=>{
        if(closeReadOnEntry){
          closeReadOnEntry=false;
          await admin.query("UPDATE lifeos_agent.business_policy_operation SET enabled=false WHERE operation_id='getCalendar'");
        }
        return target.transaction(owner,command,fn);
      }) satisfies typeof real.transaction;
      const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
    }});
    const resolve=async()=>{
      const catalog=await readBusinessPolicyCatalog(verifier);
      return {ownerId,spaceId,registry:agentOperations,policyEnabled:catalog.enabled,
        operationAvailable:(id:string)=>catalog.operations.some(row=>row.id===id&&row.enabled)};
    };
    const readCurrent=(id:string)=>readCurrentAgentGrant(verifier,id,resolve);
    const handler=createAgentHandler({enabled:true,modules,fenceWrites:true,
      repository,config:{ownerId,spaceId,ownerEmail,calendarEnabled:true,baseURL,databaseName:database,
        approval:'personal-manual-v1',allowedTypes:['todo','journal']},
      cookingPlans:{approval:{grantId,ownerId,spaceId},readEvidence:readPostgresCookingPlanEvidence(runtime as SqlPool),
        ready:()=>cookingPlanCalendarFenceReady(runtime as SqlPool,database)},
      verify:()=>readCurrent(grantId),readCurrentGrant:readCurrent,operationAvailable:async id=>(await resolve()).operationAvailable(id),
      assertWritable:async()=>{},
    });
    const command={confirmed:true,intentId:randomUUID(),recipeId:'535b8bd183a1277c',
      expectedSourceUrl:'https://en.wikibooks.org/w/index.php?title=Cookbook%3AGazpacho&oldid=4518408',schedule:null};
    const requestKey=randomUUID(),path='/v1/cooking-plans',headers={host:'plan-pg.example.invalid',authorization:'Bearer synthetic-cooking-plan-pg'};
    const post=()=>handler(new Request(baseURL+path,{method:'POST',
      headers:{...headers,'content-type':'application/json','idempotency-key':requestKey},body:JSON.stringify(command)}),'direct');
    const counts=async()=> (await admin.query(`SELECT
      (SELECT count(*)::int FROM lifeos_platform.platform_record r JOIN lifeos_platform.platform_history h
        ON h.owner_id=r.owner_id AND h.record_id=r.id AND h.revision=1
        WHERE r.owner_id=$1 AND h.raw->>'intentId'=$2) AS matching_records,
      (SELECT count(*)::int FROM lifeos_platform.platform_record WHERE owner_id=$1) AS records,
      (SELECT count(*)::int FROM lifeos_platform.platform_history
        WHERE owner_id=$1 AND revision=1 AND raw->>'intentId'=$2) AS history,
      (SELECT count(*)::int FROM lifeos_platform.platform_command WHERE owner_id=$1 AND command_key=$3) AS receipts`,
      [ownerId,command.intentId,requestKey])).rows[0];
    const baseline=await counts();
    const unchanged={records:baseline.records,matching_records:0,history:0,receipts:0};
    assert.deepEqual(baseline,unchanged);
    const oneCreated={records:baseline.records+1,matching_records:1,history:1,receipts:1};
    closeReadOnEntry=true;
    assert.equal((await post()).status,403);
    assert.deepEqual(await counts(),unchanged);
    await admin.query("UPDATE lifeos_agent.business_policy_operation SET enabled=true WHERE operation_id='getCalendar'");
    const created=await post();
    assert.equal(created.status,201);
    const {plan}=await created.json();
    closeReadOnEntry=true;
    assert.equal((await post()).status,403);
    assert.deepEqual(await counts(),oneCreated);
    await admin.query("UPDATE lifeos_agent.business_policy_operation SET enabled=true WHERE operation_id='getCalendar'");
    const replay=await post();
    assert.equal(replay.status,200);
    assert.deepEqual(await replay.json(),{duplicate:true,plan});
    const detail=await handler(new Request(baseURL+path+'/'+plan.id,{headers}),'direct');
    assert.equal(detail.status,200);
    assert.deepEqual(await detail.json(),{plan});
    assert.deepEqual(await counts(),oneCreated);
  }finally{
    await admin.query("UPDATE lifeos_agent.business_policy_operation SET enabled=false WHERE operation_id IN ('createCalendar','getCalendar')");
    await admin.query('UPDATE lifeos_agent.business_policy_control SET enabled=$1',[policyWasEnabled]);
  }
}
